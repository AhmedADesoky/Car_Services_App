import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { BRAND, brandedLayout, esc } from '../../Common/Messaging/Invitation_Email';
import { sendMessage } from '../../Common/Messaging/Messaging';
import { graceEndsAt, trialDaysLeft, trialPhase } from '../../Common/Plans/Trial';
import { Platform_Audit } from '../Common/Platform_Audit';
import { currentActor } from '../Common/Platform_Context';
import { Platform_Db } from '../Common/Platform_Db';

const FREE_PLAN = 'free';
const REMINDER_DAYS = [7, 3, 1, 0];          // days before the trial ends; 0 = the day it ends (grace starts)
const SWEEP_MS = 10 * 60_000;

interface Trial_Row {
  id: string; display_name: string; station_code: string; status: string; default_locale: string;
  trial_started_at: Date | null; trial_ends_at: Date | null; trial_grace_days: number; trial_ended_at: Date | null;
  trial_outcome: string | null; trial_reminders: number[]; features: string[]; plan_code: string;
  owner_email: string | null; contact_email: string | null; contact_phone: string | null;
}

/**
 * Station trials, run by the company (Admin Console "Trial & plan" panel):
 *  - start / extend / shorten a trial, choose the grace period and the features the station tries
 *  - end it now (to the Free plan) or convert it to a paid plan
 *  - every 10 minutes: owner reminders (7, 3, 1 days before, and on the day) and, after the grace period, the move to
 *    the Free plan: status 'active', plan 'free', features = the Free plan's included features. Data is never deleted;
 *    features outside the Free plan are hidden until the station subscribes.
 * The station API applies the same rule instantly (Tenant_Context_Guard), so nothing waits for this job.
 */
