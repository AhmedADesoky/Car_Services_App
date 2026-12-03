import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { normalizeName, normalizePhone, parsePlate, plateKeyPrefix } from '../../Common/Plates/Plate_Key';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { expectedVersion } from '../Workers/Versioning';

export interface Customer_Input { name: string; phone?: string | null; preferredLocale?: 'ar' | 'en'; whatsappOptIn?: boolean; notes?: string | null }
export interface Vehicle_Input {
  plate: string; plateType?: string; make?: string; model?: string; year?: number; color?: string; bodyType?: string; vin?: string;
  mileage?: number; notes?: string; customerId?: string; newCustomer?: Customer_Input;
}

interface Customer_Row {
  id: string; name: string; phone_e164: Buffer | null; preferred_locale: string; whatsapp_opt_in: boolean; opt_in_at: Date | null;
  notes: string | null; merged_into_id: string | null; anonymized_at: Date | null; version: number; created_at: Date; vehicles: number;
}
interface Vehicle_Row {
  id: string; plate_key: string; plate_type: string; make: string | null; model: string | null; year: number | null; color: string | null;
  body_type: string | null; vin: string | null; current_customer_id: string | null; customer_name: string | null; last_mileage: number | null;
  notes: string | null; version: number; created_at: Date;
}

const PHONE = (id: string) => `customer.phone:${id}`;

/**
 * Customers + vehicles (CUS-01..06, VEH-07..10). Phone numbers are stored ONLY encrypted with the station key, plus two
 * keyed hashes (full number, last 4 digits) used for search and duplicate checks: the database never holds a
 * searchable plain phone, so search works without plain text (phase 3 gate). Free partial phone search is therefore
 * impossible by design: full number or last 4 digits only.
 */
@Injectable()
export class Customers_Service {
  constructor(private readonly crypto: Crypto_Service, private readonly audit: Station_Audit) {}

  /* ===================================================================================== search */

  /** q = full phone (exact) | 4 digits (last 4) | plate ("12-345", prefix) | name (similar / starts with). */
  async search(db: PoolClient, q: string | undefined, limit: number) {
    const ctx = currentTenant();
    const text = (q ?? '').trim();
    let where = 'c.merged_into_id IS NULL AND c.anonymized_at IS NULL';
    let order = 'c.created_at DESC';
    const params: unknown[] = [ctx.tenantId];
    let mode = 'recent';
    const phone = normalizePhone(text);
    const plate = plateKeyPrefix(text);
    if (phone) {
      mode = 'phone';
      params.push(await this.crypto.blindIndex(db, ctx.tenantId, 'customer.phone', phone));
      where += ` AND c.phone_hash = $${params.length}`;
    } else if (/^\d{4}$/.test(text)) {
      mode = 'last4';
      params.push(await this.crypto.blindIndex(db, ctx.tenantId, 'customer.phone4', text));
      where += ` AND c.phone_last4_hash = $${params.length}`;
    } else if (plate) {
      mode = 'plate';
      params.push(`${plate}%`);
      where += ` AND EXISTS (SELECT 1 FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id AND v.plate_key LIKE $${params.length})`;
    } else if (text) {
      return { mode: 'name', items: await this.searchByName(db, ctx.tenantId, normalizeName(text), limit) };
    }
    params.push(limit);
    const { rows } = await db.query<Customer_Row & { plates: string[] }>(
      `SELECT c.*, (SELECT count(*)::int FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id) AS vehicles,
              ARRAY(SELECT v.plate_key FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id ORDER BY v.created_at LIMIT 3) AS plates
         FROM app.customers c WHERE c.tenant_id = $1 AND ${where} ORDER BY ${order} LIMIT $${params.length}`, params);
    return { mode, items: await this.dtos(db, ctx.tenantId, rows) };
  }

