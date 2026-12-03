import { Module } from '@nestjs/common';
import { Catalog_Module } from '../Catalog/Catalog_Module';
import { Branches_Controller } from './Branches_Controller';
import { Station_Controller } from './Station_Controller';

@Module({ imports: [Catalog_Module], controllers: [Station_Controller, Branches_Controller] })
export class Station_Module {}
