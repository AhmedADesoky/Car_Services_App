import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import writeXlsxFile from 'write-excel-file/node';
import { workbookLimits } from './Workbook_Policy';
import { PREVIEW_ISSUE_LIMIT, type Workbook_Preview } from './Workbook_Preview';

const issueCodes = new Set(['REQUIRED', 'TYPE_MISMATCH', 'DUPLICATE_KEY', 'UNSUPPORTED_CELL']);
type Workbook_Report_Code =
  'WORKBOOK_REPORT_OUTPUT_INVALID' | 'WORKBOOK_REPORT_INVALID' | 'WORKBOOK_REPORT_WRITE_FAILED';

export class Workbook_Report_Error extends Error {
  constructor(readonly code: Workbook_Report_Code) {
    super(code);
  }
}

export function spreadsheetTextCell(value: string) {
  return { value: /^[=+@\t\r-]/.test(value) ? `'${value}` : value, type: String, format: '@' };
}

function wholeNumber(value: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function assertPreview(preview: Workbook_Preview) {
  const { rows, accepted, rejected, omittedIssues, issues } = preview;
  if (
    !wholeNumber(rows, 0, workbookLimits.rows) ||
    !wholeNumber(accepted, 0, rows) ||
    !wholeNumber(rejected, 0, rows) ||
    accepted + rejected !== rows ||
    !wholeNumber(omittedIssues, 0) ||
    !Array.isArray(issues) ||
    issues.length > PREVIEW_ISSUE_LIMIT ||
    issues.some(
      (issue) =>
        !issue ||
        !wholeNumber(issue.row, 1, 1_048_576) ||
        (issue.column !== null && !wholeNumber(issue.column, 1, 16_384)) ||
        !issueCodes.has(issue.code),
    )
  ) {
    throw new Workbook_Report_Error('WORKBOOK_REPORT_INVALID');
  }
}

export async function writePreviewReport(outputPath: string, preview: Workbook_Preview): Promise<void> {
  if (extname(outputPath).toLowerCase() !== '.xlsx') throw new Workbook_Report_Error('WORKBOOK_REPORT_OUTPUT_INVALID');
  assertPreview(preview);

  try {
    const summary = [
      [spreadsheetTextCell('Metric'), spreadsheetTextCell('Count')],
      [spreadsheetTextCell('Rows'), preview.rows],
      [spreadsheetTextCell('Accepted'), preview.accepted],
      [spreadsheetTextCell('Rejected'), preview.rejected],
      [spreadsheetTextCell('Omitted issues'), preview.omittedIssues],
    ];
    const rejections = [
      [spreadsheetTextCell('Row'), spreadsheetTextCell('Column'), spreadsheetTextCell('Code')],
      ...preview.issues.map(({ row, column, code }) => [row, column, spreadsheetTextCell(code)]),
    ];
    const bytes = await writeXlsxFile([
      { sheet: 'Summary', data: summary },
      { sheet: 'Rejections', data: rejections },
    ]).toBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > workbookLimits.archiveBytes) {
      throw new Workbook_Report_Error('WORKBOOK_REPORT_WRITE_FAILED');
    }

    const destination = resolve(outputPath);
    const stagingDirectory = await mkdtemp(join(dirname(destination), '.workbook-report-'));
    try {
      const stagingFile = join(stagingDirectory, 'report.xlsx');
      await writeFile(stagingFile, bytes, { mode: 0o600, flag: 'wx' });
      // Publish only after the archive is complete, without replacing an existing file or link.
      await link(stagingFile, destination);
    } finally {
      await rm(stagingDirectory, { force: true, recursive: true });
    }
  } catch {
    throw new Workbook_Report_Error('WORKBOOK_REPORT_WRITE_FAILED');
  }
}
