# Backend operations runbooks

These procedures use the current Station and Admin entrypoints and migration tooling. The hosting provider, operational roles and environment endpoints require the approvals in the [architecture gap analysis](ARCHITECTURE_GAP_ANALYSIS.md). Execution on any shared environment requires authorization for the specific target and action. Record incident IDs, UTC times, role labels, deployment versions and sanitized results in the incident system. Keep credentials, connection strings, invitation URLs, contact data, OTPs and biometric data out of records.

## Validate a local change

From `Backend/`, check Node 22.23.5 and run the mandatory gates. The disposable harness creates the database and test credentials. It uses a local Docker Unix socket by default. An installed PostgreSQL 16 toolchain with pgvector and the PostgreSQL contrib extensions can run the same suite with `PHASE1A_PG_BIN` set to its bin directory. Run the native and Docker paths separately when both are available.

```sh
node --version
npm run lint
npm run format:check
npm run typecheck
npm run build
npm run test:phase1a -- --coverage
git diff --check
```

The read-only catalog migration requires `btree_gist` installed in the `extensions` schema by the database operator. The test fixture prepares it automatically. For an approved managed target, check the extension and installer ownership alongside the other required extensions before running migrations. The catalog migration grants the Station role only the price-resolution read columns. No catalog-maintenance writer is provisioned by this migration.

