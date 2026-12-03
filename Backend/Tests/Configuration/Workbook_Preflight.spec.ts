import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import writeXlsxFile from 'write-excel-file/node';
import { workbookLimits } from '../../Tooling/Workbook/Workbook_Policy';
import { preflightWorkbook } from '../../Tooling/Workbook/Workbook_Preflight';
import { previewWorkbook, PREVIEW_ISSUE_LIMIT } from '../../Tooling/Workbook/Workbook_Preview';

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

function invoke(...args: string[]) {
  return new Promise<{ status: number | string | null; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', 'Tooling/Workbook/Preflight_Xlsx.ts', ...args],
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

const textCell = (address: string, text: string) => `<c r="${address}" t="inlineStr"><is><t>${text}</t></is></c>`;
const fixtureRow = (index: number, cells: string) => `<row r="${index}">${cells}</row>`;
const keyProfile = { columns: [{ header: 'Reference', type: 'text', required: true }], duplicateKey: ['Reference'] };
const keyHeader = fixtureRow(1, textCell('A1', 'Reference'));

describe('offline profile validation and rejection reporting', () => {
  it('uses exact row rules, ignores tenant columns, and returns only redacted coordinates and codes', async () => {
    const profile = {
      ...keyProfile,
      columns: [
        ...keyProfile.columns,
        { header: 'Amount', type: 'decimal', required: true },
        { header: 'Count', type: 'integer', required: false },
        { header: 'Flag', type: 'boolean', required: false },
        { header: 'Day', type: 'iso-date', required: false },
      ],
    };
    const header = fixtureRow(
      1,
      ['Reference', 'Amount', 'Count', 'Flag', 'Day', 'tenantId']
        .map((heading, index) => textCell(`${'ABCDEF'[index]}1`, heading))
        .join(''),
    );
    const first = fixtureRow(
      2,
      textCell('A2', 'private-0001') +
        '<c r="B2"><v>12.00</v></c><c r="C2"><v>9007199254740991</v></c>' +
        '<c r="D2" t="b"><v>0</v></c>' +
        textCell('E2', '2024-02-29') +
        textCell('F2', 'synthetic-selected-tenant'),
    );
    const second = fixtureRow(
      8,
      textCell('B8', 'not-a-decimal') +
        '<c r="C8"><v>9007199254740992</v></c><c r="D8" t="e"><v>#N/A</v></c>' +
        textCell('E8', '2026-02-29') +
        textCell('G8', 'extra-private-value'),
    );
    const duplicate = fixtureRow(9, textCell('A9', 'private-0001') + '<c r="B9"><v>7.00</v></c>');
    const valid = fixtureRow(10, textCell('A10', 'private-01') + '<c r="B10"><v>7.00</v></c>');
    const bytes = zip(workbook([header + first + second + duplicate + valid]));
    const result = await previewWorkbook(bytes, profile);
    expect(result).toEqual({
      rows: 4,
      accepted: 1,
      rejected: 3,
      issues: [
        { row: 2, column: null, code: 'DUPLICATE_KEY' },
        { row: 8, column: 1, code: 'REQUIRED' },
        { row: 8, column: 2, code: 'TYPE_MISMATCH' },
        { row: 8, column: 3, code: 'TYPE_MISMATCH' },
        { row: 8, column: 4, code: 'UNSUPPORTED_CELL' },
        { row: 8, column: 5, code: 'TYPE_MISMATCH' },
        { row: 8, column: 7, code: 'UNSUPPORTED_CELL' },
        { row: 9, column: null, code: 'DUPLICATE_KEY' },
      ],
      omittedIssues: 0,
    });
    expect(await previewWorkbook(bytes, profile)).toEqual(result);
  });

  it('limits diagnostic output without losing aggregate rejection counts', async () => {
    const rows = Array.from({ length: PREVIEW_ISSUE_LIMIT + 10 }, (_, index) => fixtureRow(index + 2, '')).join('');
    const result = await previewWorkbook(zip(workbook([keyHeader + rows])), keyProfile);
    expect(result).toMatchObject({ rows: 1010, accepted: 0, rejected: 1010, omittedIssues: 10 });
    expect(result.issues).toHaveLength(PREVIEW_ISSUE_LIMIT);
    expect(result.issues.at(-1)).toEqual({ row: 1001, column: 1, code: 'REQUIRED' });
  });

  it('validates a full sheet within the row budget and rejects overlong reusable literals', async () => {
    const data = Array.from({ length: workbookLimits.rows - 1 }, (_, index) => {
      const row = index + 2;
      return fixtureRow(row, textCell(`A${row}`, `key-${row}`));
    }).join('');
    await expect(previewWorkbook(zip(workbook([keyHeader + data])), keyProfile)).resolves.toEqual({
      rows: 9999,
      accepted: 9999,
      rejected: 0,
      issues: [],
      omittedIssues: 0,
    });
    const large = fixtureRow(2, textCell('A2', 'A'.repeat(4097)));
    await expect(previewWorkbook(zip(workbook([keyHeader + large])), keyProfile)).resolves.toMatchObject({
      rejected: 1,
      issues: [{ row: 2, column: 1, code: 'UNSUPPORTED_CELL' }],
    });
  });

  it('checks profile and sheet headers before validating rows', async () => {
    const bytes = zip(workbook([keyHeader]));
    await expect(
      previewWorkbook(bytes, { columns: [{ header: 'tenant_id', type: 'text', required: true }] }),
    ).rejects.toThrow('WORKBOOK_PROFILE_INVALID');
    await expect(previewWorkbook(bytes, { ...keyProfile, duplicateKey: ['missing'] })).rejects.toThrow(
      'WORKBOOK_PROFILE_INVALID',
    );
    for (const header of [
      fixtureRow(1, textCell('A1', 'private-unmapped')),
      fixtureRow(1, textCell('A1', 'Reference') + textCell('B1', 'Reference')),
      fixtureRow(1, textCell('A1', 'tenant_id')),
    ]) {
      await expect(previewWorkbook(zip(workbook([header])), keyProfile)).rejects.toThrow('WORKBOOK_HEADER_MISMATCH');
    }
  });

  it('resolves linked plain shared strings and rejects out-of-range references', async () => {
    const data =
      keyHeader + fixtureRow(2, '<c r="A2" t="s"><v>0</v></c>') + fixtureRow(3, '<c r="A3" t="s"><v>10</v></c>');
    const parts = workbook([data]);
    const relationship = `<Relationship Id="rId2" Type="${office}/sharedStrings" Target="sharedStrings.xml"/>`;
    const linked = parts.map(([path, xml]): Part => [
      path,
      path === 'xl/_rels/workbook.xml.rels' ? xml.replace('</Relationships>', `${relationship}</Relationships>`) : xml,
    ]);
    const shared: Part = ['xl/sharedStrings.xml', `<sst xmlns="${main}"><si><t>0001</t></si></sst>`];
    await expect(previewWorkbook(zip([...linked, shared]), keyProfile)).resolves.toEqual({
      rows: 2,
      accepted: 1,
      rejected: 1,
      omittedIssues: 0,
      issues: [{ row: 3, column: 1, code: 'UNSUPPORTED_CELL' }],
    });
    await expect(previewWorkbook(zip([...parts, shared]), keyProfile)).rejects.toThrow('WORKBOOK_INVALID');
  });

  it('accepts a literal workbook from the approved writer and rejects nonempty worksheet relationships', async () => {
    const bytes = await writeXlsxFile([['Reference'], ['0001'], ['1']]).toBuffer();
    await expect(previewWorkbook(bytes, keyProfile)).resolves.toMatchObject({ rows: 2, accepted: 2, rejected: 0 });
    const rel: Part = [
      'xl/worksheets/_rels/sheet1.xml.rels',
      `<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${office}/hyperlink" TargetMode="External" Target="https://example.invalid"/></Relationships>`,
    ];
    await expect(previewWorkbook(zip([...workbook([keyHeader]), rel]), keyProfile)).rejects.toThrow(
      'WORKBOOK_UNSUPPORTED',
    );
  });

  it('rejects malformed XML and enforces the real archive byte limit before preview', async () => {
    const invalid = workbook([keyHeader + '<row r="2"><c r="A2"><v>1</c></row>']);
    await expect(previewWorkbook(zip(invalid), keyProfile)).rejects.toThrow('WORKBOOK_INVALID');
    await expect(previewWorkbook(Buffer.alloc(workbookLimits.archiveBytes + 1), keyProfile)).rejects.toThrow(
      'WORKBOOK_LIMIT_EXCEEDED',
    );
  });

  it('runs the file-based preview, writes a report, and exits distinctly on rejected rows', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'vehicle-workbook-preview-'));
    const input = join(directory, 'synthetic-preview.xlsx');
    const profile = join(directory, 'synthetic-map.json');
    const report = join(directory, 'rejections.xlsx');
    try {
      await writeFile(input, zip(workbook([keyHeader + fixtureRow(2, '')])));
      await writeFile(profile, JSON.stringify(keyProfile));
      const result = await invoke('--preview', profile, input, '--report', report);
      expect(result).toEqual({
        status: 2,
        stderr: '',
        stdout:
          JSON.stringify({
            rows: 1,
            accepted: 0,
            rejected: 1,
            issues: [{ row: 2, column: 1, code: 'REQUIRED' }],
            omittedIssues: 0,
          }) + '\n',
      });
      expect((await readFile(report)).readUInt32LE(0)).toBe(0x04034b50);
      await writeFile(profile, 'private malformed json');
      await expect(invoke('--preview', profile, input)).resolves.toEqual({
        status: 1,
        stdout: '',
        stderr: 'WORKBOOK_PROFILE_INVALID\n',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
