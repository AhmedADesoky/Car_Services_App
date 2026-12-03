/**
 * Throwaway stations for integration tests: owner "owner.test" with 2FA on (secret known to the test), erased again
 * with app.erase_station_security_rows + the identity tables. Needs a migrated database and the migration connection.
 */
import * as argon2 from 'argon2';
import { Client } from 'pg';

export interface Test_Station { id: string; code: string; ownerId: string; secret: string }
export const TEST_OWNER_PASSWORD = `Owner-${Date.now().toString(36)}-Pass#26`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function createTestStation(admin: Client, crypto: any, code: string, planCode = 'basic'): Promise<Test_Station> {
  const { ROLE_PERMS } = await import('../../src/Common/Rbac/Default_Roles');
  const { newTotpSecret } = await import('../../src/Common/Security/Totp');
  const { rows: [t] } = await admin.query<{ id: string }>(
    `INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status, storage_prefix, currency, time_zone)
     VALUES ($1,$2,$2,(SELECT id FROM app.plans WHERE code = $3),'active','','KWD','Asia/Kuwait') RETURNING id`, [code, `Test station ${code}`, planCode]);
  await admin.query('BEGIN');
  await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [t.id]);
  let ownerRole = '';
  for (const [name, perms] of Object.entries(ROLE_PERMS)) {
    const { rows: [r] } = await admin.query<{ id: string }>(`INSERT INTO app.roles (tenant_id, name, is_system) VALUES ($1,$2,true) RETURNING id`, [t.id, name]);
    await admin.query(`INSERT INTO app.role_permissions (tenant_id, role_id, permission_code) SELECT $1, $2, unnest($3::text[])`, [t.id, r.id, perms]);
    if (name === 'owner') ownerRole = r.id;
  }
  const { rows: [u] } = await admin.query<{ id: string }>(
    `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status, locale) VALUES ($1,'owner.test','Test Owner',$2,'active','en') RETURNING id`,
    [t.id, await argon2.hash(TEST_OWNER_PASSWORD, { type: argon2.argon2id })]);
  await admin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) VALUES ($1,$2,$3)`, [t.id, u.id, ownerRole]);
  const secret = newTotpSecret();
  await admin.query(`UPDATE app.users SET mfa_type = 'totp', mfa_secret = $2 WHERE id = $1`, [u.id, await crypto.encrypt(admin, t.id, secret, `mfa:${t.id}:${u.id}`)]);
  await admin.query('COMMIT');
  return { id: t.id, code, ownerId: u.id, secret };
}

export async function eraseTestStation(admin: Client, id: string): Promise<void> {
  await admin.query('BEGIN');
  await admin.query(`SET LOCAL statement_timeout = 0`);   // big test stations (100k customers) take a while
  await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [id]);
  await admin.query(`SELECT app.erase_station_security_rows($1)`, [id]);
  for (const t of ['refresh_tokens', 'login_attempts', 'devices', 'user_recovery_codes', 'owner_invitations', 'user_roles', 'role_permissions', 'roles', 'users']) {
    await admin.query(`DELETE FROM app.${t} WHERE tenant_id = $1`, [id]);
  }
  await admin.query(`DELETE FROM app.tenants WHERE id = $1`, [id]);
  await admin.query('COMMIT');
}

/**
 * Suites that bind phones to the SEED stations (ALNOUR, SPEEDFIX) leave devices that never signed in. The bind route
 * allows only 30 of those per station per hour (anti-spam), so repeated runs would start failing with 429: revoke
 * this run's unused test devices at the end. Only devices from the test client (model "jest" or none) are touched.
 */
export async function releaseSeedTestDevices(admin: Client): Promise<void> {
  await admin.query(
    `UPDATE app.devices d SET revoked_at = now()
       FROM app.tenants t
      WHERE t.id = d.tenant_id AND t.station_code IN ('ALNOUR','SPEEDFIX') AND d.user_id IS NULL AND d.revoked_at IS NULL
        AND (d.model IS NULL OR d.model = 'jest') AND d.bound_at > now() - interval '2 hours'`);
}
