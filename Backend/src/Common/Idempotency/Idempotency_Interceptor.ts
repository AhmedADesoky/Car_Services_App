import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, Logger, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import { performance } from 'perf_hooks';
import { Db_Client } from '../Database/Db_Client';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { canonicalJson, sha256Hex } from '../Security/Hash_Chain';
import { tenantStore } from '../Tenant_Context/Tenant_Store';

export const IDEMPOTENT_REQUIRED = 'idempotency:required';
/** The route refuses writes without an Idempotency-Key header (money, orders, receipts...). */
export const Idempotent = () => SetMetadata(IDEMPOTENT_REQUIRED, true);

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

interface Stored { user_id: string; request_hash: string; status: string; response_status: number | null; response_body: unknown }
interface Stored_Error { error: { code: string; detail: string; errors?: unknown[] } }

/**
 * Duplicate-request store (#3). The apps send `Idempotency-Key: <uuid>` on every write; a retry after a timeout,
 * a double tap or an offline replay must never create a second order / payment / receipt.
 *
 * How: the key row, the business change and the final response are written in ONE transaction
 * (Db_Client.requestTransaction). So a committed key always carries its answer:
 *   - same key again (any time in 24 h)  -> the stored answer is replayed, header Idempotent-Replayed: true
 *   - same key while the first is running -> the database makes the second wait, then it gets the replay
 *   - same key with a different body/user -> 422 IDEMPOTENCY_KEY_REUSED
 *   - 4xx answers are stored too (same answer on retry); 5xx / crashes store nothing, so a retry runs again.
 * Signed-in station routes only; @Public routes ignore the header.
 */
@Injectable()
export class Idempotency_Interceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(private readonly db: Db_Client, private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    if (!WRITE_METHODS.has(request.method)) return next.handle();
    const required = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_REQUIRED, [context.getHandler(), context.getClass()]);
    const key = request.header('idempotency-key');
    const tenant = tenantStore.getStore()?.context;
    if (!key) {
      if (required) throw new Api_Error(HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_REQUIRED', 'This action needs an Idempotency-Key header');
      return next.handle();
    }
    if (!tenant) return next.handle();                       // public route: header ignored
    if (!KEY_RE.test(key)) throw new Api_Error(HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 8-128 letters, digits or - _ . :');
    return from(this.run(context, next, key, tenant.tenantId, tenant.userId));
  }

  private async run(context: ExecutionContext, next: CallHandler, key: string, tenantId: string, userId: string): Promise<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const path = request.originalUrl.split('?')[0];
    const requestHash = sha256Hex(canonicalJson({ method: request.method, url: request.originalUrl, body: request.body ?? null }));
    let overheadMs = 0;
    let outcome: { replay: Stored } | { body: unknown };

    try {
      outcome = await this.db.requestTransaction(tenantId, async (db) => {
        const t0 = performance.now();
        // Waits if another request holds the same key, until it commits (-> conflict) or rolls back (-> we own it).
        const claimed = await db.query(
          `INSERT INTO app.idempotency_keys (tenant_id, key, user_id, method, path, request_hash)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, key) DO NOTHING`,
          [tenantId, key, userId, request.method, path, requestHash]);
        if (!claimed.rowCount) {
          const { rows: [stored] } = await db.query<Stored>(
            `SELECT user_id, request_hash, status, response_status, response_body FROM app.idempotency_keys WHERE tenant_id = $1 AND key = $2`,
            [tenantId, key]);
          overheadMs += performance.now() - t0;
          return { replay: stored };
        }
        overheadMs += performance.now() - t0;

        const body = await lastValueFrom(next.handle(), { defaultValue: undefined });
        const t1 = performance.now();
        await db.query(
          `UPDATE app.idempotency_keys SET status = 'done', response_status = $3, response_body = $4 WHERE tenant_id = $1 AND key = $2`,
          [tenantId, key, response.statusCode || 200, JSON.stringify({ body: body ?? null })]);
        overheadMs += performance.now() - t1;
        return { body };
      });
    } catch (error) {
      // The business change was rolled back. Keep the ANSWER for client errors so a retry gets the same answer.
      const status = error instanceof HttpException ? error.getStatus() : 500;
      if (status >= 400 && status < 500 && !(error instanceof Api_Error && error.code.startsWith('IDEMPOTENCY_'))) {
        const stored: Stored_Error = {
          error: error instanceof Api_Error
            ? { code: error.code, detail: error.message, errors: error.errors }
            : { code: HttpStatus[status] ?? 'HTTP_ERROR', detail: (error as Error).message },
        };
        await this.db.withTenant(tenantId, (db) => db.query(
          `INSERT INTO app.idempotency_keys (tenant_id, key, user_id, method, path, request_hash, status, response_status, response_body)
           VALUES ($1,$2,$3,$4,$5,$6,'done',$7,$8) ON CONFLICT (tenant_id, key) DO NOTHING`,
          [tenantId, key, userId, request.method, path, requestHash, status, JSON.stringify(stored)])).catch((e) =>
          this.logger.warn(`could not store the error answer: ${(e as Error).message}`));
      }
      throw error;
    } finally {
      if (overheadMs > 25) this.logger.warn(`idempotency overhead ${overheadMs.toFixed(1)} ms on ${request.method} ${path}`);
      if (!response.headersSent) response.setHeader('X-Idempotency-Overhead-Ms', overheadMs.toFixed(2));
    }

    if ('replay' in outcome) return this.replay(outcome.replay, requestHash, userId, response);
    response.setHeader('Idempotent-Replayed', 'false');
    return outcome.body;
  }

  private replay(stored: Stored, requestHash: string, userId: string, response: Response): unknown {
    if (stored.user_id !== userId || stored.request_hash !== requestHash) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    if (stored.status !== 'done') {
      throw new Api_Error(HttpStatus.CONFLICT, 'IDEMPOTENCY_IN_PROGRESS', 'The same request is still running, retry shortly');
    }
    response.setHeader('Idempotent-Replayed', 'true');
    const saved = stored.response_body as { body?: unknown } & Partial<Stored_Error>;
    if (saved?.error) {
      throw new Api_Error(stored.response_status ?? HttpStatus.BAD_REQUEST, saved.error.code, saved.error.detail, saved.error.errors);
    }
    return saved?.body ?? undefined;
  }
}
