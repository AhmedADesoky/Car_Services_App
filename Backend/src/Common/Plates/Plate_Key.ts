/**
 * Kuwaiti plate key - TypeScript port of AI_Models/Common_Utils/Plate_Normalizer.py (same rules, same tests).
 * A private plate is a CODE (1-2 digits, 1-99) and a NUMBER (1-5 digits). The key "CODE-NUMBER" (e.g. "12-34567")
 * is what the station stores and searches: UNIQUE per station.
 */
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EASTERN = '۰۱۲۳۴۵۶۷۸۹';

export function toWesternDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (c) => String(ARABIC_INDIC.indexOf(c) >= 0 ? ARABIC_INDIC.indexOf(c) : EASTERN.indexOf(c)));
}

export function isValidPlate(code: string, number: string): boolean {
  return /^\d{1,2}$/.test(code) && Number(code) >= 1 && Number(code) <= 99 && /^\d{1,5}$/.test(number) && Number(number) > 0;
}

/** Typed / read text -> [code, number] or null. "12 34567", "12-34567", "34567/12", "١٢ ٣٤٥٦٧", "1234567". */
export function parsePlate(text: string, ordered = false): [string, string] | null {
  const groups = toWesternDigits(text ?? '').match(/\d+/g) ?? [];
  let code: string;
  let number: string;
  if (groups.length === 2) {
    [code, number] = ordered || groups[0].length <= groups[1].length ? [groups[0], groups[1]] : [groups[1], groups[0]];
  } else if (groups.length === 1 && groups[0].length > 5) {
    code = groups[0].slice(0, -5);
    number = groups[0].slice(-5);
  } else {
    return null;
  }
  code = code.replace(/^0+/, '') || '0';
  return isValidPlate(code, number) ? [code, number] : null;
}

/** "CODE-NUMBER" or '' when the text is not a valid Kuwaiti plate. */
export function plateKey(text: string): string {
  const p = parsePlate(text);
  return p ? `${p[0]}-${p[1]}` : '';
}

/** Start of a key typed so far ("12-34" or "12 34") for prefix search; null when it is not plate-like. */
export function plateKeyPrefix(text: string): string | null {
  const t = toWesternDigits(text.trim());
  const m = t.match(/^(\d{1,2})\s*[-/ ]\s*(\d{0,5})$/);
  if (!m || Number(m[1]) < 1) return null;
  return `${Number(m[1])}-${m[2]}`;
}

/** Name used for search: lower case, Arabic letter variants unified, diacritics / tatweel removed. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')          // harakat, superscript alef, tatweel
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ').trim();
}

/** Kuwait-first phone normalisation: 8 local digits -> +965..., otherwise E.164. null when not a phone. */
export function normalizePhone(text: string): string | null {
  const t = toWesternDigits(text).replace(/[\s()-]/g, '');
  if (/^[4569]\d{7}$/.test(t)) return `+965${t}`;
  if (/^00[1-9]\d{7,14}$/.test(t)) return `+${t.slice(2)}`;
  if (/^\+965[4569]\d{7}$/.test(t)) return t;
  if (/^\+[1-9]\d{7,14}$/.test(t) && !t.startsWith('+965')) return t;
  return null;
}
