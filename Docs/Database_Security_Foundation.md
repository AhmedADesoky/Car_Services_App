# Database Security Foundation

Phase 1A added disposable database verification, migration history protection, and catalog inspection. Phase 2 integrates the approved `c08c44f` Backend Core and Admin source with those safeguards. Always run these tests with a disposable PostgreSQL instance.

## Run the tests

Run from `Backend/` with Node.js 22.23.5, OpenSSL, and a local Docker Unix socket. On Windows, use WSL with Docker integration enabled. These commands reproduce the checked-in workflow's Node version and pinned PostgreSQL 16 image. They use synthetic credentials and data.

```sh
node --version
docker version --format '{{.Server.Version}}'
openssl version
docker pull pgvector/pgvector:0.8.7-pg16-bookworm@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f
npm ci
npm run typecheck
npm run build
env -u PHASE1A_PG_BIN npm run test:phase1a -- --coverage
```

The database and migration tests can also be run separately with `env -u PHASE1A_PG_BIN npm run test:phase1a -- Tests/Integration`. Use the full command to verify all compatibility checks and the 70% selected-module line coverage gate. The harness runs strict ACL inspection even when Jest fails. Either check can make the command exit nonzero. GitHub CI verification requires an actual successful workflow run.

Run just the disposable seed tests with Docker.

```sh
env -u PHASE1A_PG_BIN npm run test:phase1a -- Tests/Integration/Disposable_Seed
```

`npm run test:isolation` runs the auth and cross-tenant suites on a fresh fixture. To use installed PostgreSQL 16 binaries instead of Docker, provide the directory containing `initdb` and `pg_ctl`. The PostgreSQL installation needs TLS support and the `pgcrypto`, `citext`, `pg_trgm`, and `vector` extensions.

```sh
PHASE1A_PG_BIN=/absolute/path/to/postgresql-16/bin npm run test:phase1a
```

The harness starts a loopback PostgreSQL instance and generates separate bootstrap, migration, Station, Admin, and usage logins for each run. It also provisions a non-login owner for the Admin aggregate routines. Both APIs receive the generated TLS trust anchor, separate JWT secrets, and synthetic encryption keys. The harness disables outbound assistant calls. Admin onboarding tests intercept invitation delivery in memory. Bare `npm test` requires a verified fixture for database-backed suites. CI runs the same disposable harness.

`Db_Seed` is for the disposable test fixture only. Use the harness to seed it with generated credentials for the synthetic stations and users. The seed pins the fresh TLS certificate for that run and checks the loopback connection, database name and owner, run marker, and bootstrap login and effective role. It compares the current fixture context with its captured snapshot before writing. Clear explicit dotenv paths and overrides before running the harness or seed, including `DOTENV_CONFIG_PATH`, `DOTENV_CONFIG_OVERRIDE`, `DOTENV_PATH`, and `DOTENV_OVERRIDE`.

The harness uses a disposable TLS certificate to exercise both API clients and the migration tools. The actual pooler and operational certificate remain separate checks. The Kotlin source check covers local session clearing, preservation of station binding, and delegation to the session store. Backend CI watches both Kotlin files on pull requests and pushes to `main`. On `CarServices_Test`, the debug app signed out through the Station API and returned to sign-in with its station binding intact. A process restart loaded the persisted session and rotated an expired access token against the disposable database. With emulator connectivity disabled, Home showed its offline error. Retry restored the authenticated profile after reconnecting.

## Migration history and recovery

