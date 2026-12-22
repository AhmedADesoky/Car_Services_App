import { Controller, Get, Headers, HttpCode, HttpStatus, Inject, Injectable, OnModuleInit, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Public, Requires } from '../../Common/Auth/Access_Decorators';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { Notifier } from '../../Common/Notify/Notifier';
import { Outbox_Relay } from '../../Common/Outbox/Outbox';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Plate_Training } from '../Plates/Plate_Training';
import { Feature } from '../../Common/Plans/Plan_Features';

/** New confirmed photos a station needs before it may ask for its own model (spec 3.6 / AI plan step 1). */
export const MIN_NEW_SAMPLES = 300;
/** Days between two training requests, by plan (plans.limits.fine_tune). false = not in the plan. */
export const FINE_TUNE_DAYS: Record<string, number> = { quarterly: 90, monthly: 30 };
/** Accuracy monitor: alert when the last 7 days are this much below the 28 days before (same model). */
export const ACCURACY_DROP = 0.05;
export const MONITOR_MIN_SCANS = 40;

interface Model_Row {
  id: string; version: string; base_version: string; job_id: string; status: string; eligible: boolean;
  metrics: Record<string, unknown>; created_at: Date; promoted_at: Date | null; retired_at: Date | null;
}
interface Job_Row {
  id: string; status: string; base_version: string; samples: number; train_samples: number; val_samples: number; test_samples: number;
  created_at: Date; exported_at: Date | null; finished_at: Date | null; error: string | null; model_id: string | null;
}

const model = (m: Model_Row) => ({
  id: m.id, version: m.version, baseVersion: m.base_version, jobId: m.job_id, status: m.status, eligible: m.eligible,
  metrics: m.metrics, createdAt: m.created_at, promotedAt: m.promoted_at, retiredAt: m.retired_at,
});
const job = (j: Job_Row) => ({
  id: j.id, status: j.status, baseVersion: j.base_version, samples: j.samples,
  split: { train: j.train_samples, val: j.val_samples, test: j.test_samples },
  createdAt: j.created_at, exportedAt: j.exported_at, finishedAt: j.finished_at, error: j.error, modelId: j.model_id,
});

/**
 * Phase 9 - the station's own plate model (server reader only; phones keep the platform model).
 *   1. consent on + plan allows it + >= 300 new confirmed photos + interval passed -> the owner asks for training.
 *      The job SNAPSHOTS those photos (job_id set now), each with a fixed train/val/test split (from its id).
 *   2. Platform staff (ai.training) download the bundle, train on Kaggle (notebook 07), upload the package.
 *      The Admin API checks it and marks it eligible only if it beats the current model on this station's test photos
 *      AND does not get worse on the platform's public Kuwaiti set (tolerance 0.5 point).
 *   3. The owner sees both numbers and taps "Use it" (promote). One tap back (rollback) to the previous model.
 *   4. Monitor: 1 - correction rate of confirmed scans, per model version; a 5-point drop notifies the owner.
 */
@Injectable()
export class Station_Ai implements OnModuleInit {
  private lastCheck = new Map<string, string>();       // tenant -> day the monitor last ran (in-memory, cheap guard)

  constructor(@Inject(APP_CONFIG) private readonly config: App_Config, private readonly training: Plate_Training,
              private readonly audit: Station_Audit, private readonly notifier: Notifier,
              private readonly db: Db_Client, private readonly relay: Outbox_Relay) {}

  /** The Admin API registers a trained model through the station outbox; the owner is told here (in-app + push). */
  onModuleInit(): void {
    this.relay.register('ai.notify', (p: { tenantId: string; kind: string; modelId: string; version: string; eligible: boolean }) =>
      this.db.withTenant(p.tenantId, async (db) => {
        if (p.kind !== 'ai.model_ready') return;
        await this.notifier.notify(db, p.tenantId, {
          kind: 'ai.model_ready', permission: 'settings.manage', dedupe: `ai-model:${p.modelId}`,
          titleEn: p.eligible ? `Your own plate model ${p.version} is ready - compare it and tap "Use it"` : `Plate model ${p.version} was trained but is not better than the current one`,
          titleAr: p.eligible ? `نموذج اللوحات الخاص بك ${p.version} جاهز - قارنه واضغط "استخدمه"` : `تم تدريب نموذج اللوحات ${p.version} لكنه ليس أفضل من الحالي`,
          data: { screen: 'ai', modelId: p.modelId },
        });
      }));
  }

