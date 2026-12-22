import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { FACE_ANALYZER, Face_Analyzer_Port, MAX_FACE_FRAME, checkFaceFrames } from '../../Common/Face/Face_Analyzer';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Face_Service } from './Face_Service';
import { STAFF_ROLES, Workers_Service } from './Workers_Service';
import { Feature } from '../../Common/Plans/Plan_Features';

/** Kuwait mobile (+965 then 8 digits starting 4, 5, 6 or 9) or any E.164 number. */
const Phone = z.string().trim().transform((v) => v.replace(/[\s-]/g, '')).pipe(
  z.string().regex(/^(\+965[4569]\d{7}|\+[1-9]\d{7,14})$/, 'phone number in international format, e.g. +96551234567'));
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const Shift = z.object({ weekday: z.number().int().min(0).max(6), start: Time, end: Time }).strict();
const Emergency = z.object({ name: z.string().trim().min(2).max(80), phone: Phone, relation: z.string().trim().max(40).optional() }).strict();

const Worker_Fields = {
  fullNameEn: z.string().trim().min(2).max(120),
  fullNameAr: z.string().trim().min(2).max(120).optional(),
  phone: Phone,
  whatsapp: Phone.optional(),
  emergencyContact: Emergency.optional(),
  nationalId: z.string().trim().regex(/^\d{12}$/, 'Kuwaiti civil ID: 12 digits').optional(),
  birthDate: Day.optional(),
  gender: z.enum(['m', 'f']).optional(),
  nationality: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
  jobTitle: z.string().trim().max(60).optional(),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  employmentType: z.enum(['full_time', 'part_time', 'contract']).optional(),
  hireDate: Day.optional(),
  assignedHoursPerDay: z.number().min(1).max(16).optional(),
  payBase: z.number().min(0).max(100000).optional(),
  payHourly: z.number().min(0).max(1000).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
};
const Create_Schema = z.object({
  ...Worker_Fields,
  branchIds: z.array(z.string().uuid()).min(1).max(20),
  primaryBranchId: z.string().uuid(),
  role: z.enum(STAFF_ROLES).optional(),
  roleId: z.string().uuid().optional(),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,39}$/).optional(),
  schedule: z.array(Shift).max(21).optional(),
  // the activation link goes by SMS (default) or email; the person chooses their own password
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  inviteBy: z.enum(['sms', 'email']).optional(),
}).strict();
const Update_Schema = z.object({ ...Worker_Fields, email: z.string().trim().toLowerCase().email().max(254).optional() }).partial().strict();
const Link_Schema = z.object({ by: z.enum(['sms', 'email']).optional() }).strict();
const Branches_Schema = z.object({ branchIds: z.array(z.string().uuid()).min(1).max(20), primaryBranchId: z.string().uuid() }).strict();
const Schedule_Schema = z.object({ entries: z.array(Shift).max(21), immediate: z.boolean().default(false) }).strict();
const Reason_Schema = z.object({ reason: z.string().trim().min(3).max(300).optional() }).strict();
const Deactivate_Schema = z.object({
  endDate: Day,
  reason: z.string().trim().min(3).max(300),
  reassign: z.array(z.object({ itemId: z.string().uuid(), toWorkerId: z.string().uuid() }).strict()).max(200).default([]),
}).strict();
const List_Query = z.object({
  q: z.string().trim().max(60).optional(),
  status: z.enum(['active', 'suspended', 'deactivated', 'invited']).optional(),
  branchId: z.string().uuid().optional(),
  role: z.string().regex(/^[\p{L}\p{N} _-]{2,40}$/u).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const Face_Schema = z.object({
  engine: z.string().max(40),
  frames: z.array(z.object({
    embedding: z.array(z.number()).min(64).max(512),
    quality: z.number().min(0).max(1),
    liveness: z.number().min(0).max(1),
  }).strict()).min(3).max(5),
  consent: z.object({ accepted: z.literal(true), textVersion: z.string().max(40), method: z.enum(['in_app_signature', 'paper_form']) }).strict(),
}).strict();
const Face_Frames_Meta = z.object({
  consent: z.object({ accepted: z.literal(true), textVersion: z.string().max(40), method: z.enum(['in_app_signature', 'paper_form']) }).strict(),
}).strict();
const Me_Schema = z.object({ phone: Phone.optional(), whatsapp: Phone.optional(), emergencyContact: Emergency.optional(), locale: z.enum(['ar', 'en']).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional() }).strict();

/** Worker lifecycle (W1-W7) and face enrolment (W4). Ids of another station are simply not found (404). */
@Controller()
export class Workers_Controller {
  constructor(private readonly db: Db_Client, private readonly workers: Workers_Service, private readonly face: Face_Service,
              @Inject(FACE_ANALYZER) private readonly analyzer: Face_Analyzer_Port) {}

  /** GET /v1/workers - W1 list: search (name, username, code, exact phone), filters, cursor paging, seats. */
  @Get('workers') @Requires('workers.view')
  list(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    return this.db.inCurrentTenant((db) => this.workers.list(db, q));
  }

  /** GET /v1/workers/suggest-username?name= */
  @Get('workers/suggest-username') @Requires('workers.create')
  suggest(@Query('name') name = '') {
    return this.db.inCurrentTenant(async (db) => ({ username: await this.workers.suggestUsername(db, String(name).slice(0, 120)) }));
  }

  /** POST /v1/workers - W2. Needs an Idempotency-Key (a double tap must not create two people). */
  @Post('workers') @Requires('workers.create') @Idempotent()
  create(@Body() body: unknown) {
    const input = parseBody(Create_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.create(db, input));
  }

  /** GET /v1/workers/{id} - W3. National ID and pay only for owner / accountant. */
  @Get('workers/:id') @Requires('workers.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.workers.get(db, id));
  }

  /** PATCH /v1/workers/{id} - W2 edit, If-Match: <version>. */
  @Patch('workers/:id') @Requires('workers.update')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Update_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.update(db, id, input, ifMatch));
  }

  @Put('workers/:id/branches') @Requires('workers.update')
  setBranches(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Branches_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.setBranches(db, id, input.branchIds, input.primaryBranchId));
  }

  @Put('workers/:id/schedule') @Requires('workers.update')
  setSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Schedule_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.setSchedule(db, id, input.entries, input.immediate));
  }

  /**
   * POST /v1/workers/{id}/reset-password {by?: 'sms'|'email'} - W5: sends the person a one-time link to choose a new
   * password (or a fresh activation link if the account was never activated). Nobody else sees the password.
   */
  @Post('workers/:id/reset-password') @Requires('workers.update') @HttpCode(200)
  resetPassword(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Link_Schema, body ?? {});
    return this.db.inCurrentTenant((db) => this.workers.resetPassword(db, id, input.by));
  }

  /** POST /v1/workers/{id}/invitation {by?} - send the activation link again (same as reset-password for an invited account). */
  @Post('workers/:id/invitation') @Requires('workers.update') @HttpCode(200)
  resendInvitation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Link_Schema, body ?? {});
    return this.db.inCurrentTenant((db) => this.workers.resetPassword(db, id, input.by));
  }

  /** GET /v1/workers/{id}/invitation - newest link: sent by, when, pending / used / expired. */
  @Get('workers/:id/invitation') @Requires('workers.view')
  invitation(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.workers.invitationStatus(db, id));
  }

  @Post('workers/:id/suspend') @Requires('workers.update') @HttpCode(200)
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Reason_Schema, body ?? {});
    return this.db.inCurrentTenant((db) => this.workers.setStatus(db, id, 'suspended', input.reason));
  }

  @Post('workers/:id/reactivate') @Requires('workers.update') @HttpCode(200)
  reactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.workers.setStatus(db, id, 'active'));
  }

  /** POST /v1/workers/{id}/deactivate - W6. */
  @Post('workers/:id/deactivate') @Requires('workers.deactivate') @HttpCode(200) @Idempotent()
  deactivate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Deactivate_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.deactivate(db, id, input));
  }

  @Get('workers/:id/devices') @Requires('workers.view')
  devices(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.workers.devices(db, id));
  }

  @Delete('workers/:id/devices/:deviceId') @Requires('workers.update') @HttpCode(200)
  revokeDevice(@Param('id', ParseUUIDPipe) id: string, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    return this.db.inCurrentTenant((db) => this.workers.revokeDevice(db, id, deviceId));
  }

  /* ------------------------------------------------------------------------------- face (W4) */

  @Get('workers/:id/face') @Requires('workers.view') @Feature('face_attendance')
  faceStatus(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant(async (db) => { await this.workers.row(db, id); return this.face.status(db, id); });
  }

  /** POST /v1/workers/{id}/face/enrollments - consent + 3-5 frames; only the encrypted template is kept. */
  @Post('workers/:id/face/enrollments') @Requires('workers.face.enroll') @Feature('face_attendance') @Idempotent()
  enrol(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Face_Schema, body);
    return this.db.inCurrentTenant(async (db) => {
      const worker = await this.workers.row(db, id, true);
      if (worker.status !== 'active') throw new Api_Error(HttpStatus.CONFLICT, 'WORKER_NOT_ACTIVE', 'Only active workers can be enrolled');
      return this.face.enrol(db, id, input);
    });
  }

  /**
   * POST /v1/workers/{id}/face/enrollments/frames - multipart: "meta" = {consent}, "frames" = 3-5 frontal JPEGs. The
   * private Inference Service measures them (one face, quality gates, passive liveness) and only the averaged, encrypted
   * template is stored. Frames stay in memory and are wiped after the call.
   */
  @Post('workers/:id/face/enrollments/frames') @Requires('workers.face.enroll') @Feature('face_attendance') @Idempotent()
  @UseInterceptors(FilesInterceptor('frames', 5, { limits: { fileSize: MAX_FACE_FRAME, files: 5, fields: 2, parts: 7 } }))
  async enrolFrames(@Param('id', ParseUUIDPipe) id: string, @Body('meta') meta: unknown, @UploadedFiles() files?: Array<{ buffer: Buffer }>) {
    let parsed: unknown;
    try { parsed = typeof meta === 'string' ? JSON.parse(meta) : meta; } catch { throw new Api_Error(HttpStatus.BAD_REQUEST, 'META_INVALID', 'Field "meta" must be JSON'); }
    const input = parseBody(Face_Frames_Meta, parsed);
    const frames = (files ?? []).map((f) => f.buffer);
    checkFaceFrames(frames, 3, 5);
    await this.db.inCurrentTenant(async (db) => {
      const worker = await this.workers.row(db, id, true);
      if (worker.status !== 'active') throw new Api_Error(HttpStatus.CONFLICT, 'WORKER_NOT_ACTIVE', 'Only active workers can be enrolled');
    });
    let analysis;
    try {
      analysis = await this.analyzer.analyze(frames, currentTenant().tenantId);
    } finally {
      for (const f of frames) f.fill(0);
    }
    const problems: Array<{ frame: number; problem: string }> = [];
    analysis.frames.forEach((f, i) => {
      if (!f.found && f.faces > 1) problems.push({ frame: i, problem: 'ONE_PERSON' });
      else if (!f.found) problems.push({ frame: i, problem: 'NO_FACE' });
      else if (!f.quality_ok) problems.push({ frame: i, problem: (f.quality_reasons[0] ?? 'LOW_QUALITY').toUpperCase() });
      else if (f.yaw === null || Math.abs(f.yaw) > analysis.thresholds.frontalMax) problems.push({ frame: i, problem: 'LOOK_STRAIGHT' });
      else if (!f.embedding?.length) problems.push({ frame: i, problem: 'EMBEDDING_INVALID' });
    });
    if (problems.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_FRAMES_REJECTED', 'Some frames did not pass the checks. Look straight at the camera in good light.', problems);
    if (analysis.liveness.outcome !== 'accept') {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'LIVENESS_FAILED', 'We could not confirm a live face. Try again in good light, without glasses or a mask.', [{ reason: analysis.liveness.reason }]);
    }
    return this.db.inCurrentTenant((db) => this.face.enrol(db, id, {
      engine: 'mobilefacenet-1',
      frames: analysis.frames.map((f) => ({ embedding: f.embedding!, quality: Math.min(1, f.detector_score), liveness: 1 })),
      consent: input.consent,
    }));
  }

  @Delete('workers/:id/face') @Requires('workers.face.enroll') @Feature('face_attendance') @HttpCode(200)
  removeFace(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Reason_Schema, body ?? {});
    return this.db.inCurrentTenant(async (db) => { await this.workers.row(db, id); return this.face.remove(db, id, input.reason ?? 'reset by manager'); });
  }

  /* ------------------------------------------------------------------------------- W7 my profile */

  @Get('me/profile') @Any_User()
  me() {
    return this.db.inCurrentTenant((db) => this.workers.myProfile(db));
  }

  @Patch('me/profile') @Any_User()
  updateMe(@Body() body: unknown) {
    const input = parseBody(Me_Schema, body);
    return this.db.inCurrentTenant((db) => this.workers.updateMyProfile(db, input));
  }
}