  /**
   * Names, cheapest first, until the page is full (plan chosen by benchmark at 100k customers):
   *   1) starts with (btree prefix index)  2) every typed word appears (GIN trigram)  3) typos: word similarity (GIN).
   * pg_trgm lives in the "extensions" schema, so its operators are qualified.
   */
  private async searchByName(db: PoolClient, tenantId: string, name: string, limit: number) {
    const active = 'c.tenant_id = $1 AND c.merged_into_id IS NULL AND c.anonymized_at IS NULL';
    const select = `SELECT c.*, (SELECT count(*)::int FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id) AS vehicles,
              ARRAY(SELECT v.plate_key FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id ORDER BY v.created_at LIMIT 3) AS plates
         FROM app.customers c`;
    const prefix = await db.query<Customer_Row & { plates: string[] }>(
      `${select} WHERE ${active} AND c.name_normalized LIKE $2 ORDER BY c.name_normalized LIMIT $3`,
      [tenantId, `${name.replace(/[%_\\]/g, '')}%`, limit]);
    let rows = prefix.rows;
    const words = name.split(' ').filter((w) => w.length >= 2).slice(0, 5).map((w) => w.replace(/[%_\\]/g, ''));
    // Candidates come from the trigram index (capped at 300) in a MATERIALIZED step, then the few are ordered:
    // the planner can never fall back to walking every customer of a big station in name order.
    if (rows.length < limit && words.length) {
      // 2) every typed word appears somewhere ("kandari maryam" finds "maryam al-kandari")
      const all = await db.query<Customer_Row & { plates: string[] }>(
        `WITH cand AS MATERIALIZED (
           SELECT c.id FROM app.customers c WHERE ${active} AND ${words.map((_, i) => `c.name_normalized LIKE $${i + 4}`).join(' AND ')} LIMIT 300)
         ${select} JOIN cand ON cand.id = c.id WHERE c.id <> ALL($2::uuid[]) ORDER BY c.name_normalized LIMIT $3`,
        [tenantId, rows.map((r) => r.id), limit - rows.length, ...words.map((w) => `%${w}%`)]);
      rows = rows.concat(all.rows);
    }
    if (rows.length < limit) {
      // 3) typo fallback ("mariam alkandari"): word similarity on the trigram index, closest first
      await db.query(`SELECT set_config('pg_trgm.word_similarity_threshold', '0.45', true)`);
      const near = await db.query<Customer_Row & { plates: string[] }>(
        `WITH cand AS MATERIALIZED (
           SELECT c.id, $2::text OPERATOR(extensions.<<->) c.name_normalized AS distance
             FROM app.customers c WHERE ${active} AND $2::text OPERATOR(extensions.<%) c.name_normalized LIMIT 300)
         ${select} JOIN cand ON cand.id = c.id WHERE c.id <> ALL($4::uuid[]) ORDER BY cand.distance LIMIT $3`,
        [tenantId, name, limit - rows.length, rows.map((r) => r.id)]);
      rows = rows.concat(near.rows);
    }
    return this.dtos(db, tenantId, rows);
  }

  /* ================================================================================== customers */

  async create(db: PoolClient, input: Customer_Input) {
    const ctx = currentTenant();
    const { rows: [{ id }] } = await db.query<{ id: string }>(`SELECT app.uuidv7() AS id`);
    const phone = await this.phoneColumns(db, ctx.tenantId, id, input.phone ?? null);
    if (phone.phone_hash) await this.assertPhoneFree(db, phone.phone_hash);
    await db.query(
      `INSERT INTO app.customers (id, tenant_id, name, name_normalized, phone_e164, phone_hash, phone_last4_hash, preferred_locale,
                                  whatsapp_opt_in, opt_in_at, opt_in_by, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $9 THEN now() END, CASE WHEN $9 THEN $10::uuid END, $11, $10)`,
      [id, ctx.tenantId, input.name.trim(), normalizeName(input.name), phone.phone_e164, phone.phone_hash, phone.phone_last4_hash,
        input.preferredLocale ?? 'ar', !!input.whatsappOptIn, ctx.userId, input.notes ?? null]);
    // ids only in the audit log: phone numbers and names never leave the encrypted / business tables
    await this.audit.record(db, ctx.tenantId, { action: 'customer.create', targetType: 'customer', targetId: id,
      details: { hasPhone: !!phone.phone_hash, whatsappOptIn: !!input.whatsappOptIn } });
    return id;
  }

  async get(db: PoolClient, id: string) {
    const ctx = currentTenant();
    const c = await this.row(db, id);
    const vehicles = await db.query<Vehicle_Row>(`${VEHICLE_SELECT} WHERE v.current_customer_id = $1 ORDER BY v.created_at`, [id]);
    return {
      ...(await this.dto(db, ctx.tenantId, c)),
      vehicles: vehicles.rows.map(vehicleDto),
      stats: await this.stats(db, id),
    };
  }

