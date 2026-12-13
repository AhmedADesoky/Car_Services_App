import { HttpStatus } from '@nestjs/common';
import { NextFunction, raw, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { Storage_Service } from './Storage_Service';

/** Logos are small square marks: 1 MB is plenty for a 1024 px PNG. The apps downscale to 512 px before sending. */
export const MAX_LOGO_BYTES = 1024 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg'] as const;

/** Trust the bytes, not the header: PNG and JPEG are recognised by their magic numbers only. */
export function sniffImage(bytes: Buffer): 'image/png' | 'image/jpeg' | null {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Checks an uploaded logo body (raw image bytes) and returns it with its real type. */
export function checkLogo(body: unknown): { bytes: Buffer; type: 'image/png' | 'image/jpeg' } {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new Api_Error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'LOGO_TYPE', 'Send the logo as a PNG or JPEG image');
  }
  if (body.length > MAX_LOGO_BYTES) throw new Api_Error(HttpStatus.PAYLOAD_TOO_LARGE, 'LOGO_TOO_LARGE', 'The logo must be 1 MB or smaller');
  const type = sniffImage(body);
  if (!type) throw new Api_Error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'LOGO_TYPE', 'The logo must be a PNG or JPEG image');
  return { bytes: body, type };
}

/** Every logo gets a fresh name, so a cached old logo can never be served for a new one. */
export async function storeLogo(storage: Storage_Service, tenantId: string, logo: { bytes: Buffer; type: string }): Promise<string> {
  const path = `tenants/${tenantId}/branding/logo-${randomUUID()}.${logo.type === 'image/png' ? 'png' : 'jpg'}`;
  await storage.upload(path, logo.bytes, logo.type);
  return path;
}

/** Short-lived link for the apps (15 minutes); they keep their own copy of the image. */
export async function logoUrl(storage: Storage_Service, path: string | null | undefined): Promise<string | null> {
  if (!path || !storage.enabled) return null;
  return storage.signDownload(path, 900).catch(() => null);
}

/**
 * Express middleware: reads raw PNG/JPEG bodies (station logos) up to 1 MB. Every other body stays JSON.
 * An over-size body gets a clear 413 problem instead of a generic 500.
 */
export function logoBodyParser() {
  const parse = raw({ type: ['image/png', 'image/jpeg'], limit: MAX_LOGO_BYTES });
  return (req: Request, res: Response, next: NextFunction) => parse(req, res, (err?: unknown) => {
    if (!err) return next();
    const tooLarge = (err as { type?: string }).type === 'entity.too.large';
    const status = tooLarge ? 413 : 400;
    const code = tooLarge ? 'LOGO_TOO_LARGE' : 'LOGO_TYPE';
    res.status(status).type('application/problem+json').send(JSON.stringify({
      type: `https://errors.carservices.app/${code}`, title: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST', status, code,
      detail: tooLarge ? 'The logo must be 1 MB or smaller' : 'Could not read the image',
    }));
  });
}
