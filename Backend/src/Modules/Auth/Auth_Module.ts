import { Module } from '@nestjs/common';
import { Devices_Module } from '../Devices/Devices_Module';
import { Auth_Controller } from './Auth_Controller';
import { Auth_Service } from './Auth_Service';
import { Password_Reset_Service } from './Password_Reset_Service';

@Module({
  imports: [Devices_Module],
  controllers: [Auth_Controller],
  providers: [Auth_Service, Password_Reset_Service],
  exports: [Auth_Service, Password_Reset_Service],
})
export class Auth_Module {}
