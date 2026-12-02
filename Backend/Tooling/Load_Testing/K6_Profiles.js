import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const fixturePath = __ENV.VEHICLE_LOAD_FIXTURE ?? '';
if (!/\/vehicle-load-[A-Za-z0-9]+\/fixture\.json$/.test(fixturePath)) {
  throw new Error('Run k6 through the disposable load fixture');
}
const fixture = JSON.parse(open(fixturePath));
const resultPath = fixturePath.slice(0, -'fixture.json'.length) + 'result.json';
const target = fixture.origin?.match(/^http:\/\/127\.0\.0\.1:([0-9]{1,5})$/);
if (
  !target ||
  Number(target[1]) < 1024 ||
  Number(target[1]) > 65535 ||
  !/^[a-f0-9]{16}$/.test(fixture.runId) ||
  typeof fixture.primaryAccess !== 'string' ||
  typeof fixture.peerAccess !== 'string'
) {
  throw new Error('An active, verified loopback load fixture is required');
}

const rate = (requestsPerSecond, duration, preAllocatedVUs, maxVUs, startTime = '0s') => ({
  executor: 'constant-arrival-rate',
  rate: requestsPerSecond,
  timeUnit: '1s',
  duration,
  startTime,
  preAllocatedVUs,
  maxVUs,
  gracefulStop: '3s',
});

const plans = {
  smoke: { requests: 5, scenarios: { smoke: rate(1, '5s', 1, 2) } },
  sustained: { requests: 18000, scenarios: { sustained: rate(300, '60s', 100, 250) } },
  burst: { requests: 10000, scenarios: { burst: rate(1000, '10s', 300, 500) } },
  noisy: {
    requests: 7400,
    scenarios: {
      primary_baseline: rate(30, '20s', 10, 20),
      peer_baseline: rate(20, '20s', 6, 12),
      primary_stressed: rate(300, '20s', 100, 250, '24s'),
      peer_stressed: rate(20, '20s', 6, 12, '24s'),
    },
  },
};
if (!Object.hasOwn(plans, fixture.profile)) throw new Error('Unknown local load profile');
const plan = plans[fixture.profile];
const profileDuration = 'successful_profile_latency';

export const options = {
  scenarios: plan.scenarios,
  maxRedirects: 0,
  discardResponseBodies: true,
  thresholds: {
    checks: ['rate==1'],
    dropped_iterations: ['count==0'],
    [profileDuration]: ['p(95)<300'],
    iterations: [`count>=${plan.requests}`],
  },
};

const baselinePeer = new Trend('peer_baseline_latency', true);
const stressedPeer = new Trend('peer_stressed_latency', true);
const successfulProfile = new Trend(profileDuration, true);
const rateLimited = new Counter('profile_rate_limited');

export function setup() {
  const ready = http.get(`${fixture.origin}/v1/ready`, { timeout: '3s', tags: { operation: 'fixture_readiness' } });
  if (ready.status !== 200 || ready.headers['X-Vehicle-Load-Fixture'] !== fixture.runId) {
    throw new Error('The loopback API did not identify itself as the approved disposable fixture');
  }
}

export default function stationProfile() {
  const phase = exec.scenario.name;
  const peer = phase === 'peer_baseline' ? baselinePeer : phase === 'peer_stressed' ? stressedPeer : undefined;
  const response = http.get(`${fixture.origin}/v1/auth/me`, {
    headers: { Authorization: `Bearer ${peer ? fixture.peerAccess : fixture.primaryAccess}` },
    timeout: '3s',
    tags: { operation: 'station_profile' },
  });
  const matched = check(response, {
    'authenticated request reached the fixture': (result) =>
      result.status === 200 && result.headers['X-Vehicle-Load-Fixture'] === fixture.runId,
  });
  if (response.status === 429) rateLimited.add(1);
  if (matched) {
    successfulProfile.add(response.timings.duration);
    if (peer) peer.add(response.timings.duration);
  }
}

export function handleSummary(data) {
  const metrics = data.metrics;
  return {
    [resultPath]: JSON.stringify({
      requests: metrics.iterations?.values.count ?? 0,
      dropped: metrics.dropped_iterations?.values.count ?? 0,
      rateLimited: metrics.profile_rate_limited?.values.count ?? 0,
      passedRate: metrics.checks?.values.rate ?? 0,
      p95: metrics[profileDuration]?.values['p(95)'] ?? null,
      peerBaseline: metrics.peer_baseline_latency?.values['p(95)'] ?? null,
      peerStressed: metrics.peer_stressed_latency?.values['p(95)'] ?? null,
    }),
  };
}
