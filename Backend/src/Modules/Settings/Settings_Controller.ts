import { Body, Controller, Get, Header, Patch } from '@nestjs/common';
import { z } from 'zod';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import { Requires } from '../../Common/Auth/Access_Decorators';
import {
  inStationAccessTransaction,
  lockStationAccessChanges,
  requireCurrentStationPermission,
} from '../../Common/Auth/Station_Access_Write';
import { Db_Client } from '../../Common/Database/Db_Client';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

const Digit_Preference = z.object({ arabic_indic_digits: z.boolean() }).strict();

@Controller('settings')
export class Settings_Controller {
  constructor(
    private readonly db: Db_Client,
    private readonly audit: Audit_Service,
  ) {}

  @Get()
  @Requires('settings.manage')
  @Header('Cache-Control', 'no-store')
  get() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      await requireCurrentStationPermission(db, ctx, 'settings.manage');
      const {
        rows: [stored],
      } = await db.query<{ value: boolean }>(
        `SELECT value FROM app.tenant_settings WHERE tenant_id = $1 AND key = 'arabic_indic_digits'`,
        [ctx.tenantId],
      );
      return stored ? { arabic_indic_digits: stored.value } : {};
    });
  }

  @Patch()
  @Requires('settings.manage')
  @Header('Cache-Control', 'no-store')
  edit(@Body() body: unknown) {
    const settings = parseBody(Digit_Preference, body);
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx);
      await requireCurrentStationPermission(db, ctx, 'settings.manage');
      const result = await db.query(
        `INSERT INTO app.tenant_settings (tenant_id, key, value)
         VALUES ($1, 'arabic_indic_digits', pg_catalog.to_jsonb($2::boolean))
         ON CONFLICT (tenant_id, key) DO UPDATE SET value = excluded.value
         WHERE app.tenant_settings.value IS DISTINCT FROM excluded.value`,
        [ctx.tenantId, settings.arabic_indic_digits],
      );
      if (result.rowCount) {
        await this.audit.record(db, { action: 'tenant.settings.arabic_indic_digits_update', targetId: ctx.tenantId });
      }
      return settings;
    });
  }
}
