import { Public } from '../../Common/Auth/Access_Decorators';
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Db_Client } from '../../Common/Database/Db_Client';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Station_Lookup } from './Station_Lookup';

const MAX_UNUSED_DEVICES_PER_HOUR = 30;
const BIND_LOCK_TIMEOUT_MS = 2000;

const bindUnavailable = () =>
  new Api_Error(
    HttpStatus.SERVICE_UNAVAILABLE,
    'DEVICE_BIND_UNAVAILABLE',
    'Device binding is temporarily unavailable. Try again shortly.',
  );

/** Hold the station's quota lock through the count and insert. The count needs a fresh statement snapshot. */
export async function lockDeviceBinding(db: Pick<PoolClient, 'query'>, stationId: string): Promise<void> {
  const {
    rows: [settings],
  } = await db.query<{ milliseconds: number; isolation: string }>(`
    SELECT setting::int AS milliseconds, pg_catalog.current_setting('transaction_isolation') AS isolation
      FROM pg_catalog.pg_settings WHERE name = 'lock_timeout'`);
  if (settings?.isolation !== 'read committed') throw bindUnavailable();
  if (settings.milliseconds === 0 || settings.milliseconds > BIND_LOCK_TIMEOUT_MS) {
    await db.query("SELECT pg_catalog.set_config('lock_timeout', $1, true)", [`${BIND_LOCK_TIMEOUT_MS}ms`]);
  }
  await db.query(
    "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('station-device-bind:' || $1, 0))",
    [stationId],
  );
}

const Bind_Schema = z.object({
  stationCode: z.string().min(4).max(12),
  platform: z.enum(['android', 'ios']),
  model: z.string().max(100).optional(),
  osVersion: z.string().max(40).optional(),
  appVersion: z.string().max(40).optional(),
});

@Controller('devices')
export class Devices_Controller {
  constructor(private readonly db: Db_Client, private readonly stations: Station_Lookup) {}

  /** POST /v1/devices/bind - screen S1. Registers this phone to ONE station. */
  @Post('bind') @Public()
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async bind(@Body() body: unknown) {
    const input = parseBody(Bind_Schema, body);
    const station = await this.stations.findActive(input.stationCode);
    const device = await this.db
      .withTenant(station.id, async (db) => {
        await lockDeviceBinding(db, station.id);
        // Anti-spam: a station code is semi-public (QR), so cap devices that never signed in.
        const pending = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.devices
          WHERE tenant_id = $1 AND user_id IS NULL AND revoked_at IS NULL
            AND bound_at > statement_timestamp() - interval '1 hour'`,
          [station.id],
        );
        if (pending.rows[0].n >= MAX_UNUSED_DEVICES_PER_HOUR) {
          throw new Api_Error(
            HttpStatus.TOO_MANY_REQUESTS,
            'TOO_MANY_DEVICES',
            'Too many new devices, try again later',
          );
        }
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO app.devices (tenant_id, platform, model, os_version, app_version)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [station.id, input.platform, input.model ?? null, input.osVersion ?? null, input.appVersion ?? null],
        );
        return rows[0];
      })
      .catch((error: unknown) => {
        if ((error as { code?: string } | null)?.code === '55P03') throw bindUnavailable();
        throw error;
      });
    return {
      deviceId: device.id,
      stationCode: station.station_code,
      stationName: station.display_name,
      defaultLocale: station.default_locale,
    };
  }
}
