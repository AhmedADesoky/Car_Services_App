import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { zipFiles, Zip_Entry } from '../../Common/Export/Zip';
import { DATA_BUCKET, MAX_DATA_FILE_BYTES, Storage_Service } from '../../Common/Storage/Storage_Service';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Platform_Audit } from '../Common/Platform_Audit';
import { currentActor } from '../Common/Platform_Context';
import { Platform_Requires } from '../Common/Platform_Decorators';
import { Platform_Db } from '../Common/Platform_Db';

const KINDS = ['plate', 'liveness'] as const;
const ATTACKS = ['print', 'screen', 'replay', 'mask', 'other'] as const;
const PLATE_KEY = /^[1-9][0-9]?-[0-9]{1,5}$/;
/** Plate photos older than this whose upload never arrived are skipped for good. */
const MISSING_AFTER_HOURS = 24;
const PER_STATION_RUN = 500;

/**
 * Removes everything from a JPEG that is not the picture: EXIF (GPS, phone model, time), XMP, ICC, comments.
 * Keeps SOI, APP0 (JFIF) and every segment from the quantisation tables up to the end of the image.
 */
export function stripJpegMetadata(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }                       // fill byte
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); }   // start of scan: the rest is the image
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;   // APP1..APP15, COM
    if (!drop) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return null;
}

interface Pool_Row {
  id: string; kind: string; storage_path: string; label: Record<string, unknown>; conditions: Record<string, unknown>;
  subject: string | null; captured_month: string; status: string; exported_at: Date | null; created_at: Date;
}

const Review_Schema = z.object({
  status: z.enum(['new', 'accepted', 'rejected']).optional(),
  plateKey: z.string().regex(PLATE_KEY).optional(),
  live: z.enum(['live', 'spoof', 'unknown']).optional(),
  attack: z.enum(ATTACKS).nullable().optional(),
}).strict();

/**
 * Admin console "Data" page: the company's anonymised training-data pool (permission ai.data).
 * Collection copies what stations DONATED (owner switch; for faces also the worker's own switch) out of the station
 * areas into the pool, without station, worker, branch, place, exact time or photo metadata. Staff review the labels,
 * then download a dataset zip in the layout the Kaggle notebooks read. Every action is in the company audit log.
 */
@Controller('data')
export class Data_Controller {
  constructor(private readonly db: Platform_Db, private readonly audit: Platform_Audit, private readonly storage: Storage_Service) {}

  @Get('summary') @Platform_Requires('ai.data')
  async summary() {
    const rows = await this.db.query<{ kind: string; status: string; live: string | null; corrected: boolean | null; time: string | null; exported: boolean; n: number }>(
      `SELECT kind, status, label->>'live' AS live, (label->>'corrected')::boolean AS corrected, conditions->>'time' AS time,
              exported_at IS NOT NULL AS exported, count(*)::int AS n
         FROM app.ai_data_samples GROUP BY 1,2,3,4,5,6`);
    const [{ donors, subjects, last }] = await this.db.query<{ donors: number; subjects: number; last: Date | null }>(
      `SELECT count(DISTINCT donor)::int AS donors, count(DISTINCT subject)::int AS subjects, max(created_at) AS last FROM app.ai_data_samples`);
    const byKind = (kind: string) => {
      const r = rows.filter((x) => x.kind === kind);
      const sum = (f: (x: typeof r[number]) => boolean) => r.filter(f).reduce((a, x) => a + x.n, 0);
      return {
        total: sum(() => true), new: sum((x) => x.status === 'new'), accepted: sum((x) => x.status === 'accepted'),
        rejected: sum((x) => x.status === 'rejected'), exported: sum((x) => x.exported),
        ...(kind === 'plate'
          ? { corrected: sum((x) => x.corrected === true), night: sum((x) => x.time === 'night') }
          : { live: sum((x) => x.live === 'live'), spoof: sum((x) => x.live === 'spoof'), unknown: sum((x) => x.live === 'unknown') }),
      };
    };
    return { plate: byKind('plate'), liveness: byKind('liveness'), donors, people: subjects, lastCollectedAt: last };
  }

