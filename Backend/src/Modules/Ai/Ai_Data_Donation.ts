import { Body, Controller, Get, HttpStatus, Injectable, Logger, Put } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Face_Analysis } from '../../Common/Face/Face_Analyzer';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

/** Text versions the phone shows before the switch can be turned on. */
export const DONATION_TEXT = 'ai-data-v1';
export const FACE_DATA_TEXT = 'face-data-v1';
/** At most this many face crops are kept from one check-in (the sharpest frontal ones). */
const CROPS_PER_ATTEMPT = 2;

export interface Face_Attempt_Label {
  result: string;
  reason: string | null;
  faceMatched: boolean | null;
}

/**
 * Data donation to the company's anonymised training pool (admin console "Data" page).
 *
 *  - The station owner switches donation on (text ai-data-v1). Plate photos the station already shares for its own
 *    model (plate photo sharing) are then also copied into the pool by the company's collection run.
 *  - Face crops are kept ONLY when the station donates AND the worker personally agreed on their own phone
 *    (text face-data-v1). Only a 256 px crop of the face is kept (from the Inference Service), never the camera frame.
 *  - Switching either off deletes everything of theirs that has not been exported into a training set yet.
 * The pool itself holds no station, worker, branch, place or exact time: see migration 202612111400_Ai_Data_Pool.sql.
 */
@Injectable()
export class Ai_Data_Donation {
  private readonly log = new Logger('Ai_Data_Donation');

  constructor(private readonly storage: Storage_Service, private readonly audit: Station_Audit) {}

  async stationDonates(db: PoolClient): Promise<boolean> {
    const { rows } = await db.query<{ data_donation: boolean }>(`SELECT data_donation FROM app.ai_consents`);
    return rows[0]?.data_donation ?? false;
  }

  /** Station switch (called from PUT /station/ai-consent). Off = withdraw what was not exported yet. */
  async setStationDonation(db: PoolClient, on: boolean): Promise<number> {
    const ctx = currentTenant();
    const was = await this.stationDonates(db);
    if (was === on) return 0;
    await db.query(
      `INSERT INTO app.ai_consents (tenant_id, data_donation, donation_text_version, donation_set_at, set_by) VALUES ($1,$2,$3,now(),$4)
       ON CONFLICT (tenant_id) DO UPDATE SET data_donation = $2, donation_text_version = $3, donation_set_at = now()`,
      [ctx.tenantId, on, DONATION_TEXT, ctx.userId]);
    let removed = 0;
    if (!on) removed = await this.withdraw(db, ctx.tenantId, null);
    await this.audit.record(db, ctx.tenantId, { action: on ? 'ai.data_donation.on' : 'ai.data_donation.off', targetType: 'station',
      targetId: ctx.tenantId, details: { textVersion: DONATION_TEXT, removedSamples: removed } });
    return removed;
  }

  async faceConsent(db: PoolClient, userId: string) {
    const { rows } = await db.query<{ granted: boolean; set_at: Date }>(`SELECT granted, set_at FROM app.face_data_consents WHERE user_id = $1`, [userId]);
    return { granted: rows[0]?.granted ?? false, setAt: rows[0]?.set_at ?? null, textVersion: FACE_DATA_TEXT, stationDonates: await this.stationDonates(db) };
  }

  async setFaceConsent(db: PoolClient, granted: boolean) {
    const ctx = currentTenant();
    await db.query(
      `INSERT INTO app.face_data_consents (tenant_id, user_id, granted, text_version) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET granted = $3, text_version = $4, set_at = now()`,
      [ctx.tenantId, ctx.userId, granted, FACE_DATA_TEXT]);
    const removed = granted ? 0 : await this.withdraw(db, ctx.tenantId, ctx.userId);
    await this.audit.record(db, ctx.tenantId, { action: granted ? 'ai.face_data.on' : 'ai.face_data.off', targetType: 'user', targetId: ctx.userId,
      details: { textVersion: FACE_DATA_TEXT, removedSamples: removed } });
    return this.faceConsent(db, ctx.userId);
  }

  /** True when this worker's check-in crops may be kept (both switches on). */
  async collectFaces(db: PoolClient, userId: string): Promise<boolean> {
    const { rows } = await db.query<{ ok: boolean }>(
      `SELECT coalesce((SELECT data_donation FROM app.ai_consents), false)
          AND coalesce((SELECT granted FROM app.face_data_consents WHERE user_id = $1), false) AS ok`, [userId]);
    return rows[0]?.ok ?? false;
  }

