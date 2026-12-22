/**
 * Station_Grants.spec.ts - the station role (app_rw) reaches only station data (row-level security) and a short
 * allow-list of shared, non-secret tables. Company-only tables and functions stay out of its reach, so a bug or an
 * injection in the station API cannot read the AI-data key, write staff 2-step codes or change plan prices.
 */
import 'dotenv/config';
import { Client } from 'pg';

const ready = !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;

/** Tables without row-level security that the station API may use, and what it may do with them. */
const ALLOWED: Record<string, string> = {
  permissions: 'SELECT',        // permission catalogue
  plans: 'SELECT',              // plan catalogue
  plan_features: 'SELECT',      // feature catalogue and prices
  station_requests: 'INSERT',   // public "request a station" form
};
const COMPANY_FUNCTIONS = ['platform_ai_donors', 'platform_training_jobs', 'platform_tenant_counts', 'erase_station_security_rows'];

describeDb('station role grants', () => {
  let db: Client;
  beforeAll(async () => {
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    db = new Client(migrationConfig());
    await db.connect();
  });
  afterAll(async () => { await db?.end(); });

  it('every table with a tenant_id that app_rw can reach has row-level security forced', async () => {
    const { rows } = await db.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'app' AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
          AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
          AND (has_table_privilege('app_rw', c.oid, 'SELECT') OR has_table_privilege('app_rw', c.oid, 'UPDATE')
               OR has_table_privilege('app_rw', c.oid, 'DELETE'))`);
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('app_rw has no rights on tables without row-level security beyond the allow-list', async () => {
    const { rows } = await db.query<{ table_name: string; p: string }>(
      `SELECT g.table_name, string_agg(g.privilege_type, ',' ORDER BY g.privilege_type) p
         FROM information_schema.role_table_grants g
         JOIN pg_class c ON c.relname = g.table_name JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'app'
        WHERE g.table_schema = 'app' AND g.grantee = 'app_rw' AND c.relkind = 'r' AND NOT c.relrowsecurity
        GROUP BY g.table_name ORDER BY 1`);
    const extra = rows.filter((r) => ALLOWED[r.table_name] !== r.p).map((r) => `${r.table_name}: ${r.p}`);
    expect(extra).toEqual([]);
  });

  it('app_rw cannot run company-only functions', async () => {
    const { rows } = await db.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = ANY($1) AND has_function_privilege('app_rw', p.oid, 'EXECUTE')`, [COMPANY_FUNCTIONS]);
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});
