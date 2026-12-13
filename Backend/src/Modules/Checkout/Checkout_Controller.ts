import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Checkout_Service } from './Checkout_Service';
import { Receipt_Renderer } from './Receipt_Renderer';
import { Feature } from '../../Common/Plans/Plan_Features';

const Fils = z.number().int().min(0).max(100_000_000);
const Method = z.enum(['cash', 'knet', 'card']);
const Reference = z.string().trim().max(60).optional();
const Checkout_Schema = z.object({
  expectedTotalFils: Fils,                                    // what the phone showed: a different server total -> 409
  payments: z.array(z.object({ method: Method, amountFils: Fils.min(1), tenderedFils: Fils.optional(), reference: Reference }).strict()).max(4),
  sendWhatsapp: z.boolean().optional(),
}).strict();
const Refund_Schema = z.object({ amountFils: Fils.min(1), method: Method, reason: z.string().trim().min(3).max(300), reference: Reference }).strict();
const List_Query = z.object({
  from: z.string().datetime().optional(), to: z.string().datetime().optional(), cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** Checkout (13-15), receipts, refunds. Every money POST needs an Idempotency-Key (a retry never charges twice). */
@Controller()
export class Checkout_Controller {
  constructor(private readonly db: Db_Client, private readonly checkout: Checkout_Service) {}

  @Post('orders/:id/checkout') @Requires('payments.record') @Idempotent()
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Checkout_Schema, body);
    return this.db.inCurrentTenant((db) => this.checkout.checkout(db, id, input));
  }

  @Get('orders/:id/receipt') @Requires('orders.view')
  byOrder(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.checkout.byOrder(db, id));
  }

  @Get('receipts') @Requires('payments.view')
  list(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    return this.db.inCurrentTenant((db) => this.checkout.list(db, q));
  }

  @Get('receipts/:id') @Requires('orders.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.checkout.get(db, id));
  }

  @Get('receipts/:id/pdf') @Requires('orders.view')
  pdf(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.checkout.pdf(db, id));
  }

  /** Refund (part or all). Owner / roles with finance.correct only; audited with the reason. */
  @Post('receipts/:id/refunds') @Requires('finance.correct') @Idempotent()
  refund(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Refund_Schema, body);
    return this.db.inCurrentTenant((db) => this.checkout.refund(db, id, input));
  }

  @Post('receipts/:id/whatsapp') @Requires('payments.record') @Feature('whatsapp_receipts') @HttpCode(200)
  resend(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.checkout.resendWhatsapp(db, id));
  }
}

@Module({ controllers: [Checkout_Controller], providers: [Checkout_Service, Receipt_Renderer], exports: [Checkout_Service, Receipt_Renderer] })
export class Checkout_Module {}
