import type { Client } from 'pg';
import { z } from 'zod';
import { Plate_Scan_Quota } from '../../src/Common/Plans/Plate_Scan_Quota';
import {
  assertProvisioningDatabase, assertProvisioningEndpoint, provisioningClient, provisioningInput, Provisioning_Error,
  Provisioning_Target, reportProvisioningFailure,
} from './Platform_Provisioning_Input';

const Plan_Quantity = z.number().int().positive().max(2_147_483_647).nullable();
const Plan_Schema = z.object({
  code: z.enum(['basic', 'pro', 'enterprise']),
  name: z.string().trim().min(1).max(60),
  priceMonthly: z.string().regex(/^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  isActive: z.boolean(),
  limits: z.object({
    branches: Plan_Quantity,
    workers: Plan_Quantity,
    plate_scans_month: Plate_Scan_Quota,
    fine_tune: z.union([z.boolean(), z.enum(['quarterly', 'monthly'])]),
    custom_roles: z.boolean(),
    import: z.boolean(),
  }).strict(),
}).strict();
const Input_Schema = Provisioning_Target.extend({
  plans: z.array(Plan_Schema).length(3),
}).strict();

export async function initializePlanCatalogue(client: Pick<Client, 'query' | 'host' | 'port'>, input: unknown): Promise<number> {
  const parsed = Input_Schema.safeParse(input);
  if (!parsed.success || new Set(parsed.data.plans.map(({ code }) => code)).size !== 3) {
    throw new Provisioning_Error('Provide reviewed values for Basic, Pro and Enterprise exactly once each');
  }
  assertProvisioningEndpoint(client, parsed.data);
  const { plans } = parsed.data;
  // All callers insert in the same order, including when different specifications arrive concurrently.
  const ordered = [...plans].sort((left, right) => left.code.localeCompare(right.code));
  await client.query('BEGIN');
  try {
    await assertProvisioningDatabase(client, parsed.data);
    let inserted = 0;
    for (const plan of ordered) {
      const result = await client.query(
        `INSERT INTO app.plans (code, name, price_monthly, currency, is_active, limits) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (code) DO NOTHING`,
        [plan.code, plan.name, plan.priceMonthly, plan.currency, plan.isActive, JSON.stringify(plan.limits)]);
      inserted += result.rowCount ?? 0;
    }
    await client.query('COMMIT');
    return inserted;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function main(): Promise<void> {
  const input = await provisioningInput();
  const client = provisioningClient(input);
  try {
    await client.connect();
    const inserted = await initializePlanCatalogue(client, input);
    console.log(`Plan catalogue initialized. Added ${inserted} of 3 plans.`);
  } finally {
    await client.end();
  }
}

if (require.main === module) void main().catch(reportProvisioningFailure);
