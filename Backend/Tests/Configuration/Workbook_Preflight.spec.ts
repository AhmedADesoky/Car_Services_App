import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { preflightWorkbook } from '../../Tooling/Workbook/Workbook_Preflight';

type Part = [path: string, xml: string];
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const documentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const row1 = '<row r="1"><c r="A1" t="inlineStr"><is><t>=synthetic-literal</t></is></c></row>';
const row2 = '<row r="2"><c r="A2"><v>1</v></c><c r="B2"><v>2</v></c></row>';

function workbook(sheets = [row1 + row2]): Part[] {
  const parts = sheets.map((_rows, index) => `xl/worksheets/sheet${index + 1}.xml`);
  return [
    [
      '[Content_Types].xml',
      `<Types xmlns="${types}"><Default Extension="xml" ContentType="application/xml"/>` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="${documentType}.sheet.main+xml"/>` +
        parts.map((part) => `<Override PartName="/${part}" ContentType="${documentType}.worksheet+xml"/>`).join('') +
        '</Types>',
    ],
    [
      '_rels/.rels',
      `<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>` +
        parts
          .map((_part, index) => `<sheet name="Synthetic ${index + 1}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
          .join('') +
        '</sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${rels}">` +
        parts
          .map(
            (part, index) =>
              `<Relationship Id="rId${index + 1}" Type="${office}/worksheet" Target="${part.slice(3)}"/>`,
          )
          .join('') +
        '</Relationships>',
    ],
    ...parts.map((part, index): Part => [
      part,
      `<worksheet xmlns="${main}"><sheetData>${sheets[index]}</sheetData></worksheet>`,
    ]),
  ];
}

// Build a standard, small ZIP archive solely from test-owned synthetic XML.
function zip(parts: Part[]): Buffer {
  const files: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, xml] of parts) {
    const name = Buffer.from(path);
    const payload = Buffer.from(xml);
    const compressed = deflateRawSync(payload);
    const checksum = crc32(payload);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(name.length, 26);
    files.push(local, name, compressed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(payload.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(
    central.reduce((total, segment) => total + segment.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...central, end]);
}

function invoke(path: string) {
  return new Promise<{ status: number | string | null; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', 'Tooling/Workbook/Preflight_Xlsx.ts', path],
      { encoding: 'utf8', timeout: 10_000 },
      (error, stdout, stderr) => resolve({ status: error ? (error.code ?? null) : 0, stdout, stderr }),
    );
  });
}

describe('offline OOXML workbook preflight', () => {
  it('counts declared worksheets, rows and cells without returning text, names or values', async () => {
    await expect(preflightWorkbook(zip(workbook([row1 + row2, row1])))).resolves.toEqual({
      worksheets: 2,
      rows: 3,
      cells: 4,
    });
  });

  it('rejects truncated archives, ambiguous paths and duplicate ZIP entries', async () => {
    const valid = zip(workbook());
    const duplicated = zip([...workbook(), workbook()[0]]);
    const pathOutside = zip([...workbook(), ['../unapproved.xml', '<synthetic/>']]);
    for (const input of [valid.subarray(0, valid.length - 22), duplicated, pathOutside, Buffer.from('not a zip')]) {
      await expect(preflightWorkbook(input)).rejects.toHaveProperty('code', 'WORKBOOK_INVALID');
    }
  });

  it('rejects archives without consistent worksheet relationships, and repeated rows or cells', async () => {
    const unreferenced = workbook().filter(([name]) => name !== 'xl/_rels/workbook.xml.rels');
    const duplicateCell = '<row r="1"><c r="A1"/><c r="A1"/></row>';
    const wrongCell = '<row r="1"><c r="A2"/></row>';
    for (const parts of [unreferenced, workbook([row1 + row1]), workbook([duplicateCell]), workbook([wrongCell])]) {
      await expect(preflightWorkbook(zip(parts))).rejects.toHaveProperty('code', 'WORKBOOK_INVALID');
    }
  });

  it('refuses unsupported features without evaluating formulas or opening targets', async () => {
    const formula = workbook(['<row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row>']);
    const external = workbook().map(([name, xml]): Part => [
      name,
      name === '_rels/.rels' ? xml.replace('Target=', 'TargetMode="External" Target=') : xml,
    ]);
    const doctype = workbook().map(([name, xml]): Part => [
      name,
      name === 'xl/workbook.xml' ? '<!DOCTYPE workbook>' + xml : xml,
    ]);
    const additional = [...workbook(), ['xl/unapproved.xml', '<synthetic/>'] as Part];
    for (const parts of [formula, external, doctype, additional]) {
      await expect(preflightWorkbook(zip(parts))).rejects.toHaveProperty('code', 'WORKBOOK_UNSUPPORTED');
    }
  });

  it('enforces compressed, expanded, part, entry, worksheet, row and cell limits', async () => {
    const bytes = zip(workbook([row1 + row2, row1]));
    for (const cap of [
      { archiveBytes: bytes.length - 1 },
      { expandedBytes: 600 },
      { partBytes: 200 },
      { entries: 2 },
      { worksheets: 1 },
      { rows: 2 },
      { cells: 3 },
    ]) {
      await expect(preflightWorkbook(bytes, cap)).rejects.toHaveProperty('code', 'WORKBOOK_LIMIT_EXCEEDED');
    }
    await expect(
      preflightWorkbook(bytes, { archiveBytes: bytes.length, worksheets: 2, rows: 3, cells: 4 }),
    ).resolves.toEqual({
      worksheets: 2,
      rows: 3,
      cells: 4,
    });
  });

  it('accepts 10,000 declared rows and rejects the next row', async () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => {
      const row = index + 1;
      return `<row r="${row}"><c r="A${row}"><v>1</v></c></row>`;
    }).join('');
    await expect(preflightWorkbook(zip(workbook([rows])))).resolves.toEqual({
      worksheets: 1,
      rows: 10_000,
      cells: 10_000,
    });
    await expect(preflightWorkbook(zip(workbook([rows + '<row r="10001"/>'])))).rejects.toHaveProperty(
      'code',
      'WORKBOOK_LIMIT_EXCEEDED',
    );
  });

  it('runs the CLI on real synthetic files, rejects a symlink, and never echoes input paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'vehicle-workbook-test-'));
    try {
      const valid = join(directory, 'synthetic-success.XLSX');
      const invalid = join(directory, 'synthetic-failure.xlsx');
      const link = join(directory, 'synthetic-link.xlsx');
      await writeFile(valid, zip(workbook()), { mode: 0o600 });
      await writeFile(invalid, Buffer.from('synthetic-unreadable-workbook'), { mode: 0o600 });
      await symlink(valid, link);
      await expect(invoke(valid)).resolves.toEqual({
        status: 0,
        stdout: '{"worksheets":1,"rows":2,"cells":3}\n',
        stderr: '',
      });
      await expect(invoke(invalid)).resolves.toEqual({ status: 1, stdout: '', stderr: 'WORKBOOK_INVALID\n' });
      await expect(invoke(link)).resolves.toEqual({ status: 1, stdout: '', stderr: 'WORKBOOK_INPUT_UNAVAILABLE\n' });
      await expect(invoke(join(directory, 'synthetic.xls'))).resolves.toEqual({
        status: 1,
        stdout: '',
        stderr: 'WORKBOOK_XLSX_INPUT_REQUIRED\n',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
