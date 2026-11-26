# Database Security Foundation — Phase 1A Part 1

This part adds disposable database verification, migration history protection, and catalog inspection. The application role grants and Core auth behavior follow the historical baseline. Always run these tests with a disposable PostgreSQL instance.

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
env -u PHASE1A_PG_BIN npm run test:phase1a
```

The database and migration tests can also be run separately with `env -u PHASE1A_PG_BIN npm run test:phase1a -- Tests/Integration`. Use the full command to verify failure propagation and all compatibility checks. GitHub CI verification requires an actual successful workflow run. The known `/v1/auth/me` failures cause the full check to exit nonzero.

Run just the disposable seed tests with Docker.

```sh
env -u PHASE1A_PG_BIN npm run test:phase1a -- Tests/Integration/Disposable_Seed
```

`npm run test:isolation` runs the auth and cross-tenant suites on a fresh fixture. To use installed PostgreSQL 16 binaries instead of Docker, provide the directory containing `initdb` and `pg_ctl`. The PostgreSQL installation needs TLS support and the `pgcrypto`, `citext`, `pg_trgm`, and `vector` extensions.

```sh
PHASE1A_PG_BIN=/absolute/path/to/postgresql-16/bin npm run test:phase1a
```

The harness starts a loopback PostgreSQL instance under a temporary directory or container and generates separate bootstrap, migration, and `app_rw` credentials for each run. It uses this instance for the access checks, synthetic seed, and database-backed tests, then stops it. Bare `npm test` requires a verified fixture for database-backed suites. CI runs the same disposable harness.

`Db_Seed` is for the disposable test fixture only. Use the harness to seed it with generated credentials for the synthetic stations and users. The seed pins the fresh TLS certificate for that run and checks the loopback connection, database name and owner, run marker, and bootstrap login and effective role. It compares the current fixture context with its captured snapshot before writing. Clear explicit dotenv paths and overrides before running the harness or seed, including `DOTENV_CONFIG_PATH`, `DOTENV_CONFIG_OVERRIDE`, `DOTENV_PATH`, and `DOTENV_OVERRIDE`.

The harness uses a disposable TLS certificate to exercise the existing database client transport. Managed pooler behavior and certificate verification remain separate checks. The logout suite checks the Android source for local session clearing, preserved station binding, and delegation to the session store before completing sign-out. Backend CI watches both Kotlin files read by these checks on pull requests and pushes to `main`. Android runtime behavior and server-side session revocation require separate evidence.

## Migration history and recovery

- For standalone `npm run Db_Migrate`, set `MIGRATION_CONNECTION_MODE` to `direct` or `session` and supply a matching URI in `MIGRATION_DATABASE_URL`. Use `session` for the Supabase pooler on port 5432. The runner rejects the Supabase transaction pooler on port 6543 and explicit transaction or statement pooling options. Validate the actual route with the responsible operator. The declared mode alone cannot certify an arbitrary proxy, and managed pooler behavior remains unverified.
- Migration requires the pre-provisioned `app_rw` role and an idle, dedicated migration client. Provision credentials separately. The default advisory lock acquisition budget is 10 seconds. Session control operations, including lock release, have a 5-second deadline. The runner verifies backend PID, role identity, and ownership of the exact lock before protected work, after migration SQL, and before each commit. Session or lock loss aborts the transaction.
- Historical `0001`–`0003` filenames and source stay unchanged. New SQL files use `YYYYMMDDHHMM_<Module>_<What>.sql`. Sources are normalized from CRLF to LF and hashed as UTF-8. Applied files must match their recorded checksums and form a contiguous prefix of the sorted source files. Each file must be executable within the runner's transaction. Keep transaction-control statements outside migration SQL.
- A filename-only legacy ledger can be upgraded only for the reviewed three-file baseline in `Backend/Database/Migrations/Legacy_Checksums.json`. The baseline can detect future drift. A filename-only historical ledger cannot prove what bytes were originally executed.
- The runner requires an ordinary permanent ledger table, the expected owner and columns, and a valid primary key on `name` alone. It checks effective ledger access for `app_rw`, `anon`, `authenticated`, and `platform_rw` when those principals exist. It checks the ledger structure and each applied file's name, checksum, timestamp, and row revision before and after each pending file runs. PostgreSQL runs queued deferred constraint triggers before the final checks. Ledger creation and upgrade commit only after the ledger ACL is protected. The runner revokes the blanket `0003` ledger grant inside the same transaction, then records the file's hash.
- The CLI expects the existing ledger owner to match the current effective migration role. A different owner needs Ahmed's explicit approval and an authorized caller to supply `approvedExistingLedgerOwner`. The runner never transfers ownership or grants the caller new authority.
- A failed file's transactional changes roll back with its history insert. Repair a pending failure and rerun. If a commit acknowledgement is lost, discard the client and inspect the ledger on a fresh connection. The runner compares the checksum under lock before deciding whether to run the file. Resolve an applied-file mismatch by restoring the authentic source or reviewing the database history. Use a forward migration for an approved schema correction.

## Access inspection

`npm run Db_Rls_Check` and `npm run Db_Rls_Check -- --strict` exit nonzero on findings. `npm run Db_Rls_Check -- --report` prints the findings without asserting that the database is secure. Use an explicitly authorized inspection connection when invoking this command outside the harness. The tool reads the catalogs for table and column grants, `PUBLIC` access, routine execution, inherited and role-switch privileges, and creator-specific global and `app` defaults. It also checks the tenant policy predicates and permissive policy overlap.

The fixture and CI use `npm run Db_Rls_Check -- --compare-proposed-baseline`. This mode requires the disposable fixture marker and compares structured findings with [the proposed ACL baseline](../Backend/Database/Scripts/Proposed_Db_Acl_Baseline.json). Added findings, removed findings, or invalid proposal data cause a nonzero exit. A match means the fixture's observations are unchanged. The proposal remains unapproved, and strict mode still rejects the unresolved findings.

The previous 28 messages normalize to 17 findings. The proposal records ten object grants, six creator-default grants, and one `tenant_usage` RLS gap. Repeated effective observations of the same direct or `PUBLIC` grant collapse. Grants from different grantors remain distinct. Membership edges retain the grantor and `ADMIN`, `INHERIT`, and `SET` flags.

The comparison covers reported findings. The checker filters allowed grants before comparison, so a change limited to allowed grants can leave the proposal unchanged. Verify privileges required for application behavior with targeted tests and an explicit grant review.

Routine findings cover invocation privileges by name and signature. Changes to a routine body, its `SECURITY DEFINER` or `SECURITY INVOKER` mode, or its configured search path can leave those findings unchanged. A definer routine runs with its owner's privileges and an invoker routine runs with the caller's privileges. Review the definition, owner, execution settings, and accessed objects with Core when a routine changes.

The checker includes view and materialized-view grants in the relation inventory. Review view definitions, projected data, tenant predicates, underlying RLS, and security settings such as `security_invoker` separately. Identical view grants can expose different rows when the definition or execution context changes.

The existing `tenant_usage` exposure, broad `app_rw` defaults, and routine execution grants remain unresolved. The role matrix, production `platform_rw`, metering service, and hosted Supabase parity are pending separate approval. The current backend has no server-side logout endpoint. Refresh-family revocation still has the pre-existing rollback issue when reuse is detected.

## Known compatibility failure

Valid `GET /v1/auth/me` requests currently return HTTP 500 with `INTERNAL_ERROR` and `Unexpected error`. The server logs `No tenant context: route is missing Tenant_Context_Guard`. The guard is attached to the route. This reproduced with the original isolation suite at `91a9ddc` and with the expanded suite on separate disposable PostgreSQL 16 fixtures. The tests still require HTTP 200. Tenant context propagation needs a separate Core review before the gate can pass.
