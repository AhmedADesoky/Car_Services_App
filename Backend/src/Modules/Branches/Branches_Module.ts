import { Module } from '@nestjs/common';
import { Audit_Module } from '../../Common/Audit/Audit_Module';
import { Branches_Controller } from './Branches_Controller';

@Module({ imports: [Audit_Module], controllers: [Branches_Controller] })
export class Branches_Module {}
