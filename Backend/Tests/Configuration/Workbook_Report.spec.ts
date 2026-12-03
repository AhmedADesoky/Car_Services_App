import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SaxesParser } from 'saxes';
import writeXlsxFile from 'write-excel-file/node';
import { fromBufferPromise } from 'yauzl';
import { PREVIEW_ISSUE_LIMIT, type Workbook_Preview } from '../../Tooling/Workbook/Workbook_Preview';
import { spreadsheetTextCell, writePreviewReport } from '../../Tooling/Workbook/Workbook_Report';

const preview: Workbook_Preview = {
  rows: 5,
  accepted: 2,
  rejected: 3,
  issues: [
    { row: 2, column: 1, code: 'REQUIRED' },
    { row: 8, column: null, code: 'DUPLICATE_KEY' },
  ],
  omittedIssues: 1,
};

async function readParts(bytes: Buffer): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const archive = await fromBufferPromise(bytes);
  try {
    for await (const entry of archive.eachEntry()) {
      const chunks: Buffer[] = [];
      for await (const chunk of await archive.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
      const xml = Buffer.concat(chunks).toString('utf8');
      const parser = new SaxesParser();
      parser.on('opentag', ({ name, attributes }) => {
        expect(name).not.toBe('f');
        expect(attributes.TargetMode).not.toBe('External');
      });
      parser.write(xml).close();
      result.set(entry.fileName, xml);
    }
  } finally {
    archive.close();
  }
  return result;
}

function sharedStrings(xml = ''): string[] {
  if (!xml) return [];
  const result: string[] = [];
  let content = '';
  const parser = new SaxesParser();
  parser.on('opentag', ({ name }) => {
    if (name === 'si') content = '';
  });
  parser.on('text', (value) => (content += value));
  parser.on('closetag', ({ name }) => {
    if (name === 'si') result.push(content);
  });
  parser.write(xml).close();
  return result;
}

function readCells(xml: string, strings: string[]) {
  const result = new Map<string, number | string>();
  let cell: { address: string; type: string | undefined; value: string } | undefined;
  const parser = new SaxesParser();
  parser.on('opentag', ({ name, attributes }) => {
    expect(name).not.toBe('f');
    if (name === 'c') cell = { address: attributes.r, type: attributes.t, value: '' };
  });
  parser.on('text', (value) => {
    if (cell) cell.value += value;
  });
  parser.on('closetag', ({ name }) => {
    if (name !== 'c' || !cell) return;
    const { address, type, value } = cell;
    if (type === 's') result.set(address, strings[Number(value)]);
    else if (type === 'inlineStr') result.set(address, value);
    else if (value) result.set(address, Number(value));
    cell = undefined;
  });
  parser.write(xml).close();
  return Object.fromEntries(result);
}

describe('offline redacted workbook reports', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'workbook-report-test-'));
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it('writes a private workbook containing only counts, row and column numbers, and known codes', async () => {
    const destination = join(directory, 'report.XLSX');
    const syntheticValue = 'source-value-must-stay-private';
    const issueWithSourceValue = { ...preview.issues[0], username: syntheticValue };
    await writePreviewReport(destination, { ...preview, issues: [issueWithSourceValue, preview.issues[1]] });

    expect((await stat(destination)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(['report.XLSX']);
    const bytes = await readFile(destination);
    const parts = await readParts(bytes);
    const strings = sharedStrings(parts.get('xl/sharedStrings.xml'));
    expect(parts.get('xl/workbook.xml')).toContain('name="Summary"');
    expect(parts.get('xl/workbook.xml')).toContain('name="Rejections"');
    expect([...parts.values()].join('')).not.toContain(syntheticValue);
    expect(readCells(parts.get('xl/worksheets/sheet1.xml')!, strings)).toEqual({
      A1: 'Metric',
      B1: 'Count',
      A2: 'Rows',
      B2: 5,
      A3: 'Accepted',
      B3: 2,
      A4: 'Rejected',
      B4: 3,
      A5: 'Omitted issues',
      B5: 1,
    });
    expect(readCells(parts.get('xl/worksheets/sheet2.xml')!, strings)).toEqual({
      A1: 'Row',
      B1: 'Column',
      C1: 'Code',
      A2: 2,
      B2: 1,
      C2: 'REQUIRED',
      A3: 8,
      C3: 'DUPLICATE_KEY',
    });
  });

  it('leaves existing files and symlinks intact and removes the failed staging file', async () => {
    const destination = join(directory, 'report.xlsx');
    const symlinkDestination = join(directory, 'link.xlsx');
    await writeFile(destination, 'keep this content');
    await symlink(destination, symlinkDestination);

    for (const output of [destination, symlinkDestination]) {
      await expect(writePreviewReport(output, preview)).rejects.toMatchObject({
        code: 'WORKBOOK_REPORT_WRITE_FAILED',
        message: 'WORKBOOK_REPORT_WRITE_FAILED',
      });
    }
    expect(await readFile(destination, 'utf8')).toBe('keep this content');
    expect(await readFile(symlinkDestination, 'utf8')).toBe('keep this content');
    expect((await readdir(directory)).sort()).toEqual(['link.xlsx', 'report.xlsx']);
  });

  it('allows only one concurrent writer to publish to a destination', async () => {
    const destination = join(directory, 'report.xlsx');
    const results = await Promise.allSettled([
      writePreviewReport(destination, preview),
      writePreviewReport(destination, preview),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await readdir(directory)).toEqual(['report.xlsx']);
    const parts = await readParts(await readFile(destination));
    expect(parts.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(parts.has('xl/worksheets/sheet2.xml')).toBe(true);
  });

  it('rejects an invalid extension, inconsistent counts, unsupported codes, and oversized reports', async () => {
    const destination = join(directory, 'report.xlsx');
    const invalidCode = 'private-customer-value' as Workbook_Preview['issues'][number]['code'];
    await expect(writePreviewReport(join(directory, 'report.xls'), preview)).rejects.toHaveProperty(
      'code',
      'WORKBOOK_REPORT_OUTPUT_INVALID',
    );
    for (const invalid of [
      { ...preview, accepted: 0 },
      { ...preview, issues: [{ ...preview.issues[0], code: invalidCode }] },
      { ...preview, issues: Array.from({ length: PREVIEW_ISSUE_LIMIT + 1 }, () => preview.issues[0]) },
    ]) {
      await expect(writePreviewReport(destination, invalid)).rejects.toMatchObject({
        code: 'WORKBOOK_REPORT_INVALID',
        message: 'WORKBOOK_REPORT_INVALID',
      });
    }
    expect(await readdir(directory)).toEqual([]);
  });

  it('applies the assignment apostrophe rule and serializes strings without formula cells', async () => {
    const risky = ['=1+1', '+1', '-1', '@text', '\ttext', '\rtext'];
    const ordinary = ['ordinary', '0042', 'text <&>', "'already text"];
    expect([...risky, ...ordinary].map((value) => spreadsheetTextCell(value).value)).toEqual([
      ...risky.map((value) => `'${value}`),
      ...ordinary,
    ]);
    const bytes = await writeXlsxFile([[...risky, ...ordinary].map(spreadsheetTextCell)]).toBuffer();
    const parts = await readParts(bytes);
    const strings = sharedStrings(parts.get('xl/sharedStrings.xml'));
    const cells = readCells(parts.get('xl/worksheets/sheet1.xml')!, strings);
    expect(Object.values(cells)).toEqual([...risky.map((value) => `'${value}`.replace('\r', '\n')), ...ordinary]);
  });
});
