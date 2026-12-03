import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { currentTenant } from '../Tenant_Context/Tenant_Store';
import { dbSslOptions } from './Db_Ssl';

/** Retries ONLY acquiring a connection (no SQL sent yet, so nothing can run twice). Supavisor can briefly refuse under load. */
export async function connectWithRetry(pool: Pool, attempts = 3): Promise<PoolClient> {
  for (let i = 1; ; i++) {
    try {
      return await pool.connect();
    } catch (error) {
      if (i >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150 * i));
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The open transaction of an idempotent request (see requestTransaction). */
const requestTx = new AsyncLocalStorage<{ client: PoolClient; tenantId: string; depth: number }>();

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
      connectionString: config.DATABASE_URL,
      max: config.DB_POOL_MAX,
      ssl: dbSslOptions(),
      // Supavisor transaction mode: no session state survives between transactions.
      idleTimeoutMillis: 30_000,
    });
  }

  /** Run fn in a transaction bound to an explicit tenant (used by login / bind before a JWT exists). */
  async withTenant<T>(tenantId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!UUID_RE.test(tenantId)) throw new Error('Invalid tenant id');
    const client = await connectWithRetry(this.pool);
    try {
      // One round trip: the id was validated against UUID_RE above, so inlining it is safe.
      await client.query(`BEGIN; SELECT set_config('app.tenant_id', '${tenantId.toLowerCase()}', true)`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Run fn in the tenant of the current request (from the JWT).
   * Inside an idempotent request (see Idempotency_Interceptor) every call shares the REQUEST transaction, so the
   * business change and the stored response commit together; each call gets a savepoint, so an error inside fn
   * still undoes only fn's own work, exactly as a separate transaction would.
   */
  async inCurrentTenant<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const tenantId = currentTenant().tenantId;
    const shared = requestTx.getStore();
    if (!shared || shared.tenantId !== tenantId) return this.withTenant(tenantId, fn);
    const savepoint = `sp_${++shared.depth}`;
    await shared.client.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await fn(shared.client);
      await shared.client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await shared.client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
      throw error;
    }
  }

  /**
   * One transaction for a whole request: fn runs inside it and every inCurrentTenant() call made while fn runs
   * (in the same async context) joins it. Commits when fn resolves, rolls back when it throws.
   */
  requestTransaction<T>(tenantId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
    return this.withTenant(tenantId, (client) => requestTx.run({ client, tenantId, depth: 0 }, () => fn(client)));
  }

  /** Platform-level read (no tenant) - only platform tables such as app.tenants / app.plans are readable. */
  async platformQuery<R extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<R[]> {
    const result = await this.pool.query<R>(sql, params);
    return result.rows;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
