import { Injectable, Logger } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'crypto';
import { PoolClient } from 'pg';

/**
 * Per-station encryption (SEC-04), envelope style:
 *   master key (KEK, STATION_SECRETS_KEY today -> cloud KMS later) wraps one data key (DEK) per station;
 *   the DEK encrypts that station's secrets (2FA secrets, phone numbers, outbox messages) with AES-256-GCM.
 * A leaked database dump is useless without the master key, and one station's key never opens another's data.
 *
 * Ciphertext: "K1" | key version (uint16) | IV (12) | tag (16) | body.   AAD = "<tenantId>:<purpose>".
 * Every call takes the caller's DB client: the key row is read under that station's RLS context.
 */
const MAGIC = Buffer.from('K1');
const KEK_ID = 'env:STATION_SECRETS_KEY:v1';
const CACHE_MS = 10 * 60_000;

interface Station_Keys { active: number; keys: Map<number, Buffer>; loadedAt: number }

export function masterKeyFromEnv(): Buffer {
  const key = Buffer.from(process.env.STATION_SECRETS_KEY ?? '', 'base64');
  if (key.length === 32) return key;
  if (process.env.NODE_ENV === 'production') throw new Error('STATION_SECRETS_KEY (32 bytes, base64) is required in production');
  new Logger('Crypto_Service').warn('STATION_SECRETS_KEY missing: using a development-only master key');
  return createHash('sha256').update('development-only-station-secrets-key').digest();
}

@Injectable()
export class Crypto_Service {
  private readonly kek = masterKeyFromEnv();
  private readonly cache = new Map<string, Station_Keys>();

  /** Creates the station's first key if it has none (station creation; lazily for older stations). */
  async ensureKey(db: PoolClient, tenantId: string): Promise<void> {
    const dek = randomBytes(32);
    await db.query(
      `INSERT INTO app.tenant_keys (tenant_id, version, wrapped_key, kek_id) VALUES ($1, 1, $2, $3) ON CONFLICT DO NOTHING`,
      [tenantId, this.wrap(tenantId, 1, dek), KEK_ID]);
  }

  async encrypt(db: PoolClient, tenantId: string, plain: string | Buffer, purpose: string): Promise<Buffer> {
    const keys = await this.keysFor(db, tenantId);
    const version = keys.active;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keys.keys.get(version)!, iv);
    cipher.setAAD(Buffer.from(`${tenantId}:${purpose}`));
    const body = Buffer.concat([cipher.update(typeof plain === 'string' ? Buffer.from(plain, 'utf8') : plain), cipher.final()]);
    const header = Buffer.alloc(4);
    MAGIC.copy(header, 0);
    header.writeUInt16BE(version, 2);
    return Buffer.concat([header, iv, cipher.getAuthTag(), body]);
  }

  async decrypt(db: PoolClient, tenantId: string, blob: Buffer, purpose: string): Promise<string> {
    if (!Crypto_Service.isSealed(blob)) throw new Error('Not a station-key ciphertext');
    const version = blob.readUInt16BE(2);
    let keys = await this.keysFor(db, tenantId);
    if (!keys.keys.has(version)) {                     // rotated since we cached it
      this.cache.delete(tenantId);
      keys = await this.keysFor(db, tenantId);
    }
    const key = keys.keys.get(version);
    if (!key) throw new Error('Unknown station key version');
    const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
    decipher.setAAD(Buffer.from(`${tenantId}:${purpose}`));
    decipher.setAuthTag(blob.subarray(16, 32));
    return Buffer.concat([decipher.update(blob.subarray(32)), decipher.final()]).toString('utf8');
  }

  /** Keyed hash for lookups and code checks (phone number search, reset codes): deterministic per station. */
  async blindIndex(db: PoolClient, tenantId: string, purpose: string, value: string): Promise<string> {
    const keys = await this.keysFor(db, tenantId);
    const indexKey = Buffer.from(hkdfSync('sha256', keys.keys.get(1) ?? keys.keys.get(keys.active)!, Buffer.from(tenantId),
      Buffer.from(`blind-index:${purpose}`), 32));
    return createHmac('sha256', indexKey).update(value).digest('hex');
  }

  static isSealed(blob: Buffer | null | undefined): boolean {
    return !!blob && blob.length > 32 && blob.subarray(0, 2).equals(MAGIC);
  }

  static sameHash(a: string, b: string): boolean {
    const x = Buffer.from(a, 'hex');
    const y = Buffer.from(b, 'hex');
    return x.length === y.length && timingSafeEqual(x, y);
  }

  /* -------------------------------------------------------------------------------- internals */

  private async keysFor(db: PoolClient, tenantId: string): Promise<Station_Keys> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.loadedAt < CACHE_MS) return cached;
    let { rows } = await db.query<{ version: number; wrapped_key: Buffer; status: string }>(
      `SELECT version, wrapped_key, status FROM app.tenant_keys WHERE tenant_id = $1 ORDER BY version`, [tenantId]);
    if (!rows.length) {
      await this.ensureKey(db, tenantId);
      ({ rows } = await db.query(`SELECT version, wrapped_key, status FROM app.tenant_keys WHERE tenant_id = $1 ORDER BY version`, [tenantId]));
    }
    if (!rows.length) throw new Error('Station key unavailable');
    const keys = new Map(rows.map((r) => [r.version, this.unwrap(tenantId, r.version, r.wrapped_key)] as const));
    const active = Math.max(...rows.filter((r) => r.status === 'active').map((r) => r.version), rows[rows.length - 1].version);
    const entry = { active, keys, loadedAt: Date.now() };
    this.cache.set(tenantId, entry);
    return entry;
  }

  private wrap(tenantId: string, version: number, dek: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.kek, iv);
    cipher.setAAD(Buffer.from(`tenant-key:${tenantId}:${version}`));
    const body = Buffer.concat([cipher.update(dek), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  private unwrap(tenantId: string, version: number, wrapped: Buffer): Buffer {
    const decipher = createDecipheriv('aes-256-gcm', this.kek, wrapped.subarray(0, 12));
    decipher.setAAD(Buffer.from(`tenant-key:${tenantId}:${version}`));
    decipher.setAuthTag(wrapped.subarray(12, 28));
    return Buffer.concat([decipher.update(wrapped.subarray(28)), decipher.final()]);
  }
}
