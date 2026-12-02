import 'reflect-metadata';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { connectDisposable, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { startDisposableRedis } from './Disposable_Redis';

let redis: Awaited<ReturnType<typeof startDisposableRedis>> | undefined;
beforeAll(async () => {
  if (process.env.VEHICLE_LOAD_REDIS !== '1') return;
  // The API always connects to a generated Redis fixture, never a caller-supplied endpoint.
  redis = await startDisposableRedis();
  process.env.STATION_RATE_LIMIT_REDIS_URL = redis.url;
  process.env.STATION_RATE_LIMIT_NAMESPACE = redis.namespace;
}, 190_000);

afterAll(async () => {
  delete process.env.STATION_RATE_LIMIT_REDIS_URL;
  delete process.env.STATION_RATE_LIMIT_NAMESPACE;
  await redis?.close();
});

const profiles = ['fixture', 'smoke', 'sustained', 'burst', 'noisy'];
const workerUsername = 'karim.adel';

interface Load_Result {
  requests: number;
  dropped: number;
  rateLimited: number;
  passedRate: number;
  p95: number | null;
  peerBaseline: number | null;
  peerStressed: number | null;
}

async function stationWorkerAccess(origin: string, stationCode: string, stationName: string, password: string) {
  const post = (route: string, body: Record<string, string>) =>
    fetch(`${origin}/v1/${route}`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  const binding = await post('devices/bind', { stationCode, platform: 'android' });
  if (!binding.ok) throw new Error('Synthetic load worker device binding failed');
  const { deviceId } = (await binding.json()) as { deviceId?: string };
  if (!deviceId) throw new Error('Synthetic load worker has no verified device');
  const login = await post('auth/login', { stationCode, deviceId, username: workerUsername, password });
  if (!login.ok) throw new Error('Synthetic load worker sign-in failed');
  const { accessToken, refreshToken } = (await login.json()) as { accessToken?: string; refreshToken?: string };
  if (!accessToken || !refreshToken) throw new Error('Synthetic load worker did not obtain a full session');
  const me = await fetch(`${origin}/v1/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!me.ok) throw new Error('Synthetic load worker could not read its own station profile');
  const user = (await me.json()) as { id?: string; username?: string; stationName?: string; roles?: string[] };
  if (
    !user.id ||
    user.username !== workerUsername ||
    user.stationName !== stationName ||
    !user.roles?.includes('worker')
  ) {
    throw new Error('Synthetic load worker does not match its expected station');
  }
  return { accessToken, userId: user.id };
}

function runK6(fixturePath: string, configPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'k6',
      ['run', '--quiet', '--no-usage-report', '--config', configPath, join(__dirname, 'K6_Profiles.js')],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          K6_NO_USAGE_REPORT: 'true',
          VEHICLE_LOAD_FIXTURE: fixturePath,
        },
        stdio: 'ignore',
        signal: AbortSignal.timeout(120_000),
      },
    );
    child.once('error', () => reject(new Error('Local k6 could not start or exceeded its time limit')));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

function assertLoadResult(profile: string, code: number, result: Load_Result): void {
  console.log(
    `Load ${profile}: ${result.requests} iterations, ${result.dropped} dropped, ${result.rateLimited} HTTP 429, ${(result.passedRate * 100).toFixed(1)}% passed, successful p95 ${result.p95?.toFixed(2) ?? 'unavailable'} ms.`,
  );
  if (code !== 0) throw new Error('k6 load thresholds were not met');
  if (profile !== 'noisy') return;
  if (
    result.peerBaseline === null ||
    result.peerStressed === null ||
    !Number.isFinite(result.peerBaseline) ||
    !Number.isFinite(result.peerStressed) ||
    result.peerBaseline <= 0
  ) {
    throw new Error('Both noisy-neighbor phases must contain valid peer latency measurements');
  }
  const change = (result.peerStressed - result.peerBaseline) / result.peerBaseline;
  console.log(`Peer p95 changed by ${(change * 100).toFixed(1)}% under tenfold load from the other station.`);
  if (change > 0.2) throw new Error('Peer p95 increased by more than 20 percent');
}

test('measures the Station API against its verified disposable database', async () => {
  const profile = process.env.VEHICLE_LOAD_PROFILE ?? 'smoke';
  if (!profiles.includes(profile)) throw new Error('Choose a supported local load profile');
  if (profile !== 'fixture' && spawnSync('k6', ['version'], { stdio: 'ignore', timeout: 5000 }).status !== 0) {
    throw new Error('The local k6 executable is required to run a load profile');
  }
  if (process.env.NODE_ENV !== 'test') throw new Error('Run with the disposable PostgreSQL harness');
  const fixture = disposableFixture();
  const caPath = process.env.DB_SSL_CA_PATH;
  if (!caPath || (await readFile(caPath, 'utf8')) !== fixture.ca)
    throw new Error('The fixture TLS certificate is required');
  const verifiedApp = await connectDisposable('app');
  const { rows: stations } = await verifiedApp
    .query<{ station_code: string; display_name: string }>(
      "SELECT station_code, display_name FROM app.tenants WHERE station_code IN ('ALNOUR', 'SPEEDFIX')",
    )
    .finally(() => verifiedApp.end());
  const primaryStation = stations.find(({ station_code }) => station_code === 'ALNOUR');
  const peerStation = stations.find(({ station_code }) => station_code === 'SPEEDFIX');
  if (!primaryStation || !peerStation) throw new Error('The two seeded load stations are required');

  const { App_Module } = await import('../../src/App_Module');
  const { configureApp } = await import('../../src/Main_Setup');
  const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
  const app = await NestFactory.create(App_Module, { logger: false });
  const directory = await mkdtemp(join(tmpdir(), 'vehicle-load-'));
  try {
    app.use((_request: Request, response: Response, next: NextFunction) => {
      response.setHeader('X-Vehicle-Load-Fixture', fixture.runId);
      next();
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const ready = await fetch(`${origin}/v1/ready`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!ready.ok || ready.headers.get('X-Vehicle-Load-Fixture') !== fixture.runId) {
      throw new Error('The load fixture API is not ready');
    }
    const [primary, peer] = await Promise.all([
      stationWorkerAccess(origin, primaryStation.station_code, primaryStation.display_name, fixture.seedPassword),
      stationWorkerAccess(origin, peerStation.station_code, peerStation.display_name, fixture.seedPassword),
    ]);
    if (primary.userId === peer.userId) throw new Error('Load workers must belong to different stations');
    if (profile === 'fixture') {
      console.log('Verified the local Station API and authenticated profiles for both synthetic stations.');
      return;
    }
    const fixturePath = join(directory, 'fixture.json');
    const resultPath = join(directory, 'result.json');
    const configPath = join(directory, 'k6.json');
    await writeFile(configPath, '{}', { mode: 0o600, flag: 'wx' });
    await writeFile(
      fixturePath,
      JSON.stringify({
        origin,
        profile,
        runId: fixture.runId,
        primaryAccess: primary.accessToken,
        peerAccess: peer.accessToken,
      }),
      { mode: 0o600, flag: 'wx' },
    );
    const code = await runK6(fixturePath, configPath);
    const resultText = await readFile(resultPath, 'utf8').catch(() => {
      throw new Error('k6 did not produce a local load summary');
    });
    assertLoadResult(profile, code, JSON.parse(resultText) as Load_Result);
  } finally {
    try {
      await app.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}, 150_000);
