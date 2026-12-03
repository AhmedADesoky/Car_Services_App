# Offline XLSX workbook preflight

From `Backend/`, run this command with Node 22 and the locked development dependencies. Use a local synthetic `.xlsx` workbook.

```sh
node --require ts-node/register/transpile-only Tooling/Workbook/Preflight_Xlsx.ts /absolute/path/to/synthetic.xlsx
```

The command reads one regular file and rejects symlinks to the input. It produces a JSON object with `worksheets`, `rows` and `cells` on success. Failure exits `1` with a fixed code on stderr. The command does not display or store filenames, worksheet names, cell values, relationship targets or parser messages.

The preflight checks the ZIP signature and part integrity, canonical file names, unique entries, UTF-8 XML syntax, workbook and worksheet content types, and internal relationships for a subset of plain OOXML workbooks. It refuses worksheet cell formulas, hyperlinks, DTDs, external relationships and additional features carried in unsupported parts. Text is treated as data. Use this preflight for the supported synthetic files. Excel may support workbooks beyond this subset. Compatibility with Excel-generated files and a complete domain preview require further validation.

- Input size is capped at 10,000,000 bytes. The archive is scanned one entry at a time with no extraction to disk.
- The expanded archive has a 32 MiB aggregate budget and an 8 MiB budget per part. Both declared and streamed expanded sizes are checked.
- The archive can contain up to 128 entries and 16 worksheets. The XML depth is at most 32 elements.
- Counts are limited to 10,000 declared worksheet rows and 200,000 declared cells across the workbook. A header or styled empty row consumes the same budget as any other declared row.

Run the focused tests with `npm test -- --runInBand --runTestsByPath Tests/Configuration/Workbook_Preflight.spec.ts`. The tests create synthetic XLSX archives and check success, malformed files, resource limits, the 10,000-row boundary and redacted command output.

## Offline row preview and report

Use one synthetic sheet with the first declared row as the header. Supply an explicit validation profile, for example:

```json
{
  "columns": [
    { "header": "Reference", "type": "text", "required": true },
    { "header": "Quantity", "type": "integer", "required": false }
  ],
  "duplicateKey": ["Reference"]
}
```

```sh
node --require ts-node/register/transpile-only Tooling/Workbook/Preflight_Xlsx.ts \
  --preview /absolute/path/to/profile.json /absolute/path/to/synthetic.xlsx \
  --report /absolute/path/to/new-rejections.xlsx
```

`--report` is optional. Preview returns counts of accepted and rejected rows, plus up to 1,000 issues and the number omitted. Issues contain the physical row, column when applicable, and a fixed code. Exit `0` means all data rows passed. Exit `2` means the preview completed with rejected rows. Exit `1` means the file, profile, headers or report could not be processed. The JSON and optional XLSX contain no source cells, headers, workbook paths or parser errors.

The preview matches headers after trimming and ignores conventional `tenant_id` spellings. Every other header needs a matching profile field. Supported field types are `text`, `decimal`, `integer`, `boolean` and `iso-date`. Integers must be safe JavaScript integers. Dates use real `YYYY-MM-DD` literals. Excel date serials need an explicit future mapping. The scanner reads plain inline and shared string cells. It rejects unsupported cell forms and literals over 4,096 characters. The archive limits still apply to the header and empty declared rows. Empty worksheet relationship parts are accepted for standard literal workbooks. Relationships inside those parts are rejected.

An optional composite key uses only required text fields and compares their exact values. Every otherwise valid row in a duplicate group is rejected. Repeating the command makes no changes to the input or a database. The offline counts describe validation outcomes. The product's `new`, `updated`, `create`, `update` and `skip` decisions require approved domain matching and authorized source lookups.

The workbook writer publishes only a Summary and a Rejections sheet. It creates a new file with mode `0600` and refuses to overwrite an existing file or symlink. Text cells neutralize the six formula prefixes in Assignment §8. `write-excel-file` 4.1.1 and `fflate` 0.8.3 are locked development dependencies for the approved offline report. The local operator owns the report file and its cleanup. The seven-day storage lifecycle applies to future Station export jobs.

Run `npm test -- --runInBand --runTestsByPath Tests/Configuration/Workbook_Preflight.spec.ts Tests/Configuration/Workbook_Report.spec.ts` for focused validation. [Data Exchange contract decisions](../../../Docs/Project_Execution/DATA_EXCHANGE_CONTRACTS.md)
