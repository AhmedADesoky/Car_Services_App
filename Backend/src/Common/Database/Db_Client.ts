import { HttpStatus, Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { currentTenant } from '../Tenant_Context/Tenant_Store';
import { verifiedDatabaseOptions, verifyRuntimeLogin } from './Db_Ssl';

export const DB_ACQUISITION_TIMEOUT_MS = 1000;

/** Retries ONLY acquiring a connection (no SQL sent yet, so nothing can run twice). Supavisor can briefly refuse under load. */
export async function connectWithRetry(pool: Pool, attempts = 3): Promise<PoolClient> {
  for (let i = 1; ; i++) {
    try {
      return await pool.connect();
    } catch {
      if (i >= attempts) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable');
      await new Promise((resolve) => setTimeout(resolve, 150 * i));
    }
  }
}

export const DB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A transaction-local tenant setting works with transaction pooling and is cleared on release. */
export async function inTenantTransaction<T>(pool: Pool, tenantId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  if (!DB_UUID.test(tenantId)) throw new Error('Invalid tenant id');
  const client = await connectWithRetry(pool);
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

/**
 * The ONLY way the API talks to Postgres.
 * Connects as app_rw (NOBYPASSRLS) through the Supabase transaction pooler.
 * Every tenant query runs inside BEGIN ... SET LOCAL app.tenant_id ... COMMIT, so RLS
 * filters rows even if a query forgets a WHERE tenant_id = ... (spec section 3.2).
 */
@Injectable()
export class Db_Client implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: App_Config) {
    this.pool = new Pool({
      ...verifiedDatabaseOptions(config.DATABASE_URL),
      onConnect: verifyRuntimeLogin('app_rw'),
      max: config.DB_POOL_MAX,
      connectionTimeoutMillis: DB_ACQUISITION_TIMEOUT_MS,
      // Supavisor transaction mode: no session state survives between transactions.
      idleTimeoutMillis: 30_000,
    });
    const logger = new Logger(Db_Client.name);
    this.pool.on('error', () => logger.warn('An idle database connection was lost'));
  }

  /** Run fn in a transaction bound to an explicit tenant (used by login / bind before a JWT exists). */
  withTenant<T>(tenantId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
    return inTenantTransaction(this.pool, tenantId, fn);
  }

  /** Run fn in the tenant of the current request (from the JWT). */
  inCurrentTenant<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    return this.withTenant(currentTenant().tenantId, fn);
  }

  /** Platform-level read (no tenant) - only platform tables such as app.tenants / app.plans are readable. */
  async platformQuery<R extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<R[]> {
    const client = await connectWithRetry(this.pool);
    try {
      return (await client.query<R>(sql, params)).rows;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
