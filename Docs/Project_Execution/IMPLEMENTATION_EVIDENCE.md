# Implementation evidence

This file records the current P0 changes and results. Detailed requirement status, prior verification and exact ownership references remain in the [delivery tracker](MOSTAFA_MASTER_DELIVERY_TRACKER.md).

## Implemented changes

- Station requests use a tenant quota after cryptographic validation and before PostgreSQL session work. Public routes, invalid credentials and explicit sensitive routes retain the IP budget. Redis shares the policy between replicas. Development and test runtimes can use the existing in-memory store. The Admin API retains its separate policy.
- New tenants receive the five ledger defaults in the tenant creation transaction. A private, pinned trigger uses forced RLS and restores the caller's tenant context. Station and Platform roles have no direct ledger access.
- The Backend workflow includes a disposable Redis gate. GitHub execution is tracked separately from local results.
- `PATCH /v1/branches/{id}` edits branch name, address, phone, Station-local nonoverlapping opening hours and optional receipt prefix. It validates the quoted `If-Match` version, rechecks tenant-wide permission under the write lock, and appends an audit action without contact values. `GET /v1/branches` retains its cursor and includes configured fields.
- `GET /v1/auth/me` reads profile fields from the same per-request PostgreSQL snapshot as the verified session. There is no cross-request session cache or replacement for the session authority.
- The new migration files are [202612021000_Accounting_Provision_Default_Accounts.sql](../../Backend/Database/Migrations/202612021000_Accounting_Provision_Default_Accounts.sql) and [202612021100_Branches_Editable_Details.sql](../../Backend/Database/Migrations/202612021100_Branches_Editable_Details.sql). Historical files and checksum manifests were preserved.

## Local results

All database and Redis checks used disposable local fixtures on Node 22.23.5. PostgreSQL native was 16.16. Redis was 7.4 in a pinned local Docker container. Redis credentials and namespace were generated for each fixture.

| Command or check | Results |
|---|---|
| Fresh `npm ci --no-audit --no-fund` in a temporary snapshot | Exit 0. Installed the locked dependencies, including `@redis/client` 6.4.0, in the snapshot. |
| `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build` | Exit 0. |
| Native `npm run test:phase1a -- --coverage` | 224/224 passed across 26 suites, zero skipped, 89.64% selected-module line coverage, strict ACL/RLS passed, exit 0. |
| `npm run test:redis-limits` | 1/1 passed, exit 0. Two independent connections shared the tenant and IP budgets under concurrency. Repeated initialization, independent tenant quota and outage handling passed. |
| `npm audit --audit-level=critical` and `npm audit --omit=dev --audit-level=high` | Both exited 0. The development tree has three moderate findings. The production audit found zero vulnerabilities. |
| `actionlint`, Gitleaks and `git diff --check` | Workflow syntax, staged secret scans, and whitespace checks passed locally. Hosted workflow execution is pending. |
| Docker `npm run test:phase1a -- --coverage` | Exit 1. Nine suites and 116 tests passed. Seventeen suites and 108 tests failed after the fixture stopped accepting connections, starting during the nested cleanup test. The strict gate could not connect. |
| Local `docker build --tag vehicle-service-backend:p0-check .` | Exit 1 before smoke. Docker reported a read-only containerd metadata filesystem. The host data volume showed 158 MiB free. The previous successful image smoke predates this change. |

The initial shared Redis application run exposed duplicate Nest storage initialization. The storage now reuses one startup promise, and a regression covers concurrent initialization. A branch migration initially failed the runner's ordinary-string syntax check. Its phone constraint now uses a character class and passes the existing migration checks.

## Load measurements

The profiles exercised authenticated `GET /v1/auth/me` with `VEHICLE_LOAD_REDIS=1`, k6 2.1.0, and the existing workload thresholds. Full run commands are in the [load fixture README](../../Backend/Tooling/Load_Testing/README.md). The initial Redis-backed run removed the shared-IP failure but the sustained run dropped 84 iterations and the burst run dropped 1,838. Their successful p95 values were 54.65 ms and 1,557.24 ms respectively. Both profiles exited 1. The hot route then moved its profile read into the verified session query.

| Final profile | Iterations | Dropped | HTTP 429 | Successful p95 | Exit |
|---|---:|---:|---:|---:|---:|
| Noisy-neighbor, station 10× | 7,403 | 0 | 0 | 7.44 ms | 0 |
| 300 requests/s for 60 seconds | 18,001 | 0 | 0 | 4.38 ms | 0 |
| 1,000 requests/s for 10 seconds | 10,001 | 0 | 0 | 29.78 ms | 0 |

All completed responses passed. Peer p95 changed by −48.8% during the noisy phase, within the allowed 20% increase. Each profile was followed by a passing strict RLS/ACL check. These results are for one endpoint, a synthetic dataset, and one workstation. Shared budgets were tested across two Redis clients. Managed TLS, multiple deployed replicas, the actual production pooler, full business traffic and recovery remain separate acceptance checks.

## Local milestones

- `bbc6e30` isolates Station request budgets with Redis.
- `b5627ec` provisions tenant ledgers and supports branch edits.
- The tracked repository changes stay on `mostafa/backend-platform-devops`. GitHub runs, publish, merge and deployment require their own authorized process.
