import { PoolClient } from 'pg';
import { Crypto_Service } from './Crypto_Service';

export const PHONE_PURPOSE = 'user.phone';

export function normalPhone(phone: string): string {
  return phone.replace(/[^\d+]/g, '');
}

/** A person's phone number at rest: encrypted with the station key + a keyed hash for lookups (never plain text). */
export async function phoneColumns(crypto: Crypto_Service, db: PoolClient, tenantId: string, userId: string, phone: string) {
  const normal = normalPhone(phone);
  return {
    phone_e164: await crypto.encrypt(db, tenantId, normal, `${PHONE_PURPOSE}:${userId}`),
    phone_hash: await crypto.blindIndex(db, tenantId, 'phone', normal),
  };
}

export function openPhone(crypto: Crypto_Service, db: PoolClient, tenantId: string, userId: string, blob: Buffer): Promise<string> {
  return crypto.decrypt(db, tenantId, blob, `${PHONE_PURPOSE}:${userId}`);
}