- For standalone `npm run Db_Migrate`, supply an idle, dedicated client through `MIGRATION_DATABASE_URL` and set `MIGRATION_CONNECTION_MODE` to `direct` or `session`. Use `session` with the Supabase session pooler on port 5432. The runner rejects the transaction pooler and unsupported DSN overrides. Set `MIGRATION_DB_SSL_CA_PATH` or use `DB_SSL_CA_PATH` for the CA. The connection verifies the certificate and hostname. Managed pooler behavior remains unverified.
- The current chain expects pre-provisioned `app_rw`, `platform_rw`, and `usage_rw` logins and a non-login `app_metrics_reader` aggregate owner. The migration actor must have effective and assumable membership of the aggregate owner. Runtime logins must have no such membership. Keep bootstrap credentials and operational role provisioning separate from migrations. The advisory-lock acquisition budget defaults to 10 seconds and session control operations have a five-second deadline. The runner checks the backend session and lock again before committing.
- Historical `0001`–`0003` filenames and source are unchanged. The four SQL imports match `c08c44f` and are pinned in [Upstream_Checksums.json](../Backend/Database/Migrations/Upstream_Checksums.json). The pin for the imported `0004` is its filename exception. New SQL files use `YYYYMMDDHHMM_<Module>_<What>.sql`. Sources are normalized from CRLF to LF and hashed as UTF-8. Applied files must match their recorded checksums and form a contiguous prefix of the sorted source files. Each file must be executable within the runner's transaction. Keep transaction control outside migration SQL.
- A filename-only legacy ledger can be upgraded for the reviewed three-file baseline in [Legacy_Checksums.json](../Backend/Database/Migrations/Legacy_Checksums.json). Upstream source pins establish the expected file bytes. A ledger with an unverified, filename-only `0004` or timestamped row requires separately approved provenance and recovery. The runner rejects these rows and rolls the upgrade back.
- The station catalogue migration initializes permissions before any synthetic tenants are seeded. Admin permissions and system roles come from the upstream Admin migration. The disposable seed supplies sample plans. Use the reviewed catalogue initialization mechanism for actual plan data.
- The runner requires an ordinary permanent ledger table, the expected owner and columns, and a valid primary key on `name` alone. It checks effective ledger access for `app_rw`, `anon`, `authenticated`, and `platform_rw` when those principals exist. It checks the ledger structure and each applied file's name, checksum, timestamp, and row revision before and after each pending file runs. PostgreSQL runs queued deferred constraint triggers before the final checks. Ledger creation and upgrade commit only after the ledger ACL is protected. The runner revokes the blanket `0003` ledger grant inside the same transaction, then records the file's hash.
- The CLI expects the existing ledger owner to match the current effective migration role. A different owner needs Ahmed's explicit approval and an authorized caller to supply `approvedExistingLedgerOwner`. The runner never transfers ownership or grants the caller new authority.
- A failed file's transactional changes roll back with its history insert. Repair a pending failure and rerun. If a commit acknowledgement is lost, discard the client and inspect the ledger on a fresh connection. The runner compares the checksum under lock before deciding whether to run the file. Resolve an applied-file mismatch by restoring the authentic source or reviewing the database history. Use a forward migration for an approved schema correction.

## Access inspection

`npm run Db_Rls_Check` and `npm run Db_Rls_Check -- --strict` exit nonzero on findings. `npm run Db_Rls_Check -- --report` prints the findings without asserting that the database is secure. Use an explicitly authorized inspection connection when invoking this command outside the harness. The tool reads the catalogs for table and column grants, `PUBLIC` access, routine execution, inherited and role-switch privileges, and creator-specific global and `app` defaults. It also checks the tenant policy predicates and permissive policy overlap.

The ACL regression test creates an isolated database with `0001`–`0003` and compares its structured findings with [the proposed ACL baseline](../Backend/Database/Scripts/Proposed_Db_Acl_Baseline.json). Added findings, removed findings, or invalid proposal data cause a nonzero exit. A match means the historical fixture's observations are unchanged. The proposal remains unapproved. CI checks the combined schema with `--strict-disposable`, which requires the disposable marker and exits nonzero on findings.

The previous 28 messages normalize to 17 findings. The proposal records ten object grants, six creator-default grants, and one `tenant_usage` RLS gap. Repeated effective observations of the same direct or `PUBLIC` grant collapse. Grants from different grantors remain distinct. Membership edges retain the grantor and `ADMIN`, `INHERIT`, and `SET` flags.

