import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { expectedVersion } from '../Workers/Versioning';

export const CAR_PARTS = ['fb', 'hood', 'eng', 'roof', 'dfl', 'drl', 'dfr', 'drr', 'trunk', 'rb', 'wfl', 'wfr', 'wrl', 'wrr'] as const;

export interface Service_Input {
  nameEn: string; nameAr?: string; description?: string; categoryId?: string | null; durationMin?: number;
  taxCode?: string; partIds?: string[]; priceFils?: number;
}

interface Service_Row {
  id: string; code: string; category_id: string | null; category_name: string | null; name_en: string; name_ar: string | null;
  description: string | null; duration_min: number; tax_code: string; part_ids: string[]; retired_at: Date | null; version: number;
  price_fils: string | null; price_from: Date | null; branch_price_fils: string | null;
}

/** A price at one moment: what an order line snapshots when it is created (CAT-02). */
export interface Price_At {
  serviceId: string; priceFils: number; taxCode: string; taxRatePct: number; taxFils: number; source: 'branch' | 'general';
  /** true: priceFils already contains taxFils (the customer pays priceFils); false: taxFils is added on top */
  taxIncluded: boolean;
}

/** One tax rate at a moment and how it applies to prices. */
export interface Tax_At { ratePct: number; included: boolean }

/**
 * Splits a gross line amount (unit price x qty) into net + tax. Line totals are always stored NET (before tax), so
 * every report (revenue per service, daily sales, the ledger) means the same thing whichever way the owner prices.
 *   added on top:    tax = round(gross x rate / 100),          net = gross
 *   price includes:  tax = round(gross x rate / (100 + rate)), net = gross - tax
 */
export function splitTax(grossFils: number, tax: Tax_At): { netFils: number; taxFils: number } {
  if (tax.ratePct <= 0) return { netFils: grossFils, taxFils: 0 };
  const taxFils = tax.included ? Math.round((grossFils * tax.ratePct) / (100 + tax.ratePct)) : Math.round((grossFils * tax.ratePct) / 100);
  return { netFils: tax.included ? grossFils - taxFils : grossFils, taxFils };
}

const GENERAL = '00000000-0000-0000-0000-000000000000';

/**
 * Catalog (CAT-01..05): services, price history per branch, versioned tax rates. A new price CLOSES the current one
 * at its start and opens the next one, in one transaction; the database refuses overlapping prices (exclusion
 * constraint), so "which price was valid at 10:42 last Tuesday" always has exactly one answer.
 */
@Injectable()
export class Catalog_Service {
  constructor(private readonly audit: Station_Audit) {}

  async list(db: PoolClient, opts: { branchId?: string; includeRetired?: boolean; q?: string }) {
    const { rows } = await db.query<Service_Row>(
      `SELECT s.*, c.name_en AS category_name,
              gp.price_fils, gp.effective_from AS price_from,
              bp.price_fils AS branch_price_fils
         FROM app.services s
         LEFT JOIN app.service_categories c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
         LEFT JOIN LATERAL (SELECT price_fils, effective_from FROM app.service_prices p
                             WHERE p.service_id = s.id AND p.branch_id IS NULL AND p.effective_from <= now()
                               AND (p.effective_to IS NULL OR p.effective_to > now())) gp ON true
         LEFT JOIN LATERAL (SELECT price_fils FROM app.service_prices p
                             WHERE p.service_id = s.id AND p.branch_id = $1 AND p.effective_from <= now()
                               AND (p.effective_to IS NULL OR p.effective_to > now())) bp ON $1::uuid IS NOT NULL
        WHERE ($2::boolean OR s.retired_at IS NULL) AND s.system_kind IS NULL
          AND ($3::text IS NULL OR s.name_en ILIKE '%' || $3 || '%' OR s.name_ar ILIKE '%' || $3 || '%' OR s.code ILIKE $3 || '%')
        ORDER BY c.sort NULLS LAST, c.name_en NULLS LAST, s.name_en`,
      [opts.branchId ?? null, !!opts.includeRetired, opts.q?.replace(/[%_]/g, '') || null]);
    return rows.map((r) => this.dto(r));
  }

  async get(db: PoolClient, id: string) {
    return this.dto(await this.row(db, id));
  }

