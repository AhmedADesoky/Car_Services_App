/**
 * Station trial rules, shared by the station API (access guard, /auth/me) and the company API (trial panel, scheduler).
 *
 *   trial  : status 'trial' and now < trial_ends_at                -> the trial features (tenants.features)
 *   grace  : trial_ends_at <= now < trial_ends_at + grace days      -> still the trial features, with a "choose a plan" warning
 *   ended  : after the grace period                                 -> only the Free plan's features, until the scheduler
 *                                                                     moves the station to the Free plan (status 'active')
 * A station that is not in trial ('active' ...) simply has its own features.
 */
export type Trial_Phase = 'none' | 'trial' | 'grace' | 'ended';

export interface Trial_State { status: string; trial_ends_at: Date | string | null; trial_grace_days: number | null }

const DAY = 86_400_000;

export function trialPhase(t: Trial_State, now = new Date()): Trial_Phase {
  if (t.status !== 'trial' || !t.trial_ends_at) return 'none';
  const ends = new Date(t.trial_ends_at).getTime();
  if (now.getTime() < ends) return 'trial';
  if (now.getTime() < ends + (t.trial_grace_days ?? 0) * DAY) return 'grace';
  return 'ended';
}

/** Whole days left before the trial ends (0 on the last day, negative in grace). */
export function trialDaysLeft(t: Trial_State, now = new Date()): number | null {
  if (t.status !== 'trial' || !t.trial_ends_at) return null;
  return Math.ceil((new Date(t.trial_ends_at).getTime() - now.getTime()) / DAY);
}

/**
 * Paid subscription (after the owner pays an invoice): paid_until is the end of the paid month.
 *   active : more than 7 days left          due   : the last 7 days (renewal invoice + reminders)
 *   grace  : unpaid, within the grace days  ended : only the Free plan's features until the scheduler moves the station
 */
export type Paid_Phase = 'none' | 'active' | 'due' | 'grace' | 'ended';
export interface Paid_State { paid_until: Date | string | null; billing_grace_days: number | null }
export const RENEWAL_NOTICE_DAYS = 7;

export function paidPhase(p: Paid_State, now = new Date()): Paid_Phase {
  if (!p.paid_until) return 'none';
  const until = new Date(p.paid_until).getTime();
  if (now.getTime() < until - RENEWAL_NOTICE_DAYS * DAY) return 'active';
  if (now.getTime() < until) return 'due';
  if (now.getTime() < until + (p.billing_grace_days ?? 0) * DAY) return 'grace';
  return 'ended';
}

export function paidDaysLeft(p: Paid_State, now = new Date()): number | null {
  return p.paid_until ? Math.ceil((new Date(p.paid_until).getTime() - now.getTime()) / DAY) : null;
}

export function effectiveFeatures(t: Trial_State & Partial<Paid_State> & { features: string[] }, freeFeatures: string[], now = new Date()): string[] {
  const unpaid = t.status === 'active' && paidPhase({ paid_until: t.paid_until ?? null, billing_grace_days: t.billing_grace_days ?? 0 }, now) === 'ended';
  return trialPhase(t, now) === 'ended' || unpaid ? [...freeFeatures] : [...t.features];
}

export function graceEndsAt(t: Trial_State): Date | null {
  if (!t.trial_ends_at) return null;
  return new Date(new Date(t.trial_ends_at).getTime() + (t.trial_grace_days ?? 0) * DAY);
}
