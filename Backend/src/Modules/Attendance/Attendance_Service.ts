import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'crypto';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Notifier } from '../../Common/Notify/Notifier';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { FACE_ANALYZER, Face_Analysis, Face_Analyzer_Port, checkFaceFrames } from '../../Common/Face/Face_Analyzer';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { Fence, fenceCheck } from '../Station/Geo';
import { Face_Service } from '../Workers/Face_Service';
import { Ai_Data_Donation } from '../Ai/Ai_Data_Donation';

export type Kind = 'in' | 'out';
export interface Location_Input { lat: number; lng: number; accuracyM: number; mock: boolean }
export interface Integrity_Input { verdict?: 'ok' | 'failed' | 'unknown'; rooted?: boolean; token?: string }
export interface Check_Input { challengeId: string; nonce: string; location: Location_Input; integrity?: Integrity_Input }
export interface Manual_Input { userId: string; kind: Kind; at?: string; branchId?: string; reason: string }
export interface Correction_Input { field: 'check_in_at' | 'check_out_at'; value: string; reason: string }
export interface Ping_Input { at: string; lat: number; lng: number; accuracyM: number }

interface Policy { lateGraceMinutes: number; earlyGraceMinutes: number; maxAccuracyM: number; autoCloseHours: number; pingMinutes: number }
const DEFAULT_POLICY: Policy = { lateGraceMinutes: 5, earlyGraceMinutes: 5, maxAccuracyM: 100, autoCloseHours: 16, pingMinutes: 10 };
const CHALLENGE_SECONDS = 60;
const MIN_FRAMES = 3;
const MAX_FRAMES = 5;

interface Branch_Row { id: string; name: string; geo_center_lat: string | null; geo_center_lng: string | null; geofence_radius_m: number; geofence_polygon: Array<[number, number]> | null }
interface Record_Row {
  id: string; user_id: string; branch_id: string; work_date: string; check_in_at: Date; check_out_at: Date | null; method_in: string; method_out: string | null;
  scheduled_start: string | null; scheduled_end: string | null; late_minutes: number; early_minutes: number; minutes_worked: number | null;
  minutes_outside: number; status: string; version: number;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const unit = (v: number[]) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1; return v.map((x) => x / n); };
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

/** Codes the apps translate (Arabic / English) - see Docs: one table per app. */
const MESSAGES: Record<string, string> = {
  INTEGRITY_FAILED: 'This phone cannot be used for check-in (rooted or modified). Ask your manager.',
  MOCK_LOCATION: 'A fake-location app is on. Turn it off and try again.',
  GPS_INACCURATE: 'Your location is not precise yet. Go outside or wait a few seconds and try again.',
  OUTSIDE_GEOFENCE: 'You are not inside the station check-in area.',
  NO_FACE: 'No face seen. Hold the phone in front of your face.',
  ONE_PERSON: 'Only one person in front of the camera, please.',
  CHALLENGE_FAILED: 'Turn your head the way the screen asks, then look back at the camera.',
  TOO_DARK: 'Too dark. Move to better light and try again.',
  TOO_BLURRY: 'Hold the phone still and try again.',
  LIVENESS_UNSURE: 'We could not confirm it is you live. Try again.',
  SPOOF_SUSPECTED: 'Check-in refused: this does not look like a live face. Your manager has been told.',
  FACE_MISMATCH: 'Your face does not match your enrolled face. Try again or ask your manager.',
};

/**
 * Attendance (ATT-01..11). The SERVER decides every check-in: the phone sends the burst of frames, its location and its
 * integrity verdict; the face, liveness and head-turn checks run on the private Inference Service, the template never
 * leaves the API. Order of checks (cheapest first, so a refused check-in costs no model time):
 *   challenge (60 s, once, this user + device) -> device integrity -> fake GPS -> GPS accuracy -> geofence
 *   -> one face in every frame -> head turn the asked way -> passive liveness (accept / retry / reject) -> face match
 * Every try is kept (attendance_attempts, append-only); the record's times change only through an audited correction.
 */
@Injectable()
export class Attendance_Service {
  constructor(
    private readonly db: Db_Client,
    private readonly crypto: Crypto_Service,
    private readonly audit: Station_Audit,
    private readonly face: Face_Service,
    @Inject(FACE_ANALYZER) private readonly analyzer: Face_Analyzer_Port,
    @Inject(APP_CONFIG) private readonly config: App_Config,
    private readonly notifier: Notifier,
    private readonly donation: Ai_Data_Donation,
  ) {}

  /* ------------------------------------------------------------------------------------------- helpers */

  private async policy(db: PoolClient): Promise<Policy> {
    const { rows: [s] } = await db.query<{ attendance: Partial<Policy> | null }>(`SELECT attendance FROM app.station_settings`);
    return { ...DEFAULT_POLICY, ...(s?.attendance ?? {}) };
  }

  private async timeZone(db: PoolClient, tenantId: string): Promise<string> {
    const { rows: [t] } = await db.query<{ time_zone: string }>(`SELECT time_zone FROM app.tenants WHERE id = $1`, [tenantId]);
    return t?.time_zone ?? 'Asia/Kuwait';
  }

