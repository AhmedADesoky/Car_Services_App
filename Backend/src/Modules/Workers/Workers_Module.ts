import { Module } from '@nestjs/common';
import { Auth_Module } from '../Auth/Auth_Module';
import { Face_Service } from './Face_Service';
import { Workers_Controller } from './Workers_Controller';
import { Workers_Service } from './Workers_Service';

@Module({
  imports: [Auth_Module],
  controllers: [Workers_Controller],
  providers: [Workers_Service, Face_Service],
  exports: [Workers_Service, Face_Service],
})
export class Workers_Module {}
