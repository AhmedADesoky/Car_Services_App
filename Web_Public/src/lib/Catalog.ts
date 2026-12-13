/**
 * Plans + features, read LIVE from the station API (GET /public/catalog), which reads what the company edits in the
 * Admin Console. Nothing about plans is hard-coded on this website: an admin edit shows here within about a minute.
 */
export interface Catalog_Plan {
  code: string; nameEn: string; nameAr: string; taglineEn: string; taglineAr: string; priceMonthly: number; highlight: boolean;
  limits: { workers: number | null; branches: number | null; plateScansMonth: number | null; fineTune: string | null; customRoles: boolean };
}
export interface Catalog_Feature {
  code: string; nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string; priceMonthly: number; needsLimit: string | null;
}
export interface Catalog { currency: string; plans: Catalog_Plan[]; features: Catalog_Feature[] }

const API = process.env.NEXT_PUBLIC_STATION_API_URL ?? 'http://localhost:3000/v1';

/** Server-side fetch, re-validated every 30 s. null when the API cannot be reached (the page then says so). */
export async function loadCatalog(): Promise<Catalog | null> {
  try {
    const r = await fetch(`${API}/public/catalog`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(5000) });
    return r.ok ? ((await r.json()) as Catalog) : null;
  } catch {
    return null;
  }
}

export const formatPrice = (value: number, currency: string, locale: 'ar' | 'en') =>
  `${value.toLocaleString('en-US', { minimumFractionDigits: currency === 'KWD' ? 3 : 2, maximumFractionDigits: 3 })} ${locale === 'ar' && currency === 'KWD' ? 'د.ك' : currency}`;

/** A feature that needs a plan limit (own AI model needs fine-tuning) is only offered with plans that enable it. */
export const featureAllowed = (f: Catalog_Feature, p: Catalog_Plan | undefined) =>
  !f.needsLimit || (f.needsLimit === 'fine_tune' ? !!p?.limits.fineTune : false);

/** Smallest plan that fits the size the visitor typed. */
export function suggestPlan(plans: Catalog_Plan[], workers: number, branches: number): Catalog_Plan | undefined {
  const fits = (limit: number | null, n: number) => limit === null || limit >= n;
  return plans.find((p) => fits(p.limits.workers, workers) && fits(p.limits.branches, branches));
}

export function monthlyTotal(plan: Catalog_Plan | undefined, features: Catalog_Feature[], chosen: string[]): number {
  const extra = features.filter((f) => chosen.includes(f.code) && featureAllowed(f, plan)).reduce((s, f) => s + f.priceMonthly, 0);
  return Math.round(((plan?.priceMonthly ?? 0) + extra) * 1000) / 1000;
}

/** "{n}" placeholders in dictionary strings. */
export const fill = (text: string, n: number | string) => text.replace('{n}', String(n));