  /**
   * Keeps up to two face crops of one check-in in the staging area. Best effort: a storage problem never changes the
   * check-in itself. The label is what the system decided; the company reviews it on the Data page.
   */
  async stageFaces(tenantId: string, userId: string, analysis: Face_Analysis, label: Face_Attempt_Label, db: Db_Client): Promise<void> {
    try {
      const frontal = analysis.frames
        .filter((f) => f.found && f.crop && Math.abs(f.yaw ?? 9) <= analysis.thresholds.frontalMax)
        .sort((a, b) => (b.live_sharpness ?? 0) - (a.live_sharpness ?? 0))
        .slice(0, CROPS_PER_ATTEMPT);
      if (!frontal.length || !this.storage.enabled) return;
      // the system's guess: a check-in that passed every check is a real face; anything else waits for review
      const live = label.result === 'accepted' ? 'live' : 'unknown';
      await db.inCurrentTenant(async (tx) => {
        const { rows: [{ subject }] } = await tx.query<{ subject: string }>(`SELECT app.ai_data_subject($1, $2) AS subject`, [tenantId, userId]);
        for (const f of frontal) {
          const bytes = Buffer.from(f.crop!, 'base64');
          if (bytes.length < 500 || bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') continue;
          const path = `staging/liveness/${randomUUID()}.jpg`;
          await this.storage.uploadData(path, bytes);
          await tx.query(`INSERT INTO app.face_data_staging (tenant_id, user_id, subject, storage_path, label) VALUES ($1,$2,$3,$4,$5)`,
            [tenantId, userId, subject, path, JSON.stringify({
              live, result: label.result, reason: label.reason, faceMatched: label.faceMatched,
              modelOutcome: analysis.liveness.outcome, spoofScore: f.spoof_score, model: analysis.versions.liveness,
              light: f.live_luma, sharpness: f.live_sharpness,
            })]);
        }
      });
    } catch (e) {
      this.log.warn(`face crop not kept: ${(e as Error).message}`);
    }
  }

  /** Deletes staged crops and pool rows not exported yet: the whole station (userId null) or one worker. */
  private async withdraw(db: PoolClient, tenantId: string, userId: string | null): Promise<number> {
    const staged = await db.query<{ storage_path: string }>(
      userId ? `DELETE FROM app.face_data_staging WHERE user_id = $1 RETURNING storage_path` : `DELETE FROM app.face_data_staging RETURNING storage_path`,
      userId ? [userId] : []);
    const pooled = await db.query<{ p: string }>(`SELECT app.ai_data_withdraw($1, $2) AS p`, [tenantId, userId]);
    const paths = [...staged.rows.map((r) => r.storage_path), ...pooled.rows.map((r) => r.p)];
    if (paths.length && this.storage.enabled) await this.storage.removeData(paths);
    return paths.length;
  }
}

/** GET/PUT /v1/attendance/face-data-consent - the worker's OWN choice (nobody else can switch it for them). */
@Controller('attendance')
export class Face_Data_Consent_Controller {
  constructor(private readonly db: Db_Client, private readonly donation: Ai_Data_Donation) {}

  @Get('face-data-consent') @Any_User()
  get() {
    return this.db.inCurrentTenant((db) => this.donation.faceConsent(db, currentTenant().userId));
  }

  @Put('face-data-consent') @Any_User()
  set(@Body() body: unknown) {
    const input = parseBody(z.object({ granted: z.boolean(), acceptText: z.literal(FACE_DATA_TEXT).optional() }).strict(), body);
    if (input.granted && input.acceptText !== FACE_DATA_TEXT) {
      throw new Api_Error(HttpStatus.BAD_REQUEST, 'CONSENT_TEXT_REQUIRED', `Send acceptText "${FACE_DATA_TEXT}" after showing the consent text`);
    }
    return this.db.inCurrentTenant(async (db) => {
      if (input.granted && !(await this.donation.stationDonates(db))) {
        throw new Api_Error(HttpStatus.CONFLICT, 'STATION_NOT_DONATING', 'Your station does not share data to improve the app');
      }
      return this.donation.setFaceConsent(db, input.granted);
    });
  }
}
