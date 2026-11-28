import { Module } from '@nestjs/common';
import { Plan_Limits } from './Plan_Limits';

@Module({ providers: [Plan_Limits], exports: [Plan_Limits] })
export class Plans_Module {}
