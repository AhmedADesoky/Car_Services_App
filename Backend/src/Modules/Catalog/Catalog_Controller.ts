import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { CAR_PARTS, Catalog_Service } from './Catalog_Service';

const Fils = z.number().int().min(0).max(100_000_000);   // 1 KWD = 1000 fils
const Service_Fields = {
  nameEn: z.string().trim().min(2).max(80),
  nameAr: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  categoryId: z.string().uuid().nullable().optional(),
  durationMin: z.number().int().min(1).max(1440).optional(),
  taxCode: z.string().regex(/^[a-z_]{2,20}$/).optional(),
  partIds: z.array(z.enum(CAR_PARTS)).max(14).optional(),
};
const Create_Schema = z.object({ ...Service_Fields, priceFils: Fils.optional() }).strict();
const Update_Schema = z.object(Service_Fields).partial().strict();
const Price_Schema = z.object({ priceFils: Fils, branchId: z.string().uuid().nullable().optional(), effectiveFrom: z.string().datetime().optional() }).strict();
const Category_Schema = z.object({ nameEn: z.string().trim().min(2).max(60), nameAr: z.string().trim().max(60).optional(), sort: z.number().int().min(0).max(999).optional() }).strict();
const Tax_Schema = z.object({ ratePct: z.number().min(0).max(100).multipleOf(0.01), pricesIncludeTax: z.boolean().optional(),
  effectiveFrom: z.string().datetime().optional() }).strict();
const List_Query = z.object({ branchId: z.string().uuid().optional(), includeRetired: z.enum(['true', 'false']).optional(), q: z.string().max(60).optional() });
const Price_Query = z.object({ serviceId: z.string().uuid(), branchId: z.string().uuid().optional(), at: z.string().datetime().optional() });

/** Services and prices (screen 20), tax (21). Everyone signed in can read prices (orders need them). */
@Controller()
export class Catalog_Controller {
  constructor(private readonly db: Db_Client, private readonly catalog: Catalog_Service) {}

  /** GET /v1/services?branchId=&q=&includeRetired= - current prices (branch price wins over the general one). */
  @Get('services') @Any_User()
  list(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    return this.db.inCurrentTenant((db) => this.catalog.list(db, { branchId: q.branchId, includeRetired: q.includeRetired === 'true', q: q.q }));
  }

  @Get('services/price') @Any_User()
  priceAt(@Query() query: unknown) {
    const q = parseBody(Price_Query, query);
    return this.db.inCurrentTenant((db) => this.catalog.priceAt(db, q.serviceId, q.branchId ?? null, q.at ? new Date(q.at) : undefined));
  }

  @Get('services/:id') @Any_User()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.catalog.get(db, id));
  }

  @Post('services') @Requires('catalog.manage')
  create(@Body() body: unknown) {
    const input = parseBody(Create_Schema, body);
    return this.db.inCurrentTenant((db) => this.catalog.create(db, input));
  }

  @Patch('services/:id') @Requires('catalog.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Update_Schema, body);
    return this.db.inCurrentTenant((db) => this.catalog.update(db, id, input, ifMatch));
  }

  /** PUT /v1/services/{id}/price - new price from now (or a future date); old orders keep their snapshot. */
  @Put('services/:id/price') @Requires('catalog.manage')
  setPrice(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Price_Schema, body);
    return this.db.inCurrentTenant((db) => this.catalog.setPrice(db, id, input));
  }

  @Get('services/:id/prices') @Requires('catalog.manage')
  prices(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.catalog.priceHistory(db, id));
  }

  @Post('services/:id/retire') @Requires('catalog.manage') @HttpCode(200)
  retire(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.catalog.setRetired(db, id, true));
  }

  @Post('services/:id/unretire') @Requires('catalog.manage') @HttpCode(200)
  unretire(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.catalog.setRetired(db, id, false));
  }

  /* ----------------------------------------------------------------------------- categories */

  @Get('service-categories') @Any_User()
  categories() {
    return this.db.inCurrentTenant(async (db) => (await db.query(
      `SELECT id, name_en AS "nameEn", name_ar AS "nameAr", sort FROM app.service_categories WHERE is_active ORDER BY sort, name_en`)).rows);
  }

  @Post('service-categories') @Requires('catalog.manage')
  createCategory(@Body() body: unknown) {
    const input = parseBody(Category_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => (await db.query(
      `INSERT INTO app.service_categories (tenant_id, name_en, name_ar, sort) VALUES ($1,$2,$3,$4)
       RETURNING id, name_en AS "nameEn", name_ar AS "nameAr", sort`, [ctx.tenantId, input.nameEn, input.nameAr ?? null, input.sort ?? 0])).rows[0]);
  }

  /* ------------------------------------------------------------------------------------ tax */

  @Get('tax-rates') @Any_User()
  taxRates() {
    return this.db.inCurrentTenant((db) => this.catalog.taxRates(db));
  }

  /** PUT /v1/tax-rates/{code} - a new version from now (or a future date). Kuwait: "standard" is 0 % today. */
  @Put('tax-rates/:code') @Requires('tax.manage')
  setTax(@Param('code') code: string, @Body() body: unknown) {
    const input = parseBody(Tax_Schema, body);
    const taxCode = parseBody(z.string().regex(/^[a-z_]{2,20}$/), code);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      await this.catalog.setTaxRate(db, ctx.tenantId, taxCode, input.ratePct, input.effectiveFrom ? new Date(input.effectiveFrom) : null, ctx.userId,
        input.pricesIncludeTax);
      return this.catalog.taxRates(db);
    });
  }
}
