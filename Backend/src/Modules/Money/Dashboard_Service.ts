import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

/** Reports whose scope is the whole station (no branch limit). */
const STATION_WIDE = ['reports.finance', 'settings.manage'];

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Dashboards and reports (screens 16, 18, 23). Money numbers read the daily aggregates written in the same
 * transaction as each receipt / refund, so a year of history is a few hundred rows per branch, never a scan of receipts.
 */
@Injectable()
export class Dashboard_Service {
  /** Branches this user may see in reports: all (null) for station-wide roles, else their own branches. */
  async scope(db: PoolClient, branchId?: string): Promise<string[] | null> {
    const ctx = currentTenant();
    if (STATION_WIDE.some((p) => ctx.permissions.includes(p))) {
      if (!branchId) return null;
      const { rows } = await db.query(`SELECT 1 FROM app.branches WHERE id = $1`, [branchId]);
      if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Branch not found');
      return [branchId];
    }
    const { rows } = await db.query<{ branch_id: string }>(`SELECT branch_id FROM app.worker_branches WHERE user_id = $1`, [ctx.userId]);
    const mine = rows.map((r) => r.branch_id);
    if (branchId) {
      if (!mine.includes(branchId)) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Branch not found');
      return [branchId];
    }
    return mine;
  }

  /** Screen 16: owner / manager dashboard. ONE statement (round trips to the database dominate the p95). */
  async owner(db: PoolClient, range: 'today' | 'week' | 'month', branchId?: string) {
    const ctx = currentTenant();
    const branches = await this.scope(db, branchId);
    const days = range === 'today' ? 1 : range === 'week' ? 7 : 30;
    const { rows: [r] } = await db.query<{ f: string; t: string; gross: string; receipts: number; refunds: string; pgross: string;
      trend: Array<{ day: string; g: number; r: number }>; top: Array<{ id: string; en: string; ar: string | null; q: number; rev: number }> | null;
      open: number; working: number; ready: number; present: number; late: number; team: number; avg_min: number | null }>(
      `WITH s AS (SELECT (now() AT TIME ZONE time_zone)::date AS today, time_zone AS tz FROM app.tenants WHERE id = $1),
            p AS (SELECT today, tz, today - ($2::int - 1) AS f, today - (2 * $2::int - 1) AS pf, today - $2::int AS pt FROM s),
            k AS (SELECT coalesce(sum(ds.gross_fils) FILTER (WHERE ds.day >= p.f), 0) AS gross, coalesce(sum(ds.receipts) FILTER (WHERE ds.day >= p.f), 0)::int AS receipts,
                         coalesce(sum(ds.refunds_fils) FILTER (WHERE ds.day >= p.f), 0) AS refunds, coalesce(sum(ds.gross_fils) FILTER (WHERE ds.day <= p.pt), 0) AS pgross
                    FROM p JOIN app.daily_sales ds ON ds.day BETWEEN p.pf AND p.today AND ($3::uuid[] IS NULL OR ds.branch_id = ANY($3))),
            tr AS (SELECT json_agg(json_build_object('day', d::date::text, 'g', coalesce(x.g, 0), 'r', coalesce(x.r, 0)) ORDER BY d) AS trend
                     FROM p, generate_series(least(p.f, p.today - 6), p.today, interval '1 day') d
                     LEFT JOIN LATERAL (SELECT sum(gross_fils) AS g, sum(receipts)::int AS r FROM app.daily_sales ds
                                         WHERE ds.day = d::date AND ($3::uuid[] IS NULL OR ds.branch_id = ANY($3))) x ON true),
            tp AS (SELECT json_agg(json_build_object('id', id, 'en', name_en, 'ar', name_ar, 'q', q, 'rev', rev) ORDER BY rev DESC) AS top
                     FROM (SELECT sv.id, sv.name_en, sv.name_ar, sum(x.qty)::int AS q, sum(x.revenue_fils) AS rev
                             FROM p JOIN app.daily_service_sales x ON x.day BETWEEN p.f AND p.today AND ($3::uuid[] IS NULL OR x.branch_id = ANY($3))
                             JOIN app.services sv ON sv.id = x.service_id
                            GROUP BY sv.id, sv.name_en, sv.name_ar ORDER BY rev DESC LIMIT 5) z),
            lv AS (SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'in_progress')::int AS working,
                          count(*) FILTER (WHERE status = 'ready')::int AS ready
                     FROM app.orders WHERE status IN ('open','in_progress','ready') AND ($3::uuid[] IS NULL OR branch_id = ANY($3))),
            at AS (SELECT count(DISTINCT a.user_id)::int AS present, count(DISTINCT a.user_id) FILTER (WHERE a.late_minutes > 0)::int AS late
                     FROM p JOIN app.attendance_records a ON a.work_date = p.today AND ($3::uuid[] IS NULL OR a.branch_id = ANY($3))),
            tm AS (SELECT count(DISTINCT wb.user_id)::int AS team FROM app.worker_branches wb JOIN app.users u ON u.id = wb.user_id
                    WHERE u.status = 'active' AND ($3::uuid[] IS NULL OR wb.branch_id = ANY($3))),
            sp AS (SELECT round(avg(extract(epoch FROM (o.closed_at - o.opened_at)) / 60))::int AS avg_min
                     FROM p JOIN app.orders o ON o.status = 'closed' AND o.closed_at >= (p.f)::timestamp AT TIME ZONE p.tz
                      AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3)))
       SELECT p.f::text AS f, p.today::text AS t, k.*, tr.trend, tp.top, lv.*, at.*, tm.team, sp.avg_min FROM p, k, tr, tp, lv, at, tm, sp`,
      [ctx.tenantId, days, branches]);
    const gross = Number(r.gross);
    const prev = Number(r.pgross);
    return {
      range, from: r.f, to: r.t, branchId: branchId ?? null,
      revenueFils: gross, receipts: r.receipts, averageTicketFils: r.receipts ? Math.round(gross / r.receipts) : 0, refundsFils: Number(r.refunds),
      previousRevenueFils: prev, changePct: prev ? Math.round(((gross - prev) * 1000) / prev) / 10 : null,
      trend: r.trend.map((t) => ({ day: t.day, revenueFils: Number(t.g), receipts: t.r })),
      topServices: (r.top ?? []).map((t) => ({ serviceId: t.id, nameEn: t.en, nameAr: t.ar, qty: t.q, revenueFils: Number(t.rev) })),
      orders: { open: r.open, working: r.working, ready: r.ready },
      attendance: { present: r.present, late: r.late, team: r.team },
      averageOrderMinutes: r.avg_min,
    };
  }

