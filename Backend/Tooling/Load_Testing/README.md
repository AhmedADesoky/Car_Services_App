# Disposable Station API load profiles

These profiles exercise the authenticated Station API with existing PostgreSQL migrations and synthetic workers from two different stations. The fixture starts the real API modules on an ephemeral loopback port. Each run verifies the fixture database login, TLS certificate, and a marker returned by the API. The k6 process uses local output and disables usage reporting. Temporary authentication material is removed when the run ends.

Run from `Backend/` with the locked Node dependencies, k6 on `PATH`, and the disposable PostgreSQL prerequisites.

```sh
VEHICLE_LOAD_PROFILE=smoke npm run test:phase1a -- --testRegex='Local_Load_Fixture[.]ts$' --runTestsByPath Tooling/Load_Testing/Local_Load_Fixture.ts
```

Set `PHASE1A_PG_BIN` to an already installed PostgreSQL 16 bin directory with pgvector to use the native fixture. The default harness uses its pinned Docker image. Keep the workstation free of other load while measuring.

Use `VEHICLE_LOAD_PROFILE=fixture` with the same command to verify readiness and both synthetic worker sessions without requiring k6. The four k6 profiles measure throughput and latency.

| Profile     | Schedule                                                                                |
| ----------- | --------------------------------------------------------------------------------------- |
| `smoke`     | 1 request/s for 5 seconds                                                               |
| `sustained` | 300 requests/s for 60 seconds                                                           |
| `burst`     | 1,000 requests/s for 10 seconds                                                         |
| `noisy`     | Baseline 30 and 20 requests/s for 20 seconds, then 300 and 20 requests/s for 20 seconds |

The profiles require every authenticated `GET /v1/auth/me` request to return HTTP 200 from the fixture, the scheduled iterations to finish without drops, and the p95 of successful responses to stay below 300 ms. The `noisy` profile additionally requires the second station's p95 to increase by at most 20% when the first station sends ten times as much traffic. The output counts HTTP 429 responses separately.

The current 120-requests-per-minute IP throttle still applies. The sustained, burst, and noisy profiles hit that limit from one loopback IP. Shared tenant-aware limits and representative traffic, data, and infrastructure are needed for SCL-02 and SCL-04 acceptance. A local result describes a single endpoint on this workstation.
