import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * Small ZIP writer / reader (no zip64, no encryption) for the phase 9 training round trip:
 *   - zipFiles(): the training bundle (photos stored as-is: JPEG is already compressed; text deflated)
 *   - unzip():    the trained package uploaded from Kaggle. Read from the CENTRAL directory (Python's zipfile writes
 *                 sizes there), every limit checked BEFORE inflating, names must be plain file names.
 */
export interface Zip_Entry { name: string; data: Buffer; deflate?: boolean }

export function zipFiles(entries: Zip_Entry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const method = e.deflate === false ? 0 : 8;
    const packed = method === 8 ? deflateRawSync(e.data) : e.data;
    const n = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(n.length, 26); local.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    parts.push(local, n, packed);
    central.push(c, n);
    offset += 30 + n.length + packed.length;
    if (offset > 0xffffffff) throw new Error('zip too large');
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export interface Unzip_Limits { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number; subfolders?: boolean }

/** Throws Error('ZIP_...') on anything unexpected. Directory entries are skipped; a single top folder is stripped. */
export function unzip(buf: Buffer, limits: Unzip_Limits): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP_INVALID');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('ZIP64_UNSUPPORTED');
  if (count > limits.maxEntries) throw new Error('ZIP_TOO_MANY_FILES');
  if (cdOffset + cdSize > eocd) throw new Error('ZIP_INVALID');

  const raw: { name: string; data: Buffer }[] = [];
  let p = cdOffset;
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP_INVALID');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const packedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nLen = buf.readUInt16LE(p + 28), xLen = buf.readUInt16LE(p + 30), cLen = buf.readUInt16LE(p + 32);
    const localAt = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nLen).toString('utf8');
    p += 46 + nLen + xLen + cLen;
    if (flags & 0x1) throw new Error('ZIP_ENCRYPTED');
    if (name.endsWith('/')) continue;
    if (size > limits.maxEntryBytes) throw new Error('ZIP_FILE_TOO_LARGE');
    total += size;
    if (total > limits.maxTotalBytes) throw new Error('ZIP_TOO_LARGE');
    if (buf.readUInt32LE(localAt) !== 0x04034b50) throw new Error('ZIP_INVALID');
    const start = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const packed = buf.subarray(start, start + packedSize);
    if (packed.length !== packedSize) throw new Error('ZIP_INVALID');
    let data: Buffer;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: Math.max(1, size) });
    else throw new Error('ZIP_METHOD_UNSUPPORTED');
    if (data.length !== size || crc32(data) !== crc) throw new Error('ZIP_CORRUPT');
    raw.push({ name, data });
  }
  // a single top folder (zip -r pkg.zip pkg/) is allowed and stripped; anything deeper is refused
  const tops = new Set(raw.map((r) => (r.name.includes('/') ? r.name.split('/')[0] : '')));
  const strip = tops.size === 1 && !tops.has('') ? `${[...tops][0]}/` : '';
  const out = new Map<string, Buffer>();
  for (const r of raw) {
    const name = strip && r.name.startsWith(strip) ? r.name.slice(strip.length) : r.name;
    const parts = name.split('/');
    if (parts.length > (limits.subfolders ? 2 : 1) || parts.some((p) => !/^[A-Za-z0-9_.\-]{1,80}$/.test(p) || p.startsWith('.'))) throw new Error('ZIP_BAD_NAME');
    if (out.has(name)) throw new Error('ZIP_DUPLICATE');
    out.set(name, r.data);
  }
  return out;
}
