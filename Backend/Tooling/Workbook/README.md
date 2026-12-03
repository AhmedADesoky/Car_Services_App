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

The workbook preflight counts structure only. Domain templates, row mappings, preview counts and confirm/undo behavior need separate contracts.
