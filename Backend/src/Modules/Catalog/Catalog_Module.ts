import { Module } from '@nestjs/common';
import { Catalog_Service } from './Catalog_Service';

@Module({ providers: [Catalog_Service], exports: [Catalog_Service] })
export class Catalog_Module {}
