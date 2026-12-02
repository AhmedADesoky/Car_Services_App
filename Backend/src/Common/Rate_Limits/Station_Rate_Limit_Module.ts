import { Module } from '@nestjs/common';
import { Station_Throttle_Storage } from './Station_Throttle_Storage';

@Module({ providers: [Station_Throttle_Storage], exports: [Station_Throttle_Storage] })
export class Station_Rate_Limit_Module {}
