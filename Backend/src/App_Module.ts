import { Billing_Module } from './Modules/Billing/Billing_Controller';
import { Module } from '@nestjs/common';
import { Common_Module } from './Common/Common_Module';
import { Access_Module } from './Modules/Access/Access_Module';
import { Attendance_Module } from './Modules/Attendance/Attendance_Controller';
import { Audit_Module } from './Modules/Audit/Audit_Module';
import { Catalog_Module } from './Modules/Catalog/Catalog_Module';
import { Checkout_Module } from './Modules/Checkout/Checkout_Controller';
import { Plates_Module } from './Modules/Plates/Plates_Controller';
import { Ai_Module } from './Modules/Ai/Ai_Module';
import { Orders_Module } from './Modules/Orders/Orders_Module';
import { Customers_Module } from './Modules/Customers/Customers_Module';
import { Auth_Module } from './Modules/Auth/Auth_Module';
import { Devices_Module } from './Modules/Devices/Devices_Module';
import { Money_Module } from './Modules/Money/Money_Controller';
import { Exports_Module } from './Modules/Exports/Exports_Controller';
import { System_Module } from './Modules/System/System_Controller';
import { Health_Module } from './Modules/Health/Health_Module';
import { Assistant_Controller } from './Modules/Public/Assistant_Controller';
import { Public_Controller } from './Modules/Public/Public_Controller';
import { Station_Module } from './Modules/Station/Station_Module';
import { Workers_Module } from './Modules/Workers/Workers_Module';

/**
 * Modular monolith (spec section 4.2). New modules (Workers, Branches, Attendance, Orders...)
 * are added under src/Modules/<Name>/ with <Name>_Module.ts, <Name>_Controller.ts, <Name>_Service.ts.
 */
@Module({
  imports: [Common_Module, Health_Module, Devices_Module, Auth_Module, Access_Module, Audit_Module, Station_Module, Workers_Module, Catalog_Module, Customers_Module, Orders_Module, Plates_Module, Checkout_Module, Attendance_Module, Money_Module, Exports_Module, System_Module, Ai_Module, Billing_Module],
  controllers: [Public_Controller, Assistant_Controller],
})
export class App_Module {}
