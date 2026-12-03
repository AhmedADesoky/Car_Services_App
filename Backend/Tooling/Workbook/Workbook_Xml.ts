import { SaxesParser, type SaxesTagNS } from 'saxes';
import { readSharedStringLiterals, readWorksheetLiterals, type Workbook_Literals } from './Workbook_Literals';
import {
  spreadsheetNamespace as spreadsheet,
  Workbook_Rejection,
  worksheetPart,
  worksheetRelationshipsPart,
  type Workbook_Limits,
} from './Workbook_Policy';

const packageTypes = 'http://schemas.openxmlformats.org/package/2006/content-types';
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const worksheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const workbookPath = 'xl/workbook.xml';
const validIdentifier = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const reference = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;

type Relationship = { type: string; target: string };
export type Workbook_Shape = { worksheets: number; rows: number; cells: number };
export interface Workbook_Parts {
  contentTypes: Map<string, string>;
  packageRelationships: Map<string, Relationship>;
  workbookRelationships: Map<string, Relationship>;
  worksheetIds: string[];
  worksheetParts: Set<string>;
  shape: Workbook_Shape;
  literals?: Workbook_Literals;
}

function invalid(): never {
  throw new Workbook_Rejection('WORKBOOK_INVALID');
}

function unsupported(): never {
  throw new Workbook_Rejection('WORKBOOK_UNSUPPORTED');
}

function checkLimit(exceeded: boolean): void {
  if (exceeded) throw new Workbook_Rejection('WORKBOOK_LIMIT_EXCEEDED');
}

function attr(tag: SaxesTagNS, key: string): string {
  return tag.attributes[key]?.value ?? '';
}

function hasTag(tag: SaxesTagNS | undefined, uri: string, local: string): boolean {
  return tag?.uri === uri && tag.local === local;
}

function addRelationship(tag: SaxesTagNS, prefix: string, targetMap: Map<string, Relationship>): void {
  const id = attr(tag, 'Id');
  const mode = attr(tag, 'TargetMode');
  const target = attr(tag, 'Target');
  if (mode && mode !== 'Internal') unsupported();
  if (!validIdentifier.test(id) || targetMap.has(id) || !target) invalid();
  targetMap.set(id, {
    type: attr(tag, 'Type'),
    target: target.startsWith('/') ? target.slice(1) : prefix + target,
  });
}

function columnNumber(value: string): number {
  let column = 0;
  for (const letter of value) column = column * 26 + letter.charCodeAt(0) - 64;
  return column;
}

