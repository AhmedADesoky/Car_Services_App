import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { workbookLimits, Workbook_Rejection } from './Workbook_Policy';
import { preflightWorkbook } from './Workbook_Preflight';
import { previewWorkbook, Workbook_Preview_Error } from './Workbook_Preview';
import { Workbook_Report_Error, writePreviewReport } from './Workbook_Report';

async function readLocalFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('WORKBOOK_INPUT_UNAVAILABLE');
    if (info.size > maximum) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');

    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maximum) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
    if (offset !== info.size) throw new Error('WORKBOOK_INPUT_UNAVAILABLE');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

async function readProfile(path: string): Promise<unknown> {
  try {
    const bytes = await readLocalFile(path, 32 * 1024);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof Workbook_Rejection) throw error;
    throw new Workbook_Preview_Error('WORKBOOK_PROFILE_INVALID');
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const preview = args[0] === '--preview';
  const path = preview ? args[2] : args[0];
  const report = preview && args.length === 5 && args[3] === '--report' && args[4];
  const usageValid = preview ? Boolean(args[1]) && (args.length === 3 || Boolean(report)) : args.length === 1;
  if (!usageValid || !path || extname(path).toLowerCase() !== '.xlsx') {
    console.error('WORKBOOK_XLSX_INPUT_REQUIRED');
    process.exitCode = 1;
    return;
  }
  try {
    const bytes = await readLocalFile(path, workbookLimits.archiveBytes);
    if (!preview) {
      console.log(JSON.stringify(await preflightWorkbook(bytes)));
      return;
    }
    const result = await previewWorkbook(bytes, await readProfile(args[1]));
    if (report) await writePreviewReport(report, result);
    console.log(JSON.stringify(result));
    if (result.rejected) process.exitCode = 2;
  } catch (error) {
    const known =
      error instanceof Workbook_Rejection ||
      error instanceof Workbook_Preview_Error ||
      error instanceof Workbook_Report_Error;
    console.error(known ? error.code : 'WORKBOOK_INPUT_UNAVAILABLE');
    process.exitCode = 1;
  }
}

if (require.main === module) void main();
