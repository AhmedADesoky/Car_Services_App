import { Module } from '@nestjs/common';
import { Audit_Controller } from './Audit_Controller';

@Module({ controllers: [Audit_Controller] })
export class Audit_Module {}
