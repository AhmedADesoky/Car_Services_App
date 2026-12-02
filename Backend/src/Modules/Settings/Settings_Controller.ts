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

const Settings_Update = z
  .object({ arabic_indic_digits: z.boolean().optional(), worker_discount_allowed: z.boolean().optional() })
  .strict()
  .refine((settings) => Object.keys(settings).length > 0, 'Supply at least one setting');

const Audit_Actions = {
  arabic_indic_digits: 'tenant.settings.arabic_indic_digits_update',
  worker_discount_allowed: 'tenant.settings.worker_discount_allowed_update',
} as const;

type Setting_Key = keyof typeof Audit_Actions;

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
      const { rows } = await db.query<{ key: Setting_Key; value: boolean }>(
        'SELECT key, value FROM app.tenant_settings WHERE tenant_id = $1 AND key = ANY($2::text[])',
        [ctx.tenantId, Object.keys(Audit_Actions)],
      );
      return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
    });
  }

  @Patch()
  @Requires('settings.manage')
  @Header('Cache-Control', 'no-store')
  edit(@Body() body: unknown) {
    const settings = parseBody(Settings_Update, body);
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx);
      await requireCurrentStationPermission(db, ctx, 'settings.manage');
      const { rows } = await db.query<{ key: Setting_Key }>(
        `WITH changed AS (
           INSERT INTO app.tenant_settings (tenant_id, key, value)
           SELECT $1, key, value FROM pg_catalog.jsonb_each($2::jsonb) ORDER BY key
           ON CONFLICT (tenant_id, key) DO UPDATE SET value = excluded.value
           WHERE app.tenant_settings.value IS DISTINCT FROM excluded.value
           RETURNING key
         ) SELECT key FROM changed ORDER BY key`,
        [ctx.tenantId, JSON.stringify(settings)],
      );
      for (const { key } of rows) {
        await this.audit.record(db, { action: Audit_Actions[key], targetId: ctx.tenantId });
      }
      return settings;
    });
  }
}
