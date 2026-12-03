import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { workbookLimits, Workbook_Rejection } from './Workbook_Policy';
import { preflightWorkbook } from './Workbook_Preflight';

async function readWorkbook(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('WORKBOOK_INPUT_UNAVAILABLE');
    if (info.size > workbookLimits.archiveBytes) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');

    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > workbookLimits.archiveBytes) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
    if (offset !== info.size) throw new Error('WORKBOOK_INPUT_UNAVAILABLE');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (process.argv.length !== 3 || !path || extname(path).toLowerCase() !== '.xlsx') {
    console.error('WORKBOOK_XLSX_INPUT_REQUIRED');
    process.exitCode = 1;
    return;
  }
  try {
    const shape = await preflightWorkbook(await readWorkbook(path));
    console.log(JSON.stringify(shape));
  } catch (error) {
    console.error(error instanceof Workbook_Rejection ? error.code : 'WORKBOOK_INPUT_UNAVAILABLE');
    process.exitCode = 1;
  }
}

if (require.main === module) void main();
