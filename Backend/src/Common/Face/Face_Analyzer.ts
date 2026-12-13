import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { Api_Error } from '../Errors/Problem_Json_Filter';

/** What the private Inference Service answers for one camera burst (POST /face/analyze). */
export interface Face_Frame_Result {
  faces: number;
  found: boolean;
  box: number[] | null;
  detector_score: number;
  yaw: number | null;
  roll_deg: number | null;
  eye_px: number | null;
  quality_ok: boolean;
  quality_reasons: string[];
  sharpness: number | null;
  light: number | null;
  live_luma: number | null;
  live_sharpness: number | null;
  live_gates_ok: boolean;
  spoof_score: number | null;
  embedding?: number[] | null;
  /** 256 px face crop (base64 JPEG), only when asked for a worker who agreed to donate training data. */
  crop?: string | null;
}
export interface Face_Analysis {
  frames: Face_Frame_Result[];
  liveness: { outcome: 'accept' | 'retry' | 'reject'; reason: string | null; spoofScore?: number; framesScored?: number };
  versions: { face: string; liveness: string; livenessReleaseReady: boolean; livenessProductionReady?: boolean; livenessApproved?: boolean };
  thresholds: { faceMatch: number; livenessAcceptBelow: number; livenessRejectAt: number; frontalMax: number; turnMin: number };
  ms: number;
}

export const FACE_ANALYZER = Symbol('FACE_ANALYZER');
export interface Face_Analyzer_Port {
  readonly enabled: boolean;
  analyze(frames: Buffer[], tenantId: string, opts?: { crops?: boolean }): Promise<Face_Analysis>;
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_FACE_FRAME = 2 * 1024 * 1024;

/** Every frame must really be a JPEG / PNG (first bytes, not the declared type) and at most 2 MB. */
export function checkFaceFrames(frames: Buffer[], min: number, max: number): void {
  if (frames.length < min || frames.length > max) {
    throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FACE_FRAMES', `Send ${min} to ${max} camera frames`);
  }
  for (const f of frames) {
    if (f.length > MAX_FACE_FRAME) throw new Api_Error(HttpStatus.PAYLOAD_TOO_LARGE, 'IMAGE_TOO_LARGE', 'Each frame up to 2 MB');
    if (!f.subarray(0, 3).equals(JPEG) && !f.subarray(0, 8).equals(PNG)) {
      throw new Api_Error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'IMAGE_TYPE', 'JPEG or PNG frames only');
    }
  }
}

/**
 * Sends the frames of one check-in (or enrolment) to the PRIVATE Inference Service and gets back the numbers. Frames
 * exist only in memory for the length of the request: never stored, never logged. Embeddings come back to the API only
 * (the stored template never leaves the API, and is never sent to the phone).
 */
@Injectable()
export class Face_Analyzer implements Face_Analyzer_Port {
  constructor(@Inject(APP_CONFIG) private readonly config: App_Config) {}

  get enabled() { return !!this.config.INFERENCE_URL && !!this.config.INFERENCE_KEY; }

  async analyze(frames: Buffer[], tenantId: string, opts?: { crops?: boolean }): Promise<Face_Analysis> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'FACE_SERVICE_UNAVAILABLE', 'Face check is not available right now. Ask your manager to check you in.');
    let res: Response;
    try {
      res = await fetch(`${this.config.INFERENCE_URL}/face/analyze`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-inference-key': this.config.INFERENCE_KEY!, 'x-tenant-id': tenantId },
        body: JSON.stringify({ frames: frames.map((f) => f.toString('base64')), embeddings: true, crops: opts?.crops === true }),
        signal: AbortSignal.timeout(this.config.FACE_TIMEOUT_MS),
      });
    } catch {
      throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'FACE_SERVICE_UNAVAILABLE', 'Face check did not answer in time. Try again.');
    }
    if (res.status === 422 || res.status === 415 || res.status === 400) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'IMAGE_INVALID', 'The camera frames could not be read');
    }
    if (!res.ok) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'FACE_SERVICE_UNAVAILABLE', 'Face check failed. Try again.');
    return (await res.json()) as Face_Analysis;
  }
}
