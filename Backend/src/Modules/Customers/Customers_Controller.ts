import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { parsePlate } from '../../Common/Plates/Plate_Key';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Customers_Service } from './Customers_Service';
import { Plate_Training } from '../Plates/Plate_Training';
import { Station_Ai } from '../Ai/Station_Ai';

const Customer_Schema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(24).nullable().optional(),
  preferredLocale: z.enum(['ar', 'en']).optional(),
  whatsappOptIn: z.boolean().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).strict();
const Vehicle_Fields = {
  plateType: z.enum(['private', 'taxi', 'commercial_transport', 'government', 'other']).optional(),
  make: z.string().trim().max(40).optional(),
  model: z.string().trim().max(40).optional(),
  year: z.number().int().min(1950).max(2100).optional(),
  color: z.string().trim().max(30).optional(),
  bodyType: z.enum(['sedan', 'suv', 'hatchback', 'pickup', 'van', 'coupe', 'other']).optional(),
  vin: z.string().trim().toUpperCase().regex(/^[A-HJ-NPR-Z0-9]{11,17}$/).optional(),
  mileage: z.number().int().min(0).max(5_000_000).optional(),
  notes: z.string().trim().max(1000).optional(),
};
const Vehicle_Create = z.object({
  plate: z.string().trim().min(2).max(20),
  ...Vehicle_Fields,
  customerId: z.string().uuid().optional(),
  newCustomer: Customer_Schema.optional(),
}).strict().refine((v) => !(v.customerId && v.newCustomer), { message: 'customerId or newCustomer, not both' });
const Vehicle_Update = z.object(Vehicle_Fields).strict();
const List_Query = z.object({ q: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(50).default(30) });
const Scan_Schema = z.object({
  finalText: z.string().trim().min(2).max(20),
  predictedText: z.string().trim().max(20).optional(),
  confidence: z.number().min(0).max(1).optional(),
  modelVersion: z.string().max(40).optional(),
  ranOn: z.enum(['device', 'server', 'manual']),
  branchId: z.string().uuid().optional(),
  hasPhoto: z.boolean().optional(),          // the phone holds the frame: with the station's consent it may upload it for training
}).strict();

/** Customers (CUS), vehicles (VEH) and the plate scan log. Ids of another station: 404. */
@Controller()
export class Customers_Controller {
  constructor(private readonly db: Db_Client, private readonly customers: Customers_Service, private readonly audit: Station_Audit,
              private readonly training: Plate_Training, private readonly ai: Station_Ai) {}

  /** GET /v1/customers?q= - full phone, last 4 digits, plate ("12-345") or name. Max 50. */
  @Get('customers') @Requires('customers.view')
  search(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    return this.db.inCurrentTenant((db) => this.customers.search(db, q.q, q.limit));
  }

  @Post('customers') @Requires('customers.create') @Idempotent()
  create(@Body() body: unknown) {
    const input = parseBody(Customer_Schema, body);
    return this.db.inCurrentTenant(async (db) => this.customers.get(db, await this.customers.create(db, input)));
  }

  @Get('customers/:id') @Requires('customers.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.customers.get(db, id));
  }