  async update(db: PoolClient, id: string, input: Partial<Customer_Input>, ifMatch?: string) {
    const ctx = currentTenant();
    const current = await this.row(db, id, true);
    expectedVersion(ifMatch, current.version);
    this.assertActive(current);
    let phoneCols: { phone_e164: Buffer | null; phone_hash: string | null; phone_last4_hash: string | null } | null = null;
    if (input.phone !== undefined) {
      phoneCols = await this.phoneColumns(db, ctx.tenantId, id, input.phone);
      if (phoneCols.phone_hash) await this.assertPhoneFree(db, phoneCols.phone_hash, id);
    }
    await db.query(
      `UPDATE app.customers SET name = coalesce($2, name), name_normalized = coalesce($3, name_normalized),
              preferred_locale = coalesce($4, preferred_locale), notes = CASE WHEN $5::boolean THEN $6 ELSE notes END,
              phone_e164 = CASE WHEN $7::boolean THEN $8 ELSE phone_e164 END, phone_hash = CASE WHEN $7::boolean THEN $9 ELSE phone_hash END,
              phone_last4_hash = CASE WHEN $7::boolean THEN $10 ELSE phone_last4_hash END, version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, input.name?.trim() ?? null, input.name ? normalizeName(input.name) : null, input.preferredLocale ?? null,
        input.notes !== undefined, input.notes ?? null, !!phoneCols, phoneCols?.phone_e164 ?? null, phoneCols?.phone_hash ?? null,
        phoneCols?.phone_last4_hash ?? null]);
    if (input.whatsappOptIn !== undefined) await this.setConsent(db, id, input.whatsappOptIn, false);
    await this.audit.record(db, ctx.tenantId, { action: 'customer.update', targetType: 'customer', targetId: id, details: { changed: Object.keys(input).sort() } });
    return this.get(db, id);
  }

  /** CUS-05: WhatsApp consent with who / when. Messaging refuses to send without it. */
  async setConsent(db: PoolClient, id: string, optIn: boolean, audit = true) {
    const ctx = currentTenant();
    const current = await this.row(db, id, true);
    this.assertActive(current);
    await db.query(
      `UPDATE app.customers SET whatsapp_opt_in = $2, opt_in_at = CASE WHEN $2 THEN now() END, opt_in_by = CASE WHEN $2 THEN $3::uuid END,
              version = version + 1, updated_at = now() WHERE id = $1`, [id, optIn, ctx.userId]);
    if (audit) await this.audit.record(db, ctx.tenantId, { action: optIn ? 'customer.whatsapp_opt_in' : 'customer.whatsapp_opt_out', targetType: 'customer', targetId: id });
    return this.get(db, id);
  }

  /** CUS-04: duplicates -> one customer. Cars and their ownership move; orders keep the original id (history). */
  async merge(db: PoolClient, id: string, intoId: string) {
    const ctx = currentTenant();
    if (id === intoId) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'MERGE_SAME', 'Pick two different customers');
    const [a, b] = id < intoId ? [await this.row(db, id, true), await this.row(db, intoId, true)] : [await this.row(db, intoId, true), await this.row(db, id, true)];
    const source = a.id === id ? a : b;
    const target = a.id === intoId ? a : b;
    this.assertActive(source); this.assertActive(target);
    const moved = await db.query<{ id: string }>(`SELECT id FROM app.vehicles WHERE current_customer_id = $1 FOR UPDATE`, [id]);
    for (const v of moved.rows) await this.moveOwnership(db, ctx.tenantId, v.id, intoId);
    await db.query(`UPDATE app.customers SET merged_into_id = $2, phone_hash = NULL, phone_last4_hash = NULL, version = version + 1, updated_at = now()
                     WHERE id = $1`, [id, intoId]);
    // the target keeps its own phone; if it had none, it takes the merged one (re-encrypted for its own id)
    if (!target.phone_e164 && source.phone_e164) {
      const plain = await this.crypto.decrypt(db, ctx.tenantId, source.phone_e164, PHONE(id));
      const cols = await this.phoneColumns(db, ctx.tenantId, intoId, plain);
      await db.query(`UPDATE app.customers SET phone_e164 = $2, phone_hash = $3, phone_last4_hash = $4, version = version + 1 WHERE id = $1`,
        [intoId, cols.phone_e164, cols.phone_hash, cols.phone_last4_hash]);
    }
    await this.audit.record(db, ctx.tenantId, { action: 'customer.merge', targetType: 'customer', targetId: id, details: { intoId, vehicles: moved.rowCount } });
    return this.get(db, intoId);
  }

  /** CUS-06: right to be forgotten. Personal data removed, totals and car history kept. */
  async anonymize(db: PoolClient, id: string) {
    const ctx = currentTenant();
    const current = await this.row(db, id, true);
    if (current.anonymized_at) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_ANONYMIZED', 'This customer was already anonymised');
    const name = `Former customer #${id.replace(/-/g, '').slice(-6)}`;
    await db.query(
      `UPDATE app.customers SET name = $2, name_normalized = $3, phone_e164 = NULL, phone_hash = NULL, phone_last4_hash = NULL, notes = NULL,
              whatsapp_opt_in = false, opt_in_at = NULL, opt_in_by = NULL, anonymized_at = now(), version = version + 1, updated_at = now()
        WHERE id = $1`, [id, name, normalizeName(name)]);
    await this.audit.record(db, ctx.tenantId, { action: 'customer.anonymize', targetType: 'customer', targetId: id });
    return this.get(db, id);
  }

  /* =================================================================================== vehicles */

  async findByPlate(db: PoolClient, plate: string) {
    const parsed = parsePlate(plate);
    if (!parsed) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLATE_INVALID', 'Not a Kuwaiti plate (code 1-99 and a number up to 5 digits)');
    const key = `${parsed[0]}-${parsed[1]}`;
    const { rows } = await db.query<Vehicle_Row>(`${VEHICLE_SELECT} WHERE v.plate_country = 'KW' AND v.plate_key = $1`, [key]);
    return { key, vehicle: rows[0] ? vehicleDto(rows[0]) : null };
  }

  /** New car (screen 08): with an existing customer or a new one, in ONE transaction. */
  async createVehicle(db: PoolClient, input: Vehicle_Input) {
    const ctx = currentTenant();
    const parsed = parsePlate(input.plate);
    if (!parsed) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLATE_INVALID', 'Not a Kuwaiti plate (code 1-99 and a number up to 5 digits)');
    const key = `${parsed[0]}-${parsed[1]}`;
    const existing = await db.query<{ id: string }>(`SELECT id FROM app.vehicles WHERE plate_country = 'KW' AND plate_key = $1`, [key]);
    if (existing.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'PLATE_EXISTS', 'This plate is already registered', [{ vehicleId: existing.rows[0].id }]);
    let customerId = input.customerId ?? null;
    if (customerId) this.assertActive(await this.row(db, customerId));
    else if (input.newCustomer) customerId = await this.create(db, input.newCustomer);
    const { rows: [v] } = await db.query<{ id: string }>(
      `INSERT INTO app.vehicles (tenant_id, plate_key, plate_type, make, model, year, color, body_type, vin, current_customer_id, last_mileage, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [ctx.tenantId, key, input.plateType ?? 'private', input.make ?? null, input.model ?? null, input.year ?? null, input.color ?? null,
        input.bodyType ?? null, input.vin ?? null, customerId, input.mileage ?? null, input.notes ?? null, ctx.userId])
      .catch((e: { code?: string }) => {
        if (e.code === '23505') throw new Api_Error(HttpStatus.CONFLICT, 'PLATE_EXISTS', 'This plate is already registered');
        throw e;
      });
    if (customerId) await db.query(`INSERT INTO app.vehicle_ownerships (tenant_id, vehicle_id, customer_id) VALUES ($1,$2,$3)`, [ctx.tenantId, v.id, customerId]);
    await this.audit.record(db, ctx.tenantId, { action: 'vehicle.create', targetType: 'vehicle', targetId: v.id, details: { plateKey: key, customerId } });
    return this.vehicle(db, v.id);
  }

  async vehicle(db: PoolClient, id: string) {
    const { rows } = await db.query<Vehicle_Row>(`${VEHICLE_SELECT} WHERE v.id = $1`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Vehicle not found');
    const owners = await db.query<{ customer_id: string; name: string; from_at: Date; to_at: Date | null }>(
      `SELECT o.customer_id, c.name, o.from_at, o.to_at FROM app.vehicle_ownerships o JOIN app.customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
        WHERE o.vehicle_id = $1 ORDER BY o.from_at DESC`, [id]);
    return { ...vehicleDto(rows[0]), owners: owners.rows.map((o) => ({ customerId: o.customer_id, name: o.name, from: o.from_at, to: o.to_at })) };
  }

  async updateVehicle(db: PoolClient, id: string, input: Partial<Omit<Vehicle_Input, 'plate' | 'customerId' | 'newCustomer'>>, ifMatch?: string) {
    const ctx = currentTenant();
    const { rows: [cur] } = await db.query<{ version: number; last_mileage: number | null }>(`SELECT version, last_mileage FROM app.vehicles WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Vehicle not found');
    expectedVersion(ifMatch, cur.version);
    if (input.mileage !== undefined && cur.last_mileage !== null && input.mileage < cur.last_mileage) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'MILEAGE_DECREASED', 'Mileage cannot go down', [{ lastMileage: cur.last_mileage }]);
    }
    await db.query(
      `UPDATE app.vehicles SET plate_type = coalesce($2, plate_type), make = coalesce($3, make), model = coalesce($4, model), year = coalesce($5, year),
              color = coalesce($6, color), body_type = coalesce($7, body_type), vin = coalesce($8, vin), last_mileage = coalesce($9, last_mileage),
              notes = coalesce($10, notes), version = version + 1, updated_at = now() WHERE id = $1`,
      [id, input.plateType ?? null, input.make ?? null, input.model ?? null, input.year ?? null, input.color ?? null, input.bodyType ?? null,
        input.vin ?? null, input.mileage ?? null, input.notes ?? null]);
    await this.audit.record(db, ctx.tenantId, { action: 'vehicle.update', targetType: 'vehicle', targetId: id, details: { changed: Object.keys(input).sort() } });
    return this.vehicle(db, id);
  }

