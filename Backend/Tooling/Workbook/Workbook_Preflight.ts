import { crc32 } from 'node:zlib';
import { fromBufferPromise, type ZipFile } from 'yauzl';
import type { Workbook_Literals } from './Workbook_Literals';
import {
  workbookLimits,
  Workbook_Rejection,
  worksheetPart,
  worksheetRelationshipsPart,
  type Workbook_Limits,
} from './Workbook_Policy';
import { inspectXml, verifyWorkbookParts, type Workbook_Parts, type Workbook_Shape } from './Workbook_Xml';

const directoryNames = new Set([
  '_rels/',
  'docProps/',
  'xl/',
  'xl/_rels/',
  'xl/worksheets/',
  'xl/worksheets/_rels/',
  'xl/theme/',
]);
const partNames = new Set([
  '[Content_Types].xml',
  '_rels/.rels',
  'docProps/app.xml',
  'docProps/core.xml',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/sharedStrings.xml',
  'xl/theme/theme1.xml',
]);

async function scanArchive(
  archive: ZipFile,
  caps: Workbook_Limits,
  literals?: Workbook_Literals,
): Promise<Workbook_Shape> {
  const names = new Set<string>();
  const parts: Workbook_Parts = {
    contentTypes: new Map(),
    packageRelationships: new Map(),
    workbookRelationships: new Map(),
    worksheetIds: [],
    worksheetParts: new Set(),
    shape: { worksheets: 0, rows: 0, cells: 0 },
    literals,
  };
  let expanded = 0;
  try {
    if (archive.entryCount > caps.entries) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
    // yauzl 3.4 exposes lazy async entry iteration. No entry is extracted to disk.
    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName;
      if (names.has(name)) throw new Workbook_Rejection('WORKBOOK_INVALID');
      names.add(name);
      const directory = directoryNames.has(name);
      if (
        (!directory && !partNames.has(name) && !worksheetPart.test(name) && !worksheetRelationshipsPart.test(name)) ||
        entry.isEncrypted()
      ) {
        throw new Workbook_Rejection('WORKBOOK_UNSUPPORTED');
      }
      if (entry.uncompressedSize > caps.partBytes || entry.uncompressedSize > caps.expandedBytes - expanded) {
        throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
      }
      if (directory && entry.uncompressedSize !== 0) throw new Workbook_Rejection('WORKBOOK_INVALID');

      const xml = directory ? undefined : inspectXml(name, parts, caps);
      const stream = await archive.openReadStreamPromise(entry);
      let partBytes = 0;
      let checksum = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        partBytes += chunk.byteLength;
        expanded += chunk.byteLength;
        if (partBytes > caps.partBytes || expanded > caps.expandedBytes) {
          throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
        }
        checksum = crc32(chunk, checksum);
        xml?.write(chunk);
      }
      if (checksum !== entry.crc32 || partBytes !== entry.uncompressedSize) {
        throw new Workbook_Rejection('WORKBOOK_INVALID');
      }
      xml?.close();
    }
    return verifyWorkbookParts(parts, names);
  } finally {
    archive.close();
  }
}

export async function preflightWorkbook(
  bytes: Buffer,
  lowerLimits: Partial<Workbook_Limits> = {},
): Promise<Workbook_Shape> {
  return openWorkbook(bytes, lowerLimits);
}

export async function readWorkbookLiterals(bytes: Buffer): Promise<Workbook_Literals> {
  const literals: Workbook_Literals = { sheets: [], strings: [] };
  await openWorkbook(bytes, { worksheets: 1 }, literals);
  return literals;
}

async function openWorkbook(
  bytes: Buffer,
  lowerLimits: Partial<Workbook_Limits>,
  literals?: Workbook_Literals,
): Promise<Workbook_Shape> {
  const caps = { ...workbookLimits };
  for (const key of Object.keys(caps) as Array<keyof Workbook_Limits>) {
    const cap = lowerLimits[key];
    if (cap !== undefined) {
      if (!Number.isSafeInteger(cap) || cap < 1) throw new Workbook_Rejection('WORKBOOK_INVALID');
      caps[key] = Math.min(caps[key], cap);
    }
  }
  if (bytes.byteLength > caps.archiveBytes) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
  if (bytes.byteLength < 4 || bytes.readUInt32LE(0) !== 0x04034b50) {
    throw new Workbook_Rejection('WORKBOOK_INVALID');
  }
  try {
    const archive = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true });
    return await scanArchive(archive, caps, literals);
  } catch (error) {
    if (error instanceof Workbook_Rejection) throw error;
    throw new Workbook_Rejection('WORKBOOK_INVALID');
  }
}
