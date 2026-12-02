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

## Worker delivery

- `GET /v1/workers` filters by branch, status, role and literal search. It uses a bounded cursor based on the Worker profile ID. A branch-scoped actor must cover every linked membership and the primary branch. An accountless profile requires Station-wide scope.
- `GET /v1/workers/{id}` returns a versioned directory profile. `PATCH /v1/workers/{id}` uses `If-Match` and edits only job title. The write rechecks the actor's session and scope after locking. A narrowly granted routine updates the title through forced RLS. The transaction appends a typed audit event and excludes title text from its details. Raw `app_rw` credentials remain trusted and must stay within the Station service boundary.
- `POST /v1/workers/{id}/role` uses the same transaction-aware implementation as the existing Access route. A Station Owner replaces the linked account's role set with one role. Role changes protect the last active Owner and invalidate previous sessions and permission versions.
- `GET /v1/workers/{id}/devices` and `DELETE /v1/workers/{id}/devices/{deviceId}` give a Station Owner Worker session controls. Sign-out ends only the selected device's access, refresh and pending MFA, with an atomic audit record. It leaves the Station binding available for a later sign-in.
- `GET /v1/me` returns the authenticated account's linked Worker profile and language. `PATCH /v1/me` accepts only `ar` or `en` for that account. Repeating the saved language creates no duplicate audit event. `/v1/auth/me` retains its existing response shape.
- The document metadata migration validates tenant and Worker object keys, SHA-256 length and finite expiry. Worker profile, schedule and document base tables retain their runtime denials. National ID, pay, encrypted contacts and document links are absent from these API DTOs.

| Local verification | Result |
|---|---|
| Node 22.23.5 and native PostgreSQL 16.16, `npm run test:phase1a -- --coverage` | 235/235 tests passed across 27 suites, zero skipped. Strict ACL/RLS passed. Selected module line coverage 90.71%. Workers 99.33%. Exit 0. |
| `npm run test:redis-limits` | The pinned local Redis container ran 1/1 integration test, exit 0. |
| `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, `git diff --check` | Exit 0. |

The first full snapshot omitted two tracked Kotlin files needed by the Backend Android source checks. Both passed in the final run after copying the files from Git. Android source was unchanged. No hosted services or production databases were used. The verification used native PostgreSQL and a local Redis container. GitHub and managed runtime acceptance remain open.

## Settings and integration storage

- `GET /v1/settings` returns the configured Station digit preference. Unset produces `{}`. `PATCH /v1/settings` accepts only the Boolean `arabic_indic_digits` key. Tenant-wide `settings.manage` is checked again in the write transaction. Changed values append a typed audit event, and repeated values are a no-op.
- The [Settings migration](../../Backend/Database/Migrations/202612021600_Settings_Digit_Preference.sql) also creates a private `integrations` table with forced tenant RLS. Production providers and writes remain gated on tenant encryption, validated provider contracts, and authorized health checks. Runtime roles cannot read its metadata or ciphertext.
- In the disposable PostgreSQL 16.16 fixture on Node 22.23.5, the focused suite passed 20/20 across three suites. The full regression passed 238/238 across 28 suites, with no skips and strict ACL/RLS passed. Selected-module line coverage was 90.88%, with 100% Settings line coverage. Typecheck, lint, formatting, build and `git diff --check` exited 0.
