import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Notifier } from '../../Common/Notify/Notifier';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { assertMonthlyLimit } from '../../Common/Plans/Plan_Limits';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { CAR_PARTS, Catalog_Service, splitTax } from '../Catalog/Catalog_Service';
import { Customers_Service } from '../Customers/Customers_Service';
import { expectedVersion } from '../Workers/Versioning';
import { refreshStayLine } from './Stay_Time';

export const ACTIVE = ['open', 'in_progress', 'ready'] as const;
export const OUTCOMES = ['checked', 'repaired', 'replaced', 'attention'] as const;

export interface Item_Input { serviceId: string; qty?: number; assigneeId?: string | null }
export interface Order_Input {
  vehicleId: string; branchId?: string; problem?: string; mileage?: number; assigneeId?: string; plateScanId?: string; items: Item_Input[];
}
export interface Outcome_Input { part: string; outcome: string; note?: string }
export interface List_Input { scope: 'active' | 'today' | 'all'; status?: string[]; branchId?: string; vehicleId?: string; mine?: boolean; cursor?: string; limit: number }

interface Order_Row {
  id: string; tenant_id: string; branch_id: string; number: string; vehicle_id: string; customer_id: string | null; status: string;
  problem: string | null; mileage: number | null; lead_user_id: string | null; plate_scan_id: string | null;
  subtotal_fils: string; tax_fils: string; total_fils: string; opened_at: Date; started_at: Date | null; ready_at: Date | null;
  closed_at: Date | null; cancelled_at: Date | null; cancel_reason: string | null; created_by: string; version: number;
  car_in_at: Date; car_out_at: Date | null; exit_scan_id: string | null;
}
interface Item_Row {
  id: string; order_id: string; service_id: string; name_en: string; name_ar: string | null; qty: number; unit_price_fils: string;
  price_source: string; tax_code: string; tax_rate_pct: string; tax_fils: string; line_total_fils: string; tax_included: boolean; part_ids: string[];
  status: string; assignee_user_id: string | null; assignee_name: string | null; running_since: Date | null; worked_seconds: number;
  started_at: Date | null; done_at: Date | null; note: string | null; version: number; kind: 'service' | 'stay_time'; stay_minutes: number | null;
}

const secondsBetween = (a: Date, b: Date) => Math.max(0, Math.floor((b.getTime() - a.getTime()) / 1000));

/**
 * Orders (ORD-01..08): open from a scanned / typed car, add services (price + tax SNAPSHOT from the catalog at that
 * moment), assign workers, run per-job timers, record what was done to each part of the car, then mark the order
 * ready for checkout (phase 5 closes it). Every change locks the order row first, so two phones acting on the same
 * order are applied one after the other; the database allows one active order per car.
 */
@Injectable()
export class Orders_Service {
  constructor(private readonly catalog: Catalog_Service, private readonly customers: Customers_Service, private readonly audit: Station_Audit,
              private readonly notifier: Notifier) {}

  /* ===================================================================================== create */

  async create(db: PoolClient, input: Order_Input) {
    const ctx = currentTenant();
    const vehicle = await this.customers.vehicle(db, input.vehicleId);
    const branch = await this.resolveBranch(db, ctx.userId, input.branchId);
    if (input.assigneeId) await this.assertAssignee(db, input.assigneeId);
    let plateScanId: string | null = null;
    let carInAt: Date | null = null;
    if (input.plateScanId) {
      // linked only when the scan really is this car (the plate may have been corrected on the new-car screen)
      const scan = await db.query<{ final_key: string; created_at: Date }>(`SELECT final_key, created_at FROM app.plate_scans WHERE id = $1`, [input.plateScanId]);
      if (scan.rows[0]?.final_key === vehicle.plateKey) { plateScanId = input.plateScanId; carInAt = scan.rows[0].created_at; }
    }
    await this.assertNoActive(db, input.vehicleId);
    await assertMonthlyLimit(db, ctx.tenantId, 'orders_month');
    const { rows: [n] } = await db.query<{ last_no: number }>(
      `INSERT INTO app.order_counters (tenant_id, last_no) VALUES ($1, 1001)
       ON CONFLICT (tenant_id) DO UPDATE SET last_no = app.order_counters.last_no + 1 RETURNING last_no`, [ctx.tenantId]);
    const number = `${branch.receipt_prefix ?? 'A'}-${n.last_no}`;
    const { rows: [o] } = await db.query<{ id: string }>(
      `INSERT INTO app.orders (tenant_id, branch_id, number, vehicle_id, customer_id, problem, mileage, lead_user_id, plate_scan_id, created_by, car_in_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, coalesce($11::timestamptz, now())) RETURNING id`,
      [ctx.tenantId, branch.id, number, vehicle.id, vehicle.customer?.id ?? null, input.problem ?? null, input.mileage ?? null,
        input.assigneeId ?? null, plateScanId, ctx.userId, carInAt])
      .catch((e: { code?: string; constraint?: string }) => {
        if (e.code === '23505' && e.constraint === 'orders_one_active_per_vehicle') throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_ALREADY_OPEN', 'This car already has an open order');
        throw e;
      });
    const order = await this.lock(db, o.id);
    const seen = new Set<string>();
    for (const item of input.items) {
      if (seen.has(item.serviceId)) throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_EXISTS', 'This service is already on the order (change the quantity instead)');
      seen.add(item.serviceId);
      await this.insertItem(db, order, item, input.assigneeId ?? null);
    }
    if (input.mileage !== undefined) {
      await db.query(`UPDATE app.vehicles SET last_mileage = greatest(coalesce(last_mileage, 0), $2), updated_at = now() WHERE id = $1`, [vehicle.id, input.mileage]);
    }
    await this.recalc(db, o.id);
    await this.event(db, o.id, null, 'opened', { number, items: input.items.length, fromScan: !!plateScanId });
    await this.audit.record(db, ctx.tenantId, { action: 'order.create', targetType: 'order', targetId: o.id, details: { number, vehicleId: vehicle.id, items: input.items.length } });
    return this.get(db, o.id);
  }