  @Get('samples') @Platform_Requires('ai.data')
  async samples(@Query('kind') kind = 'plate', @Query('status') status = 'new', @Query('live') live?: string, @Query('before') before?: string) {
    if (!KINDS.includes(kind as typeof KINDS[number])) throw new Api_Error(HttpStatus.BAD_REQUEST, 'KIND', 'kind: plate or liveness');
    if (!['new', 'accepted', 'rejected', 'all'].includes(status)) throw new Api_Error(HttpStatus.BAD_REQUEST, 'STATUS', 'status: new, accepted, rejected or all');
    if (before && Number.isNaN(Date.parse(before))) throw new Api_Error(HttpStatus.BAD_REQUEST, 'BEFORE', 'before: a date');
    const rows = await this.db.query<Pool_Row>(
      `SELECT id, kind, storage_path, label, conditions, subject, captured_month::text, status, exported_at, created_at
         FROM app.ai_data_samples
        WHERE kind = $1 AND ($2 = 'all' OR status = $2) AND ($3::text IS NULL OR label->>'live' = $3)
          AND ($4::timestamptz IS NULL OR created_at < $4)
        ORDER BY created_at DESC LIMIT 60`, [kind, status, live ?? null, before ?? null]);
    return rows.map((r) => ({
      id: r.id, kind: r.kind, label: r.label, conditions: r.conditions, person: r.subject, month: r.captured_month.slice(0, 7),
      status: r.status, exported: !!r.exported_at, createdAt: r.created_at,
    }));
  }

  /** The picture itself (the console shows it through its own server: no storage URL ever reaches the browser). */
  @Get('samples/:id/image') @Platform_Requires('ai.data')
  async image(@Param('id', new ParseUUIDPipe()) id: string, @Res() res: Response) {
    const [s] = await this.db.query<{ storage_path: string }>(`SELECT storage_path FROM app.ai_data_samples WHERE id = $1`, [id]);
    const data = s ? await this.storage.download(s.storage_path, DATA_BUCKET) : null;
    if (!data) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Picture not found');
    res.setHeader('content-type', 'image/jpeg');
    res.setHeader('cache-control', 'private, max-age=600');
    res.end(data);
  }

