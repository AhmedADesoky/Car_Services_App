import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { Api_Error } from '../Errors/Problem_Json_Filter';

/** One private bucket for all station files; every path starts with tenants/<tenant id>/ (never from the client). */
export const STATION_BUCKET = 'station-files';
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_TYPES: Record<string, string[]> = {
  photo: ['image/jpeg', 'image/png'],
  voice: ['audio/mp4', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/webm'],
  document: ['application/pdf'],                        // receipt PDFs: written by the server only
};
export const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'application/pdf': 'pdf',
};

/**
 * Second private bucket: per-station trained model packages (phase 9) at tenants/<id>/models/plate/<version>/.
 * Written only by the Admin API after validation; read only by the Inference Service through short signed URLs.
 */
export const MODEL_BUCKET = 'station-models';
export const MAX_MODEL_FILE_BYTES = 40 * 1024 * 1024;

/**
 * Third private bucket: the company's anonymised AI training-data pool (admin console "Data" page). JPEG only, 2 MB.
 * staging/liveness/<id>.jpg = donated face crops waiting for collection; plate/<id>.jpg, liveness/<id>.jpg = the pool.
 */
export const DATA_BUCKET = 'ai-data';
export const MAX_DATA_FILE_BYTES = 2 * 1024 * 1024;

export interface Stored_Object { size: number; mimetype: string }

/**
 * Supabase Storage through its REST API with the SERVER key (never sent to the apps). Phones upload and download only
 * with short-lived signed URLs for one exact path. The bucket itself enforces the 5 MB limit and the allowed types,
 * so a signed URL cannot be used to upload something else; the API checks the stored object again on confirm.
 */
@Injectable()
export class Storage_Service {
  constructor(@Inject(APP_CONFIG) private readonly config: App_Config) {}

  get enabled() { return !!this.config.SUPABASE_URL && !!this.config.SUPABASE_SECRET_KEY; }