  /* ======================================================================================= read */

  async get(db: PoolClient, id: string) {
    const ctx = currentTenant();
    const order = await this.row(db, id);
    const now = new Date();
    // one client = one query at a time (no Promise.all on the same connection)
    const items = await this.items(db, id);
    const outcomes = await db.query<{ order_item_id: string; part: string; outcome: string; note: string | null; created_at: Date }>(
      `SELECT order_item_id, part, outcome, note, created_at FROM app.order_part_outcomes WHERE order_id = $1 ORDER BY created_at`, [id]);
    const events = await db.query<{ kind: string; item_id: string | null; details: unknown; at: Date; user_name: string | null }>(
      `SELECT e.kind, e.item_id, e.details, e.at, u.display_name AS user_name FROM app.order_events e
         LEFT JOIN app.users u ON u.tenant_id = e.tenant_id AND u.id = e.user_id WHERE e.order_id = $1 ORDER BY e.at DESC, e.id DESC LIMIT 50`, [id]);
    const vehicle = await this.customers.vehicle(db, order.vehicle_id);
    const byItem = new Map<string, unknown[]>();
    for (const o of outcomes.rows) {
      const list = byItem.get(o.order_item_id) ?? [];
      list.push({ part: o.part, outcome: o.outcome, note: o.note, at: o.created_at });
      byItem.set(o.order_item_id, list);
    }
    const live = items.filter((i) => i.status !== 'removed' && i.kind !== 'stay_time');
    const stay = items.find((i) => i.kind === 'stay_time' && i.status !== 'removed');
    return {
      ...this.head(order, now),
      stay: stay ? { minutes: stay.stay_minutes ?? 0, hours: stay.qty, hourlyFils: Number(stay.unit_price_fils), amountFils: Number(stay.line_total_fils) + Number(stay.tax_fils) } : null,
      branch: { id: order.branch_id, name: order.branch_name },
      lead: order.lead_user_id ? { id: order.lead_user_id, name: order.lead_name } : null,
      vehicle: { id: vehicle.id, plateKey: vehicle.plateKey, plateCode: vehicle.plateCode, plateNumber: vehicle.plateNumber, make: vehicle.make, model: vehicle.model, year: vehicle.year, color: vehicle.color },
      customer: vehicle.customer,
      items: items.map((i) => ({ ...this.itemDto(i, now), outcomes: byItem.get(i.id) ?? [] })),
      progress: { done: live.filter((i) => i.status === 'done' || i.status === 'skipped').length, total: live.length },
      canMarkReady: order.status === 'in_progress' && live.length > 0 && live.every((i) => i.status === 'done' || i.status === 'skipped') && live.some((i) => i.status === 'done'),
      events: events.rows.map((e) => ({ kind: e.kind, itemId: e.item_id, details: e.details, at: e.at, by: e.user_name })),
      serverTime: now,
      permissions: { cancel: ctx.permissions.includes('orders.cancel') },
    };
  }