@Injectable()
export class Trials_Service implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Trials');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Platform_Db, private readonly audit: Platform_Audit) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.TRIAL_SWEEP === 'off') return;
    this.timer = setInterval(() => { this.sweep().catch((e: Error) => this.logger.error(`trial sweep failed: ${e.message}`)); }, SWEEP_MS);
    this.timer.unref();
    setTimeout(() => { this.sweep().catch((e: Error) => this.logger.error(`trial sweep failed: ${e.message}`)); }, 15_000).unref();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async get(id: string) {
    const t = await this.row(this.db, id);
    const [free] = await this.db.query<{ included_features: string[] }>(`SELECT included_features FROM app.plans WHERE code = $1`, [FREE_PLAN]);
    return this.view(t, free?.included_features ?? []);
  }

  /** Start a new trial or change the current one (end date by days from now or an exact date; grace; features). */
  async setTrial(id: string, input: { days?: number; endsAt?: string; graceDays?: number; features?: string[]; reason: string }) {
    const actor = currentActor();
    return this.db.tx(async (tx) => {
      const before = await this.row(tx, id, true);
      if (!['trial', 'active'].includes(before.status)) {
        throw new Api_Error(HttpStatus.CONFLICT, 'INVALID_STATUS_CHANGE', `A ${before.status} station cannot be put on trial`);
      }
      if (before.status === 'active' && before.trial_outcome === 'paid') {
        throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_SUBSCRIBED', 'This station already pays for a plan');
      }
      const endsAt = input.endsAt ? new Date(input.endsAt) : input.days !== undefined ? new Date(Date.now() + input.days * 86_400_000) : before.trial_ends_at;
      if (!endsAt || Number.isNaN(endsAt.getTime())) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TRIAL_END_REQUIRED', 'Choose how long the trial runs');
      if (endsAt.getTime() <= Date.now()) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TRIAL_END_IN_PAST', 'The trial end must be in the future');
      if (endsAt.getTime() > Date.now() + 180 * 86_400_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TRIAL_TOO_LONG', 'A trial can last at most 180 days');
      const features = input.features ? await this.checkFeatures(tx, input.features) : null;
      await tx.query(
        `UPDATE app.tenants SET status = 'trial', trial_started_at = coalesce(trial_started_at, now()), trial_ends_at = $2,
                trial_grace_days = coalesce($3, trial_grace_days), features = coalesce($4, features), trial_ended_at = NULL, trial_outcome = NULL,
                -- reminders already sent for days that are still ahead are sent again
                trial_reminders = '{}'
          WHERE id = $1`, [id, endsAt, input.graceDays ?? null, features]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: before.status === 'trial' ? 'station.trial_change' : 'station.trial_start',
        targetType: 'station', targetId: id, tenantId: id, ip: actor.ip,
        details: { reason: input.reason,
          before: { endsAt: before.trial_ends_at ? new Date(before.trial_ends_at).toISOString() : null, graceDays: before.trial_grace_days, features: before.features },
          after: { endsAt: endsAt.toISOString(), graceDays: input.graceDays ?? before.trial_grace_days, features: features ?? before.features } } });
      return this.view(await this.row(tx, id), await this.freeFeatures(tx));
    });
  }

  /** End the trial now: to the Free plan, or straight to a paid plan (the station subscribed). */
  async endTrial(id: string, input: { to: 'free' | 'paid'; planCode?: string; features?: string[]; reason: string }) {
    const actor = currentActor();
    return this.db.tx(async (tx) => {
      const before = await this.row(tx, id, true);
      if (input.to === 'paid') {
        if (!['trial', 'active'].includes(before.status)) {
          throw new Api_Error(HttpStatus.CONFLICT, 'INVALID_STATUS_CHANGE', `A ${before.status} station cannot be converted`);
        }
        const code = input.planCode ?? before.plan_code;
        if (code === FREE_PLAN) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLAN_NOT_PAID', 'Choose a paid plan');
        const [plan] = (await tx.query<{ id: string }>(`SELECT id FROM app.plans WHERE code = $1 AND is_active`, [code])).rows;
        if (!plan) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLAN_NOT_FOUND', 'Unknown plan');
        const features = input.features ? await this.checkFeatures(tx, input.features) : before.features;
        await tx.query(
          `UPDATE app.tenants SET status = 'active', plan_id = $2, features = $3, trial_ended_at = coalesce(trial_ended_at, now()), trial_outcome = 'paid'
            WHERE id = $1`, [id, plan.id, features]);
        await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'station.trial_converted', targetType: 'station',
          targetId: id, tenantId: id, ip: actor.ip, details: { reason: input.reason, plan: code, features, fromPlan: before.plan_code } });
      } else {
        if (before.status !== 'trial') throw new Api_Error(HttpStatus.CONFLICT, 'NOT_IN_TRIAL', 'This station is not in a trial');
        await this.moveToFree(tx, before, input.reason, actor.id, actor.email, actor.ip);
      }
      return this.view(await this.row(tx, id), await this.freeFeatures(tx));
    });
  }

  /** Reminders + moving ended trials to the Free plan. Safe to run often and from several processes. */
  async sweep(now = new Date()): Promise<{ reminded: number; moved: number }> {
    const due = await this.db.query<Trial_Row>(`${TRIAL_SELECT} WHERE t.status = 'trial' AND t.trial_ends_at IS NOT NULL
                                                  AND t.trial_ends_at < now() + interval '8 days'`);
    let reminded = 0; let moved = 0;
    for (const t of due) {
      if (trialPhase(t, now) === 'ended') {
        const done = await this.db.tx(async (tx) => {
          const fresh = await this.row(tx, t.id, true);
          if (trialPhase(fresh, now) !== 'ended') return false;
          await this.moveToFree(tx, fresh, 'trial and grace period ended', null, 'system', null);
          return true;
        });
        if (done) { moved++; await this.notify(t, 'ended').catch(() => undefined); }
        continue;
      }
      const left = Math.max(0, trialDaysLeft(t, now) ?? 0);
      // the closest reminder point at or after today (5 days left -> the "7 days" reminder, if it was not sent yet)
      const step = Math.min(...REMINDER_DAYS.filter((d) => d >= left));
      if (!Number.isFinite(step) || t.trial_reminders.includes(step)) continue;
      // claim the reminder first (another process may run the same sweep), then send
      const claimed = await this.db.query(`UPDATE app.tenants SET trial_reminders = array_append(trial_reminders, $2)
                                            WHERE id = $1 AND status = 'trial' AND NOT ($2 = ANY(trial_reminders)) RETURNING id`, [t.id, step]);
      if (!claimed.length) continue;
      await this.notify(t, step === 0 ? 'grace' : 'reminder', left).catch((e: Error) => this.logger.warn(`trial reminder ${t.station_code}: ${e.message}`));
      reminded++;
    }
    if (reminded || moved) this.logger.log(`trial sweep: ${reminded} reminder(s), ${moved} station(s) moved to the Free plan`);
    return { reminded, moved };
  }

  /* ========================================================================================== internals */

  private async moveToFree(tx: PoolClient, t: Trial_Row, reason: string, actorId: string | null, actorEmail: string, ip: string | null) {
    const [free] = (await tx.query<{ id: string; included_features: string[] }>(`SELECT id, included_features FROM app.plans WHERE code = $1`, [FREE_PLAN])).rows;
    if (!free) throw new Api_Error(HttpStatus.CONFLICT, 'FREE_PLAN_MISSING', 'The Free plan does not exist');
    await tx.query(
      `UPDATE app.tenants SET status = 'active', plan_id = $2, features = $3, trial_ended_at = now(), trial_outcome = 'free' WHERE id = $1`,
      [t.id, free.id, free.included_features]);
    await this.audit.record(tx, { actorId, actorEmail, action: 'station.trial_ended', targetType: 'station', targetId: t.id, tenantId: t.id,
      ip, details: { reason, fromPlan: t.plan_code, hiddenFeatures: t.features.filter((f) => !free.included_features.includes(f)) } });
  }

  private async notify(t: Trial_Row, kind: 'reminder' | 'grace' | 'ended', daysLeft = 0) {
    const ar = t.default_locale !== 'en';
    const to = t.owner_email ?? t.contact_email;
    const text = ar ? {
      reminder: `تنتهي الفترة التجريبية لمحطة «${t.display_name}» على ورشتك خلال ${daysLeft} ${daysLeft === 1 ? 'يوم' : 'أيام'}. اختر باقة لتستمر جميع المزايا.`,
      grace: `انتهت الفترة التجريبية لمحطة «${t.display_name}». لديك ${t.trial_grace_days} أيام إضافية قبل الانتقال إلى الباقة المجانية.`,
      ended: `انتقلت محطة «${t.display_name}» إلى الباقة المجانية. بياناتك محفوظة، والمزايا الأخرى ستعود فور الاشتراك.`,
    }[kind] : {
      reminder: `The Warshtek trial for "${t.display_name}" ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Choose a plan to keep every feature.`,
      grace: `The trial for "${t.display_name}" has ended. You have ${t.trial_grace_days} more days before the station moves to the Free plan.`,
      ended: `"${t.display_name}" is now on the Free plan. Your data is safe, and the other features come back as soon as you subscribe.`,
    }[kind];
    const title = ar ? 'الفترة التجريبية' : 'Your trial';
    if (to) {
      const align = ar ? 'right' : 'left';
      const rows = `<tr><td style="font-size:20px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px" align="${align}">${esc(text)}</td></tr>`;
      await sendMessage({ channel: 'email', to, template: 'trial_notice', locale: ar ? 'ar' : 'en', subject: `Warshtek · ${title}`, text,
        html: brandedLayout({ locale: ar ? 'ar' : 'en', preheader: text, title, rows, footerNote: 'Warshtek · ورشتك' }), inlineImages: [] });
    } else if (t.contact_phone) {
      await sendMessage({ channel: 'sms', to: t.contact_phone, template: 'trial_notice', locale: ar ? 'ar' : 'en', text });
    }
  }

  private view(t: Trial_Row, freeFeatures: string[]) {
    const phase = trialPhase(t);
    return {
      stationId: t.id, status: t.status, plan: t.plan_code, phase,
      startedAt: t.trial_started_at, endsAt: t.trial_ends_at, graceDays: t.trial_grace_days, graceEndsAt: graceEndsAt(t),
      daysLeft: trialDaysLeft(t), endedAt: t.trial_ended_at, outcome: t.trial_outcome, remindersSent: t.trial_reminders,
      features: t.features,
      // what the station keeps after the trial (the Free plan) and what will be hidden
      freeFeatures, hiddenAfterTrial: t.features.filter((f) => !freeFeatures.includes(f)),
    };
  }

  private async row(db: Platform_Db | PoolClient, id: string, lock = false): Promise<Trial_Row> {
    const sql = `${TRIAL_SELECT} WHERE t.id = $1${lock ? ' FOR UPDATE OF t' : ''}`;
    const rows = db instanceof Platform_Db ? await db.query<Trial_Row>(sql, [id]) : (await db.query<Trial_Row>(sql, [id])).rows;
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Station not found');
    return rows[0];
  }

  private async freeFeatures(tx: PoolClient) {
    return (await tx.query<{ included_features: string[] }>(`SELECT included_features FROM app.plans WHERE code = $1`, [FREE_PLAN])).rows[0]?.included_features ?? [];
  }

  private async checkFeatures(tx: PoolClient, codes: string[]): Promise<string[]> {
    const wanted = [...new Set(codes)];
    const { rows } = await tx.query<{ code: string }>(`SELECT code FROM app.plan_features WHERE is_active AND code = ANY($1::text[]) ORDER BY sort_order, code`, [wanted]);
    const unknown = wanted.filter((c) => !rows.some((r) => r.code === c));
    if (unknown.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FEATURE_NOT_FOUND', `Unknown feature: ${unknown.join(', ')}`);
    return rows.map((r) => r.code);
  }
}

const TRIAL_SELECT = `
  SELECT t.id, t.display_name, t.station_code, t.status::text AS status, t.default_locale, t.trial_started_at, t.trial_ends_at, t.trial_grace_days,
         t.trial_ended_at, t.trial_outcome, t.trial_reminders, t.features, p.code AS plan_code, t.owner_email, t.contact_email::text AS contact_email,
         t.contact_phone
    FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id`;
