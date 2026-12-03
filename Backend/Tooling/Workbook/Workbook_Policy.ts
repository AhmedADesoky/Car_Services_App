export const workbookLimits = {
  archiveBytes: 10_000_000,
  expandedBytes: 32 * 1024 * 1024,
  partBytes: 8 * 1024 * 1024,
  entries: 128,
  worksheets: 16,
  rows: 10_000,
  cells: 200_000,
};
export type Workbook_Limits = typeof workbookLimits;

export type Workbook_Code = 'WORKBOOK_INVALID' | 'WORKBOOK_UNSUPPORTED' | 'WORKBOOK_LIMIT_EXCEEDED';
export class Workbook_Rejection extends Error {
  constructor(readonly code: Workbook_Code) {
    super(code);
  }
}

export const worksheetPart = /^xl\/worksheets\/sheet[1-9][0-9]{0,3}\.xml$/;
export const worksheetRelationshipsPart = /^xl\/worksheets\/_rels\/(sheet[1-9][0-9]{0,3}\.xml)\.rels$/;
export const spreadsheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
