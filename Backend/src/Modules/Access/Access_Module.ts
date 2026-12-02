import { Module } from '@nestjs/common';
import { Audit_Module } from '../../Common/Audit/Audit_Module';
import { Auth_Module } from '../Auth/Auth_Module';
import { Plans_Module } from '../Plans/Plans_Module';
import { Access_Controller } from './Access_Controller';
import { Station_Role_Assignments } from './Station_Role_Assignments';

@Module({
  imports: [Auth_Module, Plans_Module, Audit_Module],
  controllers: [Access_Controller],
  providers: [Station_Role_Assignments],
  exports: [Station_Role_Assignments],
})
export class Access_Module {}
