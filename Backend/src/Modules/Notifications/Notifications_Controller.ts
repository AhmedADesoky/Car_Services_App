import { Controller, Get, Header, HttpStatus, Query } from '@nestjs/common';
import { z } from 'zod';
import { Any_User } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

const Inbox_Query = z
  .object({
    cursor: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.int().max(100))
      .default(50),
  })
  .strict();

interface Inbox_Item {
  id: string;
  type: string;
  createdAt: Date;
  readAt: Date | null;
}

@Controller('notifications')
export class Notifications_Controller {
  constructor(private readonly db: Db_Client) {}

  @Get()
  @Any_User()
  @Header('Cache-Control', 'no-store')
  list(@Query() query: unknown) {
    const { cursor, limit } = parseBody(Inbox_Query, query);
    const { tenantId, userId } = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows } = await db.query<Inbox_Item & { isCursor: boolean }>(
        `SELECT id, type, created_at AS "createdAt", read_at AS "readAt",
                coalesce(id = $3::uuid, false) AS "isCursor"
           FROM app.notifications
          WHERE tenant_id = $1 AND user_id = $2 AND ($3::uuid IS NULL OR id <= $3::uuid)
          ORDER BY id DESC LIMIT $4`,
        [tenantId, userId, cursor ?? null, limit + 1 + Number(Boolean(cursor))],
      );
      if (cursor && !rows.shift()?.isCursor) {
        throw new Api_Error(HttpStatus.BAD_REQUEST, 'INVALID_CURSOR', 'The notification cursor is invalid');
      }
      const items = rows.slice(0, limit).map(({ isCursor: _isCursor, ...item }) => item);
      return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
    });
  }
}