  @Patch('customers/:id') @Requires('customers.create')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Customer_Schema.partial(), body);
    return this.db.inCurrentTenant((db) => this.customers.update(db, id, input, ifMatch));
  }

  @Post('customers/:id/consent') @Requires('customers.create') @HttpCode(200)
  consent(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(z.object({ whatsappOptIn: z.boolean() }).strict(), body);
    return this.db.inCurrentTenant((db) => this.customers.setConsent(db, id, input.whatsappOptIn));
  }

  @Post('customers/:id/merge') @Requires('customers.delete') @HttpCode(200) @Idempotent()
  merge(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(z.object({ intoId: z.string().uuid() }).strict(), body);
    return this.db.inCurrentTenant((db) => this.customers.merge(db, id, input.intoId));
  }

  @Post('customers/:id/anonymize') @Requires('customers.delete') @HttpCode(200)
  anonymize(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    parseBody(z.object({ confirm: z.literal(true) }).strict(), body);
    return this.db.inCurrentTenant((db) => this.customers.anonymize(db, id));
  }

  /* ------------------------------------------------------------------------------- vehicles */

  /** GET /v1/vehicles?plate=12-34567 - returning car (09) or 404 VEHICLE_NOT_FOUND -> new car (08). */
  @Get('vehicles') @Requires('customers.view')
  byPlate(@Query('plate') plate = '') {
    return this.db.inCurrentTenant(async (db) => {
      const found = await this.customers.findByPlate(db, String(plate));
      if (!found.vehicle) throw new Api_Error(HttpStatus.NOT_FOUND, 'VEHICLE_NOT_FOUND', 'No car with this plate yet', [{ plateKey: found.key }]);
      return found.vehicle;
    });
  }

  /** POST /v1/vehicles - new car with an existing customer or a new one (one transaction). */
  @Post('vehicles') @Requires('customers.create') @Idempotent()
  createVehicle(@Body() body: unknown) {
    const input = parseBody(Vehicle_Create, body);
    return this.db.inCurrentTenant((db) => this.customers.createVehicle(db, input));
  }

  @Get('vehicles/:id') @Requires('customers.view')
  vehicle(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.customers.vehicle(db, id));
  }

  @Patch('vehicles/:id') @Requires('customers.create')
  updateVehicle(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Vehicle_Update, body);
    return this.db.inCurrentTenant((db) => this.customers.updateVehicle(db, id, input, ifMatch));
  }

  @Post('vehicles/:id/transfer') @Requires('customers.create') @HttpCode(200)
  transfer(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(z.object({ toCustomerId: z.string().uuid() }).strict(), body);
    return this.db.inCurrentTenant((db) => this.customers.transfer(db, id, input.toCustomerId));
  }

  /* ------------------------------------------------------------------------------ plate scans */

  /**
   * POST /v1/plates/scans - every scan (AI on the phone, server AI, or typed). Counts phone AI scans against the monthly
   * plan quota (server reads are counted by /plates/recognize), logs what the AI read vs what the worker confirmed, and answers with the car if it is known.
   */
  @Post('plates/scans') @Requires('orders.create') @HttpCode(200)
  scan(@Body() body: unknown) {
    const input = parseBody(Scan_Schema, body);
    const ctx = currentTenant();
    // typing a plate is part of every subscription; reading it with the AI camera is the "plate_scan" feature
    if (input.ranOn !== 'manual' && !ctx.features.includes('plate_scan')) {
      throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'FEATURE_NOT_IN_PLAN', 'This feature is not part of your station subscription', [{ feature: 'plate_scan' }]);
    }
    return this.db.inCurrentTenant(async (db) => {
      const final = parsePlate(input.finalText);
      if (!final) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLATE_INVALID', 'Not a Kuwaiti plate (code 1-99 and a number up to 5 digits)');
      const key = `${final[0]}-${final[1]}`;
      const predicted = input.predictedText ? parsePlate(input.predictedText) : null;
      const corrected = input.ranOn !== 'manual' && (!predicted || `${predicted[0]}-${predicted[1]}` !== key);
      let quota: { used: number; scan_limit: number | null } | null = null;
      // device AI scans are counted here; server reads were counted by /plates/recognize; typed plates are free
      if (input.ranOn === 'device') {
        quota = (await db.query<{ used: number; scan_limit: number | null }>(`SELECT * FROM app.consume_plate_scan()`)).rows[0];
        if (quota.scan_limit !== null && quota.used > quota.scan_limit) {
          throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_REACHED', 'Monthly plate scans of your plan are used up. Type the plate instead.',
            [{ kind: 'plate_scans_month', used: quota.used - 1, limit: quota.scan_limit }]);
        }
      }
      const found = await this.customers.findByPlate(db, key);
      const { rows: [scan] } = await db.query<{ id: string }>(
        `INSERT INTO app.plate_scans (tenant_id, user_id, device_id, branch_id, predicted_text, final_key, confidence, model_version, ran_on, was_corrected, vehicle_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [ctx.tenantId, ctx.userId, ctx.deviceId, input.branchId ?? null, input.predictedText ?? null, key, input.confidence ?? null,
          input.modelVersion ?? null, input.ranOn, corrected, found.vehicle?.id ?? null]);
      // an open order of this car (the scan screen offers "continue order" instead of a second one)
      const open = found.vehicle ? (await db.query<{ id: string; number: string; status: string }>(
        `SELECT id, number, status FROM app.orders WHERE vehicle_id = $1 AND status IN ('open','in_progress','ready')`, [found.vehicle.id])).rows[0] : undefined;
      // accuracy monitor (phase 9): at most once a day per station, never fails the scan
      if (input.modelVersion && input.ranOn !== 'manual') await this.ai.monitorSafely(db, ctx.tenantId, input.modelVersion);
      const trainingUpload = input.hasPhoto ? await this.training.offerUpload(db, scan.id, key, input.predictedText ?? null, input.ranOn) : null;
      return { scanId: scan.id, plateKey: key, wasCorrected: corrected, vehicle: found.vehicle, openOrder: open ?? null, trainingUpload,
        quota: quota ? { used: quota.used, limit: quota.scan_limit } : null };
    });
  }
}
