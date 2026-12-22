import { PoolClient } from 'pg';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { Catalog_Service, splitTax } from '../Catalog/Catalog_Service';

/**
 * "Time at the station": the owner can charge per hour for the time the car stays at the station while it is fixed
 * (car in = the scan that opened the order, car out = the second scan, or the moment the order is marked ready when
 * nobody scans it again). Settings live in station_settings.preferences.stayPricing.
 *
 *   billed hours = ceil(max(0, minutes at the station - free minutes) / 60), at most 99 (the order line quantity limit)
 *   amount       = billed hours x hourly price, taxed like any service (tax code "standard")
 */
export interface Stay_Pricing { enabled: boolean; hourlyFils: number; freeMinutes: number }
export const DEFAULT_STAY: Stay_Pricing = { enabled: false, hourlyFils: 0, freeMinutes: 60 };

export function billedHours(minutes: number, freeMinutes: number): number {
  const billable = Math.max(0, minutes - Math.max(0, freeMinutes));
  return Math.min(99, Math.ceil(billable / 60));
}

export async function stayPricing(db: PoolClient): Promise<Stay_Pricing> {
  const ctx = currentTenant();
  const { rows: [s] } = await db.query<{ p: Partial<Stay_Pricing> | null }>(
    `SELECT preferences->'stayPricing' AS p FROM app.station_settings WHERE tenant_id = $1`, [ctx.tenantId]);
  return { ...DEFAULT_STAY, ...(s?.p ?? {}) };
}

/** The hidden system service the time line points to (created once per station, always retired = never in the picker). */
async function stayServiceId(db: PoolClient): Promise<string> {
  const ctx = currentTenant();
  const found = await db.query<{ id: string }>(`SELECT id FROM app.services WHERE system_kind = 'stay_time'`);
  if (found.rows[0]) return found.rows[0].id;
  const { rows: [s] } = await db.query<{ id: string }>(
    `INSERT INTO app.services (tenant_id, code, name_en, name_ar, duration_min, tax_code, retired_at, system_kind)
     VALUES ($1, 'STAY-TIME', 'Time at the station', 'مدة بقاء السيارة في المحطة', 60, 'standard', now(), 'stay_time')
     ON CONFLICT (tenant_id, system_kind) WHERE system_kind IS NOT NULL DO UPDATE SET updated_at = now() RETURNING id`, [ctx.tenantId]);
  return s.id;
}

/**
 * Replaces the order's time line with a fresh one (the old one stays in the history as "removed"). Call it with the
 * order row locked. Returns the minutes at the station and the billed hours (0 = no line).
 */
export async function refreshStayLine(db: PoolClient, catalog: Catalog_Service, orderId: string): Promise<{ minutes: number; hours: number; amountFils: number }> {
  const ctx = currentTenant();
  await db.query(`UPDATE app.order_items SET status = 'removed', version = version + 1 WHERE order_id = $1 AND kind = 'stay_time' AND status <> 'removed'`, [orderId]);
  const { rows: [o] } = await db.query<{ minutes: number; status: string }>(
    `SELECT status, floor(extract(epoch FROM coalesce(car_out_at, ready_at, now()) - car_in_at) / 60)::int AS minutes FROM app.orders WHERE id = $1`, [orderId]);
  const minutes = Math.max(0, o.minutes);
  if (o.status !== 'ready') return { minutes, hours: 0, amountFils: 0 };
  const cfg = await stayPricing(db);
  const hours = cfg.enabled && cfg.hourlyFils > 0 ? billedHours(minutes, cfg.freeMinutes) : 0;
  if (!hours) return { minutes, hours: 0, amountFils: 0 };
  const serviceId = await stayServiceId(db);
  const tax = await catalog.taxRateAt(db, 'standard');
  const line = splitTax(cfg.hourlyFils * hours, tax);
  await db.query(
    `INSERT INTO app.order_items (tenant_id, order_id, service_id, name_en, name_ar, qty, unit_price_fils, price_source, tax_code, tax_rate_pct,
                                  tax_fils, line_total_fils, tax_included, part_ids, status, done_at, kind, stay_minutes, note, added_by)
     VALUES ($1,$2,$3,'Time at the station','مدة بقاء السيارة في المحطة',$4,$5,'general','standard',$6,$7,$8,$9,'{}','done',now(),'stay_time',$10,$11,$12)`,
    [ctx.tenantId, orderId, serviceId, hours, cfg.hourlyFils, tax.ratePct, line.taxFils, line.netFils, tax.included && tax.ratePct > 0,
      minutes, `${Math.floor(minutes / 60)} h ${minutes % 60} min at the station`, ctx.userId]);
  return { minutes, hours, amountFils: line.netFils + line.taxFils };
}
