import { Module } from '@nestjs/common';
import { Plates_Module } from '../Plates/Plates_Controller';
import { Internal_Ai_Controller, Station_Ai_Controller } from './Station_Ai';

/** Phase 9 routes. The Station_Ai service itself lives in Plates_Module (the plate reader routes by it). */
@Module({ imports: [Plates_Module], controllers: [Station_Ai_Controller, Internal_Ai_Controller] })
export class Ai_Module {}
