import { HttpStatus, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import {
  inStationAccessTransaction,
  lockStationAccessChanges,
  requireCurrentStationPermission,
} from '../../Common/Auth/Station_Access_Write';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant, Tenant_Context } from '../../Common/Tenant_Context/Tenant_Store';
import { Station_Role_Assignments } from '../Access/Station_Role_Assignments';
import { Auth_Service } from '../Auth/Auth_Service';
import { workerNotFound, Workers_Directory } from './Workers_Directory';

@Injectable()
export class Worker_Account_Controls {
  constructor(
    private readonly db: Db_Client,
    private readonly audit: Audit_Service,
    private readonly auth: Auth_Service,
    private readonly directory: Workers_Directory,
    private readonly roles: Station_Role_Assignments,
  ) {}

  replaceRole(id: string, roleId: string) {
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      const userId = await this.ownerTargetAccount(db, ctx, id, 'roles.manage');
      const { roles } = await this.roles.replace(db, ctx, userId, [roleId], true);
      return { id, roles };
    });
  }

  listDevices(id: string) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const userId = await this.ownerTargetAccount(db, ctx, id, 'workers.update');
      return { items: await this.auth.activeSessionDevices(db, userId) };
    });
  }

  revokeDevice(id: string, deviceId: string) {
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      const userId = await this.ownerTargetAccount(db, ctx, id, 'workers.update');
      await lockStationAccessChanges(db, ctx, [userId]);
      if (userId !== (await this.ownerTargetAccount(db, ctx, id, 'workers.update'))) throw workerNotFound();

      const device = await db.query(
        `SELECT id FROM app.devices WHERE tenant_id = $1 AND user_id = $2 AND id = $3
           AND revoked_at IS NULL FOR NO KEY UPDATE`,
        [ctx.tenantId, userId, deviceId],
      );
      if (!device.rowCount) throw new Api_Error(HttpStatus.NOT_FOUND, 'DEVICE_NOT_FOUND', 'Device not found');
      await this.audit.record(db, { action: 'access.device.sign_out', targetId: deviceId });
      await this.auth.endDeviceSession(db, userId, deviceId);
    });
  }

  private async ownerTargetAccount(db: PoolClient, ctx: Tenant_Context, id: string, permission: string) {
    const { grants, isOwner } = await requireCurrentStationPermission(db, ctx, permission);
    if (!isOwner) throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Only an owner can manage Worker accounts');
    const { userId } = await this.directory.findScoped(db, ctx, id, grants, permission);
    if (!userId)
      throw new Api_Error(HttpStatus.CONFLICT, 'WORKER_ACCOUNT_REQUIRED', 'This worker has no linked account');
    return userId;
  }
}
