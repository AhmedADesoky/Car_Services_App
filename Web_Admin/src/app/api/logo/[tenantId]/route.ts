import { NextResponse } from 'next/server';
import { callWithSessionBinary, clientIp, sameOrigin } from '@/lib/Platform_Server';

/**
 * PUT /api/logo/<tenant> - station logo upload (raw PNG/JPEG, max 1 MB). The browser has already squared and
 * downscaled it; the Admin API checks the permission (stations.update) and the real file type again.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 1024 * 1024;
type Ctx = { params: Promise<{ tenantId: string }> };

export async function PUT(request: Request, ctx: Ctx) {
  const { tenantId } = await ctx.params;
  if (!UUID.test(tenantId)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  if (!sameOrigin(request)) return NextResponse.json({ code: 'BAD_ORIGIN' }, { status: 403 });
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim();
  if (type !== 'image/png' && type !== 'image/jpeg') return NextResponse.json({ code: 'LOGO_TYPE', detail: 'Use a PNG or JPEG image' }, { status: 415 });
  if (Number(request.headers.get('content-length') ?? 0) > MAX) return NextResponse.json({ code: 'LOGO_TOO_LARGE', detail: 'The logo must be 1 MB or smaller' }, { status: 413 });
  const body = await request.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > MAX) return NextResponse.json({ code: 'LOGO_TOO_LARGE', detail: 'The logo must be 1 MB or smaller' }, { status: 413 });
  const r = await callWithSessionBinary(`stations/${tenantId}/logo`, { method: 'PUT', body, contentType: type, ip: clientIp(request), ua: request.headers.get('user-agent') ?? '' });
  return new NextResponse(r.body, { status: r.status, headers: { 'content-type': r.contentType, 'cache-control': 'no-store' } });
}
