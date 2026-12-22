import { Body, Controller, Get, HttpCode, HttpStatus, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Idempotent } from '../../Common/Idempotency/Idempotency_Interceptor';
import { ACCOUNT_CODES } from '../../Common/Ledger/Ledger_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Dashboard_Service } from './Dashboard_Service';
import { Money_Service } from './Money_Service';
import { Feature } from '../../Common/Plans/Plan_Features';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Invalid date');
const Fils = z.number().int().min(0).max(1_000_000_000);
const Limit = z.coerce.number().int().min(1).max(100).default(50);

const Drawer_Query = z.object({ branchId: z.string().uuid(), date: Day.optional() }).strict();
const Close_Schema = z.object({
  branchId: z.string().uuid(),
  date: Day.optional(),
  countedFils: Fils,
  leftFils: Fils.optional(),
  openingFloatFils: Fils.optional(),
  counts: z.record(z.string().regex(/^\d{1,6}$/), z.number().int().min(0).max(100_000)).optional(),
  note: z.string().trim().max(300).optional(),
}).strict();
const History_Query = z.object({ branchId: z.string().uuid().optional(), limit: Limit }).strict();
const Journal_Query = z.object({
  from: Day.optional(), to: Day.optional(), source: z.enum(['receipt', 'refund', 'drawer', 'correction']).optional(),
  status: z.enum(['posted', 'confirmed']).optional(), cursor: z.string().max(200).optional(), limit: Limit,
}).strict();
const Line = z.object({ account: z.string().refine((c) => ACCOUNT_CODES.includes(c), 'Unknown account'), debitFils: Fils, creditFils: Fils }).strict();
const Reverse_Schema = z.object({ reason: z.string().trim().min(3).max(300), lines: z.array(Line).min(2).max(20).optional() }).strict();
const Period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Tb_Query = z.object({ to: Day.optional() }).strict();
const Owner_Query = z.object({ range: z.enum(['today', 'week', 'month']).default('today'), branchId: z.string().uuid().optional() }).strict();
const Range_Query = z.object({ from: Day, to: Day, branchId: z.string().uuid().optional() }).strict();
const Movements_Query = z.object({
  from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(),
  kind: z.enum(['all', 'cash', 'knet', 'card', 'refunds']).default('all'), branchId: z.string().uuid().optional(),
  cursor: z.string().max(200).optional(), limit: Limit,
}).strict();

/** Phase 7: cash drawer (S11), journal + periods (ACC), dashboards (16, 23), performance (18), payments list (24). */
@Controller()
export class Money_Controller {
  constructor(private readonly db: Db_Client, private readonly money: Money_Service, private readonly dash: Dashboard_Service) {}

  /* ---------------- cash drawer */

  @Get('cash-drawer') @Requires('cash.close')
  drawer(@Query() query: unknown) {
    const q = parseBody(Drawer_Query, query);
    return this.db.inCurrentTenant(async (db) => {
      await this.dash.scope(db, q.branchId);           // a branch manager closes only his own branches
      return this.money.drawer(db, q.branchId, q.date);
    });
  }

  @Post('cash-drawer/close') @Requires('cash.close') @Idempotent() @HttpCode(201)
  close(@Body() body: unknown) {
    const input = parseBody(Close_Schema, body);
    return this.db.inCurrentTenant(async (db) => {
      await this.dash.scope(db, input.branchId);
      return this.money.closeDrawer(db, input);
    });
  }