  /** Orders tab / home: active orders (any day) or today's or all; newest first, cursor paging, counts per status. */
  async list(db: PoolClient, q: List_Input) {
    const ctx = currentTenant();
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (q.scope === 'active') where.push(`o.status IN ('open','in_progress','ready')`);
    if (q.scope === 'today') where.push(`o.opened_at >= (date_trunc('day', now() AT TIME ZONE t.time_zone) AT TIME ZONE t.time_zone)`);
    if (q.branchId) add('o.branch_id = ?', q.branchId);
    if (q.vehicleId) add('o.vehicle_id = ?', q.vehicleId);
    if (q.mine) add(`(o.lead_user_id = ? OR EXISTS (SELECT 1 FROM app.order_items i WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.assignee_user_id = $${params.length + 1} AND i.status <> 'removed'))`, ctx.userId);
    const countWhere = [...where];
    const countParams = [...params];
    if (q.status?.length) add('o.status = ANY(?)', q.status);
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!at || !id || Number.isNaN(Date.parse(at))) throw new Api_Error(HttpStatus.BAD_REQUEST, 'CURSOR_INVALID', 'Bad cursor');
      params.push(at, id);
      where.push(`(o.opened_at, o.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(q.limit + 1);
    const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const { rows } = await db.query<Order_Row & {
      plate_key: string; make: string | null; model: string | null; year: number | null; customer_name: string | null; branch_name: string;
      lead_name: string | null; services: string[]; assignees: string[]; items_done: number; items_total: number;
    }>(
      `SELECT o.*, v.plate_key, v.make, v.model, v.year, c.name AS customer_name, b.name AS branch_name, lu.display_name AS lead_name,
              coalesce(it.services, '{}') AS services, coalesce(it.assignees, '{}') AS assignees,
              coalesce(it.done, 0) AS items_done, coalesce(it.total, 0) AS items_total
         FROM app.orders o
         JOIN app.tenants t ON t.id = o.tenant_id
         JOIN app.vehicles v ON v.tenant_id = o.tenant_id AND v.id = o.vehicle_id
         JOIN app.branches b ON b.tenant_id = o.tenant_id AND b.id = o.branch_id
         LEFT JOIN app.customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
         LEFT JOIN app.users lu ON lu.tenant_id = o.tenant_id AND lu.id = o.lead_user_id
         LEFT JOIN LATERAL (
           SELECT array_agg(i.name_en ORDER BY i.created_at, i.id) AS services,
                  array_agg(DISTINCT u.display_name) FILTER (WHERE u.display_name IS NOT NULL) AS assignees,
                  count(*) FILTER (WHERE i.status IN ('done','skipped'))::int AS done, count(*)::int AS total
             FROM app.order_items i LEFT JOIN app.users u ON u.tenant_id = i.tenant_id AND u.id = i.assignee_user_id
            WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.status <> 'removed') it ON true
         ${W}
        ORDER BY o.opened_at DESC, o.id DESC LIMIT $${params.length}`, params);
    const counts = await db.query<{ status: string; n: number }>(
      `SELECT o.status, count(*)::int AS n FROM app.orders o JOIN app.tenants t ON t.id = o.tenant_id
         ${countWhere.length ? `WHERE ${countWhere.join(' AND ')}` : ''} GROUP BY o.status`, countParams);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    const now = new Date();
    return {
      items: page.map((r) => {
        const [code, num] = r.plate_key.split('-');
        return {
          ...this.head(r, now),
          branch: { id: r.branch_id, name: r.branch_name },
          vehicle: { id: r.vehicle_id, plateKey: r.plate_key, plateCode: code, plateNumber: num, make: r.make, model: r.model, year: r.year },
          customer: r.customer_id ? { id: r.customer_id, name: r.customer_name } : null,
          lead: r.lead_user_id ? { id: r.lead_user_id, name: r.lead_name } : null,
          services: r.services, assignees: r.assignees, progress: { done: r.items_done, total: r.items_total },
        };
      }),
      counts: Object.fromEntries(counts.rows.map((c) => [c.status, c.n])),
      nextCursor: rows.length > q.limit && last ? Buffer.from(`${last.opened_at.toISOString()}|${last.id}`).toString('base64url') : null,
      serverTime: now,
    };
  }

  /** People who can take a job in this branch, with how many open jobs they have now. */
  async assignees(db: PoolClient, branchId?: string) {
    const ctx = currentTenant();
    const branch = branchId ?? (await this.resolveBranch(db, ctx.userId, undefined, false))?.id ?? null;
    const { rows } = await db.query<{ id: string; display_name: string; job_title: string | null; roles: string[]; open_jobs: number }>(
      `SELECT u.id, u.display_name, wp.job_title,
              ARRAY(SELECT r.name FROM app.user_roles ur JOIN app.roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
                     WHERE ur.tenant_id = u.tenant_id AND ur.user_id = u.id ORDER BY r.name) AS roles,
              (SELECT count(*)::int FROM app.order_items i JOIN app.orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
                WHERE i.tenant_id = u.tenant_id AND i.assignee_user_id = u.id AND i.status IN ('pending','working')
                  AND o.status IN ('open','in_progress')) AS open_jobs
         FROM app.users u
         LEFT JOIN app.worker_profiles wp ON wp.tenant_id = u.tenant_id AND wp.user_id = u.id
        WHERE u.status = 'active'
          AND ($1::uuid IS NULL OR NOT EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.tenant_id = u.tenant_id AND wb.user_id = u.id)
               OR EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.tenant_id = u.tenant_id AND wb.user_id = u.id AND wb.branch_id = $1))
        ORDER BY open_jobs, u.display_name LIMIT 200`, [branch]);
    return rows.map((r) => ({ id: r.id, name: r.display_name, jobTitle: r.job_title, roles: r.roles, openJobs: r.open_jobs, isMe: r.id === ctx.userId }));
  }

  /* ================================================================================ order state */

  async update(db: PoolClient, id: string, input: { problem?: string | null; mileage?: number; assigneeId?: string | null }, ifMatch?: string) {
    const order = await this.lock(db, id);
    expectedVersion(ifMatch, order.version);
    this.assertEditable(order);
    if (input.assigneeId) await this.assertAssignee(db, input.assigneeId);
    await db.query(
      `UPDATE app.orders SET problem = CASE WHEN $2::boolean THEN $3 ELSE problem END, mileage = coalesce($4, mileage),
              lead_user_id = CASE WHEN $5::boolean THEN $6::uuid ELSE lead_user_id END, version = version + 1, updated_at = now() WHERE id = $1`,
      [id, input.problem !== undefined, input.problem ?? null, input.mileage ?? null, input.assigneeId !== undefined, input.assigneeId ?? null]);
    if (input.mileage !== undefined) {
      await db.query(`UPDATE app.vehicles SET last_mileage = greatest(coalesce(last_mileage, 0), $2), updated_at = now() WHERE id = $1`, [order.vehicle_id, input.mileage]);
    }
    await this.event(db, id, null, 'updated', { changed: Object.keys(input).sort() });
    return this.get(db, id);
  }

  async start(db: PoolClient, id: string) {
    const order = await this.lock(db, id);
    if (order.status === 'in_progress') return this.get(db, id);
    this.assertStatus(order, ['open']);
    const live = (await this.items(db, id)).filter((i) => i.status !== 'removed');
    if (!live.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'ORDER_EMPTY', 'Add at least one service first');
    await this.setStatus(db, order, 'in_progress', `started_at = coalesce(started_at, now())`);
    await this.event(db, id, null, 'started', {});
    return this.get(db, id);
  }

  async ready(db: PoolClient, id: string) {
    const ctx = currentTenant();
    const order = await this.lock(db, id);
    if (order.status === 'ready') return this.get(db, id);
    this.assertStatus(order, ['in_progress']);
    const live = (await this.items(db, id)).filter((i) => i.status !== 'removed');
    const open = live.filter((i) => i.status === 'pending' || i.status === 'working');
    if (!live.some((i) => i.status === 'done') || open.length) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'JOBS_NOT_DONE', 'Finish or skip every job first', open.map((i) => ({ itemId: i.id, name: i.name_en })));
    }
    await this.setStatus(db, order, 'ready', `ready_at = now()`);
    await this.applyStay(db, id);
    await this.event(db, id, null, 'ready', {});
    await this.audit.record(db, ctx.tenantId, { action: 'order.ready', targetType: 'order', targetId: id, details: { number: order.number } });
    await this.notifier.notify(db, ctx.tenantId, { kind: 'order.ready', permission: 'payments.record', branchId: order.branch_id,
      titleEn: `Order ${order.number} is ready to pay`, titleAr: `الطلب ${order.number} جاهز للدفع`, data: { orderId: id },
      dedupe: `ready:${id}:${Date.now()}`, exceptUserId: ctx.userId });
    return this.get(db, id);
  }

  /**
   * Car out: the second plate scan of the car (or a tap on "Car leaving"). The order must be ready - or every job is
   * done, then it is marked ready first. Records the time once; the time-at-station line is billed up to this moment.
   */
  async carOut(db: PoolClient, id: string, scanId?: string) {
    const ctx = currentTenant();
    let order = await this.lock(db, id);
    if (order.car_out_at) return this.get(db, id);
    if (order.status === 'in_progress') {
      await this.ready(db, id);
      order = await this.lock(db, id);
    }
    if (order.status !== 'ready') {
      throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_NOT_FINISHED', 'Finish the work before the car leaves', [{ status: order.status }]);
    }
    let exitScan: string | null = null;
    if (scanId) {
      const scan = await db.query<{ final_key: string }>(
        `SELECT s.final_key FROM app.plate_scans s JOIN app.vehicles v ON v.id = $2 WHERE s.id = $1 AND s.final_key = v.plate_key`, [scanId, order.vehicle_id]);
      if (!scan.rowCount) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SCAN_OTHER_CAR', 'This scan is not this car');
      exitScan = scanId;
    }
    await db.query(`UPDATE app.orders SET car_out_at = greatest(now(), car_in_at), exit_scan_id = $2, version = version + 1, updated_at = now() WHERE id = $1`,
      [id, exitScan]);
    const stay = await this.applyStay(db, id);
    await this.event(db, id, null, 'car_out', { fromScan: !!exitScan, minutes: stay.minutes, billedHours: stay.hours });
    await this.audit.record(db, ctx.tenantId, { action: 'order.car_out', targetType: 'order', targetId: id,
      details: { number: order.number, minutes: stay.minutes, billedHours: stay.hours, stayFils: stay.amountFils } });
    return this.get(db, id);
  }

  async reopen(db: PoolClient, id: string) {
    const order = await this.lock(db, id);
    this.assertStatus(order, ['ready']);
    await this.setStatus(db, order, 'in_progress', `ready_at = NULL, car_out_at = NULL, exit_scan_id = NULL`);
    await this.applyStay(db, id);                                     // drops the time line (added again at ready)
    await this.event(db, id, null, 'reopened', {});
    return this.get(db, id);
  }

  async cancel(db: PoolClient, id: string, reason: string) {
    const ctx = currentTenant();
    const order = await this.lock(db, id);
    this.assertStatus(order, [...ACTIVE]);
    await this.stopTimers(db, id);
    await this.setStatus(db, order, 'cancelled', `cancelled_at = now(), cancel_reason = $3`, [reason]);
    await this.event(db, id, null, 'cancelled', { reason });
    await this.audit.record(db, ctx.tenantId, { action: 'order.cancel', targetType: 'order', targetId: id, details: { number: order.number, reason, totalFils: Number(order.total_fils) } });
    return this.get(db, id);
  }

  /* ====================================================================================== items */

  async addItem(db: PoolClient, id: string, input: Item_Input) {
    const order = await this.lock(db, id);
    this.assertEditable(order, ['open', 'in_progress']);
    if (input.assigneeId) await this.assertAssignee(db, input.assigneeId);
    const dup = await db.query(`SELECT 1 FROM app.order_items WHERE order_id = $1 AND service_id = $2 AND status <> 'removed'`, [id, input.serviceId]);
    if (dup.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_EXISTS', 'This service is already on the order (change the quantity instead)');
    const itemId = await this.insertItem(db, order, input, order.lead_user_id);
    await this.recalc(db, id);
    await this.event(db, id, itemId, 'item_added', { serviceId: input.serviceId, qty: input.qty ?? 1 });
    return this.get(db, id);
  }

  async updateItem(db: PoolClient, id: string, itemId: string, input: { qty?: number; assigneeId?: string | null; note?: string | null }) {
    const order = await this.lock(db, id);
    this.assertEditable(order, ['open', 'in_progress']);
    const item = await this.item(db, id, itemId);
    if (['done', 'skipped', 'removed'].includes(item.status) && input.qty !== undefined) {
      throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_CLOSED', 'This job is finished; its quantity cannot change');
    }
    if (input.assigneeId) await this.assertAssignee(db, input.assigneeId);
    await db.query(
      `UPDATE app.order_items SET qty = coalesce($2, qty),
              -- net line + tax, the same split as splitTax() (line totals are always before tax)
              line_total_fils = unit_price_fils * coalesce($2, qty) - CASE WHEN tax_included
                THEN round(unit_price_fils * coalesce($2, qty) * tax_rate_pct / (100 + tax_rate_pct))::bigint ELSE 0 END,
              tax_fils = CASE WHEN tax_included
                THEN round(unit_price_fils * coalesce($2, qty) * tax_rate_pct / (100 + tax_rate_pct))::bigint
                ELSE round(unit_price_fils * coalesce($2, qty) * tax_rate_pct / 100)::bigint END,
              assignee_user_id = CASE WHEN $3::boolean THEN $4::uuid ELSE assignee_user_id END,
              note = CASE WHEN $5::boolean THEN $6 ELSE note END, version = version + 1
        WHERE id = $1`,
      [itemId, input.qty ?? null, input.assigneeId !== undefined, input.assigneeId ?? null, input.note !== undefined, input.note ?? null]);
    await this.recalc(db, id);
    await this.event(db, id, itemId, input.assigneeId !== undefined ? 'item_assigned' : 'item_updated', { ...input });
    return this.get(db, id);
  }

  /** Only a job nobody started can be removed (it stays in the history as "removed"). */
  async removeItem(db: PoolClient, id: string, itemId: string) {
    const order = await this.lock(db, id);
    this.assertEditable(order, ['open', 'in_progress']);
    const item = await this.item(db, id, itemId);
    if (item.status !== 'pending' || item.worked_seconds > 0) throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_STARTED', 'Work on this job has started; skip it instead');
    await db.query(`UPDATE app.order_items SET status = 'removed', version = version + 1 WHERE id = $1`, [itemId]);
    await this.recalc(db, id);
    await this.event(db, id, itemId, 'item_removed', {});
    return this.get(db, id);
  }

  /** Start (or resume) a job's timer. Starting the first job also starts the order. */
  async startItem(db: PoolClient, id: string, itemId: string) {
    const ctx = currentTenant();
    const order = await this.lock(db, id);
    this.assertStatus(order, ['open', 'in_progress']);
    const item = await this.item(db, id, itemId);
    if (item.status === 'working') return this.get(db, id);
    if (item.status !== 'pending') throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_CLOSED', 'This job is already finished');
    if (order.status === 'open') {
      await this.setStatus(db, order, 'in_progress', `started_at = coalesce(started_at, now())`);
      await this.event(db, id, null, 'started', { by: 'first_job' });
    }
    await db.query(
      `UPDATE app.order_items SET status = 'working', running_since = now(), started_at = coalesce(started_at, now()),
              assignee_user_id = coalesce(assignee_user_id, $2), version = version + 1 WHERE id = $1`, [itemId, ctx.userId]);
    await this.event(db, id, itemId, item.worked_seconds > 0 ? 'item_resumed' : 'item_started', {});
    return this.get(db, id);
  }

  async pauseItem(db: PoolClient, id: string, itemId: string) {
    const order = await this.lock(db, id);
    this.assertStatus(order, ['in_progress']);
    const item = await this.item(db, id, itemId);
    if (item.status !== 'working') return this.get(db, id);
    await db.query(
      `UPDATE app.order_items SET status = 'pending', worked_seconds = worked_seconds + greatest(0, extract(epoch FROM now() - running_since))::int,
              running_since = NULL, version = version + 1 WHERE id = $1`, [itemId]);
    await this.event(db, id, itemId, 'item_paused', {});
    return this.get(db, id);
  }

  /** Done: stops the timer and records what happened to each part (2D map + follow-ups next visit). */
  async doneItem(db: PoolClient, id: string, itemId: string, input: { outcomes: Outcome_Input[]; note?: string }) {
    const ctx = currentTenant();
    const order = await this.lock(db, id);
    this.assertStatus(order, ['open', 'in_progress']);
    const item = await this.item(db, id, itemId);
    if (item.status === 'done') return this.get(db, id);
    if (item.status !== 'pending' && item.status !== 'working') throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_CLOSED', 'This job is already closed');
    const bad = input.outcomes.filter((o) => !(CAR_PARTS as readonly string[]).includes(o.part) || !(OUTCOMES as readonly string[]).includes(o.outcome));
    if (bad.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PART_UNKNOWN', 'Unknown car part or outcome', bad);
    if (order.status === 'open') {
      await this.setStatus(db, order, 'in_progress', `started_at = coalesce(started_at, now())`);
      await this.event(db, id, null, 'started', { by: 'first_job' });
    }
    await db.query(
      `UPDATE app.order_items SET status = 'done', done_at = now(), started_at = coalesce(started_at, now()),
              worked_seconds = worked_seconds + CASE WHEN running_since IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM now() - running_since))::int END,
              running_since = NULL, assignee_user_id = coalesce(assignee_user_id, $2), note = coalesce($3, note), version = version + 1
        WHERE id = $1`, [itemId, ctx.userId, input.note ?? null]);
    for (const o of input.outcomes) {
      await db.query(
        `INSERT INTO app.order_part_outcomes (tenant_id, order_id, order_item_id, vehicle_id, part, outcome, note, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [ctx.tenantId, id, itemId, order.vehicle_id, o.part, o.outcome, o.note ?? null, ctx.userId]);
    }
    await this.event(db, id, itemId, 'item_done', { outcomes: input.outcomes.length });
    return this.get(db, id);
  }

  /** The customer declined this job (kept on the order, not charged). */
  async skipItem(db: PoolClient, id: string, itemId: string, reason: string) {
    const order = await this.lock(db, id);
    this.assertStatus(order, ['open', 'in_progress']);
    const item = await this.item(db, id, itemId);
    if (item.status === 'skipped') return this.get(db, id);
    if (item.status !== 'pending' && item.status !== 'working') throw new Api_Error(HttpStatus.CONFLICT, 'ITEM_CLOSED', 'This job is already closed');
    await db.query(
      `UPDATE app.order_items SET status = 'skipped', note = $2,
              worked_seconds = worked_seconds + CASE WHEN running_since IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM now() - running_since))::int END,
              running_since = NULL, version = version + 1 WHERE id = $1`, [itemId, reason]);
    await this.recalc(db, id);
    await this.event(db, id, itemId, 'item_skipped', { reason });
    return this.get(db, id);
  }

  /* ============================================================================ car history + map */

  /** Car history (screen 10): every order of the car, newest first, with follow-ups ("needs attention"). */
  async vehicleHistory(db: PoolClient, vehicleId: string) {
    await this.customers.vehicle(db, vehicleId);
    const { rows } = await db.query<{
      id: string; number: string; status: string; opened_at: Date; closed_at: Date | null; total_fils: string; mileage: number | null;
      services: string[] | null; workers: string[] | null; follow_ups: string[] | null;
    }>(
      `SELECT o.id, o.number, o.status, o.opened_at, o.closed_at, o.total_fils, o.mileage,
              (SELECT array_agg(i.name_en ORDER BY i.created_at, i.id) FROM app.order_items i
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.status IN ('pending','working','done')) AS services,
              (SELECT array_agg(DISTINCT u.display_name) FROM app.order_items i JOIN app.users u ON u.tenant_id = i.tenant_id AND u.id = i.assignee_user_id
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.status <> 'removed') AS workers,
              (SELECT array_agg(p.part || coalesce(': ' || p.note, '') ORDER BY p.created_at) FROM app.order_part_outcomes p
                WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id AND p.outcome = 'attention') AS follow_ups
         FROM app.orders o WHERE o.vehicle_id = $1 ORDER BY o.opened_at DESC LIMIT 100`, [vehicleId]);
    const pending = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT DISTINCT ON (part) part, outcome FROM app.order_part_outcomes WHERE vehicle_id = $1 ORDER BY part, created_at DESC, id DESC) x
        WHERE outcome = 'attention'`, [vehicleId]);
    return {
      items: rows.map((r) => ({
        orderId: r.id, number: r.number, status: r.status, openedAt: r.opened_at, closedAt: r.closed_at, totalFils: Number(r.total_fils),
        mileage: r.mileage, services: r.services ?? [], workers: r.workers ?? [], followUps: r.follow_ups ?? [],
      })),
      hasPendingFollowUp: pending.rows[0].n > 0,
    };
  }

  /** 2D car map (screen 22): every part with its latest outcome and up to 10 past events. */
  async partsMap(db: PoolClient, vehicleId: string) {
    await this.customers.vehicle(db, vehicleId);
    const { rows } = await db.query<{ part: string; outcome: string; note: string | null; created_at: Date; service: string; worker: string | null; number: string }>(
      `SELECT p.part, p.outcome, p.note, p.created_at, i.name_en AS service, u.display_name AS worker, o.number
         FROM app.order_part_outcomes p
         JOIN app.order_items i ON i.tenant_id = p.tenant_id AND i.id = p.order_item_id
         JOIN app.orders o ON o.tenant_id = p.tenant_id AND o.id = p.order_id
         LEFT JOIN app.users u ON u.tenant_id = p.tenant_id AND u.id = p.user_id
        WHERE p.vehicle_id = $1 AND o.status <> 'cancelled' ORDER BY p.created_at DESC, p.id DESC LIMIT 500`, [vehicleId]);
    return {
      parts: CAR_PARTS.map((part) => {
        const events = rows.filter((r) => r.part === part);
        return {
          part, lastOutcome: events[0]?.outcome ?? null, lastAt: events[0]?.created_at ?? null,
          history: events.slice(0, 10).map((e) => ({ at: e.created_at, outcome: e.outcome, service: e.service, note: e.note, worker: e.worker, orderNumber: e.number })),
        };
      }),
    };
  }

  /* ================================================================================== internals */

  private head(o: Order_Row, now: Date) {
    const end = o.ready_at ?? o.closed_at ?? o.cancelled_at ?? now;
    return {
      id: o.id, number: o.number, status: o.status, problem: o.problem, mileage: o.mileage,
      subtotalFils: Number(o.subtotal_fils), taxFils: Number(o.tax_fils), totalFils: Number(o.total_fils),
      openedAt: o.opened_at, startedAt: o.started_at, readyAt: o.ready_at, closedAt: o.closed_at, cancelledAt: o.cancelled_at, cancelReason: o.cancel_reason,
      elapsedSeconds: o.started_at ? secondsBetween(o.started_at, end) : 0, waitingSeconds: secondsBetween(o.opened_at, o.started_at ?? now),
      plateScanId: o.plate_scan_id, version: o.version,
      carInAt: o.car_in_at, carOutAt: o.car_out_at, exitScanId: o.exit_scan_id,
      stationSeconds: secondsBetween(o.car_in_at, o.car_out_at ?? o.closed_at ?? o.cancelled_at ?? now),
      repairSeconds: o.started_at ? secondsBetween(o.started_at, o.ready_at ?? o.closed_at ?? now) : 0,
    };
  }

  private itemDto(i: Item_Row, now: Date) {
    return {
      id: i.id, serviceId: i.service_id, nameEn: i.name_en, nameAr: i.name_ar, qty: i.qty, unitPriceFils: Number(i.unit_price_fils),
      lineTotalFils: Number(i.line_total_fils), taxFils: Number(i.tax_fils), taxRatePct: Number(i.tax_rate_pct), taxIncluded: i.tax_included, priceSource: i.price_source,
      partIds: i.part_ids, status: i.status, paused: i.status === 'pending' && i.worked_seconds > 0,
      assignee: i.assignee_user_id ? { id: i.assignee_user_id, name: i.assignee_name } : null,
      workedSeconds: i.worked_seconds + (i.running_since ? secondsBetween(i.running_since, now) : 0), running: !!i.running_since,
      startedAt: i.started_at, doneAt: i.done_at, note: i.note, version: i.version,
      kind: i.kind, stayMinutes: i.stay_minutes,
    };
  }

  private async insertItem(db: PoolClient, order: Order_Row, input: Item_Input, defaultAssignee: string | null) {
    const ctx = currentTenant();
    if (input.assigneeId) await this.assertAssignee(db, input.assigneeId);
    const price = await this.catalog.priceAt(db, input.serviceId, order.branch_id);
    const service = await this.catalog.get(db, input.serviceId);
    const qty = input.qty ?? 1;
    const line = splitTax(price.priceFils * qty, { ratePct: price.taxRatePct, included: price.taxIncluded });
    const { rows: [i] } = await db.query<{ id: string }>(
      `INSERT INTO app.order_items (tenant_id, order_id, service_id, name_en, name_ar, qty, unit_price_fils, price_source, tax_code, tax_rate_pct,
                                    tax_fils, line_total_fils, tax_included, part_ids, assignee_user_id, added_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [ctx.tenantId, order.id, input.serviceId, service.nameEn, service.nameAr, qty, price.priceFils, price.source, price.taxCode, price.taxRatePct,
        line.taxFils, line.netFils, price.taxIncluded, service.partIds, input.assigneeId ?? defaultAssignee, ctx.userId]);
    return i.id;
  }

  private async applyStay(db: PoolClient, id: string) {
    const r = await refreshStayLine(db, this.catalog, id);
    await this.recalc(db, id);
    return r;
  }

  private async recalc(db: PoolClient, id: string) {
    await db.query(
      `UPDATE app.orders o SET subtotal_fils = x.sub, tax_fils = x.tax, total_fils = x.sub + x.tax, version = o.version + 1, updated_at = now()
         FROM (SELECT coalesce(sum(line_total_fils), 0)::bigint AS sub, coalesce(sum(tax_fils), 0)::bigint AS tax
                 FROM app.order_items WHERE order_id = $1 AND status NOT IN ('removed','skipped')) x
        WHERE o.id = $1`, [id]);
  }

  private async setStatus(db: PoolClient, order: Order_Row, status: string, extra: string, extraParams: unknown[] = []) {
    await db.query(`UPDATE app.orders SET status = $2, ${extra}, version = version + 1, updated_at = now() WHERE id = $1`, [order.id, status, ...extraParams]);
    order.status = status;
  }

  private async stopTimers(db: PoolClient, id: string) {
    await db.query(
      `UPDATE app.order_items SET status = 'pending', worked_seconds = worked_seconds + greatest(0, extract(epoch FROM now() - running_since))::int,
              running_since = NULL, version = version + 1 WHERE order_id = $1 AND status = 'working'`, [id]);
  }

  private async event(db: PoolClient, orderId: string, itemId: string | null, kind: string, details: Record<string, unknown>) {
    const ctx = currentTenant();
    await db.query(`INSERT INTO app.order_events (tenant_id, order_id, item_id, kind, user_id, details) VALUES ($1,$2,$3,$4,$5,$6)`,
      [ctx.tenantId, orderId, itemId, kind, ctx.userId, JSON.stringify(details)]);
  }

  private async row(db: PoolClient, id: string): Promise<Order_Row & { branch_name: string; lead_name: string | null }> {
    const { rows } = await db.query<Order_Row & { branch_name: string; lead_name: string | null }>(
      `SELECT o.*, b.name AS branch_name, u.display_name AS lead_name FROM app.orders o
         JOIN app.branches b ON b.tenant_id = o.tenant_id AND b.id = o.branch_id
         LEFT JOIN app.users u ON u.tenant_id = o.tenant_id AND u.id = o.lead_user_id WHERE o.id = $1`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found');   // other stations: invisible
    return rows[0];
  }

  private async lock(db: PoolClient, id: string): Promise<Order_Row> {
    const { rows } = await db.query<Order_Row>(`SELECT * FROM app.orders WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found');
    return rows[0];
  }

  private async items(db: PoolClient, orderId: string): Promise<Item_Row[]> {
    return (await db.query<Item_Row>(
      `SELECT i.*, u.display_name AS assignee_name FROM app.order_items i
         LEFT JOIN app.users u ON u.tenant_id = i.tenant_id AND u.id = i.assignee_user_id
        WHERE i.order_id = $1 ORDER BY i.created_at, i.id`, [orderId])).rows;
  }

  private async item(db: PoolClient, orderId: string, itemId: string): Promise<Item_Row> {
    const { rows } = await db.query<Item_Row>(`SELECT i.*, NULL::text AS assignee_name FROM app.order_items i WHERE i.id = $1 AND i.order_id = $2`, [itemId, orderId]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Job not found on this order');
    if (rows[0].kind === 'stay_time') throw new Api_Error(HttpStatus.CONFLICT, 'STAY_LINE_AUTOMATIC', 'The time-at-station line is set automatically');
    return rows[0];
  }

  private assertStatus(order: Order_Row, allowed: readonly string[]) {
    if (!allowed.includes(order.status)) {
      throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_STATE', `The order is ${order.status.replace('_', ' ')}`, [{ status: order.status, allowed }]);
    }
  }

  private assertEditable(order: Order_Row, allowed: readonly string[] = ACTIVE) {
    this.assertStatus(order, allowed);
  }

  private async assertNoActive(db: PoolClient, vehicleId: string) {
    const { rows } = await db.query<{ id: string; number: string }>(
      `SELECT id, number FROM app.orders WHERE vehicle_id = $1 AND status IN ('open','in_progress','ready')`, [vehicleId]);
    if (rows[0]) throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_ALREADY_OPEN', 'This car already has an open order', [{ orderId: rows[0].id, number: rows[0].number }]);
  }

  private async assertAssignee(db: PoolClient, userId: string) {
    const { rows } = await db.query<{ status: string }>(`SELECT status FROM app.users WHERE id = $1`, [userId]);
    if (!rows[0] || rows[0].status !== 'active') throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'ASSIGNEE_INVALID', 'This person cannot take jobs');
  }

  /** Branch of the order: the asked one, else my primary branch, else the station's only active branch. */
  private async resolveBranch(db: PoolClient, userId: string, branchId: string | undefined, required = true): Promise<{ id: string; receipt_prefix: string | null }> {
    if (branchId) {
      const { rows } = await db.query<{ id: string; receipt_prefix: string | null; is_active: boolean }>(`SELECT id, receipt_prefix, is_active FROM app.branches WHERE id = $1`, [branchId]);
      if (!rows[0] || !rows[0].is_active) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'BRANCH_UNKNOWN', 'Unknown or closed branch');
      return rows[0];
    }
    const mine = await db.query<{ id: string; receipt_prefix: string | null }>(
      `SELECT b.id, b.receipt_prefix FROM app.worker_branches wb JOIN app.branches b ON b.tenant_id = wb.tenant_id AND b.id = wb.branch_id
        WHERE wb.user_id = $1 AND b.is_active ORDER BY wb.is_primary DESC LIMIT 1`, [userId]);
    if (mine.rows[0]) return mine.rows[0];
    const all = await db.query<{ id: string; receipt_prefix: string | null }>(`SELECT id, receipt_prefix FROM app.branches WHERE is_active ORDER BY created_at LIMIT 2`);
    if (all.rows.length === 1) return all.rows[0];
    if (!required) return null as unknown as { id: string; receipt_prefix: string | null };
    throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, all.rows.length ? 'BRANCH_REQUIRED' : 'NO_BRANCH', all.rows.length ? 'Choose the branch' : 'Add a branch first (station set-up)');
  }
}
