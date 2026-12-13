import { Public } from '../../Common/Auth/Access_Decorators';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { z } from 'zod';
import { Db_Client } from '../../Common/Database/Db_Client';
import { logoUrl } from '../../Common/Storage/Station_Logo';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Station_Lookup } from './Station_Lookup';

const MAX_UNUSED_DEVICES_PER_HOUR = 30;

const Bind_Schema = z.object({
  stationCode: z.string().min(4).max(12),
  platform: z.enum(['android', 'ios']),
  model: z.string().max(100).optional(),
  osVersion: z.string().max(40).optional(),
  appVersion: z.string().max(40).optional(),
});

@Controller('devices')
export class Devices_Controller {
  constructor(private readonly db: Db_Client, private readonly stations: Station_Lookup, private readonly storage: Storage_Service) {}

  /**
   * GET /v1/devices/branding?stationCode= - what the sign-in screen shows before anyone signs in: the station's name
   * and a 15-minute link to its logo. A station code is semi-public (printed as a QR), and so is a shop's logo.
   */
  @Get('branding') @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async branding(@Query('stationCode') stationCode?: string) {
    const code = z.string().trim().min(4).max(12).regex(/^[A-Za-z0-9]+$/).safeParse(stationCode ?? '');
    if (!code.success) throw new Api_Error(HttpStatus.NOT_FOUND, 'STATION_NOT_FOUND', 'Station code not found');
    const station = await this.stations.findActive(code.data);
    return {
      stationName: station.display_name,
      logoUrl: await logoUrl(this.storage, station.logo_uri),
      logoUpdatedAt: station.logo_uri ? station.logo_updated_at : null,
    };
  }

  /** POST /v1/devices/bind - screen S1. Registers this phone to ONE station. */
  @Post('bind') @Public()
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async bind(@Body() body: unknown) {
    const input = parseBody(Bind_Schema, body);
    const station = await this.stations.findActive(input.stationCode);
    const device = await this.db.withTenant(station.id, async (db) => {
      // Anti-spam: a station code is semi-public (QR), so cap devices that never signed in.
      const pending = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.devices
          WHERE user_id IS NULL AND revoked_at IS NULL AND bound_at > now() - interval '1 hour'`,
      );
      if (pending.rows[0].n >= MAX_UNUSED_DEVICES_PER_HOUR) {
        throw new Api_Error(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_DEVICES', 'Too many new devices, try again later');
      }
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO app.devices (tenant_id, platform, model, os_version, app_version)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [station.id, input.platform, input.model ?? null, input.osVersion ?? null, input.appVersion ?? null],
      );
      return rows[0];
    });
    return {
      deviceId: device.id,
      stationCode: station.station_code,
      stationName: station.display_name,
      defaultLocale: station.default_locale,
      logoUrl: await logoUrl(this.storage, station.logo_uri),
      logoUpdatedAt: station.logo_uri ? station.logo_updated_at : null,
    };
  }
}
