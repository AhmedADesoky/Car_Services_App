import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_CONFIG, loadConfig } from './Config/App_Config';
import { Db_Client } from './Database/Db_Client';
import { Station_Signed_Requests } from './Auth/Station_Signed_Requests';
import { Station_Access_Guard } from './Auth/Tenant_Context_Guard';
import { Station_Ip_Guard, Station_Rate_Limit } from './Rate_Limits/Station_Rate_Limit';
import { Station_Rate_Limit_Module } from './Rate_Limits/Station_Rate_Limit_Module';
import { Station_Throttle_Storage } from './Rate_Limits/Station_Throttle_Storage';
import { Secret_Box } from './Security/Secret_Box';

const config = loadConfig();

@Global()
@Module({
  imports: [
    JwtModule.register({
      secret: config.JWT_ACCESS_SECRET,
      signOptions: { expiresIn: config.JWT_ACCESS_TTL_SECONDS, issuer: 'car-services-api', algorithm: 'HS256' },
      verifyOptions: { issuer: 'car-services-api', algorithms: ['HS256'] },
    }),
    Station_Rate_Limit_Module,
    ThrottlerModule.forRootAsync({
      imports: [Station_Rate_Limit_Module],
      inject: [Station_Throttle_Storage],
      useFactory: (storage: Station_Throttle_Storage) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
        storage,
      }),
    }),
  ],
  providers: [
    { provide: APP_CONFIG, useValue: config },
    { provide: APP_GUARD, useClass: Station_Ip_Guard },
    // default-deny access guard for every station route (see Access_Decorators)
    { provide: APP_GUARD, useClass: Station_Access_Guard },
    Db_Client,
    Station_Rate_Limit,
    Station_Signed_Requests,
    Secret_Box,
  ],
  exports: [APP_CONFIG, Db_Client, Secret_Box, JwtModule],
})
export class Common_Module {}
