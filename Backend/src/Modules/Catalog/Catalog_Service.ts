import { HttpStatus, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DB_UUID } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

interface Price_Resolution {
  branchAvailable: boolean;
  serviceAvailable: boolean;
  retired: boolean;
  price: string | null;
  currency: string | null;
  taxRate: string | null;
}

@Injectable()
export class Catalog_Service {
  /**
   * Resolve a quote inside the caller's tenant transaction. The Orders caller authorizes the
   * service and branch, then persists this price, currency and percentage with its order item.
   */
  async priceAt(
    db: Pick<PoolClient, 'query' | 'getTransactionStatus'>,
    serviceId: string,
    branchId: string | null,
    at: Date,
  ) {
    const { tenantId, restricted } = currentTenant();
    if (restricted) throw new Api_Error(HttpStatus.FORBIDDEN, 'SETUP_REQUIRED', 'Finish account setup first');
    if (!DB_UUID.test(serviceId) || (branchId !== null && !DB_UUID.test(branchId)) || !Number.isFinite(at.getTime())) {
      throw new Api_Error(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Invalid catalog price request');
    }
    if (db.getTransactionStatus() !== 'T') throw new Error('Price resolution requires an active tenant transaction');

    // One statement provides a single snapshot across services, branches, prices and taxes.
    const {
      rows: [quote],
    } = await db.query<Price_Resolution>(
      `SELECT ($3::uuid IS NULL OR EXISTS (
                SELECT FROM app.branches b WHERE b.tenant_id = $1 AND b.id = $3 AND b.is_active
              )) AS "branchAvailable",
              COALESCE(s.is_active, false) AS "serviceAvailable",
              COALESCE(s.retired_at <= $4, false) AS retired,
              p.price::text, p.currency,
              CASE WHEN s.tax_category = 'exempt' THEN '0.00' ELSE tax.rate::text END AS "taxRate"
         FROM (SELECT app.current_tenant_id() AS tenant_id) ctx
         LEFT JOIN app.services s ON s.tenant_id = ctx.tenant_id AND s.id = $2
         LEFT JOIN LATERAL (
           SELECT price, currency FROM app.service_prices
            WHERE tenant_id = s.tenant_id AND service_id = s.id AND (branch_id IS NULL OR branch_id = $3)
              AND effective_from <= $4 AND (effective_to > $4 OR effective_to IS NULL)
            ORDER BY (branch_id IS NOT NULL) DESC
            LIMIT 1
         ) p ON true
         LEFT JOIN LATERAL (
           SELECT rate FROM app.tax_rates
            WHERE tenant_id = s.tenant_id AND tax_category = s.tax_category
              AND effective_from <= $4 AND (effective_to > $4 OR effective_to IS NULL)
         ) tax ON true
        WHERE ctx.tenant_id = $1`,
      [tenantId, serviceId, branchId, at.toISOString()],
    );

    if (!quote) throw new Error('Price resolution requires a matching tenant transaction');
    if (!quote.branchAvailable) throw new Api_Error(HttpStatus.NOT_FOUND, 'BRANCH_NOT_FOUND', 'Branch not found');
    if (quote.retired) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SERVICE_RETIRED', 'Service is retired');
    if (!quote.serviceAvailable) throw new Api_Error(HttpStatus.NOT_FOUND, 'SERVICE_NOT_FOUND', 'Service not found');
    if (quote.price === null || quote.currency === null || quote.taxRate === null) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PRICE_UNAVAILABLE', 'Price or tax is unavailable');
    }

    return { price: quote.price, currency: quote.currency, taxRate: quote.taxRate };
  }
}
