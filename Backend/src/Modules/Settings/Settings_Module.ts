import { Module } from '@nestjs/common';
import { Audit_Module } from '../../Common/Audit/Audit_Module';
import { Settings_Controller } from './Settings_Controller';

@Module({ imports: [Audit_Module], controllers: [Settings_Controller] })
export class Settings_Module {}