  get platformVersion() { return this.config.PLATE_PLATFORM_VERSION; }

  /** The version the server reader uses for this station (its active model, else null = platform). */
  async activeVersion(db: PoolClient): Promise<string | null> {
    const { rows } = await db.query<{ version: string }>(`SELECT version FROM app.tenant_ai_models WHERE kind = 'plate' AND status = 'active'`);
    return rows[0]?.version ?? null;
  }

  private async plan(db: PoolClient, tenantId: string) {
    const { rows: [p] } = await db.query<{ code: string | null; fine_tune: string | null; has_feature: boolean }>(
      `SELECT p.code, p.limits ->> 'fine_tune' AS fine_tune, 'own_ai_model' = ANY(t.features) AS has_feature
         FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1`, [tenantId]);
    // needs BOTH: the plan allows fine-tuning (and sets how often) AND the station subscribed to "own_ai_model"
    const every = p?.has_feature && p.fine_tune && FINE_TUNE_DAYS[p.fine_tune] ? p.fine_tune : null;
    return { plan: p?.code ?? null, fineTune: every, intervalDays: every ? FINE_TUNE_DAYS[every] : null };
  }

  async status(db: PoolClient) {
    const ctx = currentTenant();
    const [consent, plan] = await Promise.all([this.training.consent(db), this.plan(db, ctx.tenantId)]);
    const { rows: [counts] } = await db.query<{ total: number; fresh: number }>(
      `SELECT count(*) FILTER (WHERE withdrawn_at IS NULL)::int AS total,
              count(*) FILTER (WHERE withdrawn_at IS NULL AND job_id IS NULL)::int AS fresh FROM app.plate_training_samples`);
    const { rows: jobs } = await db.query<Job_Row>(`SELECT * FROM app.ai_training_jobs ORDER BY created_at DESC LIMIT 6`);
    const { rows: models } = await db.query<Model_Row>(
      `SELECT * FROM app.tenant_ai_models WHERE kind = 'plate' AND (status <> 'retired' OR retired_at > now() - interval '90 days')
        ORDER BY created_at DESC LIMIT 10`);
    const last = jobs.find((j) => j.status !== 'cancelled' && j.status !== 'failed');
    const nextAllowedAt = last && plan.intervalDays ? new Date(last.created_at.getTime() + plan.intervalDays * 86_400_000) : null;
    const open = jobs.find((j) => j.status === 'queued' || j.status === 'exported') ?? null;
    const active = models.find((m) => m.status === 'active') ?? null;

    const blockers: string[] = [];
    if (!consent.plateTraining) blockers.push('CONSENT_OFF');
    if (!plan.fineTune) blockers.push('PLAN_NO_FINE_TUNE');
    if (counts.fresh < MIN_NEW_SAMPLES) blockers.push('NOT_ENOUGH_SAMPLES');
    if (open) blockers.push('JOB_OPEN');
    if (nextAllowedAt && nextAllowedAt > new Date()) blockers.push('TOO_SOON');

    const accuracy = await this.accuracy(db);
    await this.monitorSafely(db, ctx.tenantId, active?.version ?? this.platformVersion);
    return {
      consent: consent.plateTraining, plan: plan.plan, fineTune: plan.fineTune,
      samples: { total: counts.total, new: counts.fresh, needed: MIN_NEW_SAMPLES },
      nextAllowedAt, canRequest: blockers.length === 0, blockers,
      platformVersion: this.platformVersion, activeVersion: active?.version ?? null,
      openJob: open ? job(open) : null, jobs: jobs.map(job), models: models.map(model), accuracy,
    };
  }

