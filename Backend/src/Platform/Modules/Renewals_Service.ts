import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BRAND, brandedLayout, esc } from '../../Common/Messaging/Invitation_Email';
import { sendMessage } from '../../Common/Messaging/Messaging';
import { paidDaysLeft, paidPhase } from '../../Common/Plans/Trial';
import { Platform_Audit } from '../Common/Platform_Audit';
import { Platform_Db } from '../Common/Platform_Db';

const REMINDER_DAYS = [7, 3, 1, 0];          // days before the paid month ends; 0 = the day it ends (grace starts)
const SWEEP_MS = 10 * 60_000;

interface Paid_Row {
  id: string; display_name: string; default_locale: string; owner_email: string | null; contact_email: string | null; contact_phone: string | null;
  paid_until: Date; billing_grace_days: number; billing_reminders: number[]; features: string[];
  plan_code: string; plan_name: string; plan_name_ar: string | null; price_monthly: string; included_features: string[];
}

const fils = (kwd: string | number) => Math.round(Number(kwd) * 1000);

/**
 * Monthly renewal of paid subscriptions (company scheduler, every 10 minutes):
 *  - 7 days before paid_until: a renewal invoice for the next month (same plan + features, today's prices); the owner
 *    pays it in the app (Settings > Plan). KNET cannot charge automatically, so nothing is taken without the owner.
 *  - reminders 7, 3, 1 days before and on the day; then the grace days (features stay on)
 *  - after the grace days, unpaid: the station moves to the Free plan (data kept) and open invoices expire.
 * The station API already hides paid features once the grace days are over (Tenant_Context_Guard).
 */