The comparison covers reported findings. The checker filters allowed grants before comparison, so a change limited to allowed grants can leave the proposal unchanged. Verify privileges required for application behavior with targeted tests and an explicit grant review.

Routine findings cover invocation privileges by name and signature. Changes to a routine body, its `SECURITY DEFINER` or `SECURITY INVOKER` mode, or its configured search path can leave those findings unchanged. A definer routine runs with its owner's privileges and an invoker routine runs with the caller's privileges. Review the definition, owner, execution settings, and accessed objects with Core when a routine changes.

The checker includes view and materialized-view grants in the relation inventory. Review view definitions, projected data, tenant predicates, underlying RLS, and security settings such as `security_invoker` separately. Identical view grants can expose different rows when the definition or execution context changes.

The forward security migration treats `station_requests` and `platform_audit_logs` as company control records and applies operation-specific grants. `tenant_usage` and plate-scan consumption receipts are tenant-owned with forced RLS. Only `usage_rw` writes the scoped plate counter. Admin's `GET /platform/v1/usage` exposes an exact current UTC month company total with `stations.view` and no station identifiers. `Plan_Limits.consumePlateScan(operationId)` connects through `METERING_DATABASE_URL`, derives the tenant from trusted request context, and commits quota enforcement and the replay receipt together. The future scan workflow must supply and reuse a durable operation ID. Existing broad runtime defaults are revoked for known creators. Routine execution is explicit and the aggregate owner has no login or bypass privilege.

## Historical Core compatibility failure

Before Phase 2, valid `GET /v1/auth/me` requests returned HTTP 500 with `INTERNAL_ERROR` and `Unexpected error`. The server logged `No tenant context: route is missing Tenant_Context_Guard`. This reproduced at `91a9ddc` and with the expanded Phase 1 suite. The imported `configureApp` establishes a request-local tenant context container. The integration suite requires HTTP 200 for valid sessions and checks access denial for stale or revoked sessions.

## Historical Phase 2 local validation

Before the forward security migrations, the combined suite ran on native PostgreSQL 16.11 and Node 24.5.0. All 84 tests across nine suites passed, including the prior Auth compatibility cases. Strict inspection exited 1 with 93 combined-schema findings, including three relations with tenant IDs and no matching RLS policy, six default grants, and 84 object grants.

After the forward migrations, fixture repairs, Station key rotation, readiness and HTTP contract checks, `npm run test:phase1a -- --coverage` passed all 152 tests across 17 suites on Node 22.23.5 and native PostgreSQL 16.11. The suite reached 86.85% line coverage across the selected modules and strict ACL and RLS inspection passed. The separate 17-entry historical ACL comparison remains an unapproved record of the `0001`–`0003` fixture. Docker, GitHub Actions, a live pooler, and operational TLS still need verification.

## Authentication and branch compatibility

Station full and restricted access tokens and full Admin access tokens are bound to active server-side families. Pre-change access tokens receive `401 TOKEN_STALE`; a compatible client can rotate an existing valid refresh token once. Accounts that now require setup must sign in again. Refresh, replay revocation, and logout serialize on the account. A lost refresh response can require another sign-in after replay detection. Station MFA password challenges use a separate forced-RLS ledger. A successful challenge is single-use and sign-out or credential changes invalidate it. Both connection pools verify their actual runtime login before lending a new connection.

Station scopes are `all`, `branch`, and `own`. A route requiring tenant-wide permissions accepts only `all`. A resource-scoped route must recheck the target inside its transaction. Remote sign-out requires a branch-scoped actor to cover every active branch of the target. An unassigned, out-of-scope or cross-tenant target is returned as not found. Existing branches can be assigned by an authenticated Station Owner using `PUT /v1/users/{id}/branches`. The branch domain must supply the branch records. The security migration creates the identity and membership tables and leaves branch creation and assignment data explicit.

