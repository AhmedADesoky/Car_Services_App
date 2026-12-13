import { Controller, HttpCode, HttpStatus, Inject, Injectable, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { Station_Ai } from '../Ai/Station_Ai';
import { Ai_Data_Donation, Face_Data_Consent_Controller } from '../Ai/Ai_Data_Donation';
import { Plate_Training, Plate_Training_Controller } from './Plate_Training';
import { Feature } from '../../Common/Plans/Plan_Features';

export const MAX_PLATE_IMAGE = 5 * 1024 * 1024;
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface Uploaded { buffer: Buffer; size: number; mimetype: string }
export interface Recognition {
  found: boolean; plateKey?: string | null; confidence?: number; detectorConfidence?: number; layout?: string; rawText?: string;
  corners?: number[][]; modelVersion: string; ms: number;
}

/** Talks to the PRIVATE Inference Service: the photo goes there and nowhere else (never stored, never logged). */
@Injectable()
export class Inference_Client {
  constructor(@Inject(APP_CONFIG) private readonly config: App_Config) {}

  get enabled() { return !!this.config.INFERENCE_URL && !!this.config.INFERENCE_KEY; }

  /** modelVersion = the station's own active package (phase 9, server reader only); null = platform package. */
  async recognizePlate(image: Buffer, tenantId: string, modelVersion: string | null = null): Promise<Recognition> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'INFERENCE_UNAVAILABLE', 'Server plate reading is not available. Type the plate instead.');
    let res: Response;
    try {
      res = await fetch(`${this.config.INFERENCE_URL}/plate/recognize`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-inference-key': this.config.INFERENCE_KEY!, 'x-tenant-id': tenantId,
          ...(modelVersion ? { 'x-model-version': modelVersion } : {}) },
        body: new Uint8Array(image),
        signal: AbortSignal.timeout(this.config.INFERENCE_TIMEOUT_MS),
      });
    } catch {
      throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'INFERENCE_UNAVAILABLE', 'Server plate reading did not answer in time. Type the plate instead.');
    }
    if (res.status === 422) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'IMAGE_INVALID', 'The photo could not be read');
    if (!res.ok) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'INFERENCE_UNAVAILABLE', 'Server plate reading failed. Type the plate instead.');
    return (await res.json()) as Recognition;
  }
}

/**
 * POST /v1/plates/recognize (multipart field "image") - the server fallback when the phone's model is not sure
 * (confidence < 0.85) or the phone has no model. JPEG / PNG only, max 5 MB (checked by size AND by the file's first
 * bytes, not by its declared type). Counts one AI scan against the plan; the worker then confirms the text with
 * POST /v1/plates/scans ranOn "server" (not counted twice).
 */
@Controller('plates')
export class Plates_Controller {
  constructor(private readonly db: Db_Client, private readonly inference: Inference_Client, private readonly ai: Station_Ai) {}

  @Post('recognize') @Requires('orders.create') @Feature('plate_scan') @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_PLATE_IMAGE, files: 1, fields: 2, parts: 3 } }))
  async recognize(@UploadedFile() file?: Uploaded) {
    if (!file?.buffer?.length) throw new Api_Error(HttpStatus.BAD_REQUEST, 'IMAGE_REQUIRED', 'Send the photo as the "image" field');
    if (file.size > MAX_PLATE_IMAGE) throw new Api_Error(HttpStatus.PAYLOAD_TOO_LARGE, 'IMAGE_TOO_LARGE', 'Photos up to 5 MB');
    const head = file.buffer.subarray(0, 8);
    if (!head.subarray(0, 3).equals(JPEG) && !head.equals(PNG)) {
      throw new Api_Error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'IMAGE_TYPE', 'JPEG or PNG photos only');
    }
    const ctx = currentTenant();
    const version = await this.db.inCurrentTenant((db) => this.ai.activeVersion(db));
    const result = await this.inference.recognizePlate(file.buffer, ctx.tenantId, version);
    file.buffer.fill(0);                                         // drop the frame as soon as it is read
    // counted only when the service really read the photo; over the plan limit the answer is refused (rolled back)
    const quota = await this.db.inCurrentTenant(async (db) => {
      const q = (await db.query<{ used: number; scan_limit: number | null }>(`SELECT * FROM app.consume_plate_scan()`)).rows[0];
      if (q.scan_limit !== null && q.used > q.scan_limit) {
        throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_REACHED', 'Monthly plate scans of your plan are used up. Type the plate instead.',
          [{ kind: 'plate_scans_month', used: q.used - 1, limit: q.scan_limit }]);
      }
      return q;
    });
    return { ...result, quota: { used: quota.used, limit: quota.scan_limit } };
  }
}

@Module({ controllers: [Plates_Controller, Plate_Training_Controller, Face_Data_Consent_Controller], providers: [Inference_Client, Plate_Training, Station_Ai, Ai_Data_Donation],
  exports: [Inference_Client, Plate_Training, Station_Ai, Ai_Data_Donation] })
export class Plates_Module {}