@Injectable()
export class Renewals_Service implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Renewals');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Platform_Db, private readonly audit: Platform_Audit) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.TRIAL_SWEEP === 'off') return;
    this.timer = setInterval(() => { this.sweep().catch((e: Error) => this.logger.error(`renewal sweep failed: ${e.message}`)); }, SWEEP_MS);
    this.timer.unref();
    setTimeout(() => { this.sweep().catch((e: Error) => this.logger.error(`renewal sweep failed: ${e.message}`)); }, 20_000).unref();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async sweep(now = new Date()): Promise<{ invoiced: number; reminded: number; moved: number }> {
    const due = await this.db.query<Paid_Row>(`${SELECT} WHERE t.status = 'active' AND t.paid_until IS NOT NULL AND t.paid_until < now() + interval '8 days'`);
    let invoiced = 0; let reminded = 0; let moved = 0;
    for (const t of due) {
      const phase = paidPhase(t, now);
      if (phase === 'ended') {
        const done = await this.db.tx(async (tx) => {
          const fresh = (await tx.query<Paid_Row>(`${SELECT} WHERE t.id = $1 FOR UPDATE OF t`, [t.id])).rows[0];
          if (!fresh || paidPhase(fresh, now) !== 'ended') return false;
          await this.moveToFree(tx, fresh);
          return true;
        });
        if (done) { moved++; await this.notify(t, 'ended').catch(() => undefined); }
        continue;
      }
      if (phase !== 'due' && phase !== 'grace') continue;
      if (await this.renewalInvoice(t)) invoiced++;
      const left = Math.max(0, paidDaysLeft(t, now) ?? 0);
      const step = Math.min(...REMINDER_DAYS.filter((d) => d >= left));
      if (!Number.isFinite(step) || t.billing_reminders.includes(step)) continue;
      const claimed = await this.db.query(`UPDATE app.tenants SET billing_reminders = array_append(billing_reminders, $2)
                                            WHERE id = $1 AND NOT ($2 = ANY(billing_reminders)) RETURNING id`, [t.id, step]);
      if (!claimed.length) continue;
      await this.notify(t, step === 0 ? 'grace' : 'due', left).catch((e: Error) => this.logger.warn(`renewal reminder ${t.id}: ${e.message}`));
      reminded++;
    }
    if (invoiced || reminded || moved) this.logger.log(`renewal sweep: ${invoiced} invoice(s), ${reminded} reminder(s), ${moved} moved to Free`);
    return { invoiced, reminded, moved };
  }

  /** One renewal invoice per paid month (the partial unique index makes a second one impossible). */
  private async renewalInvoice(t: Paid_Row): Promise<boolean> {
    return this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, t.id);
      const { rows: cat } = await tx.query<{ code: string; name_en: string; name_ar: string; price_monthly: string }>(
        `SELECT code, name_en, name_ar, price_monthly FROM app.plan_features WHERE code = ANY($1::text[]) ORDER BY sort_order, code`, [t.features]);
      const lines = [{ code: `plan:${t.plan_code}`, nameEn: `${t.plan_name} plan · 1 month`, nameAr: `باقة ${t.plan_name_ar ?? t.plan_name} · شهر واحد`, amountFils: fils(t.price_monthly) }];
      for (const c of cat) {
        const amount = (t.included_features ?? []).includes(c.code) ? 0 : fils(c.price_monthly);
        if (amount > 0) lines.push({ code: `feature:${c.code}`, nameEn: c.name_en, nameAr: c.name_ar, amountFils: amount });
      }
      const amount = lines.reduce((s, l) => s + l.amountFils, 0);
      if (amount <= 0) return false;
      const exists = await tx.query(`SELECT 1 FROM app.billing_invoices WHERE tenant_id = $1 AND kind = 'renewal' AND period_start = $2 AND status IN ('open','paid')`,
        [t.id, t.paid_until]);
      if (exists.rowCount) return false;
      const { rows: [inv] } = await tx.query<{ id: string; number: string }>(
        `INSERT INTO app.billing_invoices (tenant_id, number, kind, plan_code, features, lines, amount_fils, period_start, period_end, due_at)
         VALUES ($1, app.next_billing_number(), 'renewal', $2, $3, $4, $5, $6, $6::timestamptz + interval '1 month', $6)
         ON CONFLICT (tenant_id, period_start) WHERE kind = 'renewal' AND status IN ('open', 'paid') DO NOTHING RETURNING id, number`,
        [t.id, t.plan_code, cat.map((c) => c.code), JSON.stringify(lines), amount, t.paid_until]);
      if (!inv) return false;
      await this.db.leaveTenant(tx);
      await this.audit.record(tx, { actorId: null, actorEmail: 'system', action: 'station.renewal_invoice', targetType: 'station', targetId: t.id, tenantId: t.id,
        details: { number: inv.number, amountFils: amount, periodStart: t.paid_until.toISOString() } });
      return true;
    });
  }

  private async moveToFree(tx: PoolClient, t: Paid_Row) {
    const [free] = (await tx.query<{ id: string; included_features: string[] }>(`SELECT id, included_features FROM app.plans WHERE code = 'free'`)).rows;
    if (!free) throw new Error('The Free plan does not exist');
    await tx.query(`UPDATE app.tenants SET plan_id = $2, features = $3, paid_until = NULL, billing_reminders = '{}' WHERE id = $1`, [t.id, free.id, free.included_features]);
    await this.db.enterTenant(tx, t.id);
    await tx.query(`UPDATE app.billing_invoices SET status = 'expired' WHERE tenant_id = $1 AND status = 'open'`, [t.id]);
    await this.db.leaveTenant(tx);
    await this.audit.record(tx, { actorId: null, actorEmail: 'system', action: 'station.subscription_ended', targetType: 'station', targetId: t.id, tenantId: t.id,
      details: { reason: 'renewal not paid after the grace days', fromPlan: t.plan_code, hiddenFeatures: t.features.filter((f) => !free.included_features.includes(f)) } });
  }

  private async notify(t: Paid_Row, kind: 'due' | 'grace' | 'ended', daysLeft = 0) {
    const ar = t.default_locale !== 'en';
    const to = t.owner_email ?? t.contact_email;
    const text = ar ? {
      due: `ينتهي اشتراك «${t.display_name}» في ورشتك خلال ${daysLeft} ${daysLeft === 1 ? 'يوم' : 'أيام'}. فاتورة التجديد جاهزة: ادفعها من التطبيق (الإعدادات ← الباقة).`,
      grace: `انتهى شهر اشتراك «${t.display_name}». لديك ${t.billing_grace_days} أيام لدفع فاتورة التجديد قبل الانتقال إلى الباقة المجانية.`,
      ended: `انتقلت محطة «${t.display_name}» إلى الباقة المجانية لعدم دفع التجديد. بياناتك محفوظة، والمزايا تعود فور الدفع.`,
    }[kind] : {
      due: `The Warshtek subscription of "${t.display_name}" ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. The renewal invoice is ready: pay it in the app (Settings > Plan).`,
      grace: `The paid month of "${t.display_name}" has ended. You have ${t.billing_grace_days} days to pay the renewal before the station moves to the Free plan.`,
      ended: `"${t.display_name}" moved to the Free plan because the renewal was not paid. Your data is safe; the features come back as soon as you pay.`,
    }[kind];
    const title = ar ? 'اشتراكك' : 'Your subscription';
    if (to) {
      const align = ar ? 'right' : 'left';
      const rows = `<tr><td style="font-size:20px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px" align="${align}">${esc(text)}</td></tr>`;
      await sendMessage({ channel: 'email', to, template: 'billing_notice', locale: ar ? 'ar' : 'en', subject: `Warshtek · ${title}`, text,
        html: brandedLayout({ locale: ar ? 'ar' : 'en', preheader: text, title, rows, footerNote: 'Warshtek · ورشتك' }), inlineImages: [] });
    } else if (t.contact_phone) {
      await sendMessage({ channel: 'sms', to: t.contact_phone, template: 'billing_notice', locale: ar ? 'ar' : 'en', text });
    }
  }
}

const SELECT = `SELECT t.id, t.display_name, t.default_locale, t.owner_email, t.contact_email, t.contact_phone, t.paid_until, t.billing_grace_days,
                       t.billing_reminders, t.features, p.code AS plan_code, p.name AS plan_name, p.name_ar AS plan_name_ar, p.price_monthly,
                       coalesce(p.included_features, '{}') AS included_features
                  FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id`;