export function inspectXml(path: string, parts: Workbook_Parts, limits: Workbook_Limits) {
  const xml = new SaxesParser({ xmlns: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parents: SaxesTagNS[] = [];
  const worksheet = worksheetPart.test(path);
  const contentTypes = path === '[Content_Types].xml';
  const relationships = path.endsWith('.rels');
  const emptyWorksheetRelationships = worksheetRelationshipsPart.test(path);
  const packageRoot = path === '_rels/.rels';
  const workbook = path === workbookPath;
  const sharedStrings = path === 'xl/sharedStrings.xml';
  let sheetDataSeen = false;
  let lastRow = 0;
  let lastColumn = 0;

  let readingSheet: ReturnType<typeof readWorksheetLiterals> | undefined;
  if (worksheet) {
    parts.worksheetParts.add(path);
    checkLimit(++parts.shape.worksheets > limits.worksheets);
    if (parts.literals) {
      const rows: Workbook_Literals['sheets'][number] = [];
      parts.literals.sheets.push(rows);
      readingSheet = readWorksheetLiterals(rows);
    }
  }
  const readingStrings =
    sharedStrings && parts.literals && readSharedStringLiterals(parts.literals.strings, limits.cells);

  xml.on('error', invalid);
  xml.on('doctype', unsupported);
  xml.on('xmldecl', ({ encoding }) => {
    if (encoding && !/^UTF-8$/i.test(encoding)) unsupported();
  });
  xml.on('opentag', (tag) => {
    const parent = parents.at(-1);
    checkLimit(parents.length >= 32);
    if (!parent) {
      if (
        (worksheet && !hasTag(tag, spreadsheet, 'worksheet')) ||
        (readingStrings && !hasTag(tag, spreadsheet, 'sst')) ||
        (workbook && !hasTag(tag, spreadsheet, 'workbook')) ||
        (contentTypes && !hasTag(tag, packageTypes, 'Types')) ||
        (relationships && !hasTag(tag, packageRels, 'Relationships'))
      ) {
        invalid();
      }
    } else if (emptyWorksheetRelationships) {
      unsupported();
    } else if (contentTypes && hasTag(tag, packageTypes, 'Override')) {
      const name = attr(tag, 'PartName');
      if (parents.length !== 1 || !name.startsWith('/') || parts.contentTypes.has(name.slice(1))) invalid();
      parts.contentTypes.set(name.slice(1), attr(tag, 'ContentType'));
    } else if (relationships && hasTag(tag, packageRels, 'Relationship')) {
      if (parents.length !== 1) invalid();
      const type = packageRoot ? parts.packageRelationships : parts.workbookRelationships;
      addRelationship(tag, packageRoot ? '' : 'xl/', type);
    } else if (workbook && hasTag(tag, spreadsheet, 'sheet')) {
      if (parents.length !== 2 || !hasTag(parent, spreadsheet, 'sheets')) invalid();
      const rel = Object.values(tag.attributes).find((value) => value.uri === officeRels && value.local === 'id');
      if (!rel || !validIdentifier.test(rel.value)) invalid();
      parts.worksheetIds.push(rel.value);
      checkLimit(parts.worksheetIds.length > limits.worksheets);
    } else if (worksheet && tag.uri === spreadsheet) {
      if (tag.local === 'f' || tag.local === 'hyperlink') unsupported();
      if (tag.local === 'sheetData') {
        if (sheetDataSeen || !hasTag(parent, spreadsheet, 'worksheet') || parents.length !== 1) invalid();
        sheetDataSeen = true;
      }
      if (tag.local === 'row') {
        if (!hasTag(parent, spreadsheet, 'sheetData') || parents.length !== 2) invalid();
        const row = attr(tag, 'r');
        if (!/^[1-9][0-9]{0,6}$/.test(row) || Number(row) <= lastRow || Number(row) > 1_048_576) invalid();
        lastRow = Number(row);
        lastColumn = 0;
        checkLimit(++parts.shape.rows > limits.rows);
      }
      if (tag.local === 'c') {
        if (!hasTag(parent, spreadsheet, 'row') || parents.length !== 3) invalid();
        const cell = reference.exec(attr(tag, 'r'));
        if (!cell || Number(cell[2]) !== lastRow) invalid();
        const column = columnNumber(cell[1]);
        if (column <= lastColumn || column > 16_384) invalid();
        lastColumn = column;
        checkLimit(++parts.shape.cells > limits.cells);
      }
    }
    readingSheet?.open(tag, parents, lastRow, lastColumn);
    if (readingStrings) readingStrings.open(tag, parents);
    parents.push(tag);
  });
  const text = (value: string) => {
    if (emptyWorksheetRelationships && value.trim()) unsupported();
    readingSheet?.text(value);
    if (readingStrings) readingStrings.text(value);
  };
  xml.on('text', text);
  xml.on('cdata', text);
  xml.on('closetag', (tag) => {
    readingSheet?.close(tag, parents.length);
    if (readingStrings) readingStrings.close(tag, parents.length);
    parents.pop();
  });

  return {
    write: (chunk: Buffer) => xml.write(decoder.decode(chunk, { stream: true })),
    close: () => {
      xml.write(decoder.decode()).close();
      if (worksheet && !sheetDataSeen) invalid();
    },
  };
}

export function verifyWorkbookParts(parts: Workbook_Parts, names: ReadonlySet<string>): Workbook_Shape {
  if (!names.has(workbookPath) || !names.has('[Content_Types].xml') || parts.worksheetIds.length === 0) invalid();
  if (parts.contentTypes.get(workbookPath) !== workbookType) unsupported();
  for (const name of parts.contentTypes.keys()) if (!names.has(name)) invalid();
  for (const name of names) {
    const match = worksheetRelationshipsPart.exec(name);
    if (match && !parts.worksheetParts.has(`xl/worksheets/${match[1]}`)) invalid();
  }

  const packageTargets = new Map([
    [`${officeRels}/officeDocument`, workbookPath],
    [`${officeRels}/extended-properties`, 'docProps/app.xml'],
    [`${packageRels}/metadata/core-properties`, 'docProps/core.xml'],
  ]);
  let mainDocuments = 0;
  for (const { type, target } of parts.packageRelationships.values()) {
    if (packageTargets.get(type) !== target || !names.has(target)) unsupported();
    if (target === workbookPath) mainDocuments++;
  }
  if (mainDocuments !== 1) invalid();

  const adjuncts = new Map([
    [`${officeRels}/styles`, 'xl/styles.xml'],
    [`${officeRels}/sharedStrings`, 'xl/sharedStrings.xml'],
    [`${officeRels}/theme`, 'xl/theme/theme1.xml'],
  ]);
  const worksheetRelations = new Map<string, string>();
  for (const [id, { type, target }] of parts.workbookRelationships) {
    if (type === `${officeRels}/worksheet`) worksheetRelations.set(id, target);
    else if (adjuncts.get(type) !== target || !names.has(target)) unsupported();
  }
  if (parts.literals && names.has('xl/sharedStrings.xml')) {
    const hasSharedStrings = [...parts.workbookRelationships.values()].some(
      ({ type }) => type === `${officeRels}/sharedStrings`,
    );
    if (!hasSharedStrings) invalid();
  }

  const seen = new Set<string>();
  for (const id of parts.worksheetIds) {
    const part = worksheetRelations.get(id);
    if (!part || seen.has(part) || !parts.worksheetParts.has(part) || parts.contentTypes.get(part) !== worksheetType) {
      invalid();
    }
    seen.add(part);
  }
  if (seen.size !== parts.worksheetParts.size || seen.size !== worksheetRelations.size) invalid();
  return parts.shape;
}
