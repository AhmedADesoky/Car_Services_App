import { NextResponse } from 'next/server';
import { callWithSessionBinary, clientIp, sameOrigin } from '@/lib/Platform_Server';

/**
 * Phase 9 training round trip (binary):
 *   GET  /api/training/<tenant>/<job>/bundle   -> the station's photo bundle zip (download)
 *   POST /api/training/<tenant>/<job>/package  -> the trained package zip from Kaggle (upload, max 60 MB)
 * The Admin API checks the permission (ai.training), the job, the station's consent and the package itself.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 60 * 1024 * 1024;
type Ctx = { params: Promise<{ tenantId: string; jobId: string; action: string }> };

function pass(r: { status: number; contentType: string; disposition: string | null; body: ArrayBuffer }) {
  const headers: Record<string, string> = { 'content-type': r.contentType, 'cache-control': 'no-store' };
  if (r.disposition) headers['content-disposition'] = r.disposition;
  return new NextResponse(r.body, { status: r.status, headers });
}

export async function GET(request: Request, ctx: Ctx) {
  const { tenantId, jobId, action } = await ctx.params;
  if (action !== 'bundle' || !UUID.test(tenantId) || !UUID.test(jobId)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  return pass(await callWithSessionBinary(`training/jobs/${tenantId}/${jobId}/bundle`, { ip: clientIp(request), ua: request.headers.get('user-agent') ?? '' }));
}

export async function POST(request: Request, ctx: Ctx) {
  const { tenantId, jobId, action } = await ctx.params;
  if (action !== 'package' || !UUID.test(tenantId) || !UUID.test(jobId)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  if (!sameOrigin(request)) return NextResponse.json({ code: 'BAD_ORIGIN' }, { status: 403 });
  if (!(request.headers.get('content-type') ?? '').startsWith('application/zip')) return NextResponse.json({ code: 'ZIP_REQUIRED', detail: 'Upload the package .zip' }, { status: 415 });
  if (Number(request.headers.get('content-length') ?? 0) > MAX) return NextResponse.json({ code: 'TOO_LARGE', detail: 'Packages up to 60 MB' }, { status: 413 });
  const body = await request.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > MAX) return NextResponse.json({ code: 'TOO_LARGE', detail: 'Packages up to 60 MB' }, { status: 413 });
  return pass(await callWithSessionBinary(`training/jobs/${tenantId}/${jobId}/package`, {
    method: 'POST', body, contentType: 'application/zip', ip: clientIp(request), ua: request.headers.get('user-agent') ?? '',
  }));
}
