import { Module } from '@nestjs/common';
import { Catalog_Module } from '../Catalog/Catalog_Module';
import { Customers_Module } from '../Customers/Customers_Module';
import { Orders_Controller } from './Orders_Controller';
import { Order_Attachments } from './Order_Attachments';
import { Orders_Service } from './Orders_Service';

@Module({ imports: [Catalog_Module, Customers_Module], controllers: [Orders_Controller], providers: [Orders_Service, Order_Attachments], exports: [Orders_Service] })
export class Orders_Module {}
