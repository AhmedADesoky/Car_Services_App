import type { Plan, Plan_Feature } from './Types';

/** KWD has 3 decimals (fils). */
export const money = (value: number | string, currency = 'KWD') =>
  `${Number(value).toLocaleString('en-US', { minimumFractionDigits: currency === 'KWD' ? 3 : 2, maximumFractionDigits: 3 })} ${currency}`;

/** Monthly price of a subscription = plan base price + the price of each chosen feature. */
export function monthlyTotal(plan: Plan | undefined, features: Plan_Feature[], chosen: string[]): number {
  const extra = features.filter((f) => chosen.includes(f.code)).reduce((sum, f) => sum + Number(f.price_monthly), 0);
  return Math.round(((plan ? Number(plan.price_monthly) : 0) + extra) * 1000) / 1000;
}

/** A feature that needs a plan limit (e.g. "own AI model" needs fine_tune) is only offered on plans that enable it. */
export const featureAllowed = (feature: Plan_Feature, plan: Plan | undefined) => !feature.needs_limit || !!plan?.limits[feature.needs_limit];

/** The smallest active plan that fits the station's size (workers + branches). */
export function suggestPlan(plans: Plan[], workers: number, branches: number): Plan | undefined {
  const fits = (limit: unknown, n: number) => limit === null || limit === undefined || Number(limit) >= n;
  return plans.filter((p) => p.is_active && fits(p.limits.workers, workers) && fits(p.limits.branches, branches))
    .sort((a, b) => a.sort_order - b.sort_order || Number(a.price_monthly) - Number(b.price_monthly))[0];
}
