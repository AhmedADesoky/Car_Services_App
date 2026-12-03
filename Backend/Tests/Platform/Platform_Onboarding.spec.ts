import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { createFirstSuperAdmin } from '../../Database/Scripts/Create_Super_Admin';
import { sendMessage } from '../../src/Common/Messaging/Messaging';
import { currentStep, totpCode } from '../../src/Common/Security/Totp';
import { sha256Hex } from '../../src/Platform/Common/Platform_Crypto';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

jest.mock('../../src/Common/Messaging/Messaging', () => ({
  sendMessage: jest.fn(async () => undefined),
}));

const run = randomBytes(3).toString('hex');
const adminEmail = `admin.${run}@example.test`;
const adminTempPassword = `Temp-${run}-Pass!9x`;
const adminPassword = `Admin-${run}-Strong#2026`;
const stationCode = `T${run.toUpperCase()}`;
const stationName = `Test Garage ${run}`;
const ownerName = 'Fixture Owner';
const ownerPhone = '+1 202 555 0101';
const ownerPassword = `Station-${run}-Secure#1`;

async function verifyRuntimeRole(client: Client, role: 'app_rw' | 'platform_rw'): Promise<void> {
  const { rows: [actor] } = await client.query<{ allowed: boolean }>(`
    SELECT current_user = $1 AND session_user = $1 AND NOT rolsuper AND NOT rolbypassrls AS allowed
    FROM pg_catalog.pg_roles WHERE rolname = current_user`, [role]);
  expect(actor?.allowed).toBe(true);
}

async function visibleInvitationIds(client: Client, tenantScope: string): Promise<string[]> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantScope]);
    const { rows } = await client.query<{ id: string }>('SELECT id FROM app.owner_invitations');
    return rows.map(({ id }) => id);
  } finally {
    await client.query('ROLLBACK');
  }
}

