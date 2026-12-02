import { Module } from '@nestjs/common';
import { Notifications_Controller } from './Notifications_Controller';

@Module({ controllers: [Notifications_Controller] })
export class Notifications_Module {}
