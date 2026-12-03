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

## Audit job handler and notification inbox

- `GET /v1/notifications` returns only the authenticated recipient's notification IDs, types and timestamps. The query combines tenant RLS with an explicit account predicate. A cursor must belong to the same account. The Station database role can select only metadata columns within its tenant. Runtime roles cannot select payloads, insert notifications, set read state or delete rows.
- `verifyScheduledTenantAudit` reuses the single-tenant read-only audit verifier and requires an externally trusted checkpoint. It rejects missing or mismatched checkpoints, a broken chain and unreadable data, returning a new head only after successful verification. Queue scheduling, checkpoint custody and alerts still need approved operating contracts.
- Outbox writers, provider delivery and push token storage remain pending. The inbox uses synthetic fixture events for tests. No provider credentials or requests were used.

Node 22.23.5 and native PostgreSQL 16.16 verified all 241 tests across 29 suites in two sequential disposable fixtures with zero skipped. The application batch passed 171 tests across 23 suites and reached 90.99% selected-module line coverage. Notifications reached 100% line coverage. The database batch passed 70 tests across six suites. Strict ACL/RLS passed in each fixture. Both commands exited 0. The union of passing suite paths matched the complete test inventory with no overlap. Typecheck, lint, formatting, build and `git diff --check` also exited 0.

