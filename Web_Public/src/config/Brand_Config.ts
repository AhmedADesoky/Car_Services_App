/** The product brand, in ONE place. Warshtek = ورشة (workshop) + tech; ورشتك = "your workshop". */
export const BRAND = {
  name: 'Warshtek',
  nameAr: 'ورشتك',
  domain: 'warshtek.example',
  contactEmail: 'hello@warshtek.example',
} as const;

export const LOCALES = ['ar', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const isLocale = (v: string): v is Locale => (LOCALES as readonly string[]).includes(v);
