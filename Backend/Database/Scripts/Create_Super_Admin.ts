import * as argon2 from 'argon2';
import type { Client } from 'pg';
import { z } from 'zod';
import { checkPassword } from '../../src/Common/Security/Password_Policy';
import { recordPlatformAudit } from '../../src/Platform/Common/Platform_Audit';
import { STAFF_PASSWORD_MIN } from '../../src/Platform/Common/Platform_Config';
import { lockPlatformStaffAccess } from '../../src/Platform/Modules/Platform_Staff_Access';
import {
  assertProvisioningDatabase, assertProvisioningEndpoint, provisioningClient, provisioningInput, Provisioning_Error,
  Provisioning_Target, reportProvisioningFailure,
} from './Platform_Provisioning_Input';

const Input_Schema = Provisioning_Target.extend({
  email: z.string().trim().toLowerCase().email().max(200),
  fullName: z.string().trim().min(2).max(120),
  temporaryPassword: z.string().min(STAFF_PASSWORD_MIN).max(128),
}).strict();

export async function createFirstSuperAdmin(client: Pick<Client, 'query' | 'host' | 'port'>, input: unknown): Promise<void> {
  const parsed = Input_Schema.safeParse(input);
  if (!parsed.success) throw new Provisioning_Error('Invalid first Super Admin input');
  assertProvisioningEndpoint(client, parsed.data);
  const { email, fullName, temporaryPassword } = parsed.data;
  if (checkPassword(temporaryPassword, { minLength: STAFF_PASSWORD_MIN, username: email }).length) {
    throw new Provisioning_Error('The supplied temporary password does not meet the staff password policy');
  }
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    await assertProvisioningDatabase(client, parsed.data);
    await lockPlatformStaffAccess(client);
    const { rows: [role] } = await client.query<{ id: string }>(
      "SELECT id FROM app.platform_roles WHERE name = 'Super Admin' AND is_system");
    if (!role) throw new Provisioning_Error('Migrate the database before creating the first Super Admin');
    const installed = await client.query(
      `SELECT 1 FROM app.platform_user_roles WHERE role_id = $1
       UNION ALL SELECT 1 FROM app.platform_audit_logs WHERE action = 'staff.super_admin_bootstrapped' LIMIT 1`, [role.id]);
    if (installed.rowCount) throw new Provisioning_Error('The first Super Admin has already been provisioned');
    const { rows: [staff] } = await client.query<{ id: string }>(
      `INSERT INTO app.platform_users (email, full_name, password_hash, status, department_id, must_change_password)
       VALUES ($1,$2,$3,'invited',(SELECT id FROM app.platform_departments WHERE name = 'Management'),true)
       ON CONFLICT (email) DO NOTHING RETURNING id`, [email, fullName, passwordHash]);
    if (!staff) throw new Provisioning_Error('The requested staff account already exists');
    await client.query('INSERT INTO app.platform_user_roles (user_id, role_id) VALUES ($1,$2)', [staff.id, role.id]);
    await recordPlatformAudit(client, {
      actorId: null, actorEmail: null, action: 'staff.super_admin_bootstrapped', targetType: 'staff', targetId: staff.id,
    });
    await client.query('COMMIT');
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
    await createFirstSuperAdmin(client, input);
    console.log('First Super Admin created. Password change and 2FA are required at sign-in.');
  } finally {
    await client.end();
  }
}

if (require.main === module) void main().catch(reportProvisioningFailure);
