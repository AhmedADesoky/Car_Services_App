import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';
import { auditHash, recordPlatformAudit, verifyPlatformAudit } from '../../src/Platform/Common/Platform_Audit';

describe('Company audit database boundary', () => {
  let runtime: Client;
  let bootstrap: Client;
  const readHead = () => runtime.query('SELECT last_seq, last_hash FROM app.platform_audit_head WHERE id = 1');

  beforeAll(async () => {
    const connect = await createDisposableScenario('audit_chain');
    const migration = await connect('migration');
    try {
      const source = join(__dirname, '../../Database/Migrations');
      const prefix = mkdtempSync(join(tmpdir(), 'vehicle-audit-prefix-'));
      try {
        for (const name of readdirSync(source)) {
          if (name.endsWith('.sql') && name < '202611261300_Security_Audit_Chain.sql') {
            copyFileSync(join(source, name), join(prefix, name));
          }
        }
        await runMigrations(migration, { connectionMode: 'direct', migrationsDir: prefix });
      } finally {
        rmSync(prefix, { recursive: true, force: true });
      }
      const at = new Date().toISOString();
      const legacyHash = auditHash('GENESIS', 1, { actorId: null, actorEmail: null, action: 'fixture.legacy', targetType: 'test' }, at);
      await migration.query('BEGIN');
      try {
        await migration.query(`INSERT INTO app.platform_audit_logs (seq, action, target_type, at, prev_hash, hash)
          VALUES (1, 'fixture.legacy', 'test', $1, 'GENESIS', $2)`, [at, legacyHash]);
        await migration.query('UPDATE app.platform_audit_head SET last_seq = 1, last_hash = $1 WHERE id = 1', [legacyHash]);
        await migration.query('COMMIT');
      } catch (error) {
        await migration.query('ROLLBACK');
        throw error;
      }
      await runMigrations(migration, { connectionMode: 'direct' });
    } finally {
      await migration.end();
    }
    runtime = await connect('platform');
    bootstrap = await connect('bootstrap');
  });
  afterAll(async () => { await Promise.all([runtime?.end(), bootstrap?.end()]); });

  it('rejects head rewrites and audit row updates by the runtime', async () => {
    const original = (await readHead()).rows;
    await expect(runtime.query("UPDATE app.platform_audit_head SET last_hash = 'bad' WHERE id = 1"))
      .rejects.toHaveProperty('code', '23514');
    await expect(runtime.query("UPDATE app.platform_audit_logs SET action = 'bad' WHERE false"))
      .rejects.toHaveProperty('code', '42501');
    expect((await readHead()).rows).toEqual(original);
  });

  it('rolls back an append that did not move the head in the same transaction', async () => {
    const { rows: [head] } = await readHead();
    const query = `INSERT INTO app.platform_audit_logs
      (seq, action, target_type, prev_hash, hash, hash_version) VALUES ($1,'fixture.invalid','test',$2,$3,2)`;
    await runtime.query('BEGIN');
    await runtime.query(query, [Number(head.last_seq) + 1, head.last_hash, 'a'.repeat(64)]);
    await expect(runtime.query('COMMIT')).rejects.toHaveProperty('code', '23514');
    const record = await runtime.query("SELECT 1 FROM app.platform_audit_logs WHERE action = 'fixture.invalid'");
    expect(record.rowCount).toBe(0);
    expect((await readHead()).rows).toEqual([head]);
  });

  it('commits a legitimate append together with the head update', async () => {
    await runtime.query('BEGIN');
    try {
      await recordPlatformAudit(runtime, { actorId: null, actorEmail: null, action: 'fixture.append', targetType: 'test' });
      await runtime.query('COMMIT');
    } catch (error) {
      await runtime.query('ROLLBACK');
      throw error;
    }
    const result = await runtime.query(`
      SELECT l.action FROM app.platform_audit_logs l JOIN app.platform_audit_head h
        ON h.last_seq = l.seq AND h.last_hash = l.hash WHERE h.id = 1`);
    expect(result.rows).toEqual([{ action: 'fixture.append' }]);
    expect(await verifyPlatformAudit(runtime)).toEqual({ checked: 2, brokenAt: null });
  });

  it('detects tampering with a version-two actor field and an audit suffix missing from the head', async () => {
    await runtime.query('BEGIN');
    try {
      await recordPlatformAudit(runtime, {
        actorId: null, actorEmail: 'fixture@example.test', action: 'fixture.integrity', targetType: 'test',
      });
      await runtime.query('COMMIT');
    } catch (error) {
      await runtime.query('ROLLBACK');
      throw error;
    }
    const { rows: [row] } = await bootstrap.query<{ seq: string }>(
      "SELECT seq FROM app.platform_audit_logs WHERE action = 'fixture.integrity'");
    await bootstrap.query("UPDATE app.platform_audit_logs SET actor_email = 'different@example.test' WHERE seq = $1", [row.seq]);
    expect((await verifyPlatformAudit(runtime)).brokenAt).toBe(Number(row.seq));
    await bootstrap.query('DELETE FROM app.platform_audit_logs WHERE seq = $1', [row.seq]);
    expect((await verifyPlatformAudit(runtime)).brokenAt).toBe(Number(row.seq));
  });
});
