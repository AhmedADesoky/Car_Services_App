import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Db_Client } from '../Database/Db_Client';
import { Outgoing_Message, sendMessage } from '../Messaging/Messaging';
import { Crypto_Service } from '../Security/Crypto_Service';

export type Outbox_Topic = 'message.send' | 'receipt.render' | 'push.send' | 'ai.notify';
const PURPOSE = 'outbox';
const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 60;

/**
 * Transactional outbox. A side effect (SMS, WhatsApp receipt, webhook...) is written as a row INSIDE the business
 * transaction: if the change rolls back, nothing is sent; if it commits, the relay delivers it - even after a crash.
 * Payloads hold phone numbers and codes, so they are encrypted with the station key and erased once delivered.
 */
@Injectable()
export class Outbox {
  constructor(private readonly crypto: Crypto_Service) {}

  async enqueue(db: PoolClient, tenantId: string, topic: Outbox_Topic, payload: unknown, dedupeKey?: string): Promise<void> {
    const sealed = await this.crypto.encrypt(db, tenantId, JSON.stringify(payload), PURPOSE);
    await db.query(
      `INSERT INTO app.outbox (tenant_id, topic, payload_enc, dedupe_key) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
      [tenantId, topic, sealed, dedupeKey ?? null]);
  }
}

type Handler = (payload: any) => Promise<void>;   // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Delivers outbox rows: claims a batch (SKIP LOCKED, so several API instances can run it), decrypts with the
 * station key, calls the topic handler, then marks done - or schedules a retry with exponential back-off
 * (10 s, 20 s, 40 s ... max 1 h). After 8 failed attempts the row is "dead" and visible to support.
 * Delivery is at-least-once: handlers must tolerate a rare duplicate (providers get the row id as their key).
 * Turn the background loop off with OUTBOX_RELAY=off (tests call drainOnce()).
 */
@Injectable()
export class Outbox_Relay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Outbox');
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastPurge = 0;
  private readonly handlers: Partial<Record<Outbox_Topic, Handler>> = {
    'message.send': (payload: Outgoing_Message) => sendMessage(payload),
  };

  /** Modules add their own delivery step (e.g. receipt.render). The payload arrives decrypted, with tenantId added. */
  register(topic: Outbox_Topic, handler: Handler): void {
    this.handlers[topic] = handler;
  }

  constructor(private readonly db: Db_Client, private readonly crypto: Crypto_Service) {}

  onModuleInit(): void {
    // tests run several apps in parallel on one database: a background relay would steal other suites' messages
    const fallback = process.env.NODE_ENV === 'test' ? 'off' : 'on';
    if ((process.env.OUTBOX_RELAY ?? fallback) === 'off') return;
    const every = Number(process.env.OUTBOX_POLL_MS ?? 2000);
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** For tests and tools: one pass (one station only when `tenantId` is given). Returns how many were delivered / failed. */
  async drainOnce(batch = 20, tenantId?: string): Promise<{ delivered: number; failed: number }> {
    const rows = await this.db.platformQuery<{ id: string; tenant_id: string; topic: Outbox_Topic; payload_enc: Buffer; attempts: number }>(
      tenantId ? `SELECT * FROM app.outbox_claim_station($3, $1, $2)` : `SELECT * FROM app.outbox_claim($1, $2)`,
      tenantId ? [batch, LEASE_SECONDS, tenantId] : [batch, LEASE_SECONDS]);
    let delivered = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const handler = this.handlers[row.topic];
        if (!handler) throw new Error(`no handler for topic ${row.topic}`);
        const payload = JSON.parse(await this.db.withTenant(row.tenant_id, (db) => this.crypto.decrypt(db, row.tenant_id, row.payload_enc, PURPOSE)));
        await handler({ ...payload, outboxId: row.id, tenantId: row.tenant_id });
        await this.db.platformQuery(`SELECT app.outbox_complete($1)`, [row.id]);
        delivered++;
      } catch (error) {
        failed++;
        const message = (error as Error).message ?? String(error);
        this.logger.warn(`delivery ${row.id} (${row.topic}) failed, attempt ${row.attempts}: ${message}`);
        await this.db.platformQuery(`SELECT app.outbox_fail($1, $2, $3)`, [row.id, message, MAX_ATTEMPTS]).catch(() => undefined);
      }
    }
    return { delivered, failed };
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.drainOnce();
      if (Date.now() - this.lastPurge > 3_600_000) {
        this.lastPurge = Date.now();
        await this.db.platformQuery(`SELECT * FROM app.purge_expired_security_rows()`);
        await this.db.platformQuery(`SELECT * FROM app.purge_attendance_rows()`);   // raw pings 90 days (PRV-02)
      }
    } catch (error) {
      this.logger.error(`relay pass failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