  /** VEH-09: the car changes owner; its history stays with the car. */
  async transfer(db: PoolClient, id: string, toCustomerId: string) {
    const ctx = currentTenant();
    const { rows: [v] } = await db.query<{ current_customer_id: string | null }>(`SELECT current_customer_id FROM app.vehicles WHERE id = $1 FOR UPDATE`, [id]);
    if (!v) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Vehicle not found');
    if (v.current_customer_id === toCustomerId) throw new Api_Error(HttpStatus.CONFLICT, 'SAME_OWNER', 'This customer already owns the car');
    this.assertActive(await this.row(db, toCustomerId));
    await this.moveOwnership(db, ctx.tenantId, id, toCustomerId);
    await this.audit.record(db, ctx.tenantId, { action: 'vehicle.transfer', targetType: 'vehicle', targetId: id, details: { from: v.current_customer_id, to: toCustomerId } });
    return this.vehicle(db, id);
  }

  /** Visits = orders not cancelled; spend = receipts minus refunds; favourite = most frequent service. */
  private async stats(db: PoolClient, customerId: string) {
    const { rows: [r] } = await db.query<{ visits: number; spend: string; last_at: Date | null; favourite: string | null }>(
      `SELECT count(*) FILTER (WHERE o.status <> 'cancelled')::int AS visits,
              (SELECT coalesce(sum(r.total_fils), 0) - coalesce((SELECT sum(f.amount_fils) FROM app.refunds f JOIN app.receipts r2 ON r2.tenant_id = f.tenant_id
                         AND r2.id = f.receipt_id WHERE r2.customer_id = $1), 0) FROM app.receipts r WHERE r.customer_id = $1)::bigint AS spend,
              max(o.opened_at) FILTER (WHERE o.status <> 'cancelled') AS last_at,
              (SELECT i.name_en FROM app.order_items i JOIN app.orders o2 ON o2.tenant_id = i.tenant_id AND o2.id = i.order_id
                WHERE o2.customer_id = $1 AND o2.status <> 'cancelled' AND i.status = 'done'
                GROUP BY i.name_en ORDER BY count(*) DESC, i.name_en LIMIT 1) AS favourite
         FROM app.orders o WHERE o.customer_id = $1`, [customerId]);
    return { visits: r.visits, totalSpendFils: Number(r.spend), lastVisitAt: r.last_at, favouriteService: r.favourite };
  }