  /** Screen 23: finance (accountant / owner). One statement. */
  async finance(db: PoolClient, from: string, to: string, branchId?: string) {
    if (from > to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_INVALID', '"from" must not be after "to"');
    if (addDays(from, 400) < to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_TOO_LONG', 'At most 400 days');
    const branches = await this.scope(db, branchId);
    const { rows: [t] } = await db.query<Record<string, string> & {
      by_branch: Array<{ id: string; name: string; g: number; r: number; f: number }> | null; by_month: Array<{ m: string; g: number; f: number }> | null;
      closes: number }>(
      `WITH ds AS (SELECT * FROM app.daily_sales WHERE day BETWEEN $1 AND $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3))),
            tot AS (SELECT coalesce(sum(receipts), 0) AS receipts, coalesce(sum(gross_fils), 0) AS gross, coalesce(sum(tax_fils), 0) AS tax,
                           coalesce(sum(cash_fils), 0) AS cash, coalesce(sum(knet_fils), 0) AS knet, coalesce(sum(card_fils), 0) AS card,
                           coalesce(sum(refunds), 0) AS refunds, coalesce(sum(refunds_fils), 0) AS refunds_fils, coalesce(sum(cash_refunds_fils), 0) AS cash_refunds FROM ds),
            bb AS (SELECT json_agg(json_build_object('id', b.id, 'name', b.name, 'g', x.g, 'r', x.r, 'f', x.f) ORDER BY x.g DESC) AS by_branch
                     FROM (SELECT branch_id, sum(gross_fils) AS g, sum(receipts)::int AS r, sum(refunds_fils) AS f FROM ds GROUP BY branch_id) x
                     JOIN app.branches b ON b.id = x.branch_id),
            bm AS (SELECT json_agg(json_build_object('m', m, 'g', g, 'f', f) ORDER BY m) AS by_month
                     FROM (SELECT to_char(day, 'YYYY-MM') AS m, sum(gross_fils) AS g, sum(refunds_fils) AS f FROM ds GROUP BY 1) x),
            dr AS (SELECT count(*)::int AS closes, coalesce(sum(difference_fils), 0) AS diff,
                          coalesce(sum(difference_fils) FILTER (WHERE difference_fils < 0), 0) AS short, coalesce(sum(difference_fils) FILTER (WHERE difference_fils > 0), 0) AS over
                     FROM app.drawer_closes WHERE business_date BETWEEN $1 AND $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3)))
       SELECT tot.*, bb.by_branch, bm.by_month, dr.* FROM tot, bb, bm, dr`, [from, to, branches]);
    const gross = Number(t.gross);
    const tax = Number(t.tax);
    const refunds = Number(t.refunds_fils);
    return {
      from, to, branchId: branchId ?? null,
      receipts: Number(t.receipts), grossFils: gross, taxFils: tax, netSalesFils: gross - tax, refunds: Number(t.refunds), refundsFils: refunds,
      netAfterRefundsFils: gross - refunds,
      byMethod: { cashFils: Number(t.cash), knetFils: Number(t.knet), cardFils: Number(t.card), cashRefundsFils: Number(t.cash_refunds) },
      byBranch: (t.by_branch ?? []).map((b) => ({ branchId: b.id, branch: b.name, revenueFils: Number(b.g), receipts: b.r, refundsFils: Number(b.f) })),
      byMonth: (t.by_month ?? []).map((m) => ({ period: m.m, revenueFils: Number(m.g), refundsFils: Number(m.f) })),
      drawer: { closes: t.closes, differenceFils: Number(t.diff), shortFils: Number(t.short), overFils: Number(t.over) },
    };
  }

  /** Screen 18: team performance - services done, worked time, revenue of the services, attendance. */
  async performance(db: PoolClient, from: string, to: string, opts: { userId?: string; branchId?: string }) {
    if (from > to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_INVALID', '"from" must not be after "to"');
    if (addDays(from, 400) < to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_TOO_LONG', 'At most 400 days');
    const ctx = currentTenant();
    const branches = opts.userId === ctx.userId && !opts.branchId ? null : await this.scope(db, opts.branchId);
    const { rows } = await db.query<{ id: string; name: string; services: number; seconds: number; revenue: string; orders: number;
      days: number; late_days: number; late_min: number; worked_min: number }>(
      `WITH z AS (SELECT time_zone AS tz FROM app.tenants WHERE id = $5),
       team AS (
         SELECT u.id, u.display_name AS name FROM app.users u
          WHERE u.status = 'active' AND ($4::uuid IS NULL OR u.id = $4)
            AND ($3::uuid[] IS NULL OR EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.user_id = u.id AND wb.branch_id = ANY($3)))
            AND ($4::uuid IS NOT NULL OR EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.user_id = u.id))),
       work AS (
         SELECT i.assignee_user_id AS uid, count(*)::int AS services, sum(i.worked_seconds)::int AS seconds,
                sum(i.line_total_fils + i.tax_fils) AS revenue, count(DISTINCT i.order_id)::int AS orders
           FROM z, app.order_items i JOIN app.orders o ON o.id = i.order_id
          WHERE i.status = 'done' AND i.assignee_user_id IN (SELECT id FROM team) AND o.status = 'closed'
            AND i.done_at >= ($1::date)::timestamp AT TIME ZONE z.tz AND i.done_at < ($2::date + 1)::timestamp AT TIME ZONE z.tz
            AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3))
          GROUP BY 1),
       att AS (
         SELECT user_id AS uid, count(DISTINCT work_date)::int AS days, count(DISTINCT work_date) FILTER (WHERE late_minutes > 0)::int AS late_days,
                sum(late_minutes)::int AS late_min, coalesce(sum(minutes_worked), 0)::int AS worked_min
           FROM app.attendance_records WHERE work_date BETWEEN $1 AND $2 AND user_id IN (SELECT id FROM team)
            AND ($3::uuid[] IS NULL OR branch_id = ANY($3))
          GROUP BY 1)
       SELECT t.id, t.name, coalesce(w.services, 0) AS services, coalesce(w.seconds, 0) AS seconds, coalesce(w.revenue, 0) AS revenue,
              coalesce(w.orders, 0) AS orders, coalesce(a.days, 0) AS days, coalesce(a.late_days, 0) AS late_days,
              coalesce(a.late_min, 0) AS late_min, coalesce(a.worked_min, 0) AS worked_min
         FROM team t LEFT JOIN work w ON w.uid = t.id LEFT JOIN att a ON a.uid = t.id
        ORDER BY revenue DESC, services DESC, t.name`, [from, to, branches, opts.userId ?? null, ctx.tenantId]);
    return {
      from, to,
      workers: rows.map((r) => ({
        userId: r.id, name: r.name, servicesDone: r.services, ordersTouched: r.orders, serviceRevenueFils: Number(r.revenue),
        workedServiceMinutes: Math.round(r.seconds / 60), averageServiceMinutes: r.services ? Math.round(r.seconds / 60 / r.services) : null,
        daysPresent: r.days, lateDays: r.late_days, lateMinutes: r.late_min, minutesOnSite: r.worked_min,
      })),
    };
  }
}
