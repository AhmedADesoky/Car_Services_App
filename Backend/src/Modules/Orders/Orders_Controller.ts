import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { CAR_PARTS } from '../Catalog/Catalog_Service';
import { Order_Attachments } from './Order_Attachments';
import { OUTCOMES, Orders_Service } from './Orders_Service';

const Item_Schema = z.object({ serviceId: z.string().uuid(), qty: z.number().int().min(1).max(99).optional(), assigneeId: z.string().uuid().nullable().optional() }).strict();
const Create_Schema = z.object({
  vehicleId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  problem: z.string().trim().max(2000).optional(),
  mileage: z.number().int().min(0).max(5_000_000).optional(),
  assigneeId: z.string().uuid().optional(),
  plateScanId: z.string().uuid().optional(),
  items: z.array(Item_Schema).max(40).default([]),
}).strict();
const Update_Schema = z.object({
  problem: z.string().trim().max(2000).nullable().optional(),
  mileage: z.number().int().min(0).max(5_000_000).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
}).strict();
const Item_Update = z.object({ qty: z.number().int().min(1).max(99).optional(), assigneeId: z.string().uuid().nullable().optional(), note: z.string().trim().max(1000).nullable().optional() }).strict();
const Done_Schema = z.object({
  outcomes: z.array(z.object({ part: z.enum(CAR_PARTS), outcome: z.enum(OUTCOMES), note: z.string().trim().max(300).optional() }).strict()).max(14).default([]),
  note: z.string().trim().max(1000).optional(),
}).strict();
const Attachment_Schema = z.object({
  kind: z.enum(['photo', 'voice']),
  contentType: z.string().max(40),
  sizeBytes: z.number().int().min(1).max(50_000_000),
  durationMs: z.number().int().min(0).max(600_000).optional(),
}).strict();
const Reason = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
const List_Query = z.object({
  scope: z.enum(['active', 'today', 'all']).default('active'),
  status: z.string().regex(/^[a-z_,]{1,80}$/).optional(),
  branchId: z.string().uuid().optional(),
  vehicleId: z.string().uuid().optional(),
  mine: z.enum(['true', 'false']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** Orders (screens 11, 12, Orders tab, worker home) + car history (10) and the 2D car map (22). Other stations' ids: 404. */
@Controller()
export class Orders_Controller {
  constructor(private readonly db: Db_Client, private readonly orders: Orders_Service, private readonly files: Order_Attachments) {}

  @Get('orders') @Requires('orders.view')
  list(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    const status = q.status?.split(',').filter(Boolean);
    return this.db.inCurrentTenant((db) => this.orders.list(db, { ...q, status, mine: q.mine === 'true' }));
  }

  /** People who can take a job (assign list on screen 11). */
  @Get('orders/assignees') @Requires('orders.create')
  assignees(@Query('branchId') branchId?: string) {
    const id = branchId ? parseBody(z.string().uuid(), branchId) : undefined;
    return this.db.inCurrentTenant((db) => this.orders.assignees(db, id));
  }

  /** POST /v1/orders - from a scanned or typed car, with its first services. Idempotency-Key required (double taps). */
  @Post('orders') @Requires('orders.create') @Idempotent()
  create(@Body() body: unknown) {
    const input = parseBody(Create_Schema, body);
    return this.db.inCurrentTenant((db) => this.orders.create(db, input));
  }

  @Get('orders/:id') @Requires('orders.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.get(db, id));
  }

  @Patch('orders/:id') @Requires('orders.create')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Update_Schema, body);
    return this.db.inCurrentTenant((db) => this.orders.update(db, id, input, ifMatch));
  }

  @Post('orders/:id/start') @Requires('orders.create') @HttpCode(200)
  start(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.start(db, id));
  }

  @Post('orders/:id/ready') @Requires('orders.create') @HttpCode(200)
  ready(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.ready(db, id));
  }

  /** POST /v1/orders/{id}/car-out {scanId?} - the second scan of the car: records when it left (time at the station). */
  @Post('orders/:id/car-out') @Requires('orders.create') @HttpCode(200)
  carOut(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(z.object({ scanId: z.string().uuid().optional() }).strict(), body ?? {});
    return this.db.inCurrentTenant((db) => this.orders.carOut(db, id, input.scanId));
  }

  @Post('orders/:id/reopen') @Requires('orders.create') @HttpCode(200)
  reopen(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.reopen(db, id));
  }

  @Post('orders/:id/cancel') @Requires('orders.cancel') @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Reason, body);
    return this.db.inCurrentTenant((db) => this.orders.cancel(db, id, input.reason));
  }

  /* -------------------------------------------------------------------------------------- jobs */

  @Post('orders/:id/items') @Requires('orders.create') @Idempotent()
  addItem(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Item_Schema, body);
    return this.db.inCurrentTenant((db) => this.orders.addItem(db, id, input));
  }

  @Patch('orders/:id/items/:itemId') @Requires('orders.create')
  updateItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parseBody(Item_Update, body);
    return this.db.inCurrentTenant((db) => this.orders.updateItem(db, id, itemId, input));
  }

  @Delete('orders/:id/items/:itemId') @Requires('orders.create')
  removeItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.db.inCurrentTenant((db) => this.orders.removeItem(db, id, itemId));
  }

  @Post('orders/:id/items/:itemId/start') @Requires('orders.create') @HttpCode(200)
  startItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.db.inCurrentTenant((db) => this.orders.startItem(db, id, itemId));
  }

  @Post('orders/:id/items/:itemId/pause') @Requires('orders.create') @HttpCode(200)
  pauseItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.db.inCurrentTenant((db) => this.orders.pauseItem(db, id, itemId));
  }

  @Post('orders/:id/items/:itemId/done') @Requires('orders.create') @HttpCode(200)
  doneItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parseBody(Done_Schema, body ?? {});
    return this.db.inCurrentTenant((db) => this.orders.doneItem(db, id, itemId, input));
  }

  @Post('orders/:id/items/:itemId/skip') @Requires('orders.create') @HttpCode(200)
  skipItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parseBody(Reason, body);
    return this.db.inCurrentTenant((db) => this.orders.skipItem(db, id, itemId, input.reason));
  }

  /* ------------------------------------------------------------------ photos + voice notes */

  /** Reserve a file and get a signed upload URL (PUT the bytes there, then confirm). */
  @Post('orders/:id/attachments') @Requires('orders.create')
  startAttachment(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Attachment_Schema, body);
    return this.db.inCurrentTenant((db) => this.files.start(db, id, input));
  }

  @Post('orders/:id/attachments/:fileId/confirm') @Requires('orders.create') @HttpCode(200)
  confirmAttachment(@Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string) {
    return this.db.inCurrentTenant((db) => this.files.confirm(db, id, fileId));
  }

  @Get('orders/:id/attachments') @Requires('orders.view')
  attachments(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.files.list(db, id));
  }

  @Delete('orders/:id/attachments/:fileId') @Requires('orders.create')
  removeAttachment(@Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string) {
    return this.db.inCurrentTenant((db) => this.files.remove(db, id, fileId));
  }

  /* --------------------------------------------------------------------- car history + 2D map */

  @Get('vehicles/:id/history') @Requires('orders.view')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.vehicleHistory(db, id));
  }

  @Get('vehicles/:id/parts-map') @Requires('orders.view')
  partsMap(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.orders.partsMap(db, id));
  }
}
