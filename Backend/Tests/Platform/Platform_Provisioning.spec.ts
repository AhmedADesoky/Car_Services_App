import { Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import type { Client } from 'pg';
import { createFirstSuperAdmin } from '../../Database/Scripts/Create_Super_Admin';
import { initializePlanCatalogue } from '../../Database/Scripts/Initialize_Plan_Catalogue';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { sendMessage } from '../../src/Common/Messaging/Messaging';

describe('explicit Platform provisioning', () => {
  let first: Client | undefined;
  let second: Client | undefined;
  let target: { expectedDatabase: string; expectedHost: string; expectedPort: number; expectedLogin: string };

  beforeAll(async () => {
    const fixture = disposableFixture();
    const suffix = 'provisioning';
    const connect = await createDisposableScenario(suffix);
    first = await connect('migration');
    second = await connect('migration');
    target = {
      expectedDatabase: `${fixture.database}_${suffix}`, expectedHost: first.host, expectedPort: first.port,
      expectedLogin: 'phase1a_migrator',
    };
    await runMigrations(first, { connectionMode: 'direct' });
  });

  afterAll(async () => {
    await Promise.all([first?.end(), second?.end()]);
  });

  it('initializes only missing plans and preserves the operator’s catalogue values', async () => {
    const { rows: [initial] } = await first!.query<{ n: number }>('SELECT count(*)::int AS n FROM app.plans');
    expect(initial.n).toBe(0);
    const limits = { branches: 1, workers: 1, plate_scans_month: 1, fine_tune: false, custom_roles: false, import: false };
    const plans = ['basic', 'pro', 'enterprise'].map((code) => ({
      code, name: `Fixture ${code}`, priceMonthly: '12.34', currency: 'USD', isActive: true, limits,
    }));
    await expect(initializePlanCatalogue(first!, { ...target, expectedDatabase: 'unexpected', plans })).rejects.toThrow('intended writable database');
    await expect(initializePlanCatalogue(first!, { ...target, expectedHost: 'invalid.example.test', plans })).rejects.toThrow('intended database host and port');
    await expect(initializePlanCatalogue(first!, { ...target, expectedLogin: 'unexpected', plans })).rejects.toThrow('intended login');
    await expect(initializePlanCatalogue(first!, { ...target, plans: [plans[0], plans[0], plans[1]] })).rejects.toThrow('exactly once');
    await expect(initializePlanCatalogue(first!, { ...target, plans })).resolves.toBe(3);
    await first!.query("UPDATE app.plans SET name = 'Operator title', price_monthly = 31.25, currency = 'CAD', is_active = false WHERE code = 'basic'");
    await expect(initializePlanCatalogue(first!, { ...target, plans })).resolves.toBe(0);
    const { rows: [existing] } = await first!.query("SELECT name, price_monthly, currency, is_active FROM app.plans WHERE code = 'basic'");
    expect(existing).toEqual({ name: 'Operator title', price_monthly: '31.25', currency: 'CAD', is_active: false });
  });

  it('refuses to promote an existing account and creates the first Super Admin exactly once', async () => {
    const temporaryPassword = 'Fixture-Credential#8271';
    const input = { ...target, email: 'bootstrap@example.test', fullName: 'Fixture Admin', temporaryPassword };
    const previousHash = await argon2.hash('Existing-Fixture#8271');
    const existing = await first!.query<{ id: string }>(
      `INSERT INTO app.platform_users (email, full_name, password_hash, status) VALUES ($1,$2,$3,'active') RETURNING id`,
      [input.email, input.fullName, previousHash]);
    await expect(createFirstSuperAdmin(first!, { ...input, expectedPort: target.expectedPort === 1 ? 2 : 1 })).rejects.toThrow('intended database host and port');
    await expect(createFirstSuperAdmin(first!, { ...input, expectedLogin: 'unexpected' })).rejects.toThrow('intended login');
    await expect(createFirstSuperAdmin(first!, input)).rejects.toThrow('staff account already exists');
    const { rows: [unchanged] } = await first!.query<{ same_password: boolean; has_roles: boolean; status: string }>(`
      SELECT password_hash = $2 AS same_password, status::text AS status,
             EXISTS (SELECT FROM app.platform_user_roles ur WHERE ur.user_id = u.id) AS has_roles
        FROM app.platform_users u WHERE u.id = $1`, [existing.rows[0].id, previousHash]);
    expect(unchanged).toEqual({ same_password: true, has_roles: false, status: 'active' });

    const candidates = await Promise.allSettled([
      createFirstSuperAdmin(first!, { ...input, email: 'candidateone@example.test' }),
      createFirstSuperAdmin(second!, { ...input, email: 'candidatetwo@example.test' }),
    ]);
    expect(candidates.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = candidates.find((candidate): candidate is PromiseRejectedResult => candidate.status === 'rejected');
    expect(rejected?.reason.message).toBe('The first Super Admin has already been provisioned');
    const { rows: [staff] } = await first!.query<{ password_hash: string; status: string; must_change_password: boolean; mfa_enabled: boolean }>(`
      SELECT u.password_hash, u.status::text AS status, u.must_change_password, u.mfa_enabled
        FROM app.platform_users u JOIN app.platform_user_roles ur ON ur.user_id = u.id
        JOIN app.platform_roles r ON r.id = ur.role_id WHERE r.name = 'Super Admin'`);
    expect(staff.status).toBe('invited');
    expect(staff.must_change_password).toBe(true);
    expect(staff.mfa_enabled).toBe(false);
    expect(await argon2.verify(staff.password_hash, temporaryPassword)).toBe(true);
    const { rows: [audit] } = await first!.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM app.platform_audit_logs WHERE action = 'staff.super_admin_bootstrapped'");
    expect(audit.n).toBe(1);
  });
});

it('reports unavailable delivery without logging invitation contents or destinations', async () => {
  const logs = [jest.spyOn(Logger.prototype, 'log'), jest.spyOn(Logger.prototype, 'warn'), jest.spyOn(Logger.prototype, 'error')];
  try {
    await expect(sendMessage({
      channel: 'sms', to: '+1 202 555 0101', template: 'owner_invitation', text: 'Synthetic invitation',
    })).rejects.toThrow('Message delivery is unavailable');
    expect(logs.map((log) => log.mock.calls.length)).toEqual([0, 0, 0]);
  } finally {
    for (const log of logs) log.mockRestore();
  }
});