  private async branchesOf(db: PoolClient, userId: string): Promise<Branch_Row[]> {
    const { rows } = await db.query<Branch_Row>(
      `SELECT b.id, b.name, b.geo_center_lat, b.geo_center_lng, b.geofence_radius_m, b.geofence_polygon
         FROM app.worker_branches wb JOIN app.branches b ON b.id = wb.branch_id
        WHERE wb.user_id = $1 AND b.is_active ORDER BY wb.is_primary DESC, b.name`, [userId]);
    return rows;
  }

  private fence(b: Branch_Row): Fence {
    return { centerLat: b.geo_center_lat === null ? null : Number(b.geo_center_lat), centerLng: b.geo_center_lng === null ? null : Number(b.geo_center_lng),
      radiusM: b.geofence_radius_m, polygon: b.geofence_polygon };
  }

  /** The branch whose check-in area contains the point (primary first), else the nearest one (for the message). */
  private locate(branches: Branch_Row[], point: [number, number]) {
    let nearest: { branch: Branch_Row; distanceM: number | null } | null = null;
    for (const b of branches) {
      const r = fenceCheck(point, this.fence(b));
      if (r.inside) return { branch: b, inside: true, distanceM: r.distanceM };
      if (!nearest || (r.distanceM !== null && (nearest.distanceM === null || r.distanceM < nearest.distanceM))) nearest = { branch: b, distanceM: r.distanceM };
    }
    return { branch: nearest?.branch ?? null, inside: false, distanceM: nearest?.distanceM ?? null };
  }

  private async openRecord(db: PoolClient, userId: string, lock = false): Promise<Record_Row | null> {
    const { rows: [r] } = await db.query<Record_Row>(
      `SELECT * FROM app.attendance_records WHERE user_id = $1 AND status = 'open'${lock ? ' FOR UPDATE' : ''}`, [userId]);
    return r ?? null;
  }

  /** Shift of that local day: the first one not yet ended at `localMinutes`, else the day's last one. */
  private async shiftOf(db: PoolClient, userId: string, localDate: string, localMinutes: number) {
    const { rows } = await db.query<{ start_time: string; end_time: string }>(
      `SELECT to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time FROM app.worker_schedules
        WHERE user_id = $1 AND weekday = extract(dow FROM $2::date)::int AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
        ORDER BY start_time`, [userId, localDate]);
    if (!rows.length) return null;
    return rows.find((s) => toMinutes(s.end_time) > localMinutes) ?? rows[rows.length - 1];
  }

  private async localNow(db: PoolClient, tz: string, at: Date) {
    const { rows: [r] } = await db.query<{ d: string; m: number }>(
      `SELECT to_char(($1::timestamptz AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS d,
              (extract(hour FROM $1::timestamptz AT TIME ZONE $2) * 60 + extract(minute FROM $1::timestamptz AT TIME ZONE $2))::int AS m`, [at, tz]);
    return { date: r.d, minutes: r.m };
  }

  private async sealLocation(db: PoolClient, tenantId: string, lat: number, lng: number) {
    return this.crypto.encrypt(db, tenantId, JSON.stringify({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }), 'attendance.location');
  }

