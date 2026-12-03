import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Station_Audit } from './Audit/Station_Audit';
import { FACE_ANALYZER, Face_Analyzer } from './Face/Face_Analyzer';
import { Ledger_Service } from './Ledger/Ledger_Service';
import { Storage_Service } from './Storage/Storage_Service';
import { APP_CONFIG, loadConfig } from './Config/App_Config';
import { Db_Client } from './Database/Db_Client';
import { Station_Access_Guard } from './Auth/Tenant_Context_Guard';
import { Idempotency_Interceptor } from './Idempotency/Idempotency_Interceptor';
import { Outbox, Outbox_Relay } from './Outbox/Outbox';
import { Notifier } from './Notify/Notifier';
import { Push_Sender } from './Notify/Push_Sender';
import { Plan_Limits } from './Plans/Plan_Limits';
import { Crypto_Service } from './Security/Crypto_Service';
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
    // Default: 120 requests / minute per IP. Sensitive routes set stricter limits with @Throttle.
    // TODO(P1): Redis storage so limits are shared by all API instances, plus per-tenant quotas.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
  ],
  providers: [
    Storage_Service,
    { provide: APP_CONFIG, useValue: config },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // default-deny access guard for every station route (see Access_Decorators)
    { provide: APP_GUARD, useClass: Station_Access_Guard },
    // duplicate-request store: runs after the guards, so it knows the station and user (#3)
    { provide: APP_INTERCEPTOR, useClass: Idempotency_Interceptor },
    Db_Client,
    Secret_Box,          // legacy 2FA ciphertexts only (read path); new secrets use Crypto_Service
    Crypto_Service,
    Station_Audit,
    Outbox,
    Outbox_Relay,
    Notifier,
    Push_Sender,
    Plan_Limits,
    Face_Analyzer,
    { provide: FACE_ANALYZER, useExisting: Face_Analyzer },
    Ledger_Service,
  ],
  exports: [APP_CONFIG, Db_Client, Secret_Box, Crypto_Service, Station_Audit, Outbox, Outbox_Relay, Plan_Limits, Storage_Service, JwtModule, FACE_ANALYZER, Ledger_Service, Notifier],
})
export class Common_Module {}
