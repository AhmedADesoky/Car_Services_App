import { Module } from '@nestjs/common';
import { Common_Module } from './Common/Common_Module';
import { Access_Module } from './Modules/Access/Access_Module';
import { Auth_Module } from './Modules/Auth/Auth_Module';
import { Branches_Module } from './Modules/Branches/Branches_Module';
import { Catalog_Module } from './Modules/Catalog/Catalog_Module';
import { Devices_Module } from './Modules/Devices/Devices_Module';
import { Health_Module } from './Modules/Health/Health_Module';
import { Notifications_Module } from './Modules/Notifications/Notifications_Module';
import { Plans_Module } from './Modules/Plans/Plans_Module';
import { Assistant_Controller } from './Modules/Public/Assistant_Controller';
import { Public_Controller } from './Modules/Public/Public_Controller';
import { Settings_Module } from './Modules/Settings/Settings_Module';
import { Workers_Module } from './Modules/Workers/Workers_Module';

/**
 * Modular monolith (spec section 4.2). New modules (Workers, Branches, Attendance, Orders...)
 * are added under src/Modules/<Name>/ with <Name>_Module.ts, <Name>_Controller.ts, <Name>_Service.ts.
 */
@Module({
  imports: [
    Common_Module,
    Health_Module,
    Devices_Module,
    Auth_Module,
    Access_Module,
    Plans_Module,
    Branches_Module,
    Catalog_Module,
    Workers_Module,
    Settings_Module,
    Notifications_Module,
  ],
  controllers: [Public_Controller, Assistant_Controller],
})
export class App_Module {}
