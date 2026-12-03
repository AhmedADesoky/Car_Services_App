import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

/**
 * Face engines. Until the real model ships (AI_Models/Face_Recognition), the apps run the FAKE engine: it produces a
 * stable pseudo-embedding per person so the whole enrolment flow (consent, quality gates, duplicate check, encrypted
 * template, deletion) works end to end. Switching to MobileFaceNet only changes the numbers below, not the flow.
 */
export const FACE_ENGINES: Record<string, { dims: number; minQuality: number; minLiveness: number; sameFrame: number; duplicate: number; modelVersion: string }> = {
  'fake-1':          { dims: 128, minQuality: 0.55, minLiveness: 0.5, sameFrame: 0.75, duplicate: 0.8,  modelVersion: 'fake-1.0' },
  'mobilefacenet-1': { dims: 512, minQuality: 0.6,  minLiveness: 0.9, sameFrame: 0.5,  duplicate: 0.45, modelVersion: '1.3.0-kw' },
};
export const CONSENT_TEXT_VERSION = 'face-consent-2026-11';
const PURPOSE = (userId: string) => `face.template:${userId}`;

export interface Face_Frame { embedding: number[]; quality: number; liveness: number }
export interface Enrol_Input {
  engine: string;
  frames: Face_Frame[];
  consent: { accepted: true; textVersion: string; method: 'in_app_signature' | 'paper_form' };
}

const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const unit = (v: number[]) => { const n = norm(v) || 1; return v.map((x) => x / n); };
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/** Face templates (W4, PRV-01): consent first; only an encrypted template is kept; 1:1 inside one station only. */
@Injectable()
export class Face_Service {
  constructor(private readonly crypto: Crypto_Service, private readonly audit: Station_Audit) {}

  async status(db: PoolClient, userId: string) {
    const { rows: [t] } = await db.query<{ created_at: Date; engine: string; model_version: string; quality_score: number; frames: number }>(
      `SELECT created_at, engine, model_version, quality_score, frames FROM app.face_templates WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    return t
      ? { enrolled: true, enrolledAt: t.created_at, engine: t.engine, modelVersion: t.model_version, quality: t.quality_score, frames: t.frames }
      : { enrolled: false, consentTextVersion: CONSENT_TEXT_VERSION };
  }

  async enrol(db: PoolClient, userId: string, input: Enrol_Input) {
    const ctx = currentTenant();
    const engine = FACE_ENGINES[input.engine];
    if (!engine) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_ENGINE_UNKNOWN', 'Unknown face engine');
    if (input.consent.textVersion !== CONSENT_TEXT_VERSION) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CONSENT_OUTDATED', 'Show the current consent text first', [{ textVersion: CONSENT_TEXT_VERSION }]);
    }
    if (input.frames.length < 3 || input.frames.length > 5) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_FRAMES', 'Send 3 to 5 frames');

    // quality gates per frame (the app checks them live; the server never trusts the app alone)
    const problems: Array<{ frame: number; problem: string }> = [];
    input.frames.forEach((f, i) => {
      if (f.embedding.length !== engine.dims || !f.embedding.every(Number.isFinite) || norm(f.embedding) === 0) problems.push({ frame: i, problem: 'EMBEDDING_INVALID' });
      if (f.quality < engine.minQuality) problems.push({ frame: i, problem: 'LOW_QUALITY' });
      if (f.liveness < engine.minLiveness) problems.push({ frame: i, problem: 'LIVENESS_FAILED' });
    });
    if (problems.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_FRAMES_REJECTED', 'Some frames did not pass the checks. Try again in good light.', problems);
    const vectors = input.frames.map((f) => unit(f.embedding));
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        if (cosine(vectors[i], vectors[j]) < engine.sameFrame) {
          throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_FRAMES_INCONSISTENT', 'The frames do not show the same person. Try again.');
        }
      }
    }
    const template = unit(vectors[0].map((_, k) => vectors.reduce((s, v) => s + v[k], 0) / vectors.length));

    // duplicate check INSIDE this station only: one face cannot be two workers (buddy punching)
    const others = await db.query<{ user_id: string; embedding: Buffer }>(
      `SELECT user_id, embedding FROM app.face_templates WHERE user_id <> $1 AND revoked_at IS NULL AND engine = $2 AND length(embedding) > 0`,
      [userId, input.engine]);
    for (const other of others.rows) {
      const theirs = await this.open(db, ctx.tenantId, other.user_id, other.embedding);
      if (cosine(template, theirs) >= engine.duplicate) {
        throw new Api_Error(HttpStatus.CONFLICT, 'FACE_BELONGS_TO_OTHER_WORKER', 'This face is already enrolled for another worker');
      }
    }

    const { rows: [consent] } = await db.query<{ id: string }>(
      `INSERT INTO app.face_consents (tenant_id, user_id, text_version, method, recorded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [ctx.tenantId, userId, input.consent.textVersion, input.consent.method, ctx.userId]);
    await db.query(`UPDATE app.face_templates SET revoked_at = now(), revoke_reason = 're-enrolled', embedding = '\\x'::bytea
                     WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    const quality = input.frames.reduce((s, f) => s + f.quality, 0) / input.frames.length;
    await db.query(
      `INSERT INTO app.face_templates (tenant_id, user_id, embedding, dims, engine, model_version, quality_score, frames, consent_id, enrolled_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [ctx.tenantId, userId, await this.seal(db, ctx.tenantId, userId, template), engine.dims, input.engine, engine.modelVersion,
        Math.round(quality * 1000) / 1000, input.frames.length, consent.id, ctx.userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'worker.face_enrolled', targetType: 'user', targetId: userId,
      details: { engine: input.engine, frames: input.frames.length, consentId: consent.id } });
    return this.status(db, userId);
  }

  async remove(db: PoolClient, userId: string, reason: string) {
    const ctx = currentTenant();
    const { rowCount } = await db.query(
      `UPDATE app.face_templates SET revoked_at = now(), revoke_reason = $2, embedding = '\\x'::bytea WHERE user_id = $1 AND revoked_at IS NULL`, [userId, reason]);
    if (!rowCount) throw new Api_Error(HttpStatus.NOT_FOUND, 'FACE_NOT_ENROLLED', 'This worker has no face enrolled');
    await this.audit.record(db, ctx.tenantId, { action: 'worker.face_removed', targetType: 'user', targetId: userId, details: { reason } });
    return this.status(db, userId);
  }

  /** For check-in (phase 6): decrypted in memory only, never returned by any API. */
  async templateOf(db: PoolClient, tenantId: string, userId: string): Promise<{ engine: string; vector: number[] } | null> {
    const { rows: [t] } = await db.query<{ engine: string; embedding: Buffer }>(
      `SELECT engine, embedding FROM app.face_templates WHERE user_id = $1 AND revoked_at IS NULL AND length(embedding) > 0`, [userId]);
    return t ? { engine: t.engine, vector: await this.open(db, tenantId, userId, t.embedding) } : null;
  }

  private async seal(db: PoolClient, tenantId: string, userId: string, vector: number[]): Promise<Buffer> {
    const raw = Buffer.from(new Float32Array(vector).buffer);
    return this.crypto.encrypt(db, tenantId, raw.toString('base64'), PURPOSE(userId));
  }

  private async open(db: PoolClient, tenantId: string, userId: string, blob: Buffer): Promise<number[]> {
    const raw = Buffer.from(await this.crypto.decrypt(db, tenantId, blob, PURPOSE(userId)), 'base64');
    return Array.from(new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4));
  }
}
