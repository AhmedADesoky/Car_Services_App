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
import { Ai_Data_Donation, DONATION_TEXT } from '../Ai/Ai_Data_Donation';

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
    const { rows } = await db.query<{ plate_training: boolean; text_version: string; set_at: Date; data_donation: boolean; donation_set_at: Date | null }>(
      `SELECT * FROM app.ai_consents`);
    return { plateTraining: rows[0]?.plate_training ?? false, textVersion: rows[0]?.text_version ?? CONSENT_VERSION, setAt: rows[0]?.set_at ?? null,
      dataDonation: rows[0]?.data_donation ?? false, donationTextVersion: DONATION_TEXT, donationSetAt: rows[0]?.donation_set_at ?? null };
  }

  async setConsent(db: PoolClient, on: boolean) {
    const ctx = currentTenant();
    await db.query(
      `INSERT INTO app.ai_consents (tenant_id, plate_training, text_version, set_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id) DO UPDATE SET plate_training = $2, text_version = $3, set_by = $4, set_at = now()`,
      [ctx.tenantId, on, CONSENT_VERSION, ctx.userId]);
    let removed = 0;
    if (!on) {
      // photos not exported yet are deleted and withdrawn; a training request not started yet is cancelled (phase 9)
      const { rows } = await db.query<{ storage_path: string }>(
        `UPDATE app.plate_training_samples SET withdrawn_at = now() WHERE exported_at IS NULL AND withdrawn_at IS NULL RETURNING storage_path`);
      await this.storage.remove(rows.map((r) => r.storage_path));
      removed = rows.length;
      await db.query(`UPDATE app.ai_training_jobs SET status = 'cancelled', finished_at = now(), error = 'consent switched off' WHERE status = 'queued'`);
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
  constructor(private readonly db: Db_Client, private readonly training: Plate_Training, private readonly donation: Ai_Data_Donation) {}

  @Get('ai-consent') @Any_User()
  get() {
    return this.db.inCurrentTenant((db) => this.training.consent(db));
  }

  @Put('ai-consent') @Requires('settings.manage')
  set(@Body() body: unknown) {
    const input = parseBody(z.object({
      plateTraining: z.boolean(), acceptText: z.literal(CONSENT_VERSION).optional(),
      dataDonation: z.boolean().optional(), acceptDonationText: z.literal(DONATION_TEXT).optional(),   // shared anonymised pool
    }).strict(), body);
    if (input.dataDonation && input.acceptDonationText !== DONATION_TEXT) {
      throw new Api_Error(HttpStatus.BAD_REQUEST, 'CONSENT_TEXT_REQUIRED', `Send acceptDonationText "${DONATION_TEXT}" after showing the donation text`);
    }
    return this.db.inCurrentTenant(async (db) => {
      const current = await this.training.consent(db);
      if (input.plateTraining !== current.plateTraining) {
        if (input.plateTraining && input.acceptText !== CONSENT_VERSION) {
          throw new Api_Error(HttpStatus.BAD_REQUEST, 'CONSENT_TEXT_REQUIRED', `Send acceptText "${CONSENT_VERSION}" after showing the consent text`);
        }
        await this.training.setConsent(db, input.plateTraining);
      }
      if (input.dataDonation !== undefined) await this.donation.setStationDonation(db, input.dataDonation);
      return this.training.consent(db);
    });
  }
}