  @Get('cash-drawer/closes') @Requires('cash.close')
  history(@Query() query: unknown) {
    const q = parseBody(History_Query, query);
    return this.db.inCurrentTenant(async (db) => {
      const scope = await this.dash.scope(db, q.branchId);
      if (scope && !q.branchId) {
        // limited user without a branch filter: only his branches
        const all = await Promise.all(scope.map((b) => this.money.drawerHistory(db, b, q.limit)));
        return { items: all.flatMap((a) => a.items).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, q.limit) };
      }
      return this.money.drawerHistory(db, q.branchId, q.limit);
    });
  }

  /* ---------------- journal */

  @Get('ledger/accounts') @Requires('reports.finance') @Feature('accounting')
  accounts() {
    return this.db.inCurrentTenant((db) => this.money.accounts(db));
  }

  @Get('ledger/trial-balance') @Requires('reports.finance') @Feature('accounting')
  trialBalance(@Query() query: unknown) {
    const q = parseBody(Tb_Query, query);
    return this.db.inCurrentTenant((db) => this.money.trialBalance(db, q.to));
  }

  @Get('journal-entries') @Requires('reports.finance') @Feature('accounting')
  journal(@Query() query: unknown) {
    const q = parseBody(Journal_Query, query);
    return this.db.inCurrentTenant((db) => this.money.journal(db, q));
  }

  @Post('journal-entries/:id/confirm') @Requires('accounting.manage') @Feature('accounting') @Idempotent() @HttpCode(200)
  confirm(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.money.confirm(db, id));
  }

  @Post('journal-entries/:id/reverse') @Requires('accounting.manage') @Feature('accounting') @Idempotent() @HttpCode(201)
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Reverse_Schema, body);
    return this.db.inCurrentTenant((db) => this.money.reverse(db, id, input));
  }

  @Get('periods') @Requires('reports.finance') @Feature('accounting')
  periods() {
    return this.db.inCurrentTenant((db) => this.money.periods(db));
  }

  @Post('periods/:period/lock') @Requires('accounting.manage') @Feature('accounting') @Idempotent() @HttpCode(200)
  lock(@Param('period') period: string) {
    const p = Period.safeParse(period);
    if (!p.success) throw new Api_Error(HttpStatus.BAD_REQUEST, 'PERIOD_INVALID', 'Period must look like 2026-11');
    return this.db.inCurrentTenant((db) => this.money.lockPeriod(db, p.data));
  }

  /* ---------------- dashboards & reports */

  @Get('dashboard/owner') @Requires('reports.operations')
  owner(@Query() query: unknown) {
    const q = parseBody(Owner_Query, query);
    return this.db.inCurrentTenant((db) => this.dash.owner(db, q.range, q.branchId));
  }

  @Get('dashboard/finance') @Requires('reports.finance') @Feature('accounting')
  finance(@Query() query: unknown) {
    const q = parseBody(Range_Query, query);
    return this.db.inCurrentTenant((db) => this.dash.finance(db, q.from, q.to, q.branchId));
  }

  @Get('reports/performance') @Requires('reports.operations')
  performance(@Query() query: unknown) {
    const q = parseBody(Range_Query, query);
    return this.db.inCurrentTenant((db) => this.dash.performance(db, q.from, q.to, { branchId: q.branchId }));
  }

  /** One worker's numbers: his own, or anyone's (in scope) with reports.operations. */
  @Get('workers/:id/performance') @Any_User()
  workerPerformance(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const q = parseBody(Range_Query, query);
    const ctx = currentTenant();
    if (id !== ctx.userId && !ctx.permissions.includes('reports.operations')) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You can only see your own numbers');
    }
    return this.db.inCurrentTenant(async (db) => {
      const r = await this.dash.performance(db, q.from, q.to, { userId: id, branchId: q.branchId });
      if (!r.workers[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Worker not found');
      return { from: r.from, to: r.to, ...r.workers[0] };
    });
  }

  @Get('money/movements') @Requires('payments.view')
  movements(@Query() query: unknown) {
    const q = parseBody(Movements_Query, query);
    return this.db.inCurrentTenant(async (db) => {
      const scope = await this.dash.scope(db, q.branchId);
      if (scope && !q.branchId) {
        if (scope.length !== 1) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'BRANCH_REQUIRED', 'Choose a branch');
        return this.money.movements(db, { ...q, branchId: scope[0] });
      }
      return this.money.movements(db, q);
    });
  }
}

@Module({ controllers: [Money_Controller], providers: [Money_Service, Dashboard_Service], exports: [Dashboard_Service, Money_Service] })
export class Money_Module {}
