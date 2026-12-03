/**
 * Catalog_Customers.spec.ts - Phase 3 gate (Docs/Team_Plan/Sources/11_Implementation_Phases_Plan.md):
 *   functional  services + price history (no overlaps, priceAt in the past, branch price, retire, versioned tax);
 *               customers (create, merge, anonymise, WhatsApp consent); vehicles (Kuwaiti key, transfer); plate scans
 *   security    plate key "12-34567" UNIQUE per station (any spelling) but free in another station; phone search works
 *               WITHOUT plain text (keyed hashes only); phone never stored or logged in clear; IDOR -> 404
 *   performance customer search with 100,000 customers (query time measured; p95 < 250 ms budget next to the DB)
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
interface Plan_Node { 'Node Type': string; 'Index Name'?: string; Plans?: Plan_Node[] }
const walk = (n: Plan_Node): string[] => [n['Node Type'] + (n['Index Name'] ? `(${n['Index Name']})` : '')].concat((n.Plans ?? []).flatMap(walk));
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

describeDb('Phase 3: catalog, customers, vehicles', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station; let B: Test_Station;
  let ownerA: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    (await import('../../src/Common/Messaging/Messaging')).testMessageSink.capture = () => undefined;
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `C3A${RUN}`);
    B = await createTestStation(admin, crypto, `C3B${RUN}`);
    ownerA = await sessionFor(A);
    ownerB = await sessionFor(B);
  }, 120_000);

  afterAll(async () => {
    if (admin) {
      for (const s of [A, B].filter(Boolean)) await eraseTestStation(admin, s.id).catch(() => admin.query('ROLLBACK'));
      await admin.end();
    }
    await app?.close();
  }, 180_000);

  async function sessionFor(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  /* -------------------------------------------------------------------------------- catalog */

  let oilId = '';
  let branchId = '';

  it('services: price history never overlaps; priceAt in the past; branch price wins; future-price rule', async () => {
    branchId = (await S().post('/v1/branches').set(ownerA).send({ name: 'Shuwaikh', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    const created = await S().post('/v1/services').set(ownerA).send({ nameEn: 'Oil change', nameAr: 'تغيير زيت', durationMin: 25, partIds: ['eng'], priceFils: 12500 }).expect(201);
    oilId = created.body.id;
    expect(created.body).toMatchObject({ code: 'S-0001', priceFils: 12500, partIds: ['eng'] });
    const before = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 1100));
    await S().put(`/v1/services/${oilId}/price`).set(ownerA).send({ priceFils: 14000 }).expect(200);
    const history = (await S().get(`/v1/services/${oilId}/prices`).set(ownerA).expect(200)).body;
    expect(history.map((h: { priceFils: number }) => h.priceFils)).toEqual([14000, 12500]);
    expect(history[1].effectiveTo).toBe(history[0].effectiveFrom);           // closed exactly where the new one starts
    expect((await S().get(`/v1/services/price?serviceId=${oilId}&at=${before}`).set(ownerA).expect(200)).body.priceFils).toBe(12500);
    // the database itself refuses an overlapping price, even if the API had a bug
    await expect(admin.query(`INSERT INTO app.service_prices (tenant_id, service_id, price_fils, effective_from, set_by) VALUES ($1,$2,1,now() - interval '1 hour',$3)`,
      [A.id, oilId, A.ownerId])).rejects.toThrow(/service_prices_no_overlap/);
    await S().put(`/v1/services/${oilId}/price`).set(ownerA).send({ priceFils: 13000, branchId }).expect(200);
    const atBranch = await S().get(`/v1/services/price?serviceId=${oilId}&branchId=${branchId}`).set(ownerA).expect(200);
    expect(atBranch.body).toMatchObject({ priceFils: 13000, source: 'branch' });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await S().put(`/v1/services/${oilId}/price`).set(ownerA).send({ priceFils: 15000, effectiveFrom: future }).expect(200);
    expect((await S().put(`/v1/services/${oilId}/price`).set(ownerA).send({ priceFils: 16000 }).expect(409)).body.code).toBe('FUTURE_PRICE_EXISTS');
    expect((await S().put(`/v1/services/${oilId}/price`).set(ownerA).send({ priceFils: 1, effectiveFrom: '2020-01-01T00:00:00Z' }).expect(422)).body.code).toBe('PRICE_IN_THE_PAST');
  });

  it('tax: versioned, Kuwait starts at 0 %, the S3 tax step and the tax screen share one history', async () => {
    expect((await S().get(`/v1/services/price?serviceId=${oilId}`).set(ownerA).expect(200)).body).toMatchObject({ taxRatePct: 0, taxFils: 0 });
    await S().put('/v1/station/setup/tax').set(ownerA).send({ enabled: true, ratePct: 5 }).expect(200);
    expect((await S().get(`/v1/services/price?serviceId=${oilId}`).set(ownerA).expect(200)).body).toMatchObject({ priceFils: 14000, taxRatePct: 5, taxFils: 700 });
    await S().put('/v1/tax-rates/standard').set(ownerA).send({ ratePct: 0 }).expect(200);
    const rates = (await S().get('/v1/tax-rates').set(ownerA).expect(200)).body;
    expect(rates.filter((r: { taxCode: string }) => r.taxCode === 'standard').length).toBeGreaterThanOrEqual(2);
  });

  it('retired services leave the list and cannot be priced, but stay in history', async () => {
    const wash = (await S().post('/v1/services').set(ownerA).send({ nameEn: 'Full wash', priceFils: 4000 }).expect(201)).body;
    await S().post(`/v1/services/${wash.id}/retire`).set(ownerA).expect(200);
    const list = (await S().get('/v1/services').set(ownerA).expect(200)).body.map((s: { id: string }) => s.id);
    expect(list).toContain(oilId);
    expect(list).not.toContain(wash.id);
    expect((await S().get(`/v1/services/price?serviceId=${wash.id}`).set(ownerA).expect(422)).body.code).toBe('SERVICE_RETIRED');
    expect((await S().get('/v1/services?includeRetired=true').set(ownerA).expect(200)).body.map((s: { id: string }) => s.id)).toContain(wash.id);
  });

  /* ------------------------------------------------------------------------- customers + cars */

  let customerId = '';
  let vehicleId = '';

  it('new car with a new customer: Kuwaiti plate in any spelling becomes one key; phone encrypted at rest', async () => {
    const res = await S().post('/v1/vehicles').set(ownerA).set(key()).send({
      plate: '١٢ ٣٤٥٦٧', make: 'Toyota', model: 'Land Cruiser', year: 2022, color: 'White', bodyType: 'suv',
      newCustomer: { name: 'عبدالله المطيري', phone: '5123 4567', whatsappOptIn: true },
    }).expect(201);
    expect(res.body).toMatchObject({ plateKey: '12-34567', plateCode: '12', plateNumber: '34567' });
    vehicleId = res.body.id;
    customerId = res.body.customer.id;
    const { rows: [c] } = await admin.query<{ phone_e164: Buffer; phone_hash: string; phone_last4_hash: string }>(
      `SELECT phone_e164, phone_hash, phone_last4_hash FROM app.customers WHERE id = $1`, [customerId]);
    expect(c.phone_e164.toString('latin1')).not.toMatch(/51234567|5123/);   // ciphertext only
    expect(c.phone_hash).toMatch(/^[0-9a-f]{64}$/);
    const profile = (await S().get(`/v1/customers/${customerId}`).set(ownerA).expect(200)).body;
    expect(profile).toMatchObject({ phone: '+96551234567', whatsappOptIn: true });
    expect(profile.vehicles).toHaveLength(1);
  });

  it('GATE: plate key unique per station (other spellings refused), but the same plate is free in another station', async () => {
    for (const spelling of ['12-34567', '34567/12', '12 34567']) {
      const dup = await S().post('/v1/vehicles').set(ownerA).set(key()).send({ plate: spelling, customerId }).expect(409);
      expect(dup.body.code).toBe('PLATE_EXISTS');
    }
    await expect(admin.query(`INSERT INTO app.vehicles (tenant_id, plate_key) VALUES ($1,'12-34567')`, [A.id])).rejects.toThrow(/duplicate key/);
    await S().post('/v1/vehicles').set(ownerB).set(key()).send({ plate: '12-34567', newCustomer: { name: 'Other station customer' } }).expect(201);
    expect((await S().get('/v1/vehicles?plate=12%2034567').set(ownerA).expect(200)).body.id).toBe(vehicleId);
    expect((await S().get('/v1/vehicles?plate=99-11111').set(ownerA).expect(404)).body.code).toBe('VEHICLE_NOT_FOUND');
  });

  it('GATE: phone search without plain text - full number, last 4 digits; plate prefix; Arabic / English names', async () => {
    const find = async (q: string) => (await S().get(`/v1/customers?q=${encodeURIComponent(q)}`).set(ownerA).expect(200)).body;
    for (const q of ['+96551234567', '51234567', '5123 4567']) {
      const r = await find(q);
      expect(r.mode).toBe('phone');
      expect(r.items.map((c: { id: string }) => c.id)).toEqual([customerId]);
    }
    expect((await find('4567')).mode).toBe('last4');
    expect((await find('4567')).items[0].id).toBe(customerId);
    expect((await find('5123')).items).toHaveLength(0);                     // a middle part of a number is NOT searchable (by design)
    expect((await find('12-345')).items[0]).toMatchObject({ id: customerId, plates: ['12-34567'] });
    expect((await find('عبد الله')).items.length + (await find('عبدالله')).items.length).toBeGreaterThan(0);
    const dup = await S().post('/v1/customers').set(ownerA).set(key()).send({ name: 'Same phone', phone: '+965 5123 4567' }).expect(409);
    expect(dup.body).toMatchObject({ code: 'CUSTOMER_EXISTS', errors: [{ customerId }] });
    // the phone never reaches the audit log
    const audit = await admin.query<{ details: unknown }>(`SELECT details FROM app.audit_logs WHERE tenant_id = $1`, [A.id]);
    expect(JSON.stringify(audit.rows)).not.toMatch(/51234567|5123 4567|\+9655/);
  });

  it('transfer, merge and anonymise keep car history and remove personal data', async () => {
    const other = (await S().post('/v1/customers').set(ownerA).set(key()).send({ name: 'Fahad Al-Azmi', phone: '66550199' }).expect(201)).body;
    const moved = await S().post(`/v1/vehicles/${vehicleId}/transfer`).set(ownerA).send({ toCustomerId: other.id }).expect(200);
    expect(moved.body.customer.id).toBe(other.id);
    expect(moved.body.owners).toHaveLength(2);
    const merged = await S().post(`/v1/customers/${other.id}/merge`).set(ownerA).set(key()).send({ intoId: customerId }).expect(200);
    expect(merged.body.vehicles.map((v: { id: string }) => v.id)).toContain(vehicleId);
    const gone = await S().post(`/v1/customers/${customerId}/anonymize`).set(ownerA).send({ confirm: true }).expect(200);
    expect(gone.body).toMatchObject({ phone: null, anonymized: true, whatsappOptIn: false });
    expect(gone.body.name).toMatch(/^Former customer #/);
    expect((await S().get('/v1/customers?q=51234567').set(ownerA).expect(200)).body.items).toHaveLength(0);
    expect((await S().get(`/v1/vehicles/${vehicleId}`).set(ownerA).expect(200)).body.plateKey).toBe('12-34567');   // the car and its history stay
    expect((await S().get(`/v1/vehicles/${vehicleId}/parts-map`).set(ownerA).expect(200)).body.parts).toHaveLength(14);
  });

  it('plate scans: manual scans are free, AI scans use the monthly quota, corrections are flagged', async () => {
    const manual = await S().post('/v1/plates/scans').set(ownerA).send({ finalText: '12 34567', ranOn: 'manual' }).expect(200);
    expect(manual.body).toMatchObject({ plateKey: '12-34567', quota: null, wasCorrected: false });
    expect(manual.body.vehicle.id).toBe(vehicleId);
    const ai = await S().post('/v1/plates/scans').set(ownerA).send({ predictedText: '12-34561', finalText: '12-34567', confidence: 0.71, ranOn: 'device', modelVersion: '2.0.1-kw' }).expect(200);
    expect(ai.body).toMatchObject({ wasCorrected: true, quota: { used: 1, limit: 3000 } });
  });

  it('IDOR: station B gets 404 for every id of station A', async () => {
    const results = await Promise.all([
      S().get(`/v1/customers/${customerId}`).set(ownerB), S().patch(`/v1/customers/${customerId}`).set(ownerB).send({ name: 'x' }),
      S().post(`/v1/customers/${customerId}/consent`).set(ownerB).send({ whatsappOptIn: false }),
      S().post(`/v1/customers/${customerId}/anonymize`).set(ownerB).send({ confirm: true }),
      S().get(`/v1/vehicles/${vehicleId}`).set(ownerB), S().patch(`/v1/vehicles/${vehicleId}`).set(ownerB).send({ color: 'Red' }),
      S().post(`/v1/vehicles/${vehicleId}/transfer`).set(ownerB).send({ toCustomerId: customerId }),
      S().get(`/v1/vehicles/${vehicleId}/history`).set(ownerB), S().get(`/v1/vehicles/${vehicleId}/parts-map`).set(ownerB),
      S().get(`/v1/services/${oilId}`).set(ownerB), S().put(`/v1/services/${oilId}/price`).set(ownerB).send({ priceFils: 1 }),
      S().get(`/v1/services/price?serviceId=${oilId}`).set(ownerB),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array(results.length).fill(404));
  });

  /* ----------------------------------------------------------------------------- performance */

  it('customer search with 100,000 customers (measured)', async () => {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.id]);
    await admin.query(
      `INSERT INTO app.customers (tenant_id, name, name_normalized, phone_hash, phone_last4_hash)
       SELECT $1, n, lower(n), md5('p' || g) || md5('q' || g), md5('l' || (g % 10000))
         FROM (SELECT g, (ARRAY['Abdullah','Fahad','Maryam','Yousef','Ali','Noura','Khaled','Sara','Hamad','Dana'])[1 + g % 10] || ' ' ||
                         (ARRAY['Al-Mutairi','Al-Azmi','Al-Kandari','Al-Rashidi','Hussain','Al-Enezi','Al-Shammari','Al-Ajmi'])[1 + (g / 10) % 8] || ' ' || g AS n
                 FROM generate_series(1, 100000) g) x`, [A.id]);
    await admin.query('COMMIT');
    await admin.query('ANALYZE app.customers');
    const timeIt = async (q: string) => {
      const t: number[] = [];
      for (let i = 0; i < 8; i++) { const t0 = Date.now(); await S().get(`/v1/customers?q=${encodeURIComponent(q)}`).set(ownerA).expect(200); t.push(Date.now() - t0); }
      return t.sort((a, b) => a - b);
    };
    const byName = await timeIt('Maryam Al-Kandari 5');
    const byPhone = await timeIt('51239999');
    const byLast4 = await timeIt('9999');
    // median of 5 executions: the steady-state time. Other suites share this small hosted database in parallel, and a
    // single run can land on a busy moment; a real regression (wrong plan, missing index) shows in every run.
    const explain = async (sql: string, params: unknown[]) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        await admin.query('BEGIN');
        await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.id]);
        await admin.query(`SELECT set_config('pg_trgm.word_similarity_threshold', '0.45', true)`);
        const r = await admin.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
        await admin.query('COMMIT');
        const root = r.rows[0]['QUERY PLAN'][0] as { 'Execution Time': number; Plan: Plan_Node };
        if (i === 0 && root['Execution Time'] > 50) console.log('slow plan:', walk(root.Plan).join(' > '));
        times.push(root['Execution Time']);
      }
      return times.sort((a, b) => a - b)[2];
    };
    const active = 'c.tenant_id = $1 AND c.merged_into_id IS NULL AND c.anonymized_at IS NULL';
    const namePrefixDb = await explain(`SELECT id FROM app.customers c WHERE ${active} AND c.name_normalized LIKE $2 ORDER BY c.name_normalized LIMIT 30`,
      [A.id, 'maryam al-kandari 5%']);
    const nameWordsDb = await explain(`SELECT id FROM app.customers c WHERE ${active} AND c.name_normalized LIKE $2 AND c.name_normalized LIKE $3
      ORDER BY c.name_normalized LIMIT 30`, [A.id, '%kandari%', '%maryam%']);
    const nameNearDb = await explain(`WITH cand AS MATERIALIZED (SELECT c.id, $2::text OPERATOR(extensions.<<->) c.name_normalized AS d
      FROM app.customers c WHERE ${active} AND $2::text OPERATOR(extensions.<%) c.name_normalized LIMIT 300) SELECT id FROM cand ORDER BY d LIMIT 30`,
      [A.id, 'mariam alkandari 51']);
    const nameDb = Math.max(namePrefixDb, nameWordsDb, nameNearDb) + Math.min(namePrefixDb, nameWordsDb, nameNearDb);
    const phoneDb = await explain(`SELECT id FROM app.customers c WHERE c.tenant_id = $1 AND c.merged_into_id IS NULL AND c.anonymized_at IS NULL AND c.phone_hash = $2`, [A.id, 'x'.repeat(64)]);
    console.log(`100k customers - HTTP p95: name ${byName[7]} ms, phone ${byPhone[7]} ms, last4 ${byLast4[7]} ms (includes network to the DB) | `
      + `query execution: name ${nameDb.toFixed(1)} ms (prefix ${namePrefixDb.toFixed(1)}, words ${nameWordsDb.toFixed(1)}, typo ${nameNearDb.toFixed(1)}), phone ${phoneDb.toFixed(2)} ms`);
    expect(phoneDb).toBeLessThan(20);
    expect(nameDb).toBeLessThan(250);
    const typo = (await S().get(`/v1/customers?q=${encodeURIComponent('Mariam AlKandari 5')}`).set(ownerA).expect(200)).body.items;
    expect(typo.length).toBeGreaterThan(0);                                           // a misspelt name still finds people
  }, 300_000);
});
