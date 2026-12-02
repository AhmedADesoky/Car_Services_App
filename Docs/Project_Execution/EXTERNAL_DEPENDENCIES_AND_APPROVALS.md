# External dependencies and approvals

The [delivery tracker](MOSTAFA_MASTER_DELIVERY_TRACKER.md) holds the requirement-by-requirement record. The [architecture gap analysis](ARCHITECTURE_GAP_ANALYSIS.md) holds current decisions and source evidence.

| Owner | Decision or prerequisite | Work still gated |
|---|---|---|
| Ahmed Abdelsamad | Publish or approve the shared transactional idempotency, outbox, session/revocation and tenant key/encryption contracts. Confirm the Platform metering principal and the limited provisioning boundary. | Retriable creates, worker invitations and sensitive profiles, catalog writes, payment and messaging consumers, tenant crypto-shredding. |
| Ahmed and Attendance/Orders owners | Approve the active/primary branch and historical assignment rules. Agree on protected worker history, order reassignment and the scope for worker document access and lifecycle operations. Resolve the Owner/Accountant national-ID discrepancy between assignment §3 and Technical Spec §7.2. | Branch lifecycle, Worker CRUD and status transitions, transfers, declarations of worker data visibility and history-aware removal. |
| Finance owner and Ahmed | Agree payment-method identifiers, OrderPaid and PaymentRefunded payloads, producer and outbox integration, journal writer role, period locks and retention. | Financial posting, corrections, locked-period enforcement, aggregates and report validation. |
| Omar and Ahmed | Provide approved tenant model assignment and face deletion contracts with transaction/retry semantics. | Atomic provisioning completion, face-retention scheduling and model rollback. |
| Product and messaging provider owners | Approve provider environments, station credential storage/key ownership, signed receipt links, webhook verification and ambiguous-delivery reconciliation. | Live WhatsApp/SMS/email integration, notification delivery and invitation/OTP evidence. |
| DevOps, repository and data owners | Approve hosting, environment-specific Redis TLS/ACL and quotas, deployment roles, CODEOWNERS handles, iOS CI/schemes, branch controls, Supabase operational connection tests, synthetic staging dataset and PITR drill. | Managed capacity, deployment, provider recovery, production readiness and hosted CI proof. |
| Mostafa or local workstation administrator | Free local disk space and restore Docker Desktop to a writable state. The latest machine showed 158 MiB free and the containerd metadata store was read-only. | Repeat the complete Docker PostgreSQL suite, image build and non-root smoke. |
| Security reviewer | Approve a scanner environment and image-archive access for Trivy. The previous local automatic review rejected the proprietary image mount into a third-party container. | Production image vulnerability scan evidence. |
| Storage, privacy and Finance owners | Approve tenant data retention, holds, deletion authority, receipts and audit export views, and complete jurisdiction/provider rules. | Full export, tenant erasure, deletion certificate, accounting export and lawful retention. |

Local development uses disposable synthetic fixtures. Production infrastructure actions and third-party disclosure require explicit approval.
