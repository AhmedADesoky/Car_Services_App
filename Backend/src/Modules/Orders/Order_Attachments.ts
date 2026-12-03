import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { ALLOWED_TYPES, EXTENSION, MAX_FILE_BYTES, Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

export const MAX_ATTACHMENTS = 20;

interface Attachment_Row {
  id: string; order_id: string; kind: string; content_type: string; size_bytes: number; duration_ms: number | null; storage_path: string;
  status: string; created_by: string; created_at: Date; author: string | null;
}

/**
 * Order photos and voice notes (ORD-05). Two steps, the file never passes through the API:
 *   1. POST /orders/{id}/attachments  -> the API checks type + size, reserves a path tenants/<station>/orders/<order>/<id>.<ext>
 *      and answers with a signed upload URL for exactly that path;
 *   2. the phone PUTs the file to storage (the bucket refuses > 5 MB or another type), then POST .../confirm: the API
 *      reads the stored object back and checks size and type again before the attachment shows on the order.
 * Downloads are 5-minute signed URLs. Another station's order id is 404, and paths are never taken from the client.
 */
@Injectable()
export class Order_Attachments {
  constructor(private readonly storage: Storage_Service) {}

  async start(db: PoolClient, orderId: string, input: { kind: 'photo' | 'voice'; contentType: string; sizeBytes: number; durationMs?: number }) {
    const ctx = currentTenant();
    const order = await db.query<{ status: string }>(`SELECT status FROM app.orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!order.rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found');
    if (order.rows[0].status === 'cancelled') throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_STATE', 'The order is cancelled');
    if (!ALLOWED_TYPES[input.kind].includes(input.contentType)) {
      throw new Api_Error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'FILE_TYPE', `Allowed: ${ALLOWED_TYPES[input.kind].join(', ')}`);
    }
    if (input.sizeBytes > MAX_FILE_BYTES) throw new Api_Error(HttpStatus.PAYLOAD_TOO_LARGE, 'FILE_TOO_LARGE', 'Files up to 5 MB');
    const count = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.order_attachments WHERE order_id = $1 AND status <> 'deleted'`, [orderId]);
    if (count.rows[0].n >= MAX_ATTACHMENTS) throw new Api_Error(HttpStatus.CONFLICT, 'TOO_MANY_FILES', `Up to ${MAX_ATTACHMENTS} files per order`);
    const id = randomUUID();
    const path = `tenants/${ctx.tenantId}/orders/${orderId}/${id}.${EXTENSION[input.contentType]}`;
    await db.query(
      `INSERT INTO app.order_attachments (id, tenant_id, order_id, kind, content_type, size_bytes, duration_ms, storage_path, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, ctx.tenantId, orderId, input.kind, input.contentType, input.sizeBytes, input.durationMs ?? null, path, ctx.userId]);
    return { id, uploadUrl: await this.storage.signUpload(path), method: 'PUT', headers: { 'content-type': input.contentType }, expiresInSeconds: 7200 };
  }

  async confirm(db: PoolClient, orderId: string, id: string) {
    const row = await this.row(db, orderId, id);
    if (row.status === 'ready') return this.dto(row, true);
    if (row.status !== 'pending') throw new Api_Error(HttpStatus.CONFLICT, 'FILE_DELETED', 'This file was deleted');
    const stored = await this.storage.info(row.storage_path);
    if (!stored) throw new Api_Error(HttpStatus.CONFLICT, 'FILE_NOT_UPLOADED', 'The file has not been uploaded yet');
    if (stored.size > MAX_FILE_BYTES || stored.mimetype !== row.content_type) {
      await this.storage.remove([row.storage_path]);
      await db.query(`UPDATE app.order_attachments SET status = 'deleted', deleted_at = now() WHERE id = $1`, [id]);
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FILE_REJECTED', 'The uploaded file does not match what was announced');
    }
    await db.query(`UPDATE app.order_attachments SET status = 'ready', size_bytes = $2, confirmed_at = now() WHERE id = $1`, [id, stored.size]);
    return this.dto({ ...row, status: 'ready', size_bytes: stored.size }, true);
  }

  async list(db: PoolClient, orderId: string) {
    const order = await db.query(`SELECT 1 FROM app.orders WHERE id = $1`, [orderId]);
    if (!order.rowCount) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found');
    const { rows } = await db.query<Attachment_Row>(
      `SELECT a.*, u.display_name AS author FROM app.order_attachments a LEFT JOIN app.users u ON u.tenant_id = a.tenant_id AND u.id = a.created_by
        WHERE a.order_id = $1 AND a.status = 'ready' ORDER BY a.created_at`, [orderId]);
    const out = [];
    for (const r of rows) out.push(await this.dto(r, true));
    return out;
  }

  async remove(db: PoolClient, orderId: string, id: string) {
    const row = await this.row(db, orderId, id);
    if (row.status !== 'deleted') {
      await db.query(`UPDATE app.order_attachments SET status = 'deleted', deleted_at = now() WHERE id = $1`, [id]);
      await this.storage.remove([row.storage_path]);
    }
    return { id, deleted: true };
  }

  private async row(db: PoolClient, orderId: string, id: string): Promise<Attachment_Row> {
    const { rows } = await db.query<Attachment_Row>(
      `SELECT a.*, u.display_name AS author FROM app.order_attachments a LEFT JOIN app.users u ON u.tenant_id = a.tenant_id AND u.id = a.created_by
        WHERE a.id = $1 AND a.order_id = $2`, [id, orderId]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'File not found');
    return rows[0];
  }

  private async dto(r: Attachment_Row, withUrl: boolean) {
    return {
      id: r.id, kind: r.kind, contentType: r.content_type, sizeBytes: r.size_bytes, durationMs: r.duration_ms, status: r.status,
      createdAt: r.created_at, by: r.author, url: withUrl && r.status === 'ready' ? await this.storage.signDownload(r.storage_path) : null,
    };
  }
}
