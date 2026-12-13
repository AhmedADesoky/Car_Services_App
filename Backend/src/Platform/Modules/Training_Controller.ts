import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { eligibility, Metrics_Schema } from '../../Common/Ai/Model_Rules';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { unzip, zipFiles, Zip_Entry } from '../../Common/Export/Zip';
import { Outbox } from '../../Common/Outbox/Outbox';
import { MAX_MODEL_FILE_BYTES, Storage_Service } from '../../Common/Storage/Storage_Service';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Platform_Audit } from '../Common/Platform_Audit';
import { currentActor } from '../Common/Platform_Context';
import { Platform_Requires } from '../Common/Platform_Decorators';
import { Platform_Db } from '../Common/Platform_Db';

/** Upload limit of a trained package (the reader ONNX is ~3 MB; the detector is NOT uploaded: the platform's is used). */
export const MAX_PACKAGE_BYTES = 60 * 1024 * 1024;
const REQUIRED = ['plate_line_reader.onnx', 'vocab.json', 'model_card.json', 'metrics.json'];
const OPTIONAL = ['layout.json', 'plate_line_reader.pt'];   // .pt = base weights of the station's next fine-tune

const Card_Schema = z.object({
  kind: z.literal('plate'),
  tenantId: z.string().uuid(),
  jobId: z.string().uuid(),
  version: z.string().regex(/^[0-9A-Za-z.\-]{1,40}$/),
  baseVersion: z.string().max(40),
}).passthrough();

/**
 * Company side of the per-station training round trip (permission ai.training). Training runs on Kaggle (notebook
 * 07_Plate_Station_Fine_Tuning): staff download ONE station's bundle, run the notebook, upload the package zip here.
 * The station's photos are read only under that station's RLS context and only for a job the owner asked for while
 * photo sharing is on. Every download and upload is in the company audit log and the station's job record.
 */
@Controller('training')
export class Training_Controller {
  constructor(private readonly db: Platform_Db, private readonly audit: Platform_Audit, private readonly storage: Storage_Service,
              private readonly outbox: Outbox) {}

  @Get('jobs') @Platform_Requires('ai.training')
  jobs() {
    return this.db.query(`SELECT * FROM app.platform_training_jobs() ORDER BY created_at DESC LIMIT 200`);
  }