  private async call(method: string, path: string, body?: unknown) {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const key = this.config.SUPABASE_SECRET_KEY!;
    const res = await fetch(`${this.config.SUPABASE_URL}/storage/v1${path}`, {
      method, headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** Creates (or corrects) the private bucket with its size + type limits. Run by Db_Migrate. */
  async ensureBucket(): Promise<string> {
    const settings = { public: false, file_size_limit: MAX_FILE_BYTES, allowed_mime_types: Object.values(ALLOWED_TYPES).flat() };
    const created = await this.call('POST', '/bucket', { id: STATION_BUCKET, name: STATION_BUCKET, ...settings });
    if (created.status === 200) return 'created';
    const updated = await this.call('PUT', `/bucket/${STATION_BUCKET}`, settings);
    if (updated.status !== 200) throw new Error(`storage bucket: ${created.status} / ${updated.status}`);
    return 'updated';
  }

  /** The model-package bucket (private, octet-stream / json only, 40 MB a file). Run by Db_Migrate. */
  async ensureModelBucket(): Promise<string> {
    const settings = { public: false, file_size_limit: MAX_MODEL_FILE_BYTES, allowed_mime_types: ['application/octet-stream', 'application/json'] };
    const created = await this.call('POST', '/bucket', { id: MODEL_BUCKET, name: MODEL_BUCKET, ...settings });
    if (created.status === 200) return 'created';
    const updated = await this.call('PUT', `/bucket/${MODEL_BUCKET}`, settings);
    if (updated.status !== 200) throw new Error(`model bucket: ${created.status} / ${updated.status}`);
    return 'updated';
  }

  /** The training-data pool bucket (private, JPEG only). Run by Db_Migrate. */
  async ensureDataBucket(): Promise<string> {
    const settings = { public: false, file_size_limit: MAX_DATA_FILE_BYTES, allowed_mime_types: ['image/jpeg'] };
    const created = await this.call('POST', '/bucket', { id: DATA_BUCKET, name: DATA_BUCKET, ...settings });
    if (created.status === 200) return 'created';
    const updated = await this.call('PUT', `/bucket/${DATA_BUCKET}`, settings);
    if (updated.status !== 200) throw new Error(`data bucket: ${created.status} / ${updated.status}`);
    return 'updated';
  }

  /** Server-side JPEG write into the data pool bucket (never overwrites). */
  async uploadData(path: string, bytes: Buffer): Promise<void> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const key = this.config.SUPABASE_SECRET_KEY!;
    const res = await fetch(`${this.config.SUPABASE_URL}/storage/v1/object/${DATA_BUCKET}/${path}`, {
      method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'image/jpeg', 'x-upsert': 'false' },
      body: new Uint8Array(bytes), signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`data upload ${res.status}: ${(await res.text()).slice(0, 120)}`);
  }

  async signDataDownload(path: string, seconds = 300): Promise<string | null> {
    const r = await this.call('POST', `/object/sign/${DATA_BUCKET}/${path}`, { expiresIn: seconds });
    return r.status === 200 && r.body?.signedURL ? `${this.config.SUPABASE_URL}/storage/v1${r.body.signedURL}` : null;
  }

  async removeData(paths: string[]): Promise<void> {
    for (let i = 0; i < paths.length; i += 500) await this.call('DELETE', `/object/${DATA_BUCKET}`, { prefixes: paths.slice(i, i + 500) });
  }

  /** Server-side read of one object (training bundle: the Admin API reads a station's sample photos). */
  async download(path: string, bucket = STATION_BUCKET): Promise<Buffer | null> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const key = this.config.SUPABASE_SECRET_KEY!;
    const res = await fetch(`${this.config.SUPABASE_URL}/storage/v1/object/${bucket}/${path}`, {
      headers: { apikey: key, authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000),
    });
    if (res.status === 400 || res.status === 404) return null;
    if (!res.ok) throw new Error(`storage download ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Server-side write into the model bucket (never overwrites: a version is immutable once stored). */
  async uploadModelFile(path: string, bytes: Buffer, contentType: 'application/octet-stream' | 'application/json'): Promise<void> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const key = this.config.SUPABASE_SECRET_KEY!;
    const res = await fetch(`${this.config.SUPABASE_URL}/storage/v1/object/${MODEL_BUCKET}/${path}`, {
      method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': contentType, 'x-upsert': 'false' },
      body: new Uint8Array(bytes), signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`model upload ${res.status}: ${(await res.text()).slice(0, 120)}`);
  }

  async signModelDownload(path: string, seconds = 300): Promise<string | null> {
    const r = await this.call('POST', `/object/sign/${MODEL_BUCKET}/${path}`, { expiresIn: seconds });
    return r.status === 200 && r.body?.signedURL ? `${this.config.SUPABASE_URL}/storage/v1${r.body.signedURL}` : null;
  }

  async removeModelFiles(paths: string[]): Promise<void> {
    if (paths.length) await this.call('DELETE', `/object/${MODEL_BUCKET}`, { prefixes: paths });
  }

  /** URL the phone PUTs the file to (valid 2 hours, one path, cannot overwrite). */
  async signUpload(path: string): Promise<string> {
    const r = await this.call('POST', `/object/upload/sign/${STATION_BUCKET}/${path}`, {});
    if (r.status !== 200 || !r.body?.url) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'Could not prepare the upload');
    return `${this.config.SUPABASE_URL}/storage/v1${r.body.url}`;
  }

  /** Server-side upload (receipt PDFs): never overwrites an existing file. */
  async upload(path: string, bytes: Buffer, contentType: string): Promise<void> {
    if (!this.enabled) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'File storage is not configured');
    const key = this.config.SUPABASE_SECRET_KEY!;
    const res = await fetch(`${this.config.SUPABASE_URL}/storage/v1/object/${STATION_BUCKET}/${path}`, {
      method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': contentType, 'x-upsert': 'false' },
      body: new Uint8Array(bytes), signal: AbortSignal.timeout(15000),
    });
    if (!res.ok && res.status !== 409) throw new Error(`storage upload ${res.status}: ${(await res.text()).slice(0, 120)}`);
  }

  /** Short-lived download URL (default 5 minutes). */
  async signDownload(path: string, seconds = 300): Promise<string | null> {
    const r = await this.call('POST', `/object/sign/${STATION_BUCKET}/${path}`, { expiresIn: seconds });
    return r.status === 200 && r.body?.signedURL ? `${this.config.SUPABASE_URL}/storage/v1${r.body.signedURL}` : null;
  }

  /** Size and type of an uploaded object, or null when nothing was uploaded. */
  async info(path: string): Promise<Stored_Object | null> {
    const slash = path.lastIndexOf('/');
    const r = await this.call('POST', `/object/list/${STATION_BUCKET}`, { prefix: path.slice(0, slash), search: path.slice(slash + 1), limit: 5 });
    const hit = Array.isArray(r.body) ? r.body.find((o: { name: string }) => o.name === path.slice(slash + 1)) : null;
    return hit?.metadata ? { size: Number(hit.metadata.size), mimetype: String(hit.metadata.mimetype) } : null;
  }

  async remove(paths: string[]): Promise<void> {
    if (paths.length) await this.call('DELETE', `/object/${STATION_BUCKET}`, { prefixes: paths });
  }
}