Use the [database recovery guide](../Database_Security_Foundation.md#migration-history-and-recovery) for checksum, lost commit acknowledgement, session and ledger errors. Preserve the complete SQL history and its checksums. Deploy a forward change for an approved correction when a migration has already committed.

## Incident response

1. Identify the environment, time range and affected APIs. Escalate suspected tenant isolation, credential exposure or audit tampering to Ahmed and the incident owner. Preserve the current feature branch and deployment evidence.
2. Check process health, database readiness and capacity separately. A Station request to `GET /v1/health` can return a health document with `db: down`. Readiness `GET /v1/ready` returns a service-unavailable Problem response when a database check fails. Use the exact configured service origin and verified TLS. Check whether failure is isolated to Admin, Station, a database login or ingress.
3. Correlate safe identifiers with deployment version, p95, error rate, pool use, oldest queued work, and provider failure rates when those signals are configured. Confirm no private headers, request bodies or path tokens reached telemetry. Avoid retrying a side effect until its commit or provider status is established.
4. Roll back the service image through the approved deployment process only after confirming compatibility with the current schema and active JWT overlap. Preserve migration ledger and audit evidence. Use a forward schema correction instead of reverting applied SQL.
5. Verify both API health and scoped business requests with a designated synthetic account. Observe error rate, DB pool and queue recovery. Record affected scope, mitigations, validation and follow-up owners.

### Disposable Station rehearsal

From `Backend/`, run the incident test with the verified disposable PostgreSQL fixture. See [local validation](#validate-a-local-change) for native and Docker options.

```sh
npm run test:phase1a -- --runTestsByPath Tests/Cross_Tenant/Station_Auth_Sessions.spec.ts -t 'incident triage'
```

The test first checks readiness and signs in two synthetic stations. It holds a tenant transaction on the only Station pool connection, then checks that `/v1/health` returns a degraded document and `/v1/ready` and an authenticated probe return sanitized 503 Problems. A server-generated request ID correlates the failed readiness probe with one structured log event. The test releases the transaction, verifies readiness recovery and confirms that both existing sessions still resolve to their own station when supplied a different tenant header. Follow the full runbook for operator-led exercises involving dashboards, failover and rollback.

## Station audit integrity

Use [Verify_Tenant_Audit.ts](../../Backend/Database/Scripts/Verify_Tenant_Audit.ts) with a dedicated, idle connection already authorized to inspect one tenant. The verifier opens a repeatable-read, read-only transaction, sets that tenant locally, and returns record count, first broken sequence, the observed head and whether a supplied checkpoint matches. The runtime Station and Admin roles have no table read access for this operation. Check the routine and privilege definitions with the strict ACL/RLS gate before relying on the result.

An operator should expect `brokenAt: null` and, when comparing independently held evidence, `checkpointMatches: true`. A valid scan alone cannot prove a tail was never removed. Store checkpoints outside the database boundary and compare only the same station and approved retention domain. Verify the approved roles and scope before scheduling a recurring job. The nightly job and its operational storage/alerting remain pending.

`verifyScheduledTenantAudit` is the one-tenant check for a future scheduler. Supply a dedicated read-only connection and a checkpoint retrieved from the trusted store for that tenant. A verified result includes the scanned count and observed head. Missing checkpoint, mismatched checkpoint, invalid chain and unavailable database each fail the check. Establish and approve the first checkpoint independently. Do not advance a checkpoint after failure. Queue deployment depends on a dedicated authorized PostgreSQL login, approved pg-boss schema ownership and an alert delivery contract.

The local rehearsal checks two disposable stations with separately calculated checkpoints over pinned TLS. A bad checkpoint or unavailable connection fails the operator command and produces fixed diagnostic codes. [Disposable audit batch command](../../Backend/Tooling/Audit_Verification/README.md)

## PITR and per-tenant restore

1. Record the authorization, source environment, tenant, incident window, intended UTC recovery point and RPO. Confirm permission, retention and legal holds with the data owner.
2. Use provider-supported PITR into an approved isolated recovery target. Run the monthly staging drill with a synthetic or approved anonymized source. Keep production records within the approved production recovery security boundary. Never route a recovery database to ordinary application traffic.
3. Verify the restored schema and migration ledger, check role/RLS expectations, and compare the selected tenant's entity counts and independently kept audit checkpoint. Record observed recovery point and elapsed restore time. The targets are RPO at most 15 minutes and RTO at most four hours.
4. Per-tenant logical extraction and re-import require an approved complete scope for rows, object paths, ownership and dependencies. Reconcile current destination data, constraints, keys and outstanding jobs before reintegration. Preserve an audit record and rollback copy through approved procedures.
5. Clean isolated drill data and retire transfer grants through the approved retention process. Record differences between restored and expected state.

The [local logical restore rehearsal](../../Backend/Tooling/Recovery/README.md) verifies synthetic whole-database recovery with the exact migration history and original role boundaries. Managed PITR and per-tenant logical restore still need independent exercises. The full station export and scoped restore tool remain pending.

## Key and credential rotation

1. Track independent Station JWT, Admin JWT, DB role, provider and per-tenant encryption key ownership. The assignment specifies a 90-day cycle for JWT secrets, database passwords and WhatsApp tokens. Record the previous and next scheduled dates in the operational system.
2. For planned Station signing rotation, distribute verifier overlap before switching the signer. Keep the old verification key for at most the longest live token/challenge lifetime. Verify current and previous verification behavior on each replica, then remove the old key. A compromised key needs immediate revocation and incident review.
3. For database rotation, perform an approved rehearsal with independent runtime and migration roles. Move clients using coordinated restart/draining and validate real logins and readiness. Keep migration sessions dedicated and session-affine. Restore the previous configuration only if still authorized and uncompromised.
4. For Admin JWT, WhatsApp tokens, tenant key rotation and any KMS action, follow the independently reviewed provider or service procedure. A new tenant key must coexist with readable approved historical versions until the agreed re-encryption and verification window closes.
5. Check role access, session behavior and protected logs. Confirm old credentials are unusable after the approved cutoff. Record evidence and the next rotation date.

[Station overlap configuration](../Setup_Guide.md#2-backend) is locally covered. Operational rotation of DB and provider credentials is pending.

## Station suspension and deletion

1. Verify authorized station identity and record the reason. Confirm legal hold, retention policy and required approvals before any transition or deletion job.
2. For reversible suspension, use the existing Admin `/platform/v1/stations/{id}/suspend` flow with an authorized operator. Confirm Station login and existing sessions are blocked. Verify Admin audit event, confirm customer communication policy, then monitor the requested suspension period.
3. For reactivation, verify prior status, review incident or billing closure and verify a synthetic scoped sign-in once approved. Confirm the Admin audit event.
4. Scheduling deletion sets `pending_deletion` in the existing Admin API. The purge, crypto-shredding, signed scope and retained certificate are unimplemented. Before executing any future purge, require a dry-run inventory and independent identity/hold review. The intended scope includes tenant rows, storage prefix, eligible models and tenant key material.
5. Verify retention and revocation before releasing evidence. Do not imply that an Admin scheduled state proves any data was destroyed.

## WhatsApp template rejection

1. Identify the environment, approved locale and template using provider identifiers. Check if the provider marked it rejected, paused, outdated or unavailable. Keep recipient identifiers and message contents out of incident evidence.
2. Pause affected delivery under the approved dispatch policy. Correct and resubmit through the provider. Check locale, variable count, supported receipt link and template status.
3. Before switching to SMS/email, check consent, prior delivery state and stable delivery keys. An ambiguous provider acknowledgement requires reconciliation. Do not treat it as a verified failure or resend automatically.
4. Validate with a synthetic recipient on the approved provider test environment. Re-enable the template after approval and monitor failure ratio and delays. Record provider response code, time and resolution.

Provider credentials, approval evidence, WhatsApp fallback and actual template lifecycle remain pending.

## Model rollback

1. Escalate to Omar with approved tenant and model/version identifiers, review the detected metric regression and confirm scope. Never collect live raw frames or biometric templates in an incident record.
2. Ask Omar to identify the previously approved signed model, deployment and client compatibility. Review any consent or storage requirement before reverting.
3. Use the AI-owned rollout/rollback mechanism after approval. Verify artifact provenance, enabled tenant scopes, selection behavior, and telemetry without leaking biometric data.
4. Confirm recovery thresholds and report the approved change to operations. Keep the previous model available according to approved policy.

The registry and operational rollback interface remain with the AI owner. The [AI models plan](../AI_Models_Plan.md) documents intended design.

## Load and release evidence

- Use a dedicated synthetic/test environment approved for the exercise. Use synthetic tenants with identical baseline traffic. Verify its environment identity and stop conditions before load. Production traffic, real recipients and shared environments are excluded from local development tests.
- Report sustained 300 requests/s and 1,000 burst with duration, scenario mix, expected status codes, resource use and error budget. For the noisy-neighbor test, record the baseline p95 for an independent station, then subject one separate station to 10 times normal traffic and verify the independent station's p95 increases by no more than 20%.
- Project thresholds are error rate above 1%, p95 above 500 ms, oldest outbox over 5 minutes, and WhatsApp failure above 5%. Confirm evaluation windows, denominators, alert receiver and a successful test before claiming monitoring works.
- Record the exact workflow runs for mandatory tests, the production container smoke test, Gitleaks and Trivy. Confirm two replicas, TLS 1.2+, HSTS, the trusted proxy configuration, rolling health behavior and actual session/transaction pooler paths. Capture restore RPO and drill time.
- Release requires the owner's approvals for target environment, shadow data, provider connections, current migration ledger, evidence and rollback. The workflow definitions alone demonstrate intended configuration.

The loopback k6 tooling uses synthetic Station identities. The smoke profile passed. The noisy-neighbor, sustained and burst profiles passed with the shared Redis limiter. Managed multi-replica capacity and hosted operational checks remain pending. [Loopback k6 tooling](../../Backend/Tooling/Load_Testing/README.md)

## Station rate limiter

Production Station replicas require `STATION_RATE_LIMIT_REDIS_URL` with `rediss://`, server certificate validation, and Redis authentication. Use a dedicated scoped ACL user and the same `STATION_RATE_LIMIT_NAMESPACE` across Station replicas of one environment. Approved endpoint access, credentials, CA trust, quotas and monitoring belong in the environment configuration and secret manager. Development and test can use the existing process-local store.

The authenticated quota uses a rolling one-second Redis window. Verified requests that exceed it return 429 with `Retry-After`. Public, invalidly authenticated and explicitly IP-limited routes retain their IP budgets. An unavailable shared store returns 503 and the service must remain out of traffic until the store is restored. Confirm that production Redis allows the narrowly scoped key prefix and the script's `TIME`, `PTTL`, `SET`, `DEL`, `ZREMRANGEBYSCORE`, `ZCARD`, `ZRANGE`, `ZADD` and `PEXPIRE` calls. Rehearse replica behavior through the approved network.

Local commands, final metrics and previous failed runs are recorded together. [Implementation evidence](IMPLEMENTATION_EVIDENCE.md)