  /** 1 - correction rate of confirmed scans (worker typed or fixed the plate), by model and by week. Manual scans excluded. */
  async accuracy(db: PoolClient) {
    const { rows: byVersion } = await db.query<{ model_version: string; scans: number; corrected: number; first_at: Date; last_at: Date }>(
      `SELECT model_version, count(*)::int AS scans, count(*) FILTER (WHERE was_corrected)::int AS corrected, min(created_at) AS first_at, max(created_at) AS last_at
         FROM app.plate_scans WHERE ran_on <> 'manual' AND model_version IS NOT NULL AND created_at > now() - interval '180 days'
        GROUP BY model_version ORDER BY max(created_at) DESC LIMIT 10`);
    const { rows: weeks } = await db.query<{ week: Date; scans: number; corrected: number; server_scans: number }>(
      `SELECT date_trunc('week', created_at) AS week, count(*)::int AS scans, count(*) FILTER (WHERE was_corrected)::int AS corrected,
              count(*) FILTER (WHERE ran_on = 'server')::int AS server_scans
         FROM app.plate_scans WHERE ran_on <> 'manual' AND created_at > now() - interval '12 weeks' GROUP BY 1 ORDER BY 1`);
    const rate = (s: number, c: number) => (s ? Math.round((1 - c / s) * 1000) / 1000 : null);
    return {
      byVersion: byVersion.map((v) => ({ version: v.model_version, scans: v.scans, accuracy: rate(v.scans, v.corrected), firstAt: v.first_at, lastAt: v.last_at })),
      weekly: weeks.map((w) => ({ week: w.week, scans: w.scans, serverScans: w.server_scans, accuracy: rate(w.scans, w.corrected) })),
    };
  }

  /**
   * At most once a day per station (lazy: run from the AI screen and from confirmed scans): compares the last 7 days of
   * the model in use with the 28 days before. A drop of 5 points or more notifies the owner (deduplicated per day).
   */
  async monitor(db: PoolClient, tenantId: string, version: string, force = false): Promise<{ recent: number; before: number } | null> {
    const today = new Date().toISOString().slice(0, 10);
    if (!force && this.lastCheck.get(tenantId) === today) return null;
    this.lastCheck.set(tenantId, today);
    const { rows: [r] } = await db.query<{ r_s: number; r_c: number; b_s: number; b_c: number }>(
      `SELECT count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS r_s,
              count(*) FILTER (WHERE created_at >= now() - interval '7 days' AND was_corrected)::int AS r_c,
              count(*) FILTER (WHERE created_at < now() - interval '7 days')::int AS b_s,
              count(*) FILTER (WHERE created_at < now() - interval '7 days' AND was_corrected)::int AS b_c
         FROM app.plate_scans WHERE ran_on <> 'manual' AND model_version = $1 AND created_at >= now() - interval '35 days'`, [version]);
    if (r.r_s < MONITOR_MIN_SCANS || r.b_s < MONITOR_MIN_SCANS) return null;
    const recent = 1 - r.r_c / r.r_s, before = 1 - r.b_c / r.b_s;
    if (before - recent >= ACCURACY_DROP) {
      const pts = Math.round((before - recent) * 100);
      await this.notifier.notify(db, tenantId, {
        kind: 'ai.accuracy_drop', permission: 'settings.manage', dedupe: `acc:${version}:${today}`,
        titleEn: `Plate reading accuracy fell ${pts} points this week (${version})`,
        titleAr: `انخفضت دقة قراءة اللوحات ${pts} نقاط هذا الأسبوع (${version})`,
        data: { screen: 'ai', version },
      });
    }
    return { recent, before };
  }

  /** monitor() inside a savepoint: a failure never breaks the caller's transaction (scan save, S8 screen). */
  async monitorSafely(db: PoolClient, tenantId: string, version: string): Promise<void> {
    await db.query('SAVEPOINT ai_monitor');
    try {
      await this.monitor(db, tenantId, version);
      await db.query('RELEASE SAVEPOINT ai_monitor');
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT ai_monitor');
    }
  }