  /** Review one sample: accept / reject, correct the plate, or set real / fake (and the attack type). */
  @Patch('samples/:id') @Platform_Requires('ai.data')
  async review(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    const actor = currentActor();
    const input = parseBody(Review_Schema, body);
    return this.db.tx(async (tx) => {
      const { rows: [s] } = await tx.query<Pool_Row>(`SELECT id, kind, label, status, exported_at FROM app.ai_data_samples WHERE id = $1 FOR UPDATE`, [id]);
      if (!s) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Sample not found');
      const label = { ...s.label };
      if (input.plateKey !== undefined) {
        if (s.kind !== 'plate') throw new Api_Error(HttpStatus.BAD_REQUEST, 'NOT_A_PLATE', 'Only plate samples have a plate number');
        label.plateKey = input.plateKey;
        label.corrected = label.predicted ? label.predicted !== input.plateKey : null;
        label.reviewedFix = true;
      }
      if (input.live !== undefined || input.attack !== undefined) {
        if (s.kind !== 'liveness') throw new Api_Error(HttpStatus.BAD_REQUEST, 'NOT_A_FACE', 'Only face samples are real or fake');
        if (input.live !== undefined) label.live = input.live;
        label.attack = label.live === 'spoof' ? (input.attack ?? (label.attack as string | null) ?? 'other') : null;
      }
      const status = input.status ?? s.status;
      if (status === 'accepted' && s.kind === 'liveness' && label.live === 'unknown') {
        throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'LABEL_REQUIRED', 'Say whether the face is real or fake before accepting it');
      }
      await tx.query(`UPDATE app.ai_data_samples SET label = $2, status = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1`,
        [id, JSON.stringify(label), status, actor.id]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.data.review', targetType: 'ai_data_sample', targetId: id,
        details: { status, changed: Object.keys(input) }, ip: actor.ip });
      return { id, status, label };
    });
  }

  /** Copies new donations from every donating station into the pool (plates + staged face crops). */
  @Post('collect') @Platform_Requires('ai.data') @HttpCode(200)
  async collect() {
    const actor = currentActor();
    if (!this.storage.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const donors = (await this.db.query<{ tenant_id: string }>(`SELECT tenant_id FROM app.platform_ai_donors()`)).map((r) => r.tenant_id);
    let plates = 0; let faces = 0; let skipped = 0;
    for (const tenantId of donors) {
      const r = await this.collectStation(tenantId);
      plates += r.plates; faces += r.faces; skipped += r.skipped;
    }
    await this.db.tx((tx) => this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.data.collect', targetType: 'ai_data_pool',
      targetId: null, details: { stations: donors.length, plates, faces, skipped }, ip: actor.ip }));
    return { stations: donors.length, plates, faces, skipped };
  }

  private async collectStation(tenantId: string) {
    const prefix = `tenants/${tenantId}/plate_training/`;
    const todo = await this.db.tx(async (tx) => {
      await this.db.enterTenant(tx, tenantId);
      const { rows: [c] } = await tx.query<{ plate_training: boolean; data_donation: boolean }>(
        `SELECT plate_training, data_donation FROM app.ai_consents WHERE tenant_id = $1`, [tenantId]);
      if (!c?.data_donation) return null;
      const { rows: [{ donor }] } = await tx.query<{ donor: string }>(`SELECT app.ai_data_donor($1) AS donor`, [tenantId]);
      const plates = c.plate_training ? (await tx.query<{ id: string; plate_key: string; predicted: string | null; ran_on: string; storage_path: string;
        hour: number; month: string; old: boolean }>(
        `SELECT id, plate_key, predicted, ran_on, storage_path, extract(hour FROM created_at AT TIME ZONE 'Asia/Kuwait')::int AS hour,
                date_trunc('month', created_at AT TIME ZONE 'Asia/Kuwait')::date::text AS month,
                created_at < now() - make_interval(hours => $2) AS old
           FROM app.plate_training_samples
          WHERE donated_at IS NULL AND withdrawn_at IS NULL AND created_at < now() - interval '10 minutes'
          ORDER BY created_at LIMIT $1`, [PER_STATION_RUN, MISSING_AFTER_HOURS])).rows : [];
      const faces = (await tx.query<{ id: string; subject: string; storage_path: string; label: Record<string, unknown>; month: string }>(
        `SELECT id, subject, storage_path, label, date_trunc('month', created_at AT TIME ZONE 'Asia/Kuwait')::date::text AS month
           FROM app.face_data_staging ORDER BY created_at LIMIT $1`, [PER_STATION_RUN])).rows;
      return { donor, plates, faces };
    });
    if (!todo) return { plates: 0, faces: 0, skipped: 0 };
    let plates = 0; let faces = 0; let skipped = 0;

    for (const p of todo.plates) {
      const raw = p.storage_path.startsWith(prefix) ? await this.storage.download(p.storage_path) : null;
      const clean = raw ? stripJpegMetadata(raw) : null;
      if (!clean || clean.length > MAX_DATA_FILE_BYTES) {
        if (!p.old) continue;                                     // the upload may still arrive
        skipped++;
      } else {
        const path = `plate/${randomUUID()}.jpg`;
        await this.storage.uploadData(path, clean);
        await this.db.query(
          `INSERT INTO app.ai_data_samples (kind, storage_path, label, conditions, donor, captured_month, consent_version) VALUES ('plate',$1,$2,$3,$4,$5,'ai-data-v1')`,
          [path, JSON.stringify({ plateKey: p.plate_key, predicted: p.predicted, corrected: p.predicted ? p.predicted !== p.plate_key : null, ranOn: p.ran_on }),
           JSON.stringify({ time: p.hour >= 6 && p.hour < 18 ? 'day' : 'night' }), todo.donor, p.month]);
        plates++;
      }
      await this.db.tx(async (tx) => {
        await this.db.enterTenant(tx, tenantId);
        await tx.query(`UPDATE app.plate_training_samples SET donated_at = now() WHERE id = $1`, [p.id]);
      });
    }

    for (const f of todo.faces) {
      const raw = await this.storage.download(f.storage_path, DATA_BUCKET);
      const clean = raw ? stripJpegMetadata(raw) : null;
      if (clean) {
        const path = `liveness/${randomUUID()}.jpg`;
        await this.storage.uploadData(path, clean);
        const light = Number(f.label.light ?? 0);
        await this.db.query(
          `INSERT INTO app.ai_data_samples (kind, storage_path, label, conditions, donor, subject, captured_month, consent_version)
           VALUES ('liveness',$1,$2,$3,$4,$5,$6,'face-data-v1')`,
          [path, JSON.stringify({ live: f.label.live, attack: null, result: f.label.result, reason: f.label.reason, faceMatched: f.label.faceMatched,
            modelOutcome: f.label.modelOutcome, spoofScore: f.label.spoofScore, model: f.label.model }),
           JSON.stringify({ light: light < 60 ? 'dark' : light > 190 ? 'bright' : 'normal', sharpness: f.label.sharpness ?? null }),
           todo.donor, f.subject, f.month]);
        faces++;
      } else skipped++;
      await this.db.tx(async (tx) => {
        await this.db.enterTenant(tx, tenantId);
        await tx.query(`DELETE FROM app.face_data_staging WHERE id = $1`, [f.id]);
      });
      await this.storage.removeData([f.storage_path]);
    }
    return { plates, faces, skipped };
  }

  /**
   * Accepted samples as a zip in the layout the Kaggle notebooks read:
   *   plate    -> images/<KEY>__<id>.jpg + index.csv (KUWAIT_REAL_DIR of the plate notebook)
   *   liveness -> <person>/live/<id>.jpg, <person>/spoof/<attack>/<id>.jpg (LIVE_STATION_DIRS of the liveness notebook)
   */
  @Get('export') @Platform_Requires('ai.data')
  async export(@Query('kind') kind: string, @Query('scope') scope = 'new', @Res() res: Response) {
    const actor = currentActor();
    if (!KINDS.includes(kind as typeof KINDS[number])) throw new Api_Error(HttpStatus.BAD_REQUEST, 'KIND', 'kind: plate or liveness');
    const rows = await this.db.query<Pool_Row>(
      `SELECT id, kind, storage_path, label, conditions, subject, captured_month::text, status, exported_at, created_at
         FROM app.ai_data_samples WHERE kind = $1 AND status = 'accepted' AND ($2 = 'all' OR exported_at IS NULL)
        ORDER BY created_at LIMIT 20000`, [kind, scope]);
    if (!rows.length) throw new Api_Error(HttpStatus.CONFLICT, 'NOTHING_TO_EXPORT', 'No accepted samples to download yet');

    const entries: Zip_Entry[] = [];
    const index = ['image,key,station,ran_on,predicted,time'];
    const done: string[] = [];
    const queue = [...rows];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const data = await this.storage.download(r.storage_path, DATA_BUCKET);
        if (!data) continue;
        const l = r.label as Record<string, string | null>;
        let name: string;
        if (kind === 'plate') {
          name = `images/${l.plateKey}__${r.id}.jpg`;
          index.push(`${name.slice(7)},${l.plateKey},pool,${l.ranOn ?? ''},${l.predicted ?? ''},${(r.conditions as Record<string, string>).time ?? ''}`);
        } else {
          if (l.live !== 'live' && l.live !== 'spoof') continue;
          name = l.live === 'live' ? `${r.subject}/live/${r.id}.jpg` : `${r.subject}/spoof/${l.attack ?? 'other'}/${r.id}.jpg`;
        }
        entries.push({ name, data, deflate: false });
        done.push(r.id);
      }
    }));
    if (!entries.length) throw new Api_Error(HttpStatus.CONFLICT, 'NOTHING_TO_EXPORT', 'None of the accepted pictures could be read');
    entries.sort((a, b) => a.name.localeCompare(b.name));
    if (kind === 'plate') entries.push({ name: 'index.csv', data: Buffer.from(index.join('\n') + '\n', 'utf8') });
    entries.push({ name: 'DATASHEET.json', data: Buffer.from(JSON.stringify({
      format: 'warshtek-ai-data-1', kind, samples: done.length, exportedAt: new Date().toISOString(),
      licence: 'Warshtek-owned data, donated by stations (consent ai-data-v1) and, for faces, by each worker (face-data-v1). '
        + 'Usable to train Warshtek models, including commercially. Not for resale or publication.',
      contents: 'No station, worker, branch, location, exact time or photo metadata. Person folders are keyed hashes.',
      handling: 'Upload to Kaggle as a PRIVATE dataset only, delete it after training, never commit it to git.',
      notebook: kind === 'plate' ? 'Plate_Full_Pipeline_Kaggle: KUWAIT_REAL_DIR=<this folder>'
        : 'Liveness_Full_Pipeline_Kaggle: LIVE_STATION_DIRS=<this folder>, LIVE_COMMERCIAL_ONLY=1',
    }, null, 2), 'utf8') });
    const zip = zipFiles(entries);
    await this.db.tx(async (tx) => {
      await tx.query(`UPDATE app.ai_data_samples SET exported_at = coalesce(exported_at, now()) WHERE id = ANY($1::uuid[])`, [done]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'ai.data.export', targetType: 'ai_data_pool', targetId: null,
        details: { kind, scope, samples: done.length, bytes: zip.length }, ip: actor.ip });
    });
    res.setHeader('content-type', 'application/zip');
    res.setHeader('content-disposition', `attachment; filename="warshtek_${kind}_data_${new Date().toISOString().slice(0, 10)}.zip"`);
    res.setHeader('cache-control', 'no-store');
    res.end(zip);
  }
}
