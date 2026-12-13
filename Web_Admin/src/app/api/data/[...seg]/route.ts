import { NextResponse } from 'next/server';
import { callWithSessionBinary, clientIp } from '@/lib/Platform_Server';

/**
 * Data page binaries (permission ai.data, checked by the Admin API):
 *   GET /api/data/image/<sample id>                  -> one pool picture (JPEG)
 *   GET /api/data/export?kind=plate|liveness&scope=   -> the accepted samples as a dataset zip
 * Pictures pass through this server, so no storage URL or key ever reaches the browser.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ seg: string[] }> };

export async function GET(request: Request, ctx: Ctx) {
  const { seg } = await ctx.params;
  const url = new URL(request.url);
  let path: string;
  if (seg.length === 2 && seg[0] === 'image' && UUID.test(seg[1])) path = `data/samples/${seg[1]}/image`;
  else if (seg.length === 1 && seg[0] === 'export') {
    const kind = url.searchParams.get('kind');
    const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'new';
    if (kind !== 'plate' && kind !== 'liveness') return NextResponse.json({ code: 'KIND' }, { status: 400 });
    path = `data/export?kind=${kind}&scope=${scope}`;
  } else return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  const r = await callWithSessionBinary(path, { ip: clientIp(request), ua: request.headers.get('user-agent') ?? '' });
  const headers: Record<string, string> = { 'content-type': r.contentType, 'cache-control': seg[0] === 'image' ? 'private, max-age=600' : 'no-store' };
  if (r.disposition) headers['content-disposition'] = r.disposition;
  return new NextResponse(r.body, { status: r.status, headers });
}
