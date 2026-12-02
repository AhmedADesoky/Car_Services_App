import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Any_User, Requires, Resource_Scope } from '../../Common/Auth/Access_Decorators';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Worker_Account_Controls } from './Worker_Account_Controls';
import {
  Directory_Query,
  requestedWorkerVersion,
  Worker_Job_Title,
  Worker_Language_Update,
  Workers_Directory,
} from './Workers_Directory';

const Worker_Parameters = z.object({ id: z.uuid() });
const Worker_Role = z.object({ roleId: z.uuid() }).strict();

@Controller()
export class Workers_Controller {
  constructor(
    private readonly directory: Workers_Directory,
    private readonly accounts: Worker_Account_Controls,
  ) {}

  @Get('workers')
  @Requires('workers.view')
  @Resource_Scope()
  @Header('Cache-Control', 'no-store')
  list(@Query() query: unknown) {
    return this.directory.list(parseBody(Directory_Query, query));
  }

  @Get('workers/:id')
  @Requires('workers.view')
  @Resource_Scope()
  @Header('Cache-Control', 'no-store')
  async detail(@Param() params: unknown, @Res({ passthrough: true }) response: Response) {
    const { id } = parseBody(Worker_Parameters, params);
    const { profile, version } = await this.directory.detail(id);
    response.setHeader('ETag', `"${version}"`);
    return profile;
  }

  @Patch('workers/:id')
  @Requires('workers.update')
  @Resource_Scope()
  @Header('Cache-Control', 'no-store')
  async updateJobTitle(
    @Param() params: unknown,
    @Headers('if-match') etag: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { id } = parseBody(Worker_Parameters, params);
    const { jobTitle } = parseBody(Worker_Job_Title, body);
    const edited = await this.directory.updateJobTitle(id, requestedWorkerVersion(etag), jobTitle);
    response.setHeader('ETag', `"${edited.version}"`);
    return edited;
  }

  @Post('workers/:id/role')
  @Requires('roles.manage')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  replaceRole(@Param() params: unknown, @Body() body: unknown) {
    const { id } = parseBody(Worker_Parameters, params);
    const { roleId } = parseBody(Worker_Role, body);
    return this.accounts.replaceRole(id, roleId);
  }

  @Get('workers/:id/devices')
  @Requires('workers.update')
  @Header('Cache-Control', 'no-store')
  devices(@Param() params: unknown) {
    const { id } = parseBody(Worker_Parameters, params);
    return this.accounts.listDevices(id);
  }

  @Delete('workers/:id/devices/:deviceId')
  @Requires('workers.update')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revokeDevice(@Param() params: unknown) {
    const { id, deviceId } = parseBody(Worker_Parameters.extend({ deviceId: z.uuid() }), params);
    await this.accounts.revokeDevice(id, deviceId);
  }

  @Get('me')
  @Any_User()
  @Header('Cache-Control', 'no-store')
  ownProfile() {
    return this.directory.ownProfile();
  }

  @Patch('me')
  @Any_User()
  @Header('Cache-Control', 'no-store')
  updateLanguage(@Body() body: unknown) {
    const { language } = parseBody(Worker_Language_Update, body);
    return this.directory.updateLanguage(language);
  }
}
