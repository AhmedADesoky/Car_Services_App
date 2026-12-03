import { createHash } from 'crypto';

/** Deterministic JSON (sorted keys) so a hash can be recomputed exactly when verifying. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter((k) => object[k] !== undefined).sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(object[k])}`).join(',')}}`;
}

/** Next link of a tamper-evident chain: sha256(previous hash + canonical body). */
export function chainHash(prevHash: string, body: unknown): string {
  return createHash('sha256').update(prevHash + canonicalJson(body)).digest('hex');
}

export const sha256Hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