  /* ================================================================================== internals */

  private async moveOwnership(db: PoolClient, tenantId: string, vehicleId: string, toCustomerId: string) {
    await db.query(`UPDATE app.vehicle_ownerships SET to_at = now() WHERE vehicle_id = $1 AND to_at IS NULL`, [vehicleId]);
    await db.query(`INSERT INTO app.vehicle_ownerships (tenant_id, vehicle_id, customer_id) VALUES ($1,$2,$3)`, [tenantId, vehicleId, toCustomerId]);
    await db.query(`UPDATE app.vehicles SET current_customer_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [vehicleId, toCustomerId]);
  }

  private async phoneColumns(db: PoolClient, tenantId: string, customerId: string, phone: string | null) {
    if (!phone) return { phone_e164: null, phone_hash: null, phone_last4_hash: null };
    const normal = normalizePhone(phone);
    if (!normal) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PHONE_INVALID', 'Phone number is not valid (Kuwait: 8 digits starting 4, 5, 6 or 9)');
    return {
      phone_e164: await this.crypto.encrypt(db, tenantId, normal, PHONE(customerId)),
      phone_hash: await this.crypto.blindIndex(db, tenantId, 'customer.phone', normal),
      phone_last4_hash: await this.crypto.blindIndex(db, tenantId, 'customer.phone4', normal.slice(-4)),
    };
  }

  private async assertPhoneFree(db: PoolClient, hash: string, exceptId?: string) {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM app.customers WHERE phone_hash = $1 AND merged_into_id IS NULL AND anonymized_at IS NULL AND ($2::uuid IS NULL OR id <> $2)`,
      [hash, exceptId ?? null]);
    if (rows[0]) throw new Api_Error(HttpStatus.CONFLICT, 'CUSTOMER_EXISTS', 'A customer with this phone already exists', [{ customerId: rows[0].id }]);
  }

