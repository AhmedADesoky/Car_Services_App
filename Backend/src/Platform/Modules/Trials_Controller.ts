import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Platform_Requires } from '../Common/Platform_Decorators';
import { Trials_Service } from './Trials_Service';

const features = z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).max(40);
const reason = z.string().trim().min(3).max(500);

const Trial_Schema = z.object({
  days: z.number().int().min(1).max(180).optional(),
  endsAt: z.string().datetime({ offset: true }).optional(),
  graceDays: z.number().int().min(0).max(30).optional(),
  features: features.optional(),
  reason,
}).strict().refine((v) => !(v.days !== undefined && v.endsAt), { message: 'Send days or endsAt, not both' });

const End_Schema = z.object({
  to: z.enum(['free', 'paid']),
  planCode: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,29}$/).optional(),
  features: features.optional(),
  reason,
}).strict();

/** Admin Console "Trial & plan" panel. Every change needs a reason and is in the company audit log. */
@Controller('stations')
export class Trials_Controller {
  constructor(private readonly trials: Trials_Service) {}

  @Get(':id/trial') @Platform_Requires('stations.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.trials.get(id);
  }

  /** Start, extend or shorten a trial; change the grace period or the features the station tries. */
  @Post(':id/trial') @HttpCode(200) @Platform_Requires('stations.update')
  set(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.trials.setTrial(id, parseBody(Trial_Schema, body));
  }

  /** End the trial now: to the Free plan, or convert to a paid plan. */
  @Post(':id/trial/end') @HttpCode(200) @Platform_Requires('stations.update')
  end(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.trials.endTrial(id, parseBody(End_Schema, body));
  }
}
