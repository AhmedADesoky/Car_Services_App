import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { currentTenant } from '../Tenant_Context/Tenant_Store';

type Access_Audit_Action =
  | 'access.role.create'
  | 'access.role.permissions_replace'
  | 'access.role.delete'
  | 'access.user.roles_replace'
  | 'access.user.branches_replace'
  | 'access.user.sign_out';

@Injectable()
export class Audit_Service {
  async record(db: PoolClient, event: { action: Access_Audit_Action; targetId: string }): Promise<void> {
    await db.query('SELECT app.append_tenant_access_audit($1::uuid, $2::text, $3::uuid)', [
      currentTenant().userId,
      event.action,
      event.targetId,
    ]);
  }
}