  async create(db: PoolClient, input: Service_Input) {
    const ctx = currentTenant();
    await this.assertCategory(db, input.categoryId);
    this.assertParts(input.partIds);
    const { rows: [n] } = await db.query<{ n: number }>(
      `SELECT coalesce(max(substring(code FROM '^S-(\\d+)$')::int), 0) + 1 AS n FROM app.services WHERE tenant_id = $1`, [ctx.tenantId]);
    const code = `S-${String(n.n).padStart(4, '0')}`;
    const { rows: [s] } = await db.query<{ id: string }>(
      `INSERT INTO app.services (tenant_id, code, category_id, name_en, name_ar, description, duration_min, tax_code, part_ids)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [ctx.tenantId, code, input.categoryId ?? null, input.nameEn, input.nameAr ?? null, input.description ?? null,
        input.durationMin ?? 30, input.taxCode ?? 'standard', input.partIds ?? []])
      .catch((e) => { throw this.uniqueError(e); });
    if (input.priceFils !== undefined) await this.insertPrice(db, ctx.tenantId, s.id, null, input.priceFils, null, ctx.userId);
    await this.audit.record(db, ctx.tenantId, { action: 'service.create', targetType: 'service', targetId: s.id,
      details: { code, priceFils: input.priceFils ?? null } });
    return this.get(db, s.id);
  }

  async update(db: PoolClient, id: string, input: Partial<Service_Input>, ifMatch?: string) {
    const ctx = currentTenant();
    const current = await this.row(db, id, true);
    expectedVersion(ifMatch, current.version);
    if (input.categoryId !== undefined) await this.assertCategory(db, input.categoryId);
    this.assertParts(input.partIds);
    await db.query(
      `UPDATE app.services SET name_en = coalesce($2, name_en), name_ar = coalesce($3, name_ar), description = coalesce($4, description),
              category_id = CASE WHEN $5::boolean THEN $6::uuid ELSE category_id END, duration_min = coalesce($7, duration_min),
              tax_code = coalesce($8, tax_code), part_ids = coalesce($9, part_ids), version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, input.nameEn ?? null, input.nameAr ?? null, input.description ?? null, input.categoryId !== undefined, input.categoryId ?? null,
        input.durationMin ?? null, input.taxCode ?? null, input.partIds ?? null]).catch((e) => { throw this.uniqueError(e); });
    await this.audit.record(db, ctx.tenantId, { action: 'service.update', targetType: 'service', targetId: id, details: { changed: Object.keys(input).sort() } });
    return this.get(db, id);
  }

  /** New price from `effectiveFrom` (default now, may be in the future). The running price is closed at that moment. */
  async setPrice(db: PoolClient, id: string, input: { priceFils: number; branchId?: string | null; effectiveFrom?: string }) {
    const ctx = currentTenant();
    const service = await this.row(db, id, true);
    if (service.retired_at) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SERVICE_RETIRED', 'This service is retired');
    if (input.branchId) {
      const b = await db.query(`SELECT 1 FROM app.branches WHERE id = $1`, [input.branchId]);
      if (!b.rowCount) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'BRANCH_UNKNOWN', 'Unknown branch');
    }
    const now = await this.dbNow(db);
    const from = input.effectiveFrom ? new Date(input.effectiveFrom) : now;
    if (from.getTime() < now.getTime() - 60_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PRICE_IN_THE_PAST', 'A price cannot start in the past (old orders keep their price)');
    await this.insertPrice(db, ctx.tenantId, id, input.branchId ?? null, input.priceFils, from, ctx.userId);
    await this.audit.record(db, ctx.tenantId, { action: 'service.price_set', targetType: 'service', targetId: id,
      details: { priceFils: input.priceFils, branchId: input.branchId ?? null, from: from.toISOString() } });
    return this.get(db, id);
  }

  async priceHistory(db: PoolClient, id: string) {
    await this.row(db, id);
    const { rows } = await db.query<{ id: string; branch_id: string | null; branch_name: string | null; price_fils: string; effective_from: Date; effective_to: Date | null }>(
      `SELECT p.id, p.branch_id, b.name AS branch_name, p.price_fils, p.effective_from, p.effective_to
         FROM app.service_prices p LEFT JOIN app.branches b ON b.tenant_id = p.tenant_id AND b.id = p.branch_id
        WHERE p.service_id = $1 ORDER BY p.branch_id NULLS FIRST, p.effective_from DESC`, [id]);
    return rows.map((r) => ({ id: r.id, branchId: r.branch_id, branchName: r.branch_name, priceFils: Number(r.price_fils),
      effectiveFrom: r.effective_from, effectiveTo: r.effective_to }));
  }

  async setRetired(db: PoolClient, id: string, retired: boolean) {
    const ctx = currentTenant();
    await this.row(db, id, true);
    await db.query(`UPDATE app.services SET retired_at = CASE WHEN $2 THEN now() ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1`, [id, retired])
      .catch((e) => { throw this.uniqueError(e); });
    await this.audit.record(db, ctx.tenantId, { action: retired ? 'service.retire' : 'service.unretire', targetType: 'service', targetId: id });
    return this.get(db, id);
  }

  /** Branch price if one is valid at `at`, else the general price; plus the tax rate of the service's tax code. */
  async priceAt(db: PoolClient, serviceId: string, branchId: string | null, atTime?: Date): Promise<Price_At> {
    const service = await this.row(db, serviceId);
    // "now" (a new order) never uses a retired service; a past moment before the retirement still has its price
    if (service.retired_at && (!atTime || service.retired_at <= atTime)) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SERVICE_RETIRED', 'This service is retired');
    }
    const at = atTime ?? await this.dbNow(db);
    const { rows } = await db.query<{ price_fils: string; branch_id: string | null }>(
      `SELECT price_fils, branch_id FROM app.service_prices
        WHERE service_id = $1 AND (branch_id = $2 OR branch_id IS NULL)
          AND effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3)
        ORDER BY branch_id NULLS LAST LIMIT 1`, [serviceId, branchId, at]);
    if (!rows[0]) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'NO_PRICE', 'This service has no price at that time');
    const tax = await this.taxRateAt(db, service.tax_code, at);
    const price = Number(rows[0].price_fils);
    return { serviceId, priceFils: price, taxCode: service.tax_code, taxRatePct: tax.ratePct, taxFils: splitTax(price, tax).taxFils,
      taxIncluded: tax.included && tax.ratePct > 0, source: rows[0].branch_id ? 'branch' : 'general' };
  }

  /* ------------------------------------------------------------------------------------ tax */

  async taxRates(db: PoolClient) {
    const { rows } = await db.query<{ tax_code: string; rate_pct: string; prices_include_tax: boolean; effective_from: Date; effective_to: Date | null }>(
      `SELECT tax_code, rate_pct, prices_include_tax, effective_from, effective_to FROM app.tax_rates ORDER BY tax_code, effective_from DESC`);
    return rows.map((r) => ({ taxCode: r.tax_code, ratePct: Number(r.rate_pct), pricesIncludeTax: r.prices_include_tax,
      effectiveFrom: r.effective_from, effectiveTo: r.effective_to }));
  }

  async taxRateAt(db: PoolClient, taxCode: string, atTime?: Date): Promise<Tax_At> {
    const at = atTime ?? await this.dbNow(db);
    const { rows } = await db.query<{ rate_pct: string; prices_include_tax: boolean }>(
      `SELECT rate_pct, prices_include_tax FROM app.tax_rates
        WHERE tax_code = $1 AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`, [taxCode, at]);
    // Kuwait: no VAT unless the station sets a rate
    return rows[0] ? { ratePct: Number(rows[0].rate_pct), included: rows[0].prices_include_tax } : { ratePct: 0, included: false };
  }

  /**
   * New tax rate version from `from` (S3 tax step and the tax screen both use this). `pricesIncludeTax` undefined keeps
   * the current choice. The "standard" rate is also mirrored into the station settings (tax on / off, rate, included),
   * so the set-up summary and the tax screen always agree, and every change is in the activity log.
   */
  async setTaxRate(db: PoolClient, tenantId: string, taxCode: string, ratePct: number, fromTime: Date | null, userId: string | null,
                   pricesIncludeTax?: boolean) {
    const from = fromTime ?? await this.dbNow(db);
    const current = await db.query<{ rate_pct: string; prices_include_tax: boolean }>(
      `SELECT rate_pct, prices_include_tax FROM app.tax_rates
        WHERE tax_code = $1 AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`, [taxCode, from]);
    const included = pricesIncludeTax ?? current.rows[0]?.prices_include_tax ?? false;
    if (current.rows[0] && Number(current.rows[0].rate_pct) === ratePct && current.rows[0].prices_include_tax === included) return;  // nothing changes
    const future = await db.query(`SELECT 1 FROM app.tax_rates WHERE tax_code = $1 AND effective_from > $2`, [taxCode, from]);
    if (future.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'FUTURE_TAX_EXISTS', 'A later tax rate is already scheduled');
    await db.query(
      `UPDATE app.tax_rates SET effective_to = $2 WHERE tax_code = $1 AND effective_from < $2 AND (effective_to IS NULL OR effective_to > $2)`, [taxCode, from]);
    await db.query(`INSERT INTO app.tax_rates (tenant_id, tax_code, rate_pct, prices_include_tax, effective_from, set_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, taxCode, ratePct, included, from, userId]);
    if (taxCode === 'standard') {
      await db.query(   // the settings row is created lazily: insert it if this is the first time
        `INSERT INTO app.station_settings AS s (tenant_id, tax, updated_at, updated_by)
         VALUES ($1, jsonb_build_object('enabled', $2::boolean, 'ratePct', $3::numeric, 'pricesIncludeTax', $4::boolean), now(), $5)
         ON CONFLICT (tenant_id) DO UPDATE SET tax = coalesce(s.tax, '{}'::jsonb) || EXCLUDED.tax, updated_at = now(), updated_by = $5`,
        [tenantId, ratePct > 0, ratePct, included, userId]);
    }
    await this.audit.record(db, tenantId, { action: 'tax.rate_set', targetType: 'tax_rate', targetId: taxCode,
      details: { ratePct, pricesIncludeTax: included, effectiveFrom: from } });
  }

  /* ------------------------------------------------------------------------------- internals */

  /**
   * "Now" is the DATABASE's now(): the start of the current transaction, the same moment every price / tax query of
   * this request compares with. A server clock (new Date()) is a few ms later, so a price created "now" would not yet
   * be valid when read back in the same request.
   */
  private async dbNow(db: PoolClient): Promise<Date> {
    return (await db.query<{ t: Date }>(`SELECT now() AS t`)).rows[0].t;
  }

  private async insertPrice(db: PoolClient, tenantId: string, serviceId: string, branchId: string | null, priceFils: number, from: Date | null, userId: string) {
    const start = from ?? await this.dbNow(db);
    // a price that starts LATER than this one would overlap: refuse (change or cancel the future price first)
    const future = await db.query(
      `SELECT 1 FROM app.service_prices WHERE service_id = $1 AND coalesce(branch_id, $2::uuid) = coalesce($3::uuid, $2::uuid) AND effective_from > $4`,
      [serviceId, GENERAL, branchId, start]);
    if (future.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'FUTURE_PRICE_EXISTS', 'A later price is already scheduled for this service');
    await db.query(
      `UPDATE app.service_prices SET effective_to = $4
        WHERE service_id = $1 AND coalesce(branch_id, $2::uuid) = coalesce($3::uuid, $2::uuid)
          AND effective_from < $4 AND (effective_to IS NULL OR effective_to > $4)`, [serviceId, GENERAL, branchId, start]);
    await db.query(
      `INSERT INTO app.service_prices (tenant_id, service_id, branch_id, price_fils, effective_from, set_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, serviceId, branchId, priceFils, start, userId]);
  }

  private async row(db: PoolClient, id: string, lock = false): Promise<Service_Row> {
    const { rows } = await db.query<Service_Row>(
      `SELECT s.*, c.name_en AS category_name,
              (SELECT price_fils FROM app.service_prices p WHERE p.service_id = s.id AND p.branch_id IS NULL AND p.effective_from <= now()
                 AND (p.effective_to IS NULL OR p.effective_to > now())) AS price_fils,
              (SELECT effective_from FROM app.service_prices p WHERE p.service_id = s.id AND p.branch_id IS NULL AND p.effective_from <= now()
                 AND (p.effective_to IS NULL OR p.effective_to > now())) AS price_from,
              NULL::bigint AS branch_price_fils
         FROM app.services s LEFT JOIN app.service_categories c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
        WHERE s.id = $1${lock ? ' FOR UPDATE OF s' : ''}`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Service not found');
    return rows[0];
  }

  private dto(r: Service_Row) {
    const general = r.price_fils === null ? null : Number(r.price_fils);
    const branch = r.branch_price_fils === null ? null : Number(r.branch_price_fils);
    return {
      id: r.id, code: r.code, nameEn: r.name_en, nameAr: r.name_ar, description: r.description,
      category: r.category_id ? { id: r.category_id, name: r.category_name } : null,
      durationMin: r.duration_min, taxCode: r.tax_code, partIds: r.part_ids, retired: !!r.retired_at, version: r.version,
      priceFils: branch ?? general, generalPriceFils: general, branchPriceFils: branch, priceSince: r.price_from,
    };
  }

  private async assertCategory(db: PoolClient, id?: string | null) {
    if (!id) return;
    const c = await db.query(`SELECT 1 FROM app.service_categories WHERE id = $1`, [id]);
    if (!c.rowCount) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CATEGORY_UNKNOWN', 'Unknown category');
  }

  private assertParts(parts?: string[]) {
    const bad = (parts ?? []).filter((p) => !(CAR_PARTS as readonly string[]).includes(p));
    if (bad.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PART_UNKNOWN', 'Unknown car part', bad);
  }

  private uniqueError(e: { code?: string; constraint?: string; message?: string }) {
    if (e.code === '23505') return new Api_Error(HttpStatus.CONFLICT, 'SERVICE_NAME_TAKEN', 'An active service already has this name');
    return e;
  }
}