  private assertActive(c: Customer_Row) {
    if (c.merged_into_id) throw new Api_Error(HttpStatus.CONFLICT, 'CUSTOMER_MERGED', 'This customer was merged', [{ intoId: c.merged_into_id }]);
    if (c.anonymized_at) throw new Api_Error(HttpStatus.CONFLICT, 'CUSTOMER_ANONYMIZED', 'This customer was anonymised');
  }

  private async row(db: PoolClient, id: string, lock = false): Promise<Customer_Row> {
    const { rows } = await db.query<Customer_Row>(
      `SELECT c.*, (SELECT count(*)::int FROM app.vehicles v WHERE v.tenant_id = c.tenant_id AND v.current_customer_id = c.id) AS vehicles
         FROM app.customers c WHERE c.id = $1${lock ? ' FOR UPDATE OF c' : ''}`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Customer not found');   // other stations: invisible
    return rows[0];
  }

  /** One after the other: decrypting may read the station key, and one client runs one query at a time. */
  private async dtos(db: PoolClient, tenantId: string, rows: Array<Customer_Row & { plates: string[] }>) {
    const out = [];
    for (const r of rows) out.push({ ...(await this.dto(db, tenantId, r)), plates: r.plates });
    return out;
  }

  private async dto(db: PoolClient, tenantId: string, c: Customer_Row) {
    return {
      id: c.id, name: c.name, phone: c.phone_e164 ? await this.crypto.decrypt(db, tenantId, c.phone_e164, PHONE(c.id)) : null,
      preferredLocale: c.preferred_locale, whatsappOptIn: c.whatsapp_opt_in, optInAt: c.opt_in_at, notes: c.notes,
      mergedIntoId: c.merged_into_id, anonymized: !!c.anonymized_at, vehicles: c.vehicles, version: c.version, createdAt: c.created_at,
    };
  }
}

const VEHICLE_SELECT = `
  SELECT v.*, c.name AS customer_name FROM app.vehicles v
    LEFT JOIN app.customers c ON c.tenant_id = v.tenant_id AND c.id = v.current_customer_id`;

export function vehicleDto(v: Vehicle_Row) {
  const [code, number] = v.plate_key.split('-');
  return {
    id: v.id, plateKey: v.plate_key, plateCode: code, plateNumber: number, plateType: v.plate_type, make: v.make, model: v.model, year: v.year,
    color: v.color, bodyType: v.body_type, vin: v.vin, mileage: v.last_mileage, notes: v.notes, version: v.version, createdAt: v.created_at,
    customer: v.current_customer_id ? { id: v.current_customer_id, name: v.customer_name } : null,
  };
}
