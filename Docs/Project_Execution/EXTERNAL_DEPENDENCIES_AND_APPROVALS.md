# External dependencies and approvals

The [delivery tracker](MOSTAFA_MASTER_DELIVERY_TRACKER.md) holds the requirement-by-requirement record. The [architecture gap analysis](ARCHITECTURE_GAP_ANALYSIS.md) holds current decisions and source evidence.

| Owner | Decision or prerequisite | Work still gated |
|---|---|---|
| Ahmed Abdelsamad | Publish or approve the shared transactional idempotency, outbox, session/revocation and tenant key/encryption contracts. Confirm the Platform metering principal and the limited provisioning boundary. | Retriable creates, worker invitations and sensitive profiles, catalog writes, payment and messaging consumers, tenant crypto-shredding. |
| Ahmed and Attendance/Orders owners | Approve the active/primary branch and historical assignment rules. Agree on protected worker history, order reassignment and the scope for worker document access and lifecycle operations. Resolve the Owner/Accountant national-ID discrepancy between assignment §3 and Technical Spec §7.2. | Branch lifecycle, Worker CRUD and status transitions, transfers, declarations of worker data visibility and history-aware removal. |
| Finance owner and Ahmed | Agree payment-method identifiers, OrderPaid and PaymentRefunded payloads, producer and outbox integration, journal writer role, period-close authorization and audit, and retention. | Financial posting, corrections, the period-close API and financial aggregates. Private tenant-month locks and concurrent write protection have local evidence. |
| Omar and Ahmed | Provide approved tenant model assignment and face deletion contracts with transaction/retry semantics. | Atomic provisioning completion, face-retention scheduling and model rollback. |
| Product and messaging provider owners | Approve provider environments, station credential storage/key ownership, signed receipt links, webhook verification and ambiguous-delivery reconciliation. | Live WhatsApp/SMS/email integration, notification delivery and invitation/OTP evidence. |
| DevOps, repository and data owners | Approve hosting, environment-specific Redis TLS/ACL and quotas, deployment roles, CODEOWNERS handles, iOS CI/schemes, branch controls, Supabase operational connection tests, synthetic staging dataset and PITR drill. | Managed capacity, deployment, provider recovery, production readiness and hosted CI proof. |
| Mostafa or local workstation administrator | Free local disk space and restore Docker Desktop to a writable state. The latest machine showed 158 MiB free and the containerd metadata store was read-only. | Repeat the complete Docker PostgreSQL suite, image build and non-root smoke. |
| Security reviewer | Approve a scanner environment and image-archive access for Trivy. The previous local automatic review rejected the proprietary image mount into a third-party container. | Production image vulnerability scan evidence. |
| Storage, privacy and Finance owners | Approve tenant data retention, holds, deletion authority, receipts and audit export views, and complete jurisdiction/provider rules. | Full export, tenant erasure, deletion certificate, accounting export and lawful retention. |

Local development uses disposable synthetic fixtures. Production infrastructure actions and third-party disclosure require explicit approval.

## Worker operations still gated

| Operation | Exact contract needed |
|---|---|
| Create, invite, activate and reset password | Ahmed's transactional `@Idempotent()` implementation and `Outbox.add` invitation contract, including the one-time token purpose, expiry, resend, credential transition, forced setup and delivery semantics. Existing `owner_invitations` only implements Platform Owner onboarding. Reuse `Plan_Limits.assert` in the create transaction once seat accounting for person-only and linked Workers is settled. Also approve which existing accounts to link or backfill into profiles. The directory reads profiles only. |
| Edit protected profile fields and disclose national ID/pay | Ahmed's tenant-key and `Crypto_Service` interfaces, stable account-to-person linkage, and approved visibility for national ID, photo, pay and contacts. Assignment §3 and Technical Spec §7.2 disagree on national ID visibility. Agree audit field rules before logging any protected before/after values. |
| Schedule and assign branches or transfer history | Attendance owner and Ahmed confirm weekday numbering, overnight shifts, effective day and tenant time zone, primary and extra branches, and how next check-in applies a transfer. Existing Access assignment changes current account scope immediately. The Worker schedule table already prevents overlapping same-day periods. |
| Worker document upload and download | Approve the storage adapter's tenant namespace, encryption and keys, content/hash verification, expiry and signed-link authority. The metadata migration adds format and ownership constraints while runtime roles retain no access. |
| Suspend and reactivate | Define which statuses and events are shared between the Worker profile and Station account, branch-manager authority, last-Owner protection, and how reactivation claims a plan seat under the existing quota lock. Core login already rejects inactive accounts. |
| Deactivate and release seats | Orders owner supplies a transactional query and reassignment operation for all open items, with a stable item ID, reassignment eligibility and concurrency guarantees. Ahmed supplies linked account, role and seat transition rules. Omar supplies the versioned delayed face-deletion contract. |
| Anonymize and hard delete | Approve privacy holds, retention and legal-request authority, object erasure and atomic existence checks for attendance, orders, finance and audit history. No erasure or deletion action runs without these guarantees. |
| Permanently disable a device binding | Approve whether device re-enrollment is allowed and the durable identity and database authority for device disablement. The existing Worker endpoint implements the Owner story's remote sign-out semantics, including access, refresh and pending MFA invalidation. |

## Settings, Jobs and Notifications

| Owner | Decision or missing contract |
|---|---|
| Ahmed and product | Approve setting shapes and defaults for languages, currency, receipts, retention, discount caps and geofence defaults. The Settings API persists the explicit `arabic_indic_digits` and `worker_discount_allowed` flags. Orders still owns discount authorization, caps and snapshots. |
| Ahmed and integration owners | Approve per-type integration schemas and secret envelopes, provider environments, destination validation for health checks, and safe status and redaction rules. The private schema has no runtime access. |
| Ahmed and operations | Approve pg-boss schema ownership, queue migration actor, dedicated runner and audit reader logins, tenant routing, retry and idempotency semantics, checkpoint storage and private alerts. Keep mutation and enqueue atomic through the approved outbox. |
| Ahmed, domain and client owners | Publish notification producer event IDs and safe payloads, FCM/APNs configuration, encrypted device-token registration and lifecycle. The inbox reads only metadata for the current account. No runtime role can read payloads or write notification records. |
