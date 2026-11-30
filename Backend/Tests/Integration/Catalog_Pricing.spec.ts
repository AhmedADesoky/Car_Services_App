import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';
import { tenantStore } from '../../src/Common/Tenant_Context/Tenant_Store';
import { Catalog_Service } from '../../src/Modules/Catalog/Catalog_Service';

const makeStation = () => ({
  tenant: randomUUID(),
  user: randomUUID(),
  branch: randomUUID(),
  backupBranch: randomUUID(),
  category: randomUUID(),
  service: randomUUID(),
  exempt: randomUUID(),
  retired: randomUUID(),
});
const station = makeStation();
const foreign = makeStation();
const beforeChange = '2026-03-31T23:59:59.999Z';
const change = '2026-04-01T00:00:00.000Z';
const retiredAt = '2026-05-01T00:00:00.000Z';
const yearStart = '2026-01-01T00:00:00.000Z';

async function seedStation(db: Client, owner: typeof station, stationCode: string) {
  await db.query(
    `INSERT INTO app.tenants (id, station_code, legal_name, display_name, plan_id)
     SELECT $1, $2::text::extensions.citext, $2, $2, id FROM app.plans WHERE code = 'basic'`,
    [owner.tenant, stationCode],
  );
  await db.query(
    "INSERT INTO app.users (id, tenant_id, username, display_name, password_hash) VALUES ($1,$2,'owner','Fixture owner','unused')",
    [owner.user, owner.tenant],
  );
  await db.query(
    "INSERT INTO app.branches (id, tenant_id, name) VALUES ($1,$3,'Priced branch'), ($2,$3,'Fallback branch')",
    [owner.branch, owner.backupBranch, owner.tenant],
  );
  await db.query(
    "INSERT INTO app.service_categories (id, tenant_id, name_ar, name_en) VALUES ($1,$2,'تنظيف','Cleaning')",
    [owner.category, owner.tenant],
  );
  await db.query(
    `INSERT INTO app.services (id, tenant_id, category_id, name_ar, name_en, tax_category, retired_at) VALUES
      ($1, $4, $5, 'غسيل', 'Wash', 'standard', NULL),
      ($2, $4, $5, 'فحص', 'Inspection', 'exempt', NULL),
      ($3, $4, $5, 'شمع', 'Wax', 'standard', $6)`,
    [owner.service, owner.exempt, owner.retired, owner.tenant, owner.category, retiredAt],
  );
}

function insertPrice(
  db: Client,
  options: {
    owner?: typeof station;
    service?: string;
    branch?: string;
    amount?: string;
    from?: string;
    to?: string;
  } = {},
) {
  const {
    owner = station,
    service = owner.service,
    branch = null,
    amount = '100.25',
    from = yearStart,
    to = null,
  } = options;
  return db.query(
    `INSERT INTO app.service_prices (tenant_id, service_id, branch_id, price, currency, effective_from, effective_to, set_by)
     VALUES ($1,$2,$3,$4,'EGP',$5,$6,$7)`,
    [owner.tenant, service, branch, amount, from, to, owner.user],
  );
}

function insertTax(db: Client, owner = station, rate = '14.00', from = yearStart, to: string | null = null) {
  return db.query(
    `INSERT INTO app.tax_rates (tenant_id, name, tax_category, rate, effective_from, effective_to, set_by)
     VALUES ($1,'VAT','standard',$2,$3,$4,$5)`,
    [owner.tenant, rate, from, to, owner.user],
  );
}

