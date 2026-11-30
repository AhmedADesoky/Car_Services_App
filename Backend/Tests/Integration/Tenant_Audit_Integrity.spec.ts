import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

const tenants = ['AUDITA', 'AUDITB'].map((code) => ({
  code,
  id: randomUUID(),
  actor: randomUUID(),
  role: randomUUID(),
}));
const [primary, secondary] = tenants;
const append = (db: Client, actor: string, action: string, target: string) =>
  db.query('SELECT app.append_tenant_access_audit($1::uuid, $2::text, $3::uuid)', [actor, action, target]);

async function inTenant<T>(db: Client, tenant: string, action: () => Promise<T>): Promise<T> {
  await db.query('BEGIN');
  try {
    await db.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenant]);
    const value = await action();
    await db.query('COMMIT');
    return value;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

describe('private tenant audit chain on disposable PostgreSQL', () => {
  let admin: Client;
  let runtime: Client;
  let secondRuntime: Client;

  beforeAll(async () => {
    const connect = await createDisposableScenario('tenant_audit');
    const migration = await connect('migration');
    try {
      await runMigrations(migration, { connectionMode: 'direct' });
    } finally {
      await migration.end();
    }
    admin = await connect('bootstrap');
    runtime = await connect('app');
    secondRuntime = await connect('app');
    await admin.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    for (const fixture of tenants) {
      await admin.query(
        "INSERT INTO app.tenants (id, station_code, legal_name, display_name, plan_id) SELECT $1, $2::text::extensions.citext, $2::text, $2::text, id FROM app.plans WHERE code = 'basic'",
        [fixture.id, fixture.code],
      );
      await admin.query(
        "INSERT INTO app.users (id, tenant_id, username, display_name, password_hash) VALUES ($1, $2, 'auditor', 'Audit fixture', 'unused')",
        [fixture.actor, fixture.id],
      );
      await admin.query("INSERT INTO app.roles (id, tenant_id, name) VALUES ($1, $2, 'Audit role')", [
        fixture.role,
        fixture.id,
      ]);
    }
  });

  afterAll(async () => {
    await Promise.all([runtime?.end(), secondRuntime?.end(), admin?.end()]);
  });

  async function history(tenant: string) {
    return (
      await admin.query<{
        tenant_id: string;
        seq: string;
        actor_user_id: string;
        action: string;
        target_type: string;
        target_id: string;
        prev_hash: string;
        hash: string;
        payload: string;
      }>(
        `SELECT tenant_id, seq::text, actor_user_id, action, target_type, target_id, prev_hash, hash,
                jsonb_build_array('tenant-audit-v1', tenant_id::text, seq::text, actor_user_id::text,
                  action, target_type, target_id, details, EXTRACT(EPOCH FROM at)::text, prev_hash)::text AS payload
           FROM app.tenant_audit_logs WHERE tenant_id = $1 ORDER BY seq`,
        [tenant],
      )
    ).rows;
  }

  it('rejects missing tenant context, foreign actors and targets, and unknown actions', async () => {
    await expect(append(runtime, primary.actor, 'access.role.create', primary.role)).rejects.toHaveProperty(
      'code',
      '42501',
    );
    await expect(
      inTenant(runtime, primary.id, () => append(runtime, secondary.actor, 'access.role.create', primary.role)),
    ).rejects.toHaveProperty('code', '42501');
    await expect(
      inTenant(runtime, primary.id, () => append(runtime, primary.actor, 'access.role.create', secondary.role)),
    ).rejects.toHaveProperty('code', '42501');
    await expect(
      inTenant(runtime, primary.id, () => append(runtime, primary.actor, 'access.user.sign_out', secondary.actor)),
    ).rejects.toHaveProperty('code', '42501');
    await expect(
      inTenant(runtime, primary.id, () => append(runtime, primary.actor, 'custom.action', primary.role)),
    ).rejects.toHaveProperty('code', '22023');
    expect(await history(primary.id)).toEqual([]);
    expect(await history(secondary.id)).toEqual([]);
  });

  it('rolls back the resource change and its audit record together', async () => {
    await runtime.query('BEGIN');
    let target: string | undefined;
    try {
      await runtime.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [primary.id]);
      const {
        rows: [role],
      } = await runtime.query<{ id: string }>(
        "INSERT INTO app.roles (tenant_id, name) VALUES ($1, 'Rolled back audit role') RETURNING id",
        [primary.id],
      );
      target = role.id;
      await append(runtime, primary.actor, 'access.role.create', target);
      expect(await history(primary.id)).toEqual([]);
    } finally {
      await runtime.query('ROLLBACK');
    }
    expect((await admin.query('SELECT 1 FROM app.roles WHERE id = $1', [target])).rowCount).toBe(0);
    expect(await history(primary.id)).toEqual([]);
  });

  it('serializes concurrent appends, hashes the full event, and keeps independent tenant chains', async () => {
    await Promise.all([
      inTenant(runtime, primary.id, async () => {
        await append(runtime, primary.actor, 'access.role.create', primary.role);
        await append(runtime, primary.actor, 'access.role.permissions_replace', primary.role);
      }),
      inTenant(secondRuntime, primary.id, () =>
        append(secondRuntime, primary.actor, 'access.user.roles_replace', primary.actor),
      ),
    ]);
    await inTenant(secondRuntime, secondary.id, () =>
      append(secondRuntime, secondary.actor, 'access.user.sign_out', secondary.actor),
    );

    const primaryEvents = await history(primary.id);
    const secondaryEvents = await history(secondary.id);
    expect(primaryEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'access.role.create', target_type: 'role', target_id: primary.role }),
        expect.objectContaining({
          action: 'access.role.permissions_replace',
          target_type: 'role',
          target_id: primary.role,
        }),
        expect.objectContaining({ action: 'access.user.roles_replace', target_type: 'user', target_id: primary.actor }),
      ]),
    );
    expect(secondaryEvents).toHaveLength(1);
    expect(secondaryEvents[0]).toMatchObject({
      action: 'access.user.sign_out',
      target_type: 'user',
      target_id: secondary.actor,
    });

    for (const [index, events] of [primaryEvents, secondaryEvents].entries()) {
      let previous = 'GENESIS';
      for (const [offset, event] of events.entries()) {
        expect(event.seq).toBe(String(offset + 1));
        expect(event.tenant_id).toBe(tenants[index].id);
        expect(event.actor_user_id).toBe(tenants[index].actor);
        expect(event.prev_hash).toBe(previous);
        expect(event.hash).toBe(createHash('sha256').update(event.payload).digest('hex'));
        previous = event.hash;
      }
    }
  });

  it('blocks runtime table operations and privileged accidental audit mutations', async () => {
    const original = await history(primary.id);
    expect(original).toHaveLength(3);
    for (const sql of [
      'SELECT * FROM app.tenant_audit_logs',
      'INSERT INTO app.tenant_audit_logs DEFAULT VALUES',
      "UPDATE app.tenant_audit_logs SET action = 'changed'",
      'DELETE FROM app.tenant_audit_logs',
      'TRUNCATE app.tenant_audit_logs',
    ]) {
      await expect(runtime.query(sql)).rejects.toHaveProperty('code', '42501');
    }
    for (const sql of [
      "UPDATE app.tenant_audit_logs SET action = 'changed'",
      'DELETE FROM app.tenant_audit_logs',
      'TRUNCATE app.tenant_audit_logs',
      "INSERT INTO app.tenant_audit_logs (seq, hash) VALUES (100, repeat('0', 64))",
    ]) {
      await expect(admin.query(sql)).rejects.toHaveProperty('code', '23514');
    }
    expect(await history(primary.id)).toEqual(original);
  });
});