describe('Platform onboarding in the disposable database', () => {
  let platform: INestApplication | undefined;
  let station: INestApplication | undefined;
  let platformClient: Client | undefined;
  let appClient: Client | undefined;
  let adminToken: string;
  let adminId: string;

  const P = () => request(platform!.getHttpServer());
  const S = () => request(station!.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const fixture = disposableFixture();
    if (process.env.NODE_ENV !== 'test' || !process.env.DB_SSL_CA_PATH) {
      throw new Error('Run platform onboarding with the disposable PostgreSQL fixture');
    }
    if (readFileSync(process.env.DB_SSL_CA_PATH, 'utf8') !== fixture.ca) {
      throw new Error('Platform onboarding requires the disposable PostgreSQL certificate');
    }

    platformClient = await connectDisposable('platform');
    appClient = await connectDisposable('app');
    await verifyRuntimeRole(platformClient, 'platform_rw');
    await verifyRuntimeRole(appClient, 'app_rw');
    const migration = await connectDisposable('migration');
    try {
      await createFirstSuperAdmin(migration, {
        expectedDatabase: fixture.database, expectedHost: migration.host, expectedPort: migration.port,
        expectedLogin: 'phase1a_migrator', email: adminEmail, fullName: 'Fixture Admin', temporaryPassword: adminTempPassword,
      });
    } finally {
      await migration.end();
    }

    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { configurePlatformApp } = await import('../../src/Platform/Platform_Setup');
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile())
      .createNestApplication({ logger: false });
    configurePlatformApp(platform);
    await platform.init();

    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    station = (await Test.createTestingModule({ imports: [App_Module] }).compile())
      .createNestApplication({ logger: false });
    configureApp(station);
    station.useGlobalFilters(new Problem_Json_Filter());
    await station.init();

    await P().post('/platform/v1/auth/login').send({ email: adminEmail, password: 'wrong-password' }).expect(401);
    adminToken = (await finishStaffSetup(adminEmail, adminTempPassword, adminPassword)).token;
    const me = await P().get('/platform/v1/auth/me').set(auth(adminToken)).expect(200);
    adminId = me.body.id as string;
  });

  afterAll(async () => {
    await Promise.all([platform?.close(), station?.close(), platformClient?.end(), appClient?.end()]);
  });

  async function finishStaffSetup(email: string, temporaryPassword: string, newPassword: string) {
    const login = await P().post('/platform/v1/auth/login').send({ email, password: temporaryPassword }).expect(200);
    expect(login.body.next).toBe('setup');
    expect(login.body.mustChangePassword).toBe(true);
    await P().get('/platform/v1/dashboard').set(auth(login.body.setupToken)).expect(403);
    const changed = await P().post('/platform/v1/auth/password/change').set(auth(login.body.setupToken))
      .send({ currentPassword: temporaryPassword, newPassword }).expect(200);
    expect(changed.body.next).toBe('setup');
    expect(changed.body.mustChangePassword).toBe(false);
    await P().get('/platform/v1/dashboard').set(auth(changed.body.setupToken)).expect(403);
    const setup = await P().post('/platform/v1/auth/mfa/setup').set(auth(changed.body.setupToken)).expect(200);
    expect(String(setup.body.otpauthUri).startsWith('otpauth://totp/')).toBe(true);
    const secret = setup.body.secret as string;
    const step = currentStep();
    const enabled = await P().post('/platform/v1/auth/mfa/enable').set(auth(changed.body.setupToken))
      .send({ code: totpCode(secret, step) }).expect(200);
    expect(enabled.body.next).toBe('done');
    expect(Boolean(enabled.body.accessToken && enabled.body.refreshToken)).toBe(true);
    return { token: enabled.body.accessToken as string, refreshToken: enabled.body.refreshToken as string, secret, step };
  }

  it('gives the Super Admin the expected permissions after password change and 2FA', async () => {
    const me = await P().get('/platform/v1/auth/me').set(auth(adminToken)).expect(200);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['stations.create', 'roles.manage', 'audit.view']));
  });

  it('provisions a station, activates the owner once, and isolates invitations and sessions', async () => {
    const details = {
      planCode: 'pro', businessName: stationName, contactName: ownerName, contactPhone: ownerPhone,
      branchesCount: 2, workersCount: 12, locale: 'en',
    };
    const automatedName = `Automated fixture ${run}`;
    const dropped = await S()
      .post('/v1/public/station-requests')
      .send({ ...details, businessName: automatedName, website: 'filled' })
      .expect(202);
    const submitted = await S().post('/v1/public/station-requests').send(details).expect(202);
    for (const response of [dropped, submitted]) assertApiResponse('post', '/public/station-requests', response);
    const list = await P().get('/platform/v1/station-requests?status=new').set(auth(adminToken)).expect(200);
    const pending = (list.body as { id: string; business_name: string }[]).find((row) => row.business_name === stationName);
    expect(Boolean(pending)).toBe(true);
    expect((list.body as { business_name: string }[]).some((row) => row.business_name === automatedName)).toBe(false);
    const requestDetail = await P().get(`/platform/v1/station-requests/${pending!.id}`).set(auth(adminToken)).expect(200);
    expect(Object.hasOwn(requestDetail.body, 'source_ip_hash')).toBe(false);
    const input = {
      stationCode, legalName: `${stationName} LLC`, displayName: stationName, planCode: 'pro', requestId: pending!.id,
      contact: { name: ownerName, phone: ownerPhone },
      owner: { fullName: ownerName, username: 'owner', phone: ownerPhone },
    };
    const created = await P().post('/platform/v1/stations').set(auth(adminToken)).send(input).expect(201);
    const stationId = created.body.stationId as string;
    expect(created.body.stationCode).toBe(stationCode);
    const ledgerInspector = await connectDisposable('migration');
    await ledgerInspector.query('BEGIN');
    try {
      await ledgerInspector.query("SELECT set_config('app.tenant_id', $1, true)", [stationId]);
      const { rows: accounts } = await ledgerInspector.query<{ code: string }>(
        'SELECT code FROM app.ledger_accounts WHERE tenant_id = $1 ORDER BY code',
        [stationId],
      );
      expect(accounts.map(({ code }) => code)).toEqual(['1000', '1010', '2100', '4000', '4900']);
    } finally {
      await ledgerInspector.query('ROLLBACK').finally(() => ledgerInspector.end());
    }
    await expect(platformClient!.query('SELECT 1 FROM app.ledger_accounts WHERE false')).rejects.toHaveProperty(
      'code',
      '42501',
    );

    const deliveries = jest.mocked(sendMessage).mock.calls;
    expect(deliveries.length).toBe(1);
    expect(deliveries[0][0].template).toBe('owner_invitation');
    const link = URL.parse(created.body.devActivationLink ?? '');
    const original = link?.searchParams.get('token') ?? '';
    expect(link?.pathname).toBe('/activate');
    expect(original.length).toBeGreaterThanOrEqual(40);
    expect(deliveries[0][0].text.includes(link!.href)).toBe(true);
    expect(created.body.invitationDelivery).toBe('sent');

    const duplicate = await P().post('/platform/v1/stations').set(auth(adminToken))
      .send({ ...input, stationCode: `${stationCode}X` }).expect(409);
    expect(duplicate.body.code).toBe('REQUEST_ALREADY_DECIDED');
    expect(deliveries.length).toBe(1);

    const { rows: [otherTenant] } = await appClient!.query<{ id: string }>(
      "SELECT id FROM app.tenants WHERE station_code = 'ALNOUR'",
    );
    expect(Boolean(otherTenant?.id)).toBe(true);
    const [invitationId] = await visibleInvitationIds(platformClient!, stationId);
    expect(Boolean(invitationId)).toBe(true);
    for (const client of [appClient!, platformClient!]) {
      expect(await visibleInvitationIds(client, stationId)).toContain(invitationId);
      expect(await visibleInvitationIds(client, otherTenant.id)).not.toContain(invitationId);
      expect(await visibleInvitationIds(client, '')).not.toContain(invitationId);
    }

    jest.mocked(sendMessage).mockRejectedValueOnce(new Error('Synthetic provider failure'));
    const resend = () => P().post(`/platform/v1/stations/${stationId}/resend-invitation`).set(auth(adminToken)).send({}).expect(200);
    const replacements = await Promise.all([resend(), resend()]);
    expect(replacements.map(({ body }) => body.invitationDelivery).sort()).toEqual(['sent', 'unavailable']);
    await S().get(`/v1/public/invitations/${original}`).expect(410).expect('Cache-Control', 'no-store');
    const candidates = replacements.map(({ body }) => new URL(body.devActivationLink).searchParams.get('token'));
    const checks = await Promise.all(candidates.map((value) => S().get(`/v1/public/invitations/${value}`).expect('Cache-Control', 'no-store')));
    expect(checks.map(({ status }) => status).sort()).toEqual([200, 410]);
    const winner = checks.findIndex(({ status }) => status === 200);
    const token = candidates[winner];
    const info = checks[winner];
    expect(info.body).toMatchObject({ stationCode, username: 'owner' });
    for (const check of checks) assertApiResponse('get', '/public/invitations/{token}', check);
    const weakPassword = await S()
      .post('/v1/public/invitations/activate')
      .send({ token, password: 'password123' })
      .expect(422);
    assertApiResponse('post', '/public/invitations/activate', weakPassword);
    const activate = () => S().post('/v1/public/invitations/activate').send({ token, password: ownerPassword });
    const concurrent = await Promise.all([activate(), activate()]);
    expect(concurrent.map(({ status }) => status).sort()).toEqual([200, 410]);
    for (const response of concurrent) assertApiResponse('post', '/public/invitations/activate', response);
    await S().post('/v1/public/invitations/activate').send({ token, password: ownerPassword }).expect(410);

    const bind = await S().post('/v1/devices/bind').send({ stationCode, platform: 'ios' }).expect(200);
    const login = await S().post('/v1/auth/login')
      .send({ stationCode, deviceId: bind.body.deviceId, username: 'owner', password: ownerPassword }).expect(200);
    expect(login.body.user.roles).toEqual(['owner']);
    expect(login.body.setup).toEqual({ password: false, mfa: true });
    expect(login.body.refreshToken === null).toBe(true);
    await S().get('/v1/roles').set(auth(login.body.accessToken)).expect(403);

    const setup = await S().post('/v1/auth/mfa/setup').set(auth(login.body.accessToken)).expect(200);
    expect(String(setup.body.otpauthUri).startsWith('otpauth://totp/')).toBe(true);
    const enabled = await S().post('/v1/auth/mfa/enable').set(auth(login.body.accessToken))
      .send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200);
    expect(enabled.body.setup).toBeNull();
    expect(Boolean(enabled.body.accessToken && enabled.body.refreshToken)).toBe(true);
    const owner = await S().get('/v1/auth/me').set(auth(enabled.body.accessToken)).expect(200);
    expect(owner.body).toMatchObject({ username: 'owner', roles: ['owner'], mfaEnabled: true });
    await P().get('/platform/v1/dashboard').set(auth(enabled.body.accessToken)).expect(401);
    await S().get('/v1/auth/me').set(auth(adminToken)).expect(401);
    const recoveryCodes = enabled.body.recoveryCodes as string[];
    expect(recoveryCodes.length).toBe(8);
    await S().post('/v1/auth/logout').set(auth(enabled.body.accessToken)).expect(200);
    const challenge = () => S().post('/v1/auth/login')
      .send({ stationCode, deviceId: bind.body.deviceId, username: 'owner', password: ownerPassword }).expect(200);
    const pendingMfa = await challenge();
    expect(pendingMfa.body.mfaRequired).toBe(true);
    const recovered = await S().post('/v1/auth/mfa/verify')
      .send({ mfaToken: pendingMfa.body.mfaToken, code: recoveryCodes[0] }).expect(200);
    expect(recovered.body.recoveryCodeUsed).toBe(true);
    const nextChallenge = await challenge();
    await S().post('/v1/auth/mfa/verify').send({ mfaToken: nextChallenge.body.mfaToken, code: recoveryCodes[0] }).expect(401);

    const detail = await P().get(`/platform/v1/stations/${stationId}`).set(auth(adminToken)).expect(200);
    expect(detail.body.ownerInvitation.owner_status).toBe('active');
    expect(detail.body.counts).toMatchObject({ active_users: 1, invited_users: 0, devices: 1 });
    expect(Object.hasOwn(detail.body.station, 'kms_key_ref')).toBe(false);
    expect(Object.hasOwn(detail.body.station, 'db_route')).toBe(false);
    const seeded = await P().get(`/platform/v1/stations/${otherTenant.id}`).set(auth(adminToken)).expect(200);
    expect(seeded.body.counts.active_users).toBeGreaterThan(1);
    const audit = await P().get('/platform/v1/audit-logs?action=station.create').set(auth(adminToken)).expect(200);
    expect((audit.body as { action: string; target_id: string }[])
      .some((row) => row.action === 'station.create' && row.target_id === stationId)).toBe(true);
  });

  it('keeps company records and station credentials out of the other runtime roles', async () => {
    await expect(appClient!.query('SELECT 1 FROM app.platform_users WHERE false')).rejects.toHaveProperty('code', '42501');
    await expect(appClient!.query('SELECT 1 FROM app.station_requests WHERE false')).rejects.toHaveProperty('code', '42501');
    await expect(appClient!.query('SELECT 1 FROM app.platform_tenant_counts()')).rejects.toHaveProperty('code', '42501');
    await expect(platformClient!.query('SELECT password_hash FROM app.users WHERE false')).rejects.toHaveProperty('code', '42501');
    await expect(platformClient!.query('SELECT 1 FROM app.devices WHERE false')).rejects.toHaveProperty('code', '42501');
  });

  it('gives Support read access without approval or team administration and records the staff action', async () => {
    const roles = await P().get('/platform/v1/roles').set(auth(adminToken)).expect(200);
    const support = (roles.body as { id: string; name: string }[]).find((role) => role.name === 'Support');
    expect(Boolean(support)).toBe(true);
    const email = `support.${run}@example.test`;
    const created = await P().post('/platform/v1/team').set(auth(adminToken))
      .send({ email, fullName: 'Fixture Support', roleIds: [support!.id] }).expect(201);
    const password = `HelpDesk-${run}-Strong#26`;
    const { token, secret, step } = await finishStaffSetup(email, created.body.temporaryPassword, password);

    await P().get('/platform/v1/stations').set(auth(token)).expect(200);
    await P().post('/platform/v1/stations').set(auth(token)).send({}).expect(403);
    await P().get('/platform/v1/team').set(auth(token)).expect(403);
    await P().get('/platform/v1/audit-logs').set(auth(token)).expect(403);

    const verification = await P().get('/platform/v1/audit-logs/verify').set(auth(adminToken)).expect(200);
    expect(verification.body.brokenAt).toBeNull();
    const logs = await P().get('/platform/v1/audit-logs').set(auth(adminToken)).expect(200);
    expect((logs.body as { action: string }[]).some((row) => row.action === 'staff.create')).toBe(true);

    const pending = await P().post('/platform/v1/auth/login').send({ email, password }).expect(200);
    expect(pending.body.next).toBe('mfa');
    const verify = () => P().post('/platform/v1/auth/mfa/verify').set(auth(pending.body.mfaToken))
      .send({ code: totpCode(secret, Math.max(currentStep(), step + 1)) });
    const attempts = await Promise.all([verify(), verify()]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 401]);
    const newlyIssued = attempts.find(({ status }) => status === 200)!.body;
    const denied = attempts.find(({ status }) => status === 401)!.body;
    expect(denied.code).toBe('INVALID_CODE');
    await P().get('/platform/v1/stations').set(auth(newlyIssued.accessToken)).expect(200);

    const { id: staffId } = created.body as { id: string };
    await P().patch(`/platform/v1/team/${staffId}`).set(auth(adminToken)).send({ roleIds: [support!.id] }).expect(200);
    await P().get('/platform/v1/stations').set(auth(newlyIssued.accessToken)).expect(401);
    await P().post('/platform/v1/auth/refresh').send({ refreshToken: newlyIssued.refreshToken }).expect(401);
  });

  it('prevents staff managers from changing accounts and roles above their authority', async () => {
    const delegated = await P().post('/platform/v1/roles').set(auth(adminToken))
      .send({ name: 'Fixture limited manager', permissions: ['team.view', 'team.manage', 'roles.manage'] }).expect(201);
    const roles = await P().get('/platform/v1/roles').set(auth(adminToken)).expect(200);
    const superAdmin = (roles.body as { id: string; name: string }[]).find((role) => role.name === 'Super Admin')!;
    const support = (roles.body as { id: string; name: string }[]).find((role) => role.name === 'Support')!;
    const email = `manager.${run}@example.test`;
    const created = await P().post('/platform/v1/team').set(auth(adminToken))
      .send({ email, fullName: 'Fixture Manager', roleIds: [delegated.body.id] }).expect(201);
    const { token } = await finishStaffSetup(email, created.body.temporaryPassword, `Delegated-${run}-Strong#26`);
    const targetDenied = await P().post(`/platform/v1/team/${adminId}/reset-password`).set(auth(token))
      .send({ resetMfa: true }).expect(403);
    expect(targetDenied.body.code).toBe('CANNOT_MANAGE_STAFF');
    const grantDenied = await P().post('/platform/v1/team').set(auth(token))
      .send({ email: `other.${run}@example.test`, fullName: 'Fixture Extra Staff', roleIds: [superAdmin.id] }).expect(403);
    expect(grantDenied.body.code).toBe('CANNOT_GRANT');
    await P().put(`/platform/v1/roles/${support.id}/permissions`).set(auth(token)).send({ permissions: [] }).expect(403);
  });

  it('revokes Admin sessions by family and keeps the original deadline across refresh', async () => {
    const roles = await P().get('/platform/v1/roles').set(auth(adminToken)).expect(200);
    const support = (roles.body as { id: string; name: string }[]).find((role) => role.name === 'Support')!;
    const email = `sessions.${run}@example.test`;
    const password = `Parallel-${run}-Strong#27`;
    const staff = await P().post('/platform/v1/team').set(auth(adminToken))
      .send({ email, fullName: 'Fixture Sessions', roleIds: [support.id] }).expect(201);
    const first = await finishStaffSetup(email, staff.body.temporaryPassword, password);
    const pending = await P().post('/platform/v1/auth/login').send({ email, password }).expect(200);
    const second = await P().post('/platform/v1/auth/mfa/verify').set(auth(pending.body.mfaToken))
      .send({ code: totpCode(first.secret, Math.max(currentStep(), first.step + 1)) }).expect(200);

    const renew = (refreshToken: string) => P().post('/platform/v1/auth/refresh').send({ refreshToken });
    const [inFlight, logout] = await Promise.all([
      renew(first.refreshToken),
      P().post('/platform/v1/auth/logout').set(auth(first.token)).send({ refreshToken: second.body.refreshToken }),
    ]);
    expect(logout.status).toBe(204);
    expect([200, 401]).toContain(inFlight.status);
    await P().get('/platform/v1/stations').set(auth(first.token)).expect(401);
    await renew(first.refreshToken).expect(401);
    if (inFlight.status === 200) {
      await P().get('/platform/v1/stations').set(auth(inFlight.body.accessToken)).expect(401);
      await renew(inFlight.body.refreshToken).expect(401);
    }

    await P().get('/platform/v1/stations').set(auth(second.body.accessToken)).expect(200);
    const rotated = await renew(second.body.refreshToken).expect(200);
    const { rows: [deadline] } = await platformClient!.query<{ matching: boolean }>(`
      SELECT count(*) = 2 AND count(DISTINCT expires_at) = 1 AS matching
        FROM app.platform_refresh_tokens WHERE token_hash IN ($1, $2)`,
      [sha256Hex(second.body.refreshToken), sha256Hex(rotated.body.refreshToken)]);
    expect(deadline.matching).toBe(true);
    const replay = await renew(second.body.refreshToken).expect(401);
    expect(replay.body.code).toBe('TOKEN_REUSED');
    await P().get('/platform/v1/stations').set(auth(rotated.body.accessToken)).expect(401);
    await renew(rotated.body.refreshToken).expect(401);
  });

  it('keeps one eligible Super Admin when two admins concurrently reduce each other’s eligibility', async () => {
    const roles = await P().get('/platform/v1/roles').set(auth(adminToken)).expect(200);
    const { id: roleId } = (roles.body as { id: string; name: string }[]).find((role) => role.name === 'Super Admin')!;
    const email = `peer.${run}@example.test`;
    const peer = await P().post('/platform/v1/team').set(auth(adminToken))
      .send({ email, fullName: 'Fixture Peer Admin', roleIds: [roleId] }).expect(201);
    const { token: peerToken } = await finishStaffSetup(email, peer.body.temporaryPassword, `Secondary-${run}-Strong#26`);
    await P().post('/platform/v1/team').set(auth(adminToken))
      .send({ email: `pending.${run}@example.test`, fullName: 'Fixture Pending Admin', roleIds: [roleId] }).expect(201);
    const reductions = await Promise.all([
      P().post(`/platform/v1/team/${peer.body.id}/reset-password`).set(auth(adminToken)).send({ resetMfa: false }),
      P().post(`/platform/v1/team/${adminId}/suspend`).set(auth(peerToken)),
    ]);
    expect(reductions.map(({ status }) => status).sort()).toEqual([200, 401]);
    const { rows: [result] } = await platformClient!.query<{ eligible: number }>(`
      SELECT count(*)::int AS eligible FROM app.platform_users u JOIN app.platform_user_roles ur ON ur.user_id = u.id
       WHERE ur.role_id = $1 AND u.status = 'active' AND u.mfa_enabled AND NOT u.must_change_password`, [roleId]);
    expect(result.eligible).toBe(1);
  });
});