The Station login contract supports a full session, an MFA challenge and a restricted setup session. Full login remains usable by workers on existing clients. Older clients that require two tokens must be updated before using MFA or first-time setup. Android keeps restricted state in memory and saves a full pair after completion. The iOS directory currently contains a placeholder. Its future client can validate against the shared contract.

## Admin setup and delivery

- The first-admin command, `npm run Platform_Create_Super_Admin -- --apply`, accepts reviewed JSON on standard input with `expectedHost`, `expectedPort`, `expectedDatabase`, `expectedLogin`, `email`, `fullName`, and `temporaryPassword`. Pass the temporary password through an approved secret channel. The command refuses an existing matching account or an already bootstrapped Super Admin, logs no input values, and requires the first user to change the password and complete TOTP.
- The plan command, `npm run Platform_Init_Plan_Catalogue -- --apply`, accepts the same four expected database identity fields plus `plans` for `basic`, `pro`, and `enterprise`. Set the price as a decimal string, currency, active status, and explicit limits. Existing codes remain intact. Product must provide those values before real onboarding.
- Invitations are created and consumed transactionally. An unavailable provider returns an explicit delivery state and the API can resend through the authorized review flow. Choose and validate an actual provider before launch. Keep activation URLs out of ingress, telemetry and error logs, and set an HTTPS public origin in production.
- The audit chain protects historical rows against updates or deletes by the runtime role. Verification checks both the chain and its head and authenticates additional event fields in new rows. The audit design does not establish an independently trusted record of which authenticated actor produced each event if the Admin service itself is compromised.

## Station access audit and plan limits

Access changes and their audit records commit in the same tenant transaction. `app.tenant_audit_logs` has a separate SHA-256 chain per tenant and forced RLS. The Station login receives only `EXECUTE` on `app.append_tenant_access_audit(uuid, text, uuid)`, without table privileges. PostgreSQL validates the active actor, approved Access event, and tenant-scoped target, then assigns the sequence and timestamp and hashes the complete record. The strict verifier pins the audit routines and trigger definitions and checks that the migration ledger owner owns the audit objects. The Station API supplies the authenticated actor and tenant context. Chain verification relies on the integrity of the migration owner and database administration.

Custom role creation checks the plan entitlement inside its write transaction. `Plan_Limits.assert` verifies the authenticated tenant against the database tenant in an active `READ COMMITTED` transaction. It checks `custom_roles` and `import` as explicit booleans. It counts active and invited user seats and active branches. Numerical limits are positive 32-bit integers or `null` for unlimited. A disabled feature or exhausted quota returns `402 PLAN_LIMIT_REACHED`. Missing or invalid settings and a quota-lock timeout return `503 PLAN_LIMIT_UNAVAILABLE`.

Worker, branch, and import creation routes are still pending. Their handlers must check capacity and perform the corresponding write in the same transaction, including when a state change consumes a seat. Quota checks serialize per tenant and read the previous writer's committed changes. The concurrency guarantee applies to cooperating writers. Plan edits apply to newly evaluated checks. Plate scanning uses a separate metering transaction and retains its durable operation receipt.

## Container verification

The production image uses the Node.js 22.23.5 Alpine image, builds Nest separately, installs locked production dependencies, and runs under the image's `node` user. Backend CI is configured to build it and check the entrypoints and native Argon2 module without network access inside the running container.

```sh
docker build --tag vehicle-service-backend:ci .
docker run --rm --network none --entrypoint node vehicle-service-backend:ci -e 'if (process.getuid() === 0) process.exit(1); require("argon2")'
```

Backend CI also runs ESLint, Prettier, the full locked dependency audit at the critical threshold, and the production dependency audit at the high threshold. The security workflow is configured to run Gitleaks for pull requests and Trivy against the production image. Dependabot has weekly updates for the npm, Gradle, and pip manifests. Confirm these checks in an actual GitHub run and confirm repository owner handles before configuring CODEOWNERS or requiring checks and a separate reviewer on `main`.
