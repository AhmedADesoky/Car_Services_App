import { Body, Controller, Get, HttpStatus, Injectable, Put } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

export const CONSENT_VERSION = 'plate-training-v1';

/**
 * Pilot capture of real Kuwaiti plates (phase 4). ONLY when the station owner has switched on the written consent
 * (text version CONSENT_VERSION): after a worker CONFIRMS a scanned plate, the phone uploads that one frame to
 * tenants/<station>/plate_training/<id>.jpg with a signed URL. The label is the plate the worker confirmed. Switching
 * the consent off deletes every photo not exported yet; the export tool skips stations without consent.
 */
@Injectable()
export class Plate_Training {
  constructor(private readonly storage: Storage_Service, private readonly audit: Station_Audit) {}

  async consent(db: PoolClient) {
    const { rows } = await db.query<{ plate_training: boolean; text_version: string; set_at: Date }>(`SELECT * FROM app.ai_consents`);
    return { plateTraining: rows[0]?.plate_training ?? false, textVersion: rows[0]?.text_version ?? CONSENT_VERSION, setAt: rows[0]?.set_at ?? null };
  }

  async setConsent(db: PoolClient, on: boolean) {
    const ctx = currentTenant();
    await db.query(
      `INSERT INTO app.ai_consents (tenant_id, plate_training, text_version, set_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id) DO UPDATE SET plate_training = $2, text_version = $3, set_by = $4, set_at = now()`,
      [ctx.tenantId, on, CONSENT_VERSION, ctx.userId]);
    let removed = 0;
    if (!on) {
      const { rows } = await db.query<{ storage_path: string }>(`SELECT storage_path FROM app.plate_training_samples WHERE exported_at IS NULL`);
      await this.storage.remove(rows.map((r) => r.storage_path));
      removed = rows.length;
    }
    await this.audit.record(db, ctx.tenantId, { action: on ? 'ai.plate_training.consent_on' : 'ai.plate_training.consent_off', targetType: 'station',
      targetId: ctx.tenantId, details: { textVersion: CONSENT_VERSION, removedPhotos: removed } });
    return this.consent(db);
  }

  /** Called by POST /plates/scans when the phone has the photo: a signed upload URL, or null without consent. */
  async offerUpload(db: PoolClient, scanId: string, plateKey: string, predicted: string | null, ranOn: string) {
    const ctx = currentTenant();
    const consent = await this.consent(db);
    if (!consent.plateTraining || !this.storage.enabled) return null;
    const path = `tenants/${ctx.tenantId}/plate_training/${scanId}.jpg`;   // built by the server from the JWT station, never sent by the phone
    const { rows: [s] } = await db.query<{ id: string }>(
      `INSERT INTO app.plate_training_samples (tenant_id, scan_id, plate_key, predicted, ran_on, storage_path, consent_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ctx.tenantId, scanId, plateKey, predicted, ranOn, path, CONSENT_VERSION]);
    return { sampleId: s.id, uploadUrl: await this.storage.signUpload(path), contentType: 'image/jpeg' };
  }
}

/** GET/PUT /v1/station/ai-consent - the owner's switch for sharing plate photos for model training. */
@Controller('station')
export class Plate_Training_Controller {
  constructor(private readonly db: Db_Client, private readonly training: Plate_Training) {}

  @Get('ai-consent') @Any_User()
  get() {
    return this.db.inCurrentTenant((db) => this.training.consent(db));
  }

  @Put('ai-consent') @Requires('settings.manage')
  set(@Body() body: unknown) {
    const input = parseBody(z.object({ plateTraining: z.boolean(), acceptText: z.literal(CONSENT_VERSION).optional() }).strict(), body);
    if (input.plateTraining && input.acceptText !== CONSENT_VERSION) {
      throw new Api_Error(HttpStatus.BAD_REQUEST, 'CONSENT_TEXT_REQUIRED', `Send acceptText "${CONSENT_VERSION}" after showing the consent text`);
    }
    return this.db.inCurrentTenant((db) => this.training.setConsent(db, input.plateTraining));
  }
}