describe('versioned Station catalog pricing on disposable PostgreSQL', () => {
  const catalog = new Catalog_Service();
  let admin: Client;
  let otherWriter: Client;
  let runtime: Client;
  let platform: Client;
  let usage: Client;

  function inContext<T>(action: () => Promise<T>, restricted = false): Promise<T> {
    return tenantStore.run(
      {
        context: {
          tenantId: station.tenant,
          userId: station.user,
          deviceId: randomUUID(),
          roles: ['owner'],
          permissions: [],
          permissionGrants: [],
          permVersion: 1,
          sessionFamilyId: randomUUID(),
          restricted,
        },
      },
      action,
    );
  }

  async function inTransaction<T>(action: () => Promise<T>, tenant = station.tenant): Promise<T> {
    await runtime.query('BEGIN READ ONLY');
    try {
      await runtime.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenant]);
      return await action();
    } finally {
      await runtime.query('ROLLBACK');
    }
  }

  function price(service: string, branch: string | null, at: string, tenant = station.tenant) {
    return inContext(() => inTransaction(() => catalog.priceAt(runtime, service, branch, new Date(at)), tenant));
  }

  beforeAll(async () => {
    const connect = await createDisposableScenario('catalog_pricing');
    const migration = await connect('migration');
    try {
      await runMigrations(migration, { connectionMode: 'direct' });
    } finally {
      await migration.end();
    }
    admin = await connect('bootstrap');
    otherWriter = await connect('bootstrap');
    runtime = await connect('app');
    platform = await connect('platform');
    usage = await connect('usage');
    await admin.query("INSERT INTO app.plans (code, name) VALUES ('basic','Basic')");
    await seedStation(admin, station, 'PRICEA');
    await seedStation(admin, foreign, 'PRICEB');
    await insertPrice(admin, { to: change });
    await insertPrice(admin, { amount: '112.75', from: change });
    await insertPrice(admin, { branch: station.branch, amount: '82.00', from: change });
    await insertPrice(admin, { service: station.exempt });
    await insertPrice(admin, { service: station.retired });
    await insertPrice(admin, { owner: foreign });
    await insertTax(admin, station, '14.00', yearStart, change);
    await insertTax(admin, station, '15.50', change);
    await insertTax(admin, foreign, '20.00');
  });

  afterAll(async () => {
    await Promise.all([admin?.end(), otherWriter?.end(), runtime?.end(), platform?.end(), usage?.end()]);
  });

  it('uses half-open periods, a branch override, and a general fallback with exact decimals', async () => {
    await expect(price(station.service, station.branch, beforeChange)).resolves.toEqual({
      price: '100.25',
      currency: 'EGP',
      taxRate: '14.00',
    });
    await expect(price(station.service, station.branch, change)).resolves.toEqual({
      price: '82.00',
      currency: 'EGP',
      taxRate: '15.50',
    });
    for (const branch of [null, station.backupBranch]) {
      await expect(price(station.service, branch, change)).resolves.toEqual({
        price: '112.75',
        currency: 'EGP',
        taxRate: '15.50',
      });
    }
    await expect(price(station.exempt, station.branch, change)).resolves.toMatchObject({ taxRate: '0.00' });
  });

  it('preserves historical prices and rejects a retired service from its retirement instant', async () => {
    await expect(price(station.retired, null, change)).resolves.toMatchObject({ price: '100.25' });
    await expect(price(station.retired, null, retiredAt)).rejects.toHaveProperty('code', 'SERVICE_RETIRED');
    await expect(price(station.service, null, '2025-12-15T00:00:00.000Z')).rejects.toHaveProperty(
      'code',
      'PRICE_UNAVAILABLE',
    );
  });

  it('rejects foreign references, missing context, restricted sessions and mismatched tenant transactions', async () => {
    await expect(price(foreign.service, null, change)).rejects.toHaveProperty('code', 'SERVICE_NOT_FOUND');
    await expect(price(station.service, foreign.branch, change)).rejects.toHaveProperty('code', 'BRANCH_NOT_FOUND');
    await expect(price(station.service, null, change, foreign.tenant)).rejects.toThrow(
      'requires a matching tenant transaction',
    );
    await expect(catalog.priceAt(runtime, station.service, null, new Date(change))).rejects.toThrow(
      'No tenant context',
    );
    await expect(
      inContext(() => catalog.priceAt(runtime, station.service, null, new Date(change)), true),
    ).rejects.toHaveProperty('code', 'SETUP_REQUIRED');
    await expect(inContext(() => catalog.priceAt(runtime, station.service, null, new Date(change)))).rejects.toThrow(
      'requires an active tenant transaction',
    );
    await expect(price('bad-id', null, change)).rejects.toHaveProperty('code', 'VALIDATION_FAILED');
  });

  it('does not expose catalog writes or records to unapproved roles and forces tenant RLS for Station reads', async () => {
    await expect(runtime.query('SELECT price FROM app.service_prices')).resolves.toHaveProperty('rowCount', 0);
    await expect(
      inTransaction(() => runtime.query('SELECT price FROM app.service_prices WHERE tenant_id = $1', [foreign.tenant])),
    ).resolves.toHaveProperty('rowCount', 0);
    await expect(runtime.query('SELECT * FROM app.service_prices')).rejects.toHaveProperty('code', '42501');
    await expect(platform.query('SELECT price FROM app.service_prices')).rejects.toHaveProperty('code', '42501');
    await expect(usage.query('SELECT rate FROM app.tax_rates')).rejects.toHaveProperty('code', '42501');
    await expect(insertPrice(runtime)).rejects.toHaveProperty('code', '42501');
    await expect(runtime.query('UPDATE app.services SET is_active = false')).rejects.toHaveProperty('code', '42501');
    await expect(runtime.query('DELETE FROM app.tax_rates')).rejects.toHaveProperty('code', '42501');
  });

  it('rejects overlaps by scope and composite references to another Station', async () => {
    await expect(insertPrice(admin, { from: change })).rejects.toHaveProperty('code', '23P01');
    await expect(insertPrice(admin, { branch: station.branch, from: change })).rejects.toHaveProperty('code', '23P01');
    await expect(insertTax(admin, station, '1.00', change)).rejects.toHaveProperty('code', '23P01');
    await expect(insertPrice(admin, { service: foreign.service })).rejects.toHaveProperty('code', '23503');
    await expect(insertPrice(admin, { branch: foreign.branch })).rejects.toHaveProperty('code', '23503');
    await expect(insertPrice(admin, { amount: 'NaN' })).rejects.toHaveProperty('code', '23514');
  });

  it('admits only one concurrent overlapping price for a branch without a prior override', async () => {
    const results = await Promise.allSettled([
      insertPrice(admin, { branch: station.backupBranch, from: '2026-08-01T00:00:00.000Z' }),
      insertPrice(otherWriter, { branch: station.backupBranch, from: '2026-09-01T00:00:00.000Z' }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(({ status }) => status === 'rejected');
    expect(rejected).toMatchObject({ status: 'rejected', reason: { code: '23P01' } });
  });
});