  async requestTraining(db: PoolClient) {
    const ctx = currentTenant();
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ai-train:${ctx.tenantId}`]);
    const s = await this.status(db);
    const order = ['CONSENT_OFF', 'PLAN_NO_FINE_TUNE', 'JOB_OPEN', 'TOO_SOON', 'NOT_ENOUGH_SAMPLES'];
    const first = order.find((b) => s.blockers.includes(b));
    if (first === 'CONSENT_OFF') throw new Api_Error(HttpStatus.CONFLICT, 'CONSENT_OFF', 'Switch on plate photo sharing first');
    if (first === 'PLAN_NO_FINE_TUNE') throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'PLAN_NO_FINE_TUNE', 'Your own plate model is part of the Pro and Enterprise plans');
    if (first === 'JOB_OPEN') throw new Api_Error(HttpStatus.CONFLICT, 'JOB_OPEN', 'A training request is already in progress');
    if (first === 'TOO_SOON') throw new Api_Error(HttpStatus.CONFLICT, 'TOO_SOON', 'Your plan allows one training per period', [{ nextAllowedAt: s.nextAllowedAt }]);
    if (first === 'NOT_ENOUGH_SAMPLES') {
      throw new Api_Error(HttpStatus.CONFLICT, 'NOT_ENOUGH_SAMPLES', `At least ${MIN_NEW_SAMPLES} new confirmed plate photos are needed`, [{ have: s.samples.new, need: MIN_NEW_SAMPLES }]);
    }
    const base = s.activeVersion ?? this.platformVersion;
    const { rows: [j] } = await db.query<{ id: string }>(
      `INSERT INTO app.ai_training_jobs (tenant_id, requested_by, base_version, samples) VALUES ($1,$2,$3,0) RETURNING id`,
      [ctx.tenantId, ctx.userId, base]);
    const { rows: [n] } = await db.query<{ total: number; train: number; val: number; test: number }>(
      `WITH taken AS (UPDATE app.plate_training_samples SET job_id = $1 WHERE job_id IS NULL AND withdrawn_at IS NULL RETURNING split)
       SELECT count(*)::int AS total, count(*) FILTER (WHERE split = 'train')::int AS train,
              count(*) FILTER (WHERE split = 'val')::int AS val, count(*) FILTER (WHERE split = 'test')::int AS test FROM taken`, [j.id]);
    await db.query(`UPDATE app.ai_training_jobs SET samples = $2, train_samples = $3, val_samples = $4, test_samples = $5 WHERE id = $1`,
      [j.id, n.total, n.train, n.val, n.test]);
    await this.audit.record(db, ctx.tenantId, { action: 'ai.training.requested', targetType: 'ai_training_job', targetId: j.id,
      details: { samples: n.total, baseVersion: base } });
    return this.status(db);
  }

  async cancelJob(db: PoolClient, jobId: string) {
    const ctx = currentTenant();
    const { rows: [j] } = await db.query<Job_Row>(`SELECT * FROM app.ai_training_jobs WHERE id = $1 FOR UPDATE`, [jobId]);
    if (!j) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Training request not found');
    if (j.status !== 'queued') throw new Api_Error(HttpStatus.CONFLICT, 'JOB_STARTED', 'Training has already started and cannot be cancelled');
    await db.query(`UPDATE app.ai_training_jobs SET status = 'cancelled', finished_at = now() WHERE id = $1`, [jobId]);
    await db.query(`UPDATE app.plate_training_samples SET job_id = NULL WHERE job_id = $1`, [jobId]);
    await this.audit.record(db, ctx.tenantId, { action: 'ai.training.cancelled', targetType: 'ai_training_job', targetId: jobId, details: {} });
    return this.status(db);
  }

  /** "Use it": only an ELIGIBLE candidate. Old previous -> retired, active -> previous, candidate -> active. */
  async promote(db: PoolClient, modelId: string) {
    const ctx = currentTenant();
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ai-model:${ctx.tenantId}`]);
    const { rows: [m] } = await db.query<Model_Row>(`SELECT * FROM app.tenant_ai_models WHERE id = $1`, [modelId]);
    if (!m) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Model not found');
    if (m.status !== 'candidate') throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CANDIDATE', 'Only a new model waiting for approval can be used');
    if (!m.eligible) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_ELIGIBLE', 'This model is not better than the current one, so it cannot be used');
    const from = await this.activeVersion(db);
    await db.query(`UPDATE app.tenant_ai_models SET status = 'retired', retired_at = now() WHERE kind = 'plate' AND status = 'previous'`);
    await db.query(`UPDATE app.tenant_ai_models SET status = 'previous' WHERE kind = 'plate' AND status = 'active'`);
    await db.query(`UPDATE app.tenant_ai_models SET status = 'active', promoted_at = now(), promoted_by = $2 WHERE id = $1`, [modelId, ctx.userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'ai.model.promoted', targetType: 'ai_model', targetId: modelId,
      details: { version: m.version, from: from ?? this.platformVersion } });
    return this.status(db);
  }

  /** "Not now": the candidate is set aside (kept for the record, never served). */
  async reject(db: PoolClient, modelId: string) {
    const ctx = currentTenant();
    const { rowCount } = await db.query(`UPDATE app.tenant_ai_models SET status = 'rejected', retired_at = now() WHERE id = $1 AND status = 'candidate'`, [modelId]);
    if (!rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CANDIDATE', 'Only a new model waiting for approval can be set aside');
    await this.audit.record(db, ctx.tenantId, { action: 'ai.model.rejected', targetType: 'ai_model', targetId: modelId, details: {} });
    return this.status(db);
  }

  /** One tap back: active -> retired, previous -> active; with no previous the station returns to the platform model. */
  async rollback(db: PoolClient) {
    const ctx = currentTenant();
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ai-model:${ctx.tenantId}`]);
    const { rows: [a] } = await db.query<Model_Row>(`SELECT * FROM app.tenant_ai_models WHERE kind = 'plate' AND status = 'active'`);
    if (!a) throw new Api_Error(HttpStatus.CONFLICT, 'NOTHING_TO_ROLL_BACK', 'The station already uses the platform model');
    await db.query(`UPDATE app.tenant_ai_models SET status = 'retired', retired_at = now() WHERE id = $1`, [a.id]);
    const { rows: [p] } = await db.query<{ id: string; version: string }>(
      `UPDATE app.tenant_ai_models SET status = 'active', promoted_at = now(), promoted_by = $1 WHERE kind = 'plate' AND status = 'previous' RETURNING id, version`,
      [ctx.userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'ai.model.rolled_back', targetType: 'ai_model', targetId: a.id,
      details: { from: a.version, to: p?.version ?? this.platformVersion } });
    return this.status(db);
  }
}

/** /v1/station/ai - the owner's S8 screen. */
@Controller('station/ai')
export class Station_Ai_Controller {
  constructor(private readonly db: Db_Client, private readonly ai: Station_Ai) {}

  @Get() @Requires('settings.manage')
  status() { return this.db.inCurrentTenant((db) => this.ai.status(db)); }

  @Post('training') @Requires('settings.manage') @Feature('own_ai_model') @Idempotent() @HttpCode(201)
  request() { return this.db.inCurrentTenant((db) => this.ai.requestTraining(db)); }

  @Post('training/:id/cancel') @Requires('settings.manage') @HttpCode(200)
  cancel(@Param('id', new ParseUUIDPipe()) id: string) { return this.db.inCurrentTenant((db) => this.ai.cancelJob(db, id)); }

  @Post('models/:id/promote') @Requires('settings.manage') @HttpCode(200)
  promote(@Param('id', new ParseUUIDPipe()) id: string) { return this.db.inCurrentTenant((db) => this.ai.promote(db, id)); }

  @Post('models/:id/reject') @Requires('settings.manage') @HttpCode(200)
  reject(@Param('id', new ParseUUIDPipe()) id: string) { return this.db.inCurrentTenant((db) => this.ai.reject(db, id)); }

  @Post('rollback') @Requires('settings.manage') @HttpCode(200)
  rollback() { return this.db.inCurrentTenant((db) => this.ai.rollback(db)); }
}

/**
 * GET /v1/internal/ai/plate/:tenantId/:version - for the PRIVATE Inference Service only (X-Inference-Key): short signed
 * URLs of ONE station's package files, so the service can cache it under PLATE_PACKAGES_ROOT/<tenant>/<version>/.
 * Only active / previous / candidate packages of that station are served; nothing else is reachable.
 */
@Controller('internal/ai')
export class Internal_Ai_Controller {
  constructor(@Inject(APP_CONFIG) private readonly config: App_Config, private readonly db: Db_Client, private readonly storage: Storage_Service) {}

  @Get('plate/:tenantId/:version') @Public()
  async package(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Param('version') version: string, @Headers('x-inference-key') key?: string) {
    const want = this.config.INFERENCE_KEY;
    const given = Buffer.from(key ?? ''), expected = Buffer.from(want ?? '');
    const ok = expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);   // byte lengths: never throws
    if (!ok) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Inference key required');
    parseBody(z.string().regex(/^[0-9A-Za-z.\-]{1,40}$/), version);
    const row = await this.db.withTenant(tenantId, async (db) => (await db.query<{ storage_prefix: string; files: { name: string; size: number; sha256: string }[] }>(
      `SELECT storage_prefix, files FROM app.tenant_ai_models WHERE kind = 'plate' AND version = $1 AND status IN ('active','previous','candidate')`, [version])).rows[0]);
    if (!row) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'No such station model');
    const served = row.files.filter((f) => !f.name.endsWith('.pt'));     // the service needs ONNX + json only
    const files = await Promise.all(served.map(async (f) => ({ ...f, url: await this.storage.signModelDownload(`${row.storage_prefix}${f.name}`, 300) })));
    return { tenantId, version, files };
  }
}
