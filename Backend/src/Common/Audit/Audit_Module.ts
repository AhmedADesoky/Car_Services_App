import { Module } from '@nestjs/common';
import { Audit_Service } from './Audit_Service';

@Module({ providers: [Audit_Service], exports: [Audit_Service] })
export class Audit_Module {}
