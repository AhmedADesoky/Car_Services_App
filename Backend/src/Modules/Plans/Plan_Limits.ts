import { HttpStatus, Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { DB_ACQUISITION_TIMEOUT_MS, DB_UUID, inTenantTransaction } from '../../Common/Database/Db_Client';
import { verifiedDatabaseOptions, verifyRuntimeLogin } from '../../Common/Database/Db_Ssl';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { MAX_PLATE_SCAN_COUNT, Plan_Quantity, Plate_Scan_Quota } from '../../Common/Plans/Plate_Scan_Quota';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

const METERING_LOCK_NAMESPACE = 1886151028;
const PLAN_LIMIT_LOCK_NAMESPACE = 1886151029;

const verifyMeteringLogin = verifyRuntimeLogin('usage_rw');

type Plan_Feature = 'workers' | 'branches' | 'custom_roles' | 'import';
type Plan_Transaction = Pick<PoolClient, 'query' | 'getTransactionStatus'>;

interface Plate_Scan_Consumption {
  period: string;
  plateScans: number;
}

interface Plan_Limits_Data {
  active: boolean;
  limits: unknown;
}

function configuredPlateLimit(limits: unknown): number | null {
  if (limits && typeof limits === 'object' && Object.hasOwn(limits, 'plate_scans_month')) {
    const limit = Plate_Scan_Quota.safeParse((limits as Record<string, unknown>).plate_scans_month);
    if (limit.success) return limit.data;
  }

  throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PLAN_LIMIT_UNAVAILABLE', 'Plate scan quota is unavailable');
}

function planLimitUnavailable(): Api_Error {
  return new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PLAN_LIMIT_UNAVAILABLE', 'Plan configuration is unavailable');
}

function meteringUnavailable(): Api_Error {
  return new Api_Error(
    HttpStatus.SERVICE_UNAVAILABLE,
    'METERING_UNAVAILABLE',
    'Plate scan metering is temporarily unavailable',
  );
}

async function lockPlanQuantity(db: Plan_Transaction, tenantId: string): Promise<void> {
  const {
    rows: [settings],
  } = await db.query<{ milliseconds: number }>(
    "SELECT setting::int AS milliseconds FROM pg_catalog.pg_settings WHERE name = 'lock_timeout'",
  );
  const capWait = settings.milliseconds === 0 || settings.milliseconds > 2000;
  if (capWait) await db.query("SELECT pg_catalog.set_config('lock_timeout', '2s', true)");
  try {
    await db.query('SELECT pg_catalog.pg_advisory_xact_lock($1, pg_catalog.hashtext($2::uuid::text))', [
      PLAN_LIMIT_LOCK_NAMESPACE,
      tenantId,
    ]);
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') throw planLimitUnavailable();
    throw error;
  }
  if (capWait) await db.query("SELECT pg_catalog.set_config('lock_timeout', $1, true)", [`${settings.milliseconds}ms`]);
}

@Injectable()
export class Plan_Limits implements OnModuleDestroy {
  private readonly pool?: Pool;

  constructor(@Inject(APP_CONFIG) config: App_Config) {
    if (config.METERING_DATABASE_URL) {
      this.pool = new Pool({
        ...verifiedDatabaseOptions(config.METERING_DATABASE_URL),
        max: config.DB_POOL_MAX,
        connectionTimeoutMillis: DB_ACQUISITION_TIMEOUT_MS,
        idleTimeoutMillis: 30_000,
      });

      const logger = new Logger(Plan_Limits.name);

      this.pool.on('error', () => logger.warn('An idle metering connection was lost'));
    }
  }

  /**
   * Checks a tenant's plan entitlement before creating a protected resource.
   *
   * The caller inserts in this same READ COMMITTED tenant transaction.
   * A distinct count statement after taking the advisory lock sees the prior writer's commit.
   */
  async assert(db: Plan_Transaction, tenantId: string, feature: Plan_Feature): Promise<void> {
    const context = currentTenant();
    if (context.restricted || !DB_UUID.test(tenantId) || context.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
      throw new Api_Error(
        HttpStatus.FORBIDDEN,
        'SCOPE_NOT_ALLOWED',
        'Plan checks require a full session for this station',
      );
    }
    if (db.getTransactionStatus() !== 'T') throw new Error('Plan checks require an active tenant transaction');
    const {
      rows: [transaction],
    } = await db.query<{ valid: boolean }>(
      `SELECT app.current_tenant_id() = $1::uuid
          AND pg_catalog.current_setting('transaction_isolation') = 'read committed' AS valid`,
      [tenantId],
    );
    if (!transaction?.valid) throw new Error('Plan checks require a matching READ COMMITTED tenant transaction');

    if (feature === 'workers' || feature === 'branches') await lockPlanQuantity(db, tenantId);

    const {
      rows: [plan],
    } = await db.query<Plan_Limits_Data>(
      `SELECT t.status IN ('trial', 'active') AS active, p.limits
         FROM app.tenants t
         LEFT JOIN app.plans p ON p.id = t.plan_id
        WHERE t.id = $1`,
      [tenantId],
    );

    if (!plan?.active) throw new Api_Error(HttpStatus.FORBIDDEN, 'TENANT_INACTIVE', 'Station is inactive');
    if (!plan.limits || typeof plan.limits !== 'object' || Array.isArray(plan.limits)) {
      throw planLimitUnavailable();
    }

    const limits = plan.limits as Record<string, unknown>;

    if (!Object.hasOwn(limits, feature)) {
      throw planLimitUnavailable();
    }

    // Boolean entitlements.
    if (feature === 'custom_roles' || feature === 'import') {
      const allowed = limits[feature];

      if (typeof allowed !== 'boolean') {
        throw planLimitUnavailable();
      }

      if (!allowed) {
        throw new Api_Error(
          HttpStatus.PAYMENT_REQUIRED,
          'PLAN_LIMIT_REACHED',
          `The ${feature} feature is not included in this plan`,
        );
      }

      return;
    }

    // Numeric quotas: null explicitly means unlimited.
    const quota = Plan_Quantity.safeParse(limits[feature]);
    if (!quota.success) throw planLimitUnavailable();
    const limit = quota.data;

    if (limit === null) {
      return;
    }

    let countQuery: string;

    if (feature === 'workers') {
      countQuery = `
        SELECT count(*) >= $2 AS reached
          FROM app.users
         WHERE tenant_id = $1 AND status IN ('active', 'invited')
      `;
    } else {
      countQuery = `
        SELECT count(*) >= $2 AS reached
          FROM app.branches
         WHERE tenant_id = $1 AND is_active
      `;
    }

    const {
      rows: [result],
    } = await db.query<{ reached: boolean }>(countQuery, [tenantId, limit]);

    if (result.reached) {
      throw new Api_Error(
        HttpStatus.PAYMENT_REQUIRED,
        'PLAN_LIMIT_REACHED',
        `The ${feature} limit for this plan has been reached`,
      );
    }
  }

  /**
   * The caller must reuse the same durable operation ID on retry.
   * Only a committed charge creates a receipt.
   */
  async consumePlateScan(operationId: string): Promise<Plate_Scan_Consumption> {
    const { tenantId, restricted } = currentTenant();

    if (restricted) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'SCOPE_NOT_ALLOWED', 'Finish account setup first');
    }

    if (!DB_UUID.test(operationId)) {
      throw new Error('Invalid plate scan operation id');
    }

    if (!this.pool) {
      throw meteringUnavailable();
    }

    try {
      return await inTenantTransaction(this.pool, tenantId, async (db) => {
        await verifyMeteringLogin(db);

        await db.query("SELECT pg_catalog.set_config('lock_timeout', '2s', true)");

        // Serialize replay checks and counter updates per tenant.
        await db.query('SELECT pg_catalog.pg_advisory_xact_lock($1, pg_catalog.hashtext($2::uuid::text))', [
          METERING_LOCK_NAMESPACE,
          tenantId,
        ]);

        const {
          rows: [plan],
        } = await db.query<{
          limits: unknown;
          period: string;
        }>(
          `SELECT p.limits,
                  to_char(
                    date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC'),
                    'YYYY-MM-DD'
                  ) AS period
             FROM app.tenants t
             JOIN app.plans p ON t.plan_id = p.id
            WHERE t.id = $1
              AND t.status IN ('trial', 'active')`,
          [tenantId],
        );

        if (!plan) {
          throw new Api_Error(HttpStatus.FORBIDDEN, 'TENANT_INACTIVE', 'Station is inactive');
        }

        const {
          rows: [receipt],
        } = await db.query<Plate_Scan_Consumption>(
          `SELECT to_char(period, 'YYYY-MM-DD') AS period,
                  plate_scans AS "plateScans"
             FROM app.plate_scan_consumptions
            WHERE tenant_id = $1
              AND operation_id = $2`,
          [tenantId, operationId],
        );

        if (receipt) {
          return receipt;
        }

        const limit = configuredPlateLimit(plan.limits);

        const {
          rows: [usage],
        } = await db.query<Plate_Scan_Consumption>(
          `INSERT INTO app.tenant_usage
             (tenant_id, period, plate_scans)
           VALUES ($1, $2, 1)
           ON CONFLICT (tenant_id, period)
           DO UPDATE SET
             plate_scans = tenant_usage.plate_scans + 1
           WHERE tenant_usage.plate_scans < COALESCE($3::integer, $4::integer)
           RETURNING
             to_char(period, 'YYYY-MM-DD') AS period,
             plate_scans AS "plateScans"`,
          [tenantId, plan.period, limit, MAX_PLATE_SCAN_COUNT],
        );

        if (!usage) {
          throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_REACHED', 'Monthly plate scan quota reached');
        }

        await db.query(
          `INSERT INTO app.plate_scan_consumptions
             (tenant_id, operation_id, period, plate_scans)
           VALUES ($1, $2, $3, $4)`,
          [tenantId, operationId, usage.period, usage.plateScans],
        );

        return usage;
      });
    } catch (error) {
      if (error instanceof Api_Error) {
        throw error;
      }

      throw meteringUnavailable();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
