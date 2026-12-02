import { createHash } from 'node:crypto';
import { glob, readFile } from 'node:fs/promises';
import diff from 'diff';
import prettier from 'prettier';

const patterns = [
  '{src,Database,Tests}/**/*.{ts,json}',
  'Tooling/**/*.{js,mjs,ts}',
  'eslint.config.mjs',
  '.prettierrc.json',
  'package.json',
  'nest-cli.json',
  'tsconfig*.json',
];
const config = JSON.parse(await readFile('.prettierrc.json', 'utf8'));
const files = [];
for await (const file of glob(patterns)) files.push(file);
files.sort();

if (files.length === 0) throw new Error('Run the Backend format check from Backend');

async function formattingEdits(file) {
  // Use the same file content on Windows checkouts and in CI.
  const source = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  const formatted = await prettier.format(source, { ...config, filepath: file });
  const edits = [];
  const changes = [];
  let line = 1;
  let startLine = 1;
  const finishEdit = () => {
    if (changes.length === 0) return;
    const fingerprint = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
    edits.push({ fingerprint, line: startLine });
    changes.length = 0;
  };
  for (const part of diff.diffLines(source, formatted)) {
    if (part.added || part.removed) {
      if (changes.length === 0) startLine = line;
      changes.push([Boolean(part.added), part.value]);
    } else finishEdit();
    if (!part.added) line += part.count;
  }
  finishEdit();
  return edits;
}

if (process.argv.includes('--snapshot')) {
  const snapshots = await Promise.all(files.map(async (file) => [file, await formattingEdits(file)]));
  const baseline = {};
  for (const [file, edits] of snapshots) {
    if (edits.length > 0) baseline[file] = edits.map(({ fingerprint }) => fingerprint);
  }
  console.log(JSON.stringify(baseline, null, 2));
} else {
  const baseline = JSON.parse(await readFile('.prettier-baseline.json', 'utf8'));
  let legacyEdits = 0;
  let newFiles = 0;
  for (const file of files) {
    const approved = [...(baseline[file] ?? [])];
    let firstNewEdit;
    for (const edit of await formattingEdits(file)) {
      const index = approved.indexOf(edit.fingerprint);
      if (index < 0) firstNewEdit ??= edit.line;
      else {
        approved.splice(index, 1);
        legacyEdits++;
      }
    }
    if (firstNewEdit !== undefined) {
      newFiles++;
      console.error(`${file}:${firstNewEdit}: new Prettier formatting changes`);
    }
  }
  if (newFiles > 0) process.exitCode = 1;
  else console.log(`Prettier checked ${files.length} files (${legacyEdits} existing formatting changes).`);
}
