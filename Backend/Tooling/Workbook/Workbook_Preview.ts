import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Workbook_Literal, Workbook_Row } from './Workbook_Literals';
import { readWorkbookLiterals } from './Workbook_Preflight';

export const PREVIEW_ISSUE_LIMIT = 1_000;
const maxTextLength = 4096;

type Issue_Code = 'REQUIRED' | 'TYPE_MISMATCH' | 'DUPLICATE_KEY' | 'UNSUPPORTED_CELL';
export type Workbook_Preview = {
  rows: number;
  accepted: number;
  rejected: number;
  issues: { row: number; column: number | null; code: Issue_Code }[];
  omittedIssues: number;
};

export class Workbook_Preview_Error extends Error {
  constructor(readonly code: 'WORKBOOK_PROFILE_INVALID' | 'WORKBOOK_HEADER_MISMATCH') {
    super(code);
  }
}

function isTenantHeader(header: string): boolean {
  return header.trim().toLowerCase().replace(/[ _-]/g, '') === 'tenantid';
}

const heading = z.string().trim().min(1).max(128);
const column = z.strictObject({
  header: heading,
  type: z.enum(['text', 'decimal', 'integer', 'boolean', 'iso-date']),
  required: z.boolean(),
});
const profileSchema = z.strictObject({
  columns: z.array(column).min(1).max(128),
  duplicateKey: z.array(heading).min(1).max(16).optional(),
});
type Profile_Column = z.infer<typeof column>;

function readProfile(input: unknown) {
  const result = profileSchema.safeParse(input);
  if (!result.success) throw new Workbook_Preview_Error('WORKBOOK_PROFILE_INVALID');
  const { columns, duplicateKey = [] } = result.data;
  const byHeader = new Map(columns.map((item) => [item.header, item]));
  if (
    byHeader.size !== columns.length ||
    columns.some(({ header }) => isTenantHeader(header)) ||
    new Set(duplicateKey).size !== duplicateKey.length ||
    duplicateKey.some((header) => byHeader.get(header)?.type !== 'text' || !byHeader.get(header)?.required)
  ) {
    throw new Workbook_Preview_Error('WORKBOOK_PROFILE_INVALID');
  }
  return { byHeader, duplicateKey };
}

function resolveCell(cell: Workbook_Literal | undefined, strings: (string | null)[]): Workbook_Literal {
  if (!cell) return { kind: 'blank', lexical: '' };
  if (cell.kind === 'inlineStr') return { kind: 'text', lexical: cell.lexical };
  if (cell.kind === 's') {
    const value = /^(0|[1-9][0-9]{0,5})$/.test(cell.lexical) ? strings[Number(cell.lexical)] : undefined;
    return typeof value === 'string' ? { kind: 'text', lexical: value } : { kind: 'unsupported', lexical: '' };
  }
  return cell;
}

function bindColumns(
  header: Workbook_Row | undefined,
  expected: Map<string, Profile_Column>,
  strings: (string | null)[],
) {
  const bindings = new Map<string, number>();
  const ignored = new Set<number>();
  for (const [index, literal] of header?.cells ?? []) {
    const cell = resolveCell(literal, strings);
    if (cell.kind === 'blank') continue;
    if (cell.kind !== 'text' || cell.lexical.length > 128) throw new Workbook_Preview_Error('WORKBOOK_HEADER_MISMATCH');
    const name = cell.lexical.trim();
    if (!name) continue;
    if (isTenantHeader(name)) ignored.add(index);
    else {
      if (!expected.has(name) || bindings.has(name)) throw new Workbook_Preview_Error('WORKBOOK_HEADER_MISMATCH');
      bindings.set(name, index);
    }
  }
  if (bindings.size !== expected.size) throw new Workbook_Preview_Error('WORKBOOK_HEADER_MISMATCH');
  return { bindings, allowed: new Set([...bindings.values(), ...ignored]) };
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d{1,3})?$/;
const integer = /^[+-]?\d+$/;
const isoDate = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!isoDate.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateCell(cell: Workbook_Literal, { type, required }: Profile_Column): Issue_Code | undefined {
  const { kind, lexical } = cell;
  if (lexical.length > maxTextLength) return 'UNSUPPORTED_CELL';
  if (kind === 'blank' || (kind === 'text' && !lexical.trim())) return required ? 'REQUIRED' : undefined;
  if (!['n', 'b', 'd', 'text'].includes(kind)) return 'UNSUPPORTED_CELL';
  const valid =
    (type === 'text' && kind === 'text') ||
    (type === 'decimal' &&
      kind === 'n' &&
      lexical.length <= 128 &&
      decimal.test(lexical) &&
      Number.isFinite(Number(lexical))) ||
    (type === 'integer' &&
      kind === 'n' &&
      lexical.length <= 128 &&
      integer.test(lexical) &&
      Number.isSafeInteger(Number(lexical))) ||
    (type === 'boolean' && kind === 'b' && (lexical === '0' || lexical === '1')) ||
    (type === 'iso-date' && (kind === 'd' || kind === 'text') && validDate(lexical));
  return valid ? undefined : 'TYPE_MISMATCH';
}

/** Validates an offline profile without writing or returning workbook values. */
export async function previewWorkbook(bytes: Buffer, inputProfile: unknown): Promise<Workbook_Preview> {
  const { byHeader, duplicateKey } = readProfile(inputProfile);
  const {
    sheets: [[header, ...rows]],
    strings,
  } = await readWorkbookLiterals(bytes);
  const { bindings, allowed } = bindColumns(header, byHeader, strings);
  const columns = [...bindings].map(([name, position]) => ({ position, rule: byHeader.get(name)! }));
  const keys = duplicateKey.map((name) => bindings.get(name)!);
  const rejected = new Set<number>();
  const seen = new Map<string, number>();
  const issues: Workbook_Preview['issues'] = [];
  let omittedIssues = 0;
  const reject = (row: number, position: number | null, code: Issue_Code) => {
    rejected.add(row);
    if (issues.length < PREVIEW_ISSUE_LIMIT) issues.push({ row, column: position, code });
    else omittedIssues++;
  };

  for (const { row, cells } of rows) {
    for (const { position, rule } of columns) {
      const error = validateCell(resolveCell(cells.get(position), strings), rule);
      if (error) reject(row, position, error);
    }
    for (const [position, cell] of cells) {
      if (!allowed.has(position) && cell.kind !== 'blank') reject(row, position, 'UNSUPPORTED_CELL');
    }
    if (!keys.length || rejected.has(row)) continue;
    const tuple = keys.map((position) => resolveCell(cells.get(position), strings).lexical);
    const key = createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
    const first = seen.get(key);
    if (first === undefined) seen.set(key, row);
    else {
      if (!rejected.has(first)) reject(first, null, 'DUPLICATE_KEY');
      reject(row, null, 'DUPLICATE_KEY');
    }
  }
  issues.sort((a, b) => a.row - b.row || (a.column ?? 0) - (b.column ?? 0));
  return { rows: rows.length, accepted: rows.length - rejected.size, rejected: rejected.size, issues, omittedIssues };
}
