import { Body, Controller, Get, HttpCode, HttpStatus, Module, Param, ParseUUIDPipe, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { MAX_FACE_FRAME } from '../../Common/Face/Face_Analyzer';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Workers_Module } from '../Workers/Workers_Module';
import { Plates_Module } from '../Plates/Plates_Controller';
import { Attendance_Service, Kind } from './Attendance_Service';
import { Feature } from '../../Common/Plans/Plan_Features';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Iso = z.string().datetime({ offset: true });
const Kind_Schema = z.object({ kind: z.enum(['in', 'out']) }).strict();
const Check_Schema = z.object({
  challengeId: z.string().uuid(),
  nonce: z.string().min(16).max(100),
  location: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000),
    mock: z.boolean(),
  }).strict(),
  integrity: z.object({
    verdict: z.enum(['ok', 'failed', 'unknown']).optional(),
    rooted: z.boolean().optional(),
    token: z.string().max(8000).optional(),
  }).strict().optional(),
}).strict();
const Pings_Schema = z.object({
  pings: z.array(z.object({ at: Iso, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100_000) }).strict()).min(1).max(50),
}).strict();
const Board_Query = z.object({ date: Day.optional(), branchId: z.string().uuid().optional() });
const Records_Query = z.object({ userId: z.string().uuid().optional(), from: Day, to: Day });
const Correction_Schema = z.object({
  field: z.enum(['check_in_at', 'check_out_at']),
  value: Iso,
  reason: z.string().trim().min(3).max(300),
}).strict();
const Manual_Schema = z.object({
  userId: z.string().uuid(),
  kind: z.enum(['in', 'out']),
  at: Iso.optional(),
  branchId: z.string().uuid().optional(),
  reason: z.string().trim().min(3).max(300),
}).strict();

interface Uploaded { buffer: Buffer; size: number }

/**
 * Attendance (phase 6, screens 03-06 + 17). Check-in / out are multipart: field "meta" = the JSON above, fields "frames"
 * = 3-5 JPEG frames in the order they were taken (frontal -> head turned the asked way -> frontal). Frames are kept in
 * memory only, sent to the private Inference Service and dropped.
 */
@Controller('attendance')
@Feature('face_attendance')
export class Attendance_Controller {
  constructor(private readonly attendance: Attendance_Service) {}

  @Get('me') @Requires('attendance.checkin')
  me() {
    return this.attendance.me();
  }

  @Post('challenges') @Requires('attendance.checkin') @HttpCode(201)
  @Throttle({ default: { ttl: 600_000, limit: 20 } })
  challenge(@Body() body: unknown) {
    return this.attendance.challenge(parseBody(Kind_Schema, body).kind);
  }

  @Post('check-in') @Requires('attendance.checkin') @HttpCode(200)
  @Throttle({ default: { ttl: 600_000, limit: 20 } })
  @UseInterceptors(FilesInterceptor('frames', 5, { limits: { fileSize: MAX_FACE_FRAME, files: 5, fields: 2, parts: 7 } }))
  checkIn(@Body('meta') meta: unknown, @UploadedFiles() files?: Uploaded[]) {
    return this.check('in', meta, files);
  }

  @Post('check-out') @Requires('attendance.checkin') @HttpCode(200)
  @Throttle({ default: { ttl: 600_000, limit: 20 } })
  @UseInterceptors(FilesInterceptor('frames', 5, { limits: { fileSize: MAX_FACE_FRAME, files: 5, fields: 2, parts: 7 } }))
  checkOut(@Body('meta') meta: unknown, @UploadedFiles() files?: Uploaded[]) {
    return this.check('out', meta, files);
  }

  private check(kind: Kind, meta: unknown, files?: Uploaded[]) {
    let parsed: unknown;
    try {
      parsed = typeof meta === 'string' ? JSON.parse(meta) : meta;
    } catch {
      throw new Api_Error(HttpStatus.BAD_REQUEST, 'META_INVALID', 'Field "meta" must be JSON');
    }
    const input = parseBody(Check_Schema, parsed);
    return this.attendance.check(kind, input, (files ?? []).map((f) => f.buffer));
  }

  @Post('pings') @Requires('attendance.checkin') @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  pings(@Body() body: unknown) {
    return this.attendance.pings(parseBody(Pings_Schema, body).pings);
  }

  /** Screen 17: the station's day at a glance. */
  @Get('board') @Requires('attendance.view')
  board(@Query() query: unknown) {
    const q = parseBody(Board_Query, query);
    return this.attendance.board(q.date, q.branchId);
  }

  /** Own records for everyone who checks in; anyone's with attendance.view. */
  @Get('records') @Requires('attendance.checkin')
  records(@Query() query: unknown) {
    const q = parseBody(Records_Query, query);
    return this.attendance.records(q.userId, q.from, q.to);
  }

  @Post('records/:id/corrections') @Requires('attendance.correct') @Idempotent()
  correct(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.attendance.correct(id, parseBody(Correction_Schema, body));
  }

  @Post('manual') @Requires('attendance.correct') @Idempotent()
  manual(@Body() body: unknown) {
    return this.attendance.manual(parseBody(Manual_Schema, body));
  }
}

@Module({ imports: [Workers_Module, Plates_Module], controllers: [Attendance_Controller], providers: [Attendance_Service], exports: [Attendance_Service] })
export class Attendance_Module {}
