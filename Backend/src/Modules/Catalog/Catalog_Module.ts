import { Module } from '@nestjs/common';
import { Catalog_Controller } from './Catalog_Controller';
import { Catalog_Service } from './Catalog_Service';

@Module({ controllers: [Catalog_Controller], providers: [Catalog_Service], exports: [Catalog_Service] })
export class Catalog_Module {}
