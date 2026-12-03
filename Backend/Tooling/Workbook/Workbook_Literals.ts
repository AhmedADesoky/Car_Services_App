import type { SaxesTagNS } from 'saxes';
import { spreadsheetNamespace, Workbook_Rejection } from './Workbook_Policy';

export type Workbook_Literal = { kind: string; lexical: string };
export type Workbook_Row = { row: number; cells: Map<number, Workbook_Literal> };
export type Workbook_Literals = { sheets: Workbook_Row[][]; strings: (string | null)[] };

function isTag(tag: SaxesTagNS | undefined, local: string): boolean {
  return tag?.uri === spreadsheetNamespace && tag.local === local;
}

function literalToken() {
  let pieces: string[] = [];
  let depth = 0;
  let seen = false;
  let ambiguous = false;
  return {
    open(at: number, permitted: boolean) {
      ambiguous ||= depth !== 0 || (permitted && seen);
      if (permitted) {
        depth = at;
        seen = true;
      }
    },
    close(at: number) {
      if (depth === at) depth = 0;
    },
    text(value: string) {
      if (depth) pieces.push(value);
      else if (value.trim()) ambiguous = true;
    },
    unsupported() {
      ambiguous = true;
    },
    finish(): { seen: boolean; text: string; ambiguous: boolean } {
      const result = { seen, text: pieces.join(''), ambiguous };
      pieces = [];
      depth = 0;
      seen = false;
      ambiguous = false;
      return result;
    },
  };
}

/** Consumes the same XML events as structural verification. Literal values stay inside offline preview. */
export function readWorksheetLiterals(rows: Workbook_Row[]) {
  const token = literalToken();
  let row: Workbook_Row | undefined;
  let cell: { column: number; kind: string; inlineSeen: boolean } | undefined;

  return {
    open(tag: SaxesTagNS, parents: SaxesTagNS[], rowNumber: number, column: number) {
      const depth = parents.length;
      if (depth === 2 && isTag(tag, 'row')) row = { row: rowNumber, cells: new Map() };
      if (depth === 3 && isTag(tag, 'c')) {
        cell = { column, kind: tag.attributes.t?.value ?? 'n', inlineSeen: false };
        return;
      }
      if (!cell) return;
      if (depth === 4 && isTag(tag, 'is') && cell.kind === 'inlineStr' && !cell.inlineSeen) {
        cell.inlineSeen = true;
        return;
      }
      const value = depth === 4 && isTag(tag, 'v') && cell.kind !== 'inlineStr';
      const inline = depth === 5 && isTag(tag, 't') && isTag(parents[4], 'is') && cell.kind === 'inlineStr';
      if (!value && !inline) token.unsupported();
      token.open(depth + 1, value || inline);
    },
    text(value: string) {
      if (cell) token.text(value);
    },
    close(tag: SaxesTagNS, depth: number) {
      token.close(depth);
      if (depth === 4 && isTag(tag, 'c') && cell && row) {
        const value = token.finish();
        const kind = value.ambiguous ? 'unsupported' : value.seen ? cell.kind : 'blank';
        row.cells.set(cell.column, { kind, lexical: value.text });
        cell = undefined;
      }
      if (depth === 3 && isTag(tag, 'row') && row) {
        rows.push(row);
        row = undefined;
      }
    },
  };
}

export function readSharedStringLiterals(strings: (string | null)[], limit: number) {
  const token = literalToken();
  let entry = false;
  return {
    open(tag: SaxesTagNS, parents: SaxesTagNS[]) {
      const depth = parents.length;
      if (depth === 1 && isTag(parents[0], 'sst') && isTag(tag, 'si')) {
        entry = true;
      } else if (entry) {
        const plainText = depth === 2 && isTag(tag, 't');
        if (!plainText) token.unsupported();
        token.open(depth + 1, plainText);
      }
    },
    text(value: string) {
      if (entry) token.text(value);
    },
    close(tag: SaxesTagNS, depth: number) {
      token.close(depth);
      if (depth === 2 && entry && isTag(tag, 'si')) {
        if (strings.length >= limit) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
        const value = token.finish();
        strings.push(value.ambiguous || !value.seen ? null : value.text);
        entry = false;
      }
    },
  };
}
