import { Module } from '@nestjs/common';
import { Audit_Module } from '../../Common/Audit/Audit_Module';
import { Access_Module } from '../Access/Access_Module';
import { Auth_Module } from '../Auth/Auth_Module';
import { Worker_Account_Controls } from './Worker_Account_Controls';
import { Workers_Controller } from './Workers_Controller';
import { Workers_Directory } from './Workers_Directory';

@Module({
  imports: [Access_Module, Auth_Module, Audit_Module],
  controllers: [Workers_Controller],
  providers: [Workers_Directory, Worker_Account_Controls],
})
export class Workers_Module {}