  /** The bundle: images/<sample id>.jpg + labels.csv (file,plate_key,split) + job.json. Marks the job "exported". */
  @Get('jobs/:tenantId/:jobId/bundle') @Platform_Requires('ai.training')
  async bundle(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Param('jobId', new ParseUUIDPipe()) jobId: string, @Res() res: Response) {
    const actor = currentActor();
    const read = await this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, tenantId);
      const { rows: [job] } = await tx.query<{ id: string; status: string; base_version: string; created_at: Date }>(
        `SELECT id, status, base_version, created_at FROM app.ai_training_jobs WHERE id = $1`, [jobId]);
      if (!job) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Training job not found');
      if (job.status !== 'queued' && job.status !== 'exported') throw new Api_Error(HttpStatus.CONFLICT, 'JOB_CLOSED', `The job is ${job.status}`);
      const { rows: [consent] } = await tx.query<{ plate_training: boolean }>(`SELECT plate_training FROM app.ai_consents WHERE tenant_id = $1`, [tenantId]);
      if (!consent?.plate_training) throw new Api_Error(HttpStatus.CONFLICT, 'CONSENT_OFF', 'The station switched photo sharing off');
      const { rows: samples } = await tx.query<{ id: string; plate_key: string; storage_path: string; split: string }>(
        `SELECT id, plate_key, storage_path, split FROM app.plate_training_samples WHERE job_id = $1 AND withdrawn_at IS NULL ORDER BY id`, [jobId]);
      return { job, samples };
    });

    // photos are fetched OUTSIDE the transaction (hundreds of files); a missing upload is skipped
    const entries: Zip_Entry[] = [];
    const labels = ['file,plate_key,split'];
    const prefix = `tenants/${tenantId}/plate_training/`;
    const queue = [...read.samples];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        if (!s.storage_path.startsWith(prefix)) continue;              // never another station's file
        const data = await this.storage.download(s.storage_path);
        if (!data || data.subarray(0, 3).toString('hex') !== 'ffd8ff') continue;
        entries.push({ name: `images/${s.id}.jpg`, data, deflate: false });
        labels.push(`images/${s.id}.jpg,${s.plate_key},${s.split}`);
      }
    }));
    if (entries.length === 0) throw new Api_Error(HttpStatus.CONFLICT, 'NO_PHOTOS', 'None of the job\'s photos were uploaded');
    const counts = { train: 0, val: 0, test: 0 } as Record<string, number>;
    labels.slice(1).forEach((l) => { counts[l.split(',')[2]]++; });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    entries.push({ name: 'labels.csv', data: Buffer.from(labels.join('\n') + '\n', 'utf8') });
    entries.push({ name: 'job.json', data: Buffer.from(JSON.stringify({
      format: 'garageos-plate-bundle-1', kind: 'plate', tenantId, jobId, baseVersion: read.job.base_version,
      requestedAt: read.job.created_at, exportedAt: new Date().toISOString(), counts,
      note: 'Station photos for this one training job only. Keep the Kaggle dataset PRIVATE and delete it after training.',
    }, null, 2), 'utf8') });
    const zip = zipFiles(entries);
    const exportedIds = entries.filter((e) => e.name.startsWith('images/')).map((e) => e.name.slice(7, -4));

    await this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, tenantId);
      await tx.query(`UPDATE app.plate_training_samples SET exported_at = now() WHERE job_id = $1 AND id = ANY($2::uuid[]) AND exported_at IS NULL`, [jobId, exportedIds]);
      await tx.query(`UPDATE app.ai_training_jobs SET status = 'exported', exported_at = coalesce(exported_at, now()), exported_by = $2 WHERE id = $1`, [jobId, actor.id]);
      await this.db.leaveTenant(tx);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.training.bundle', targetType: 'ai_training_job',
        targetId: jobId, tenantId, details: { photos: exportedIds.length, bytes: zip.length, counts }, ip: actor.ip });
    });
    res.setHeader('content-type', 'application/zip');
    res.setHeader('content-disposition', `attachment; filename="plate_job_${jobId.slice(0, 8)}.zip"`);
    res.setHeader('cache-control', 'no-store');
    res.end(zip);
  }

  /** The trained package (raw application/zip body). Checked, stored, registered as a CANDIDATE; the owner decides. */
  @Post('jobs/:tenantId/:jobId/package') @Platform_Requires('ai.training') @HttpCode(201)
  async upload(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Param('jobId', new ParseUUIDPipe()) jobId: string, @Req() req: Request) {
    const actor = currentActor();
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new Api_Error(HttpStatus.BAD_REQUEST, 'PACKAGE_REQUIRED', 'Send the package as application/zip');
    let files: Map<string, Buffer>;
    try {
      files = unzip(body, { maxEntries: 12, maxEntryBytes: MAX_MODEL_FILE_BYTES, maxTotalBytes: MAX_PACKAGE_BYTES });
    } catch (e) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_INVALID', `The zip could not be read (${(e as Error).message})`);
    }
    const missing = REQUIRED.filter((f) => !files.has(f));
    const extra = [...files.keys()].filter((f) => !REQUIRED.includes(f) && !OPTIONAL.includes(f));
    if (missing.length || extra.length) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_FILES', 'Unexpected package contents', [{ missing, unexpected: extra }]);
    }
    const json = (name: string) => {
      try { return JSON.parse(files.get(name)!.toString('utf8')); } catch { throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_JSON', `${name} is not valid JSON`); }
    };
    const card = parseBody(Card_Schema, json('model_card.json'));
    const metrics = parseBody(Metrics_Schema, json('metrics.json'));
    const vocab = json('vocab.json');
    if (vocab === null || typeof vocab !== 'object') throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_JSON', 'vocab.json is not a vocabulary');
    if (card.tenantId !== tenantId || card.jobId !== jobId) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_MISMATCH', 'This package was trained for another station or job');
    }
    const onnx = files.get('plate_line_reader.onnx')!;
    if (onnx.length < 100_000 || onnx[0] !== 0x08) {       // ONNX ModelProto starts with field 1 (ir_version, varint)
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_ONNX', 'plate_line_reader.onnx is not a complete ONNX model (export with weights inlined)');
    }
    const { eligible, reasons } = eligibility(metrics);

    const prefix = `tenants/${tenantId}/models/plate/${card.version}/`;
    const stored = await this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, tenantId);
      const { rows: [job] } = await tx.query<{ status: string; base_version: string }>(`SELECT status, base_version FROM app.ai_training_jobs WHERE id = $1 FOR UPDATE`, [jobId]);
      if (!job) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Training job not found');
      if (job.status !== 'exported') throw new Api_Error(HttpStatus.CONFLICT, 'JOB_NOT_EXPORTED', `The job is ${job.status}; download its bundle first`);
      if (card.baseVersion !== job.base_version) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PACKAGE_BASE', `Train from ${job.base_version}`);
      const { rows: dup } = await tx.query(`SELECT 1 FROM app.tenant_ai_models WHERE kind = 'plate' AND version = $1`, [card.version]);
      if (dup.length) throw new Api_Error(HttpStatus.CONFLICT, 'VERSION_EXISTS', `Version ${card.version} already exists for this station`);

      const list: { name: string; size: number; sha256: string }[] = [];
      for (const [name, data] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        await this.storage.uploadModelFile(`${prefix}${name}`, data, name.endsWith('.json') ? 'application/json' : 'application/octet-stream');
        list.push({ name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
      }
      try {
        const { rows: [m] } = await tx.query<{ id: string }>(
          `INSERT INTO app.tenant_ai_models (tenant_id, kind, version, base_version, job_id, status, eligible, metrics, files, storage_prefix)
           VALUES ($1,'plate',$2,$3,$4,'candidate',$5,$6,$7,$8) RETURNING id`,
          [tenantId, card.version, job.base_version, jobId, eligible, JSON.stringify({ ...metrics, eligibility: reasons }), JSON.stringify(list), prefix]);
        await tx.query(`UPDATE app.ai_training_jobs SET status = 'succeeded', finished_at = now(), model_id = $2 WHERE id = $1`, [jobId, m.id]);
        // the owner is told by the STATION API (outbox -> in-app notification + push), never by the company side directly
        await this.outbox.enqueue(tx, tenantId, 'ai.notify', { kind: 'ai.model_ready', modelId: m.id, version: card.version, eligible }, `ai-model:${m.id}`);
        await this.db.leaveTenant(tx);
        await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.training.package', targetType: 'ai_model',
          targetId: m.id, tenantId, details: { jobId, version: card.version, eligible, reasons, files: list.map((f) => f.name) }, ip: actor.ip });
        return { modelId: m.id, version: card.version, eligible, reasons, files: list };
      } catch (e) {
        await this.storage.removeModelFiles(list.map((f) => `${prefix}${f.name}`)).catch(() => undefined);
        throw e;
      }
    });
    return stored;
  }

  /** Training could not produce a model: the job closes as failed and its photos become "new" again. */
  @Post('jobs/:tenantId/:jobId/fail') @Platform_Requires('ai.training') @HttpCode(200)
  async fail(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Param('jobId', new ParseUUIDPipe()) jobId: string, @Body() body: unknown) {
    const actor = currentActor();
    const input = parseBody(z.object({ reason: z.string().trim().min(3).max(500) }).strict(), body);
    return this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, tenantId);
      const { rowCount } = await tx.query(
        `UPDATE app.ai_training_jobs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1 AND status IN ('queued','exported')`, [jobId, input.reason]);
      if (!rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'JOB_CLOSED', 'Only an open job can be marked failed');
      await tx.query(`UPDATE app.plate_training_samples SET job_id = NULL WHERE job_id = $1`, [jobId]);
      await this.db.leaveTenant(tx);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.training.failed', targetType: 'ai_training_job',
        targetId: jobId, tenantId, details: { reason: input.reason }, ip: actor.ip });
      return { ok: true };
    });
  }
}
