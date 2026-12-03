import { Module } from '@nestjs/common';
import { Customers_Controller } from './Customers_Controller';
import { Customers_Service } from './Customers_Service';
import { Plates_Module } from '../Plates/Plates_Controller';

@Module({ imports: [Plates_Module], controllers: [Customers_Controller], providers: [Customers_Service], exports: [Customers_Service] })
export class Customers_Module {}
