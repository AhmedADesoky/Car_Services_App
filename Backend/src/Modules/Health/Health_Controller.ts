import { Public } from '../../Common/Auth/Access_Decorators';
import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';

@Controller()
export class Health_Controller {
  constructor(private readonly db: Db_Client) {}

  /** GET /v1/health - used by the apps on start and by uptime checks. */
  @Get('health') @Public()
  @HttpCode(200)
  async health(): Promise<{ status: string; db: string; time: string }> {
    let db = 'up';
    try {
      await this.db.platformQuery('SELECT 1');
    } catch {
      db = 'down';
    }
    return { status: db === 'up' ? 'ok' : 'degraded', db, time: new Date().toISOString() };
  }

  @Get('ready') @Public()
  async readiness(): Promise<{ status: string; db: string; time: string }> {
    const health = await this.health();
    if (health.db !== 'up') {
      throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable');
    }
    return health;
  }
}