  /** Minutes outside the area while the record was open, from the pings (a gap counts for at most 2 ping intervals). */
  private async minutesOutside(db: PoolClient, recordId: string, until: Date, pingMinutes: number): Promise<number> {
    const { rows } = await db.query<{ at: Date; inside: boolean }>(`SELECT at, inside FROM app.location_pings WHERE record_id = $1 AND at <= $2 ORDER BY at`, [recordId, until]);
    const cap = 2 * pingMinutes * 60_000;
    let ms = 0;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].inside) continue;
      const next = i + 1 < rows.length ? rows[i + 1].at : until;
      ms += Math.min(cap, Math.max(0, next.getTime() - rows[i].at.getTime()));
    }
    return Math.round(ms / 60_000);
  }

  /** Closes a record: worked minutes, early leave against the shift, minutes outside from the pings. */
  private async close(db: PoolClient, rec: Record_Row, at: Date, method: 'face' | 'manual' | 'auto', policy: Policy, tz: string) {
    const local = await this.localNow(db, tz, at);
    let early = 0;
    if (rec.scheduled_end && local.date === rec.work_date) {
      const diff = toMinutes(rec.scheduled_end) - local.minutes;
      early = diff > policy.earlyGraceMinutes ? diff : 0;
    }
    const outside = await this.minutesOutside(db, rec.id, at, policy.pingMinutes);
    const { rows: [r] } = await db.query<Record_Row>(
      `UPDATE app.attendance_records SET check_out_at = $2, method_out = $3, minutes_worked = $4, early_minutes = $5, minutes_outside = $6,
              status = $7, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
      [rec.id, at, method, minutesBetween(rec.check_in_at, at), early, outside, method === 'auto' ? 'auto_closed' : 'closed']);
    return r;
  }

  /** An open record older than autoCloseHours is closed at its scheduled end (or check-in + 8 h) as auto_closed. */
  private async autoCloseStale(db: PoolClient, rec: Record_Row, policy: Policy, tz: string): Promise<boolean> {
    if (Date.now() - rec.check_in_at.getTime() < policy.autoCloseHours * 3_600_000) return false;
    let end = new Date(rec.check_in_at.getTime() + 8 * 3_600_000);
    if (rec.scheduled_end) {
      const { rows: [e] } = await db.query<{ at: Date }>(`SELECT (($1::date + $2::time) AT TIME ZONE $3) AS at`, [rec.work_date, rec.scheduled_end, tz]);
      if (e.at > rec.check_in_at) end = e.at;
    }
    await this.close(db, rec, end, 'auto', policy, tz);
    await this.audit.record(db, currentTenant().tenantId, { action: 'attendance.auto_closed', targetType: 'attendance_record', targetId: rec.id, details: { checkOutAt: end } });
    return true;
  }

  private async openNew(db: PoolClient, userId: string, branchId: string, at: Date, method: 'face' | 'manual', policy: Policy, tz: string) {
    const local = await this.localNow(db, tz, at);
    const shift = await this.shiftOf(db, userId, local.date, local.minutes);
    let late = 0;
    if (shift) {
      const diff = local.minutes - toMinutes(shift.start_time);
      late = diff > policy.lateGraceMinutes ? diff : 0;
    }
    try {
      const { rows: [r] } = await db.query<Record_Row>(
        `INSERT INTO app.attendance_records (tenant_id, user_id, branch_id, work_date, check_in_at, method_in, scheduled_start, scheduled_end, late_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [currentTenant().tenantId, userId, branchId, local.date, at, method, shift?.start_time ?? null, shift?.end_time ?? null, late]);
      if (late > 0) {
        const { rows: [u] } = await db.query<{ display_name: string }>(`SELECT display_name FROM app.users WHERE id = $1`, [userId]);
        await this.notifier.notify(db, currentTenant().tenantId, { kind: 'attendance.late', permission: 'attendance.view', branchId,
          titleEn: `${u.display_name} checked in ${late} min late`, titleAr: `${u.display_name} سجّل الحضور متأخراً ${late} دقيقة`,
          data: { recordId: r.id, userId }, dedupe: `late:${r.id}`, exceptUserId: userId });
      }
      return r;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_CHECKED_IN', 'Already checked in');
      throw error;
    }
  }

  public view(r: Record_Row | null) {
    if (!r) return null;
    return {
      id: r.id, userId: r.user_id, branchId: r.branch_id, workDate: r.work_date, checkInAt: r.check_in_at, checkOutAt: r.check_out_at,
      methodIn: r.method_in, methodOut: r.method_out, scheduledStart: r.scheduled_start, scheduledEnd: r.scheduled_end,
      lateMinutes: r.late_minutes, earlyMinutes: r.early_minutes, minutesWorked: r.minutes_worked, minutesOutside: r.minutes_outside,
      status: r.status, version: r.version,
    };
  }

  /* ------------------------------------------------------------------------------------------- challenge */

  /** POST /v1/attendance/challenges - a random head-turn direction for ONE check-in try, valid 60 s, this phone only. */
  async challenge(kind: Kind) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const policy = await this.policy(db);
      const tz = await this.timeZone(db, ctx.tenantId);
      let open = await this.openRecord(db, ctx.userId, true);
      if (open && kind === 'in' && (await this.autoCloseStale(db, open, policy, tz))) open = null;
      if (kind === 'in' && open) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_CHECKED_IN', 'You are already checked in', [{ record: this.view(open) }]);
      if (kind === 'out' && !open) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CHECKED_IN', 'You are not checked in');
      const template = await this.face.templateOf(db, ctx.tenantId, ctx.userId);
      if (!template) throw new Api_Error(HttpStatus.CONFLICT, 'FACE_NOT_ENROLLED', 'Your face is not enrolled yet. Ask your manager to enrol it.');
      if (template.engine === 'fake-1') throw new Api_Error(HttpStatus.CONFLICT, 'FACE_REENROL_REQUIRED', 'Your face must be enrolled again with the new face check. Ask your manager.');
      if (!(await this.branchesOf(db, ctx.userId)).length) throw new Api_Error(HttpStatus.CONFLICT, 'NO_BRANCH', 'You are not assigned to a branch');
      const nonce = randomBytes(24).toString('base64url');
      const direction = randomInt(2) === 0 ? 'left' : 'right';
      const { rows: [c] } = await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO app.attendance_challenges (tenant_id, user_id, device_id, nonce_hash, kind, direction, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7)) RETURNING id, expires_at`,
        [ctx.tenantId, ctx.userId, ctx.deviceId, sha256(nonce), kind, direction, CHALLENGE_SECONDS]);
      return { challengeId: c.id, nonce, kind, direction, expiresAt: c.expires_at, frames: { min: MIN_FRAMES, max: MAX_FRAMES },
        instructions: 'Look at the camera, turn your head the asked way, then look back. Send the frames in the order they were taken.' };
    });
  }

  /* ------------------------------------------------------------------------------------------- check-in / out */

  /** POST /v1/attendance/check-in | check-out (multipart: "meta" JSON + 3-5 "frames"). */
  async check(kind: Kind, input: Check_Input, frames: Buffer[]) {
    const ctx = currentTenant();
    const started = Date.now();
    checkFaceFrames(frames, MIN_FRAMES, MAX_FRAMES);

    // 1. claim the challenge (once, 60 s, this user + device + kind) and load what the decision needs
    const prep = await this.db.inCurrentTenant(async (db) => {
      const { rows: [c] } = await db.query<{ id: string; direction: 'left' | 'right'; nonce_hash: string; expired: boolean; used_at: Date | null }>(
        `SELECT id, direction, nonce_hash, expires_at < now() AS expired, used_at FROM app.attendance_challenges
          WHERE id = $1 AND user_id = $2 AND device_id = $3 AND kind = $4 FOR UPDATE`, [input.challengeId, ctx.userId, ctx.deviceId, kind]);
      if (!c || c.nonce_hash !== sha256(input.nonce)) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CHALLENGE_INVALID', 'Start the check-in again');
      if (c.used_at) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CHALLENGE_USED', 'Start the check-in again');
      if (c.expired) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CHALLENGE_EXPIRED', 'Too slow - start the check-in again');
      await db.query(`UPDATE app.attendance_challenges SET used_at = now() WHERE id = $1`, [c.id]);
      return {
        direction: c.direction, challengeId: c.id,
        policy: await this.policy(db),
        branches: await this.branchesOf(db, ctx.userId),
        template: await this.face.templateOf(db, ctx.tenantId, ctx.userId),
        donateFaces: await this.donation.collectFaces(db, ctx.userId),     // station donates AND this worker agreed
      };
    });

    const point: [number, number] = [input.location.lat, input.location.lng];
    const where = this.locate(prep.branches, point);
    const integrity = this.integrity(input.integrity);
    const attempt: Attempt = { kind, method: 'face', challengeId: prep.challengeId, branchId: where.branch?.id ?? null, location: input.location,
      inside: where.inside, distanceM: where.distanceM, integrity, result: 'rejected', reason: null };

    // 2. cheap checks first: no model time is spent on a refused phone or place
    let analysis: Face_Analysis | null = null;
    if (integrity === 'failed') attempt.reason = 'INTEGRITY_FAILED';
    else if (input.location.mock) attempt.reason = 'MOCK_LOCATION';
    else if (input.location.accuracyM > prep.policy.maxAccuracyM) { attempt.result = 'retry'; attempt.reason = 'GPS_INACCURATE'; }
    else if (!where.inside) attempt.reason = 'OUTSIDE_GEOFENCE';
    else if (!prep.template || prep.template.engine === 'fake-1') {
      throw new Api_Error(HttpStatus.CONFLICT, 'FACE_REENROL_REQUIRED', 'Your face must be enrolled again with the new face check. Ask your manager.');
    } else {
      analysis = await this.analyzer.analyze(frames, ctx.tenantId, { crops: prep.donateFaces });
      this.decideFace(attempt, analysis, prep.direction, prep.template.vector);
    }
    frames.forEach((f) => f.fill(0));                       // drop the frames as soon as they are read
    attempt.ms = Date.now() - started;

    // 3. keep the attempt (always) and, when accepted, open or close the record
    const answer = await this.db.inCurrentTenant(async (db) => {
      const tz = await this.timeZone(db, ctx.tenantId);
      let record: Record_Row | null = null;
      if (attempt.result === 'accepted') {
        const now = new Date();
        let open = await this.openRecord(db, ctx.userId, true);
        if (kind === 'in') {
          if (open && (await this.autoCloseStale(db, open, prep.policy, tz))) open = null;
          if (open) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_CHECKED_IN', 'You are already checked in');
          record = await this.openNew(db, ctx.userId, attempt.branchId!, now, 'face', prep.policy, tz);
        } else {
          if (!open) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CHECKED_IN', 'You are not checked in');
          record = await this.close(db, open, now, 'face', prep.policy, tz);
        }
      }
      const attemptId = await this.saveAttempt(db, ctx.userId, ctx.deviceId, attempt, analysis, record?.id ?? null, null);
      if (attempt.result === 'rejected' && ['SPOOF_SUSPECTED', 'FACE_MISMATCH', 'MOCK_LOCATION', 'INTEGRITY_FAILED'].includes(attempt.reason ?? '')) {
        await this.audit.record(db, ctx.tenantId, { action: 'attendance.refused', targetType: 'attendance_attempt', targetId: attemptId, details: { kind, reason: attempt.reason } });
      }
      if (record) {
        await this.audit.record(db, ctx.tenantId, { action: kind === 'in' ? 'attendance.check_in' : 'attendance.check_out', targetType: 'attendance_record', targetId: record.id,
          details: { method: 'face', branchId: record.branch_id, attemptId } });
      }
      return {
        result: attempt.result, reason: attempt.reason, message: attempt.reason ? MESSAGES[attempt.reason] ?? null : null,
        attemptId, record: this.view(record),
        checks: {
          integrity, location: { inside: attempt.inside, branchId: attempt.branchId, branchName: where.branch?.name ?? null,
            distanceM: attempt.distanceM === null ? null : Math.round(attempt.distanceM) },
          challenge: attempt.challengePassed ?? null, liveness: analysis?.liveness.outcome ?? null, faceMatched: attempt.faceMatched ?? null,
        },
        models: analysis ? { face: analysis.versions.face, liveness: analysis.versions.liveness, livenessReleaseReady: analysis.versions.livenessReleaseReady,
          livenessProductionReady: analysis.versions.livenessProductionReady ?? false,
          livenessApproved: analysis.versions.livenessApproved ?? false } : null,
        ms: attempt.ms,
      };
    });
    // 4. consented training data: face crops only, kept in the background (never delays or changes the answer)
    if (prep.donateFaces && analysis) {
      void this.donation.stageFaces(ctx.tenantId, ctx.userId, analysis, { result: attempt.result, reason: attempt.reason, faceMatched: attempt.faceMatched ?? null }, this.db);
    }
    return answer;
  }

  private integrity(input?: Integrity_Input): 'ok' | 'unverified' | 'failed' {
    if (this.config.ATTENDANCE_INTEGRITY === 'off') return 'unverified';
    // The app's own report counts against it (rooted / failed), never for it: only a server-verified Play Integrity
    // verdict would make it 'ok' (ATTENDANCE_INTEGRITY=play, not built yet).
    if (input?.rooted || input?.verdict === 'failed') return 'failed';
    if (this.config.ATTENDANCE_INTEGRITY === 'play') {
      throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'INTEGRITY_NOT_CONFIGURED', 'Device check is not set up on the server yet');
    }
    return 'unverified';
  }

  /** The face part of the decision, on the Inference Service's numbers. Sets result / reason on the attempt. */
  decideFace(attempt: Attempt, a: Face_Analysis, direction: 'left' | 'right', template: number[]) {
    const t = a.thresholds;
    attempt.livenessOutcome = a.liveness.outcome;
    attempt.spoofScore = a.liveness.spoofScore ?? null;
    attempt.faceModel = a.versions.face;
    attempt.livenessModel = a.versions.liveness;
    const fail = (result: 'retry' | 'rejected', reason: string) => { attempt.result = result; attempt.reason = reason; };
    if (a.frames.some((f) => f.faces > 1 && !f.found)) return fail('retry', 'ONE_PERSON');
    if (a.frames.some((f) => !f.found)) return fail('retry', 'NO_FACE');

    // head turn: frontal -> turned the asked way -> back to frontal, in the order the frames were taken
    const sign = (direction === 'right' ? -1 : 1) * this.config.ATTENDANCE_YAW_SIGN;
    const yaws = a.frames.map((f) => f.yaw ?? 0);
    const wrongWay = yaws.some((y) => y * -sign >= t.turnMin);
    const first = yaws.findIndex((y) => Math.abs(y) <= t.frontalMax);
    const turned = first < 0 ? -1 : yaws.findIndex((y, i) => i > first && y * sign >= t.turnMin);
    const back = turned < 0 ? -1 : yaws.findIndex((y, i) => i > turned && Math.abs(y) <= t.frontalMax * 1.5);
    attempt.challengePassed = !wrongWay && back > 0;
    if (!attempt.challengePassed) return fail('retry', 'CHALLENGE_FAILED');

    // passive liveness on the sharp frontal frames (the Inference Service applies the light / blur gates and the band)
    if (a.liveness.outcome === 'reject') return fail('rejected', 'SPOOF_SUSPECTED');
    if (a.liveness.outcome === 'retry') {
      const r = a.liveness.reason;
      return fail('retry', r === 'too_dark' ? 'TOO_DARK' : r === 'too_blurry' ? 'TOO_BLURRY' : r === 'no_frontal_face' ? 'NO_FACE' : 'LIVENESS_UNSURE');
    }

    // 1:1 face match: mean embedding of the frontal frames against this worker's template only
    const frontal = a.frames.filter((f) => f.embedding && Math.abs(f.yaw ?? 9) <= t.frontalMax * 1.5);
    if (!frontal.length) return fail('retry', 'NO_FACE');
    const probe = unit(frontal[0].embedding!.map((_, k) => frontal.reduce((s, f) => s + f.embedding![k], 0) / frontal.length));
    if (probe.length !== template.length) return fail('rejected', 'FACE_MISMATCH');
    attempt.faceScore = Math.round(cosine(probe, unit(template)) * 10000) / 10000;
    attempt.faceMatched = attempt.faceScore >= t.faceMatch;
    if (!attempt.faceMatched) return fail('rejected', 'FACE_MISMATCH');
    attempt.result = 'accepted';
    attempt.reason = null;
  }

  private async saveAttempt(db: PoolClient, userId: string, deviceId: string | null, a: Attempt, analysis: Face_Analysis | null, recordId: string | null, manualBy: string | null) {
    const tenantId = currentTenant().tenantId;
    const sealed = a.location ? await this.sealLocation(db, tenantId, a.location.lat, a.location.lng) : null;
    const { rows: [r] } = await db.query<{ id: string }>(
      `INSERT INTO app.attendance_attempts (tenant_id, user_id, device_id, challenge_id, kind, method, branch_id, location, accuracy_m, mock_location, integrity,
          inside_geofence, distance_m, face_score, spoof_score, liveness_outcome, challenge_passed, face_model, liveness_model, result, reason, record_id, manual_by, ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id`,
      [tenantId, userId, deviceId, a.challengeId ?? null, a.kind, a.method, a.branchId, sealed, a.location?.accuracyM ?? null, a.location?.mock ?? null, a.integrity,
        a.inside, a.distanceM === null ? null : Math.round(a.distanceM), a.faceScore ?? null, a.spoofScore ?? null, a.livenessOutcome ?? null,
        a.challengePassed ?? null, a.faceModel ?? analysis?.versions.face ?? null, a.livenessModel ?? analysis?.versions.liveness ?? null,
        a.result, a.reason, recordId, manualBy, a.ms ?? null]);
    return r.id;
  }

  /* ------------------------------------------------------------------------------------------- pings */

  /** POST /v1/attendance/pings - only while checked in (PRV-02: no location outside the shift). */
  async pings(input: Ping_Input[]) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const open = await this.openRecord(db, ctx.userId);
      if (!open) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CHECKED_IN', 'Location is only sent while you are checked in');
      const { rows: [b] } = await db.query<Branch_Row>(
        `SELECT id, name, geo_center_lat, geo_center_lng, geofence_radius_m, geofence_polygon FROM app.branches WHERE id = $1`, [open.branch_id]);
      const now = Date.now();
      let stored = 0;
      let last: boolean | null = null;
      for (const p of [...input].sort((x, y) => x.at.localeCompare(y.at))) {
        const at = new Date(p.at);
        if (at.getTime() < open.check_in_at.getTime() || at.getTime() > now + 120_000) continue;   // only during this shift
        const inside = fenceCheck([p.lat, p.lng], this.fence(b)).inside;
        const { rowCount } = await db.query(
          `INSERT INTO app.location_pings (tenant_id, record_id, at, location, accuracy_m, inside) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, record_id, at) DO NOTHING`,
          [ctx.tenantId, open.id, at, await this.sealLocation(db, ctx.tenantId, p.lat, p.lng), p.accuracyM, inside]);
        stored += rowCount ?? 0;
        last = inside;
      }
      return { stored, insideNow: last, recordId: open.id };
    });
  }

  /* ------------------------------------------------------------------------------------------- my attendance */

  /** GET /v1/attendance/me - today's state for screens 02 / 03 / 06 and the last 14 days. */
  async me() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const tz = await this.timeZone(db, ctx.tenantId);
      const policy = await this.policy(db);
      const local = await this.localNow(db, tz, new Date());
      const open = await this.openRecord(db, ctx.userId);
      const { rows } = await db.query<Record_Row>(
        `SELECT * FROM app.attendance_records WHERE user_id = $1 AND work_date >= $2::date - 13 ORDER BY check_in_at DESC LIMIT 60`, [ctx.userId, local.date]);
      const shift = await this.shiftOf(db, ctx.userId, local.date, local.minutes);
      const template = await this.face.templateOf(db, ctx.tenantId, ctx.userId);
      const branches = await this.branchesOf(db, ctx.userId);
      return {
        today: local.date, timeZone: tz, checkedIn: !!open, open: this.view(open), shiftToday: shift,
        faceEnrolled: !!template && template.engine !== 'fake-1', faceReenrolRequired: template?.engine === 'fake-1',
        pingMinutes: policy.pingMinutes, branches: branches.map((b) => ({ id: b.id, name: b.name })),
        recent: rows.map((r) => this.view(r)),
      };
    });
  }

  /* ------------------------------------------------------------------------------------------- board (17) */

  /** GET /v1/attendance/board?date&branchId - who is in, late, out, absent, off for one station-local day. */
  async board(date: string | undefined, branchId: string | undefined) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const tz = await this.timeZone(db, ctx.tenantId);
      const policy = await this.policy(db);
      const local = await this.localNow(db, tz, new Date());
      const day = date ?? local.date;
      const { rows: workers } = await db.query<{ user_id: string; name: string; code: string; status: string; primary_branch_id: string | null }>(
        `SELECT p.user_id, p.full_name_en AS name, p.employee_code AS code, u.status, p.primary_branch_id
           FROM app.worker_profiles p JOIN app.users u ON u.id = p.user_id
          WHERE u.status IN ('active','suspended') AND p.anonymized_at IS NULL
            AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.user_id = p.user_id AND wb.branch_id = $1))
          ORDER BY p.full_name_en`, [branchId ?? null]);
      const { rows: recs } = await db.query<Record_Row>(
        `SELECT * FROM app.attendance_records WHERE work_date = $1::date AND ($2::uuid IS NULL OR branch_id = $2) ORDER BY check_in_at`, [day, branchId ?? null]);
      const { rows: shifts } = await db.query<{ user_id: string; start_time: string; end_time: string }>(
        `SELECT user_id, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time FROM app.worker_schedules
          WHERE weekday = extract(dow FROM $1::date)::int AND valid_from <= $1::date AND (valid_to IS NULL OR valid_to >= $1::date) ORDER BY start_time`, [day]);
      const isToday = day === local.date;
      const rows = workers.map((w) => {
        const mine = recs.filter((r) => r.user_id === w.user_id);
        const shift = shifts.filter((s) => s.user_id === w.user_id);
        const open = mine.find((r) => r.status === 'open');
        const startM = shift.length ? toMinutes(shift[0].start_time) : null;
        let state: string;
        if (open) state = open.late_minutes > 0 ? 'in_late' : 'in';
        else if (mine.length) state = 'out';
        else if (!shift.length) state = 'off';
        else if (isToday && startM !== null && local.minutes <= startM + policy.lateGraceMinutes) state = 'not_yet';
        else if (day > local.date) state = 'not_yet';
        else state = 'absent';
        return { userId: w.user_id, name: w.name, employeeCode: w.code, accountStatus: w.status, state, shifts: shift.map((s) => ({ start: s.start_time, end: s.end_time })),
          records: mine.map((r) => this.view(r)), minutesWorked: mine.reduce((s, r) => s + (r.minutes_worked ?? (r.status === 'open' ? minutesBetween(r.check_in_at, new Date()) : 0)), 0) };
      });
      const count = (s: string) => rows.filter((r) => r.state === s).length;
      return { date: day, timeZone: tz, branchId: branchId ?? null,
        totals: { workers: rows.length, in: count('in') + count('in_late'), late: count('in_late') + rows.filter((r) => r.state === 'out' && r.records.some((x) => x!.lateMinutes > 0)).length,
          out: count('out'), absent: count('absent'), notYet: count('not_yet'), off: count('off') },
        workers: rows };
    });
  }

  /* ------------------------------------------------------------------------------------------- records + corrections */

  async records(userId: string | undefined, from: string, to: string) {
    const ctx = currentTenant();
    const mayView = ctx.permissions.includes('attendance.view');
    const who = userId ?? ctx.userId;
    if (who !== ctx.userId && !mayView) throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You can only see your own attendance');
    return this.db.inCurrentTenant(async (db) => {
      const { rows } = await db.query<Record_Row>(
        `SELECT * FROM app.attendance_records WHERE user_id = $1 AND work_date BETWEEN $2::date AND $3::date ORDER BY check_in_at DESC LIMIT 400`, [who, from, to]);
      const ids = rows.map((r) => r.id);
      const { rows: corr } = ids.length ? await db.query<{ record_id: string; field: string; old_value: Date | null; new_value: Date; reason: string; corrected_by: string; at: Date }>(
        `SELECT record_id, field, old_value, new_value, reason, corrected_by, at FROM app.attendance_corrections WHERE record_id = ANY($1::uuid[]) ORDER BY at`, [ids]) : { rows: [] };
      return { userId: who, from, to, records: rows.map((r) => ({ ...this.view(r), corrections: corr.filter((c) => c.record_id === r.id)
        .map((c) => ({ field: c.field, oldValue: c.old_value, newValue: c.new_value, reason: c.reason, correctedBy: c.corrected_by, at: c.at })) })) };
    });
  }

  /** POST /v1/attendance/records/{id}/corrections - manager fixes a time; old + new value + reason kept, audited. */
  async correct(recordId: string, input: Correction_Input) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows: [rec] } = await db.query<Record_Row>(`SELECT * FROM app.attendance_records WHERE id = $1 FOR UPDATE`, [recordId]);
      if (!rec) throw new Api_Error(HttpStatus.NOT_FOUND, 'RECORD_NOT_FOUND', 'Attendance record not found');
      if (rec.user_id === ctx.userId) throw new Api_Error(HttpStatus.FORBIDDEN, 'SELF_CORRECTION', 'You cannot correct your own attendance');
      const value = new Date(input.value);
      if (value.getTime() > Date.now() + 60_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TIME_IN_FUTURE', 'The time cannot be in the future');
      const checkIn = input.field === 'check_in_at' ? value : rec.check_in_at;
      const checkOut = input.field === 'check_out_at' ? value : rec.check_out_at;
      if (checkOut && checkOut < checkIn) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TIME_ORDER', 'Check-out must be after check-in');
      if (input.field === 'check_out_at' && rec.status === 'open') throw new Api_Error(HttpStatus.CONFLICT, 'RECORD_OPEN', 'Check the worker out (manual check-out) instead');
      const policy = await this.policy(db);
      const tz = await this.timeZone(db, ctx.tenantId);
      await db.query(`SELECT set_config('app.attendance_correction', 'on', true)`);
      let late = rec.late_minutes;
      let early = rec.early_minutes;
      if (input.field === 'check_in_at' && rec.scheduled_start) {
        const l = await this.localNow(db, tz, value);
        const diff = l.minutes - toMinutes(rec.scheduled_start);
        late = l.date === rec.work_date && diff > policy.lateGraceMinutes ? diff : 0;
      }
      if (input.field === 'check_out_at' && rec.scheduled_end) {
        const l = await this.localNow(db, tz, value);
        const diff = toMinutes(rec.scheduled_end) - l.minutes;
        early = l.date === rec.work_date && diff > policy.earlyGraceMinutes ? diff : 0;
      }
      const { rows: [updated] } = await db.query<Record_Row>(
        `UPDATE app.attendance_records SET check_in_at = $2, check_out_at = $3, late_minutes = $4, early_minutes = $5,
                minutes_worked = CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE greatest(0, round(extract(epoch FROM $3::timestamptz - $2::timestamptz) / 60))::int END,
                status = CASE WHEN status = 'auto_closed' AND $6 = 'check_out_at' THEN 'closed' ELSE status END,
                version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [rec.id, checkIn, checkOut, late, early, input.field]);
      await db.query(`SELECT set_config('app.attendance_correction', '', true)`);
      await db.query(
        `INSERT INTO app.attendance_corrections (tenant_id, record_id, field, old_value, new_value, reason, corrected_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [ctx.tenantId, rec.id, input.field, input.field === 'check_in_at' ? rec.check_in_at : rec.check_out_at, value, input.reason, ctx.userId]);
      await this.audit.record(db, ctx.tenantId, { action: 'attendance.corrected', targetType: 'attendance_record', targetId: rec.id,
        details: { field: input.field, oldValue: input.field === 'check_in_at' ? rec.check_in_at : rec.check_out_at, newValue: value, reason: input.reason } });
      return this.view(updated);
    });
  }

  /** POST /v1/attendance/manual - the fallback when the face check cannot be used (broken phone, no camera, service down). */
  async manual(input: Manual_Input) {
    const ctx = currentTenant();
    if (input.userId === ctx.userId) throw new Api_Error(HttpStatus.FORBIDDEN, 'SELF_CORRECTION', 'Someone else must check you in manually');
    const at = input.at ? new Date(input.at) : new Date();
    if (at.getTime() > Date.now() + 60_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TIME_IN_FUTURE', 'The time cannot be in the future');
    if (Date.now() - at.getTime() > 24 * 3_600_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TIME_TOO_OLD', 'Older times are fixed with a correction');
    return this.db.inCurrentTenant(async (db) => {
      const { rows: [w] } = await db.query<{ status: string }>(
        `SELECT u.status FROM app.worker_profiles p JOIN app.users u ON u.id = p.user_id WHERE p.user_id = $1`, [input.userId]);
      if (!w) throw new Api_Error(HttpStatus.NOT_FOUND, 'WORKER_NOT_FOUND', 'Worker not found');
      if (w.status !== 'active') throw new Api_Error(HttpStatus.CONFLICT, 'WORKER_NOT_ACTIVE', 'Only active workers can be checked in');
      const policy = await this.policy(db);
      const tz = await this.timeZone(db, ctx.tenantId);
      let open = await this.openRecord(db, input.userId, true);
      let record: Record_Row;
      if (input.kind === 'in') {
        if (open && (await this.autoCloseStale(db, open, policy, tz))) open = null;
        if (open) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_CHECKED_IN', 'This worker is already checked in');
        const branches = await this.branchesOf(db, input.userId);
        const branch = input.branchId ? branches.find((b) => b.id === input.branchId) : branches[0];
        if (!branch) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'NO_BRANCH', 'The worker is not assigned to that branch');
        record = await this.openNew(db, input.userId, branch.id, at, 'manual', policy, tz);
      } else {
        if (!open) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_CHECKED_IN', 'This worker is not checked in');
        if (at < open.check_in_at) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TIME_ORDER', 'Check-out must be after check-in');
        record = await this.close(db, open, at, 'manual', policy, tz);
      }
      const attemptId = await this.saveAttempt(db, input.userId, null, { kind: input.kind, method: 'manual', branchId: record.branch_id, location: null, inside: null,
        distanceM: null, integrity: 'unverified', result: 'accepted', reason: input.reason }, null, record.id, ctx.userId);
      await this.audit.record(db, ctx.tenantId, { action: input.kind === 'in' ? 'attendance.manual_check_in' : 'attendance.manual_check_out',
        targetType: 'attendance_record', targetId: record.id, details: { userId: input.userId, at, reason: input.reason, attemptId } });
      return this.view(record);
    });
  }
}

export interface Attempt {
  kind: Kind; method: 'face' | 'manual'; challengeId?: string; branchId: string | null; location: Location_Input | null; inside: boolean | null;
  distanceM: number | null; integrity: 'ok' | 'unverified' | 'failed'; result: 'accepted' | 'retry' | 'rejected'; reason: string | null;
  faceScore?: number | null; faceMatched?: boolean; spoofScore?: number | null; livenessOutcome?: string; challengePassed?: boolean;
  faceModel?: string; livenessModel?: string; ms?: number;
}