Single-fixture attempts exited 1 when the filesystem ran out of space. The first recorded 201 passing tests and 40 failed tests with PostgreSQL SQLSTATE `53100`. The second recorded 228 passing and 13 failed tests and passed strict ACL/RLS. The successful validation used a temporary PostgreSQL startup wrapper limited to disposable data directories with `max_wal_size=128MB`, `min_wal_size=32MB` and `checkpoint_timeout=30s`. The repository fixture and its durability settings were preserved. [PostgreSQL 16 checkpoint configuration](https://www.postgresql.org/docs/16/runtime-config-wal.html#RUNTIME-CONFIG-WAL-CHECKPOINTS)

With the native disposable fixture environment configured, reproduce the case split from `Backend/` as follows.

```sh
db_suites='Db_Tooling|Baseline_Migrations|Runtime_Acl|Worker_Schedule_Schema|Platform_Provisioning|Disposable_Seed_Guard'
npm run test:phase1a -- --coverage --testPathIgnorePatterns "$db_suites"
npm run test:phase1a -- "$db_suites"
```

## Worker discount setting

`GET/PATCH /v1/settings` now supports the explicit `worker_discount_allowed` Boolean from the assignment. PATCH can save it and `arabic_indic_digits` in one transaction, with one audit event for each changed key. An audit failure rolls back all changed settings and events. The stored flag has no default and awaits the Orders consumer and its discount policy.

The Settings, baseline migration, and runtime ACL suites passed 21/21 tests with no skips on Node 22.23.5 and disposable PostgreSQL 16.16. Strict ACL/RLS, lint, formatting, typecheck, build, and `git diff --check` exited 0.

## Disposable audit batch

The [audit batch rehearsal](../../Backend/Tooling/Audit_Verification/README.md) runs the checkpoint-gated handler over two synthetic Stations using a read-only connection. Its success profile verifies both chains, including an older valid checkpoint. Its negative profile keeps processing and exits 1 for checkpoint mismatches, missing checkpoints, unknown tenants and unavailable connections. It emits fixed result codes and row counts. Both flows leave the audit rows unchanged.

The audit batch and Access HTTP focused run passed 11/11 tests across two suites with zero skipped on Node 22.23.5 and disposable PostgreSQL 16.16. The three audit cases checked the subprocess codes, sanitized output and unchanged rows. Strict ACL/RLS passed, exit 0.

## Worker schedule integrity

Strict verification checks the exclusion constraint's active GiST index, exact operator classes and half-open date and time ranges. It also checks the tenant foreign key and the validated composite profile and creator foreign keys. Disposable tests drop the exclusion, Worker link or creator link in a rolled-back transaction and require a drift finding. Schedule writes and Attendance semantics still require the agreed contract.

The focused run covered four suites for Worker schedules, runtime ACL, Access and onboarding. All 40/40 tests passed with zero skipped on Node 22.23.5 and disposable PostgreSQL 16.16. Strict ACL/RLS, lint, formatting, typecheck and build exited 0.

## Live Access and public request contracts

OpenAPI now describes five existing Station Access operations for permissions and roles and the existing `POST /v1/public/station-requests` intake. The tests validate real responses for role and permission reads, scope/tenant denial, conflicts, and role deletion with an empty 204 response. The public endpoint's acknowledgement contains only `received`, including the suppressed form submission. These are contract and test changes. Runtime controllers are unchanged.

The integrated Access, onboarding, Worker schedule and runtime ACL run passed 40/40 tests. Strict ACL/RLS and all four Backend quality checks passed. [Shared OpenAPI](../../Api_Contract/Open_Api.yaml)

## Accounting month locks

The migration adds a private, tenant-scoped month lock around the journal's existing `entry_date`. Posting, header edits, date moves and line edits serialize with month closure. The losing write either sees the closed period or receives a PostgreSQL serialization error on an older snapshot. Existing journal reads and per-entry locks remain. Runtime roles receive no table or function access. The future close API needs Finance authorization, an audit event and a mapping from `journal_period_locked` to `409 PERIOD_LOCKED`. A single tenant-month row coordinates these writes, so volume acceptance belongs with the eventual posting integration. [Period lock migration](../../Backend/Database/Migrations/202612022000_Accounting_Period_Locks.sql)

Five focused suites passed 48/48 tests with strict ACL/RLS. The cases include rejected closed-month changes, rollback, authorization, drift, and both close/post orderings at `READ COMMITTED` and `REPEATABLE READ`. Lint, formatting, typecheck and build exited 0.

## Import and export metadata

Private import jobs, import row actions and export jobs now have forced tenant RLS and no runtime grants. The migration allows the published import and ordinary export types, bounds row ordinals and preview counts, retains the same-tenant confirmer and requester links, and protects row and job identities. File locations, workbook content, raw errors, export filters and confirm/undo execution await their contracts. [Migration](../../Backend/Database/Migrations/202612022100_Data_Exchange_Metadata.sql)

The exchange, migration and runtime ACL focused run passed 25/25 tests across three suites. The final single-fixture regression on Node 22.23.5 and native PostgreSQL 16.16 passed 267/267 tests across 32 suites, zero skipped, with 91.32% selected-module line coverage. Both runs and strict ACL/RLS exited 0. Lint, formatting, typecheck, build and `git diff --check` exited 0.

## Starting checkpoint at `7428c56`

The same 267/267 tests passed across 32 suites with zero skipped, strict ACL/RLS and 91.32% selected-module line coverage on the cached, pinned PostgreSQL 16/pgvector Docker image. The standalone Redis test passed 1/1 using its pinned Docker image. Both used the local Unix socket and disposable loopback containers and exited 0. The local image cache lacked `node:22.23.5-alpine`, so the production image rebuild and non-root smoke were not run. Hosted CI and managed database checks remain pending.

## Current production image rebuild

The local Docker build used the committed Backend inputs at `7428c56` on Linux ARM64. `node:22.23.5-alpine` resolved to `sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a`. The first build exited 1 during `npm ci` after a registry connection reset. An identical retry exited 0. The image declares `USER node`.

From `Backend`, use the same check as Backend CI:

```sh
docker build --tag vehicle-service-backend:local .
docker run --rm --interactive --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --entrypoint node vehicle-service-backend:local - 22.23.5 \
  < Tooling/Container/Production_Smoke.js
```

The smoke exited 0 with Node `v22.23.5`, UID and GID 1000, `NODE_ENV=production`, two valid compiled entrypoints, excluded development tools and a native Argon2 hash and verification. `actionlint` passed the changed workflow. The check runs without starting either HTTP application. Hosted GitHub Actions, Trivy and managed connectivity still require separate evidence.

The final implementation snapshot `e91a4fa` rebuilt successfully from its committed production inputs. The image ID was `sha256:7b0c5ffecdc48eaf884a626f47f147783db17dcbf33081661c11279d14b25219`. The offline smoke passed again, and a separate check confirmed that `yauzl` and `saxes` were absent from production dependencies. All three commands exited 0.

## Private data integrity and restore verification

On Node 22.23.5 and native PostgreSQL 16.16, `npm run test:phase1a -- Tests/Integration/Runtime_Acl.spec.ts Tests/Integration/Data_Exchange_Metadata.spec.ts Tests/Integration/Journal_Period_Locks.spec.ts` passed 31/31 across three suites and strict ACL/RLS. The catalog check now requires valid ordered tenant keys and their enforcement triggers for the private import, export and journal-month tables. Disposable drift cases cover unvalidated and disabled foreign keys, an export requester binding without tenant scope and the missing month key.

The [native logical restore rehearsal](../../Backend/Tooling/Recovery/README.md) with the stricter verifier passed 1/1 and strict ACL/RLS. It restored a 266,079-byte archive in 211 ms and preserved 30 migration records, three synthetic stations, nine users, two balanced journals and one closed month. A restored closed month rejected new posting and line edits. A peer tenant could post in the same month under rollback. Station, Platform and usage logins remained denied. Both commands exited 0. Managed PITR, staging restore and finance APIs remain open.

## Offline workbook structure validation

The [local preflight CLI](../../Backend/Tooling/Workbook/README.md) inspects a bounded `.xlsx` file and emits only sheet, row and cell counts. The parser checks ZIP and XML integrity, internal workbook relationships and resource bounds without extracting entries or opening relationships. Live domain validation, previews, confirmation, undo and export remain gated by the contracts in [Ahmed's decision register](AHMED_APPROVALS.md).

The focused workbook suite passed 7/7 on Node 22.23.5, including real subprocess success and failure, redacted output and acceptance of 10,000 declared rows with rejection of the next row. The pinned ZIP and XML dependencies are development-only. The lock contains no ExcelJS because of the open advisory against the current release. `npm ci`, both audit gates, lint, formatting, typecheck and build exited 0. The full dependency audit reports three existing moderate development findings and the production audit reports zero. [ExcelJS advisory](https://github.com/advisories/GHSA-jf4h-9vf8-6gmp)

## Final ownership sprint regression

The committed `e91a4fa` source and lock passed `npm run test:phase1a -- --coverage` on Node 22.23.5 with native PostgreSQL 16.16 and again with the pinned Docker PostgreSQL 16/pgvector image. Both complete runs exited 0 with 276/276 tests, 33/33 suites, zero skipped, 91.32% selected-module line coverage and strict ACL/RLS. The earlier native attempts hit disk exhaustion during fixture setup and execution. The final native run passed in a single fixture after space became available. `npm run test:redis-limits` passed 1/1 on pinned local Docker Redis, exit 0. Lint, formatting, typecheck and build also exited 0 against the committed snapshot.

The native restore rehearsal rerun at `e91a4fa` passed 1/1 with strict ACL/RLS and exit 0. It restored a 266,074-byte archive in 205 ms and repeated the journal, month lock, migration history and access checks.

All database and Redis sessions in this verification used disposable local services. Hosted GitHub Actions, operational TLS and pooler compatibility, the approved image scan and managed recovery still need separate execution evidence.

## Data Operations sprint

`7c4075b` adds offline typed row validation and a redacted XLSX rejection report. Its focused suites passed 20/20 on Node 22.23.5, exit 0. They cover literal files produced by the approved writer, malformed XML and archive entries, unsupported relationships, byte/row limits, redacted diagnostics, duplicate groups, text formula prefixes and safe no-overwrite publication. The report contains no source workbook values. [Offline commands](../../Backend/Tooling/Workbook/README.md) · [Owner decisions](DATA_EXCHANGE_CONTRACTS.md)

`a5df816` adds private metadata to the disposable logical restore. The native rehearsal passed 1/1 with strict ACL/RLS, exit 0. It recovered two import jobs, three import rows and two export jobs across two tenants, including the exact export expiry and existing journal data. The migration owner remained tenant-scoped, a foreign job reference failed, a rollback probe left expiry unchanged, and the three runtime logins remained denied. The observed restore took 199 ms from a 266,554-byte archive. [Restore procedure](../../Backend/Tooling/Recovery/README.md)

`fafb1ef` adds the Station incident rehearsal. The focused native suite passed 12/12 with strict ACL/RLS, exit 0. The real single-connection pool test verifies degraded health, sanitized readiness and authenticated 503 responses, request correlation, and separate Station sessions after pool recovery. [Incident runbook](Operational_Runbooks.md#disposable-station-rehearsal)

The combined implementation passed `npm run test:phase1a -- --coverage` on native PostgreSQL 16.16 and pinned local Docker PostgreSQL 16. Each run exited 0 with 290/290 tests, 34/34 suites, zero skipped, strict ACL/RLS and 91.32% selected-module line coverage. Lint, formatting, typecheck, build and the Git diff checks exited 0. `npm ci` and both npm audit gates passed with the pinned development writer `write-excel-file` 4.1.1 and `fflate` 0.8.3. The full audit still reports three existing moderate development findings. The production audit reports zero findings.

A separate lockfile installation with `npm ci --offline --omit=dev --ignore-scripts` and `npm ls --omit=dev --all --json` exited 0. The resulting production-only dependency tree excluded `write-excel-file`, `fflate`, `exceljs`, `yauzl` and `saxes`. The production image also built from the sprint lock and passed the offline Node 22.23.5 smoke as UID/GID 1000, exit 0. An independent module resolution check inside the image excluded the same five packages, exit 0. The pinned Docker Redis check passed 1/1, exit 0.

Reviewed all 49 previously in-progress and three unstarted requirements. The remaining unstarted items need approval for telemetry destinations/privacy, the branch receipt/tax snapshot, and Finance journal list and confirmation authority. The formula-safety requirement advances to in progress based on the offline XLSX writer. The approved business import/export contracts, hosted CI and operational verification are still pending. [Delivery tracker](MOSTAFA_MASTER_DELIVERY_TRACKER.md)
