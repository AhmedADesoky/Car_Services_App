import { execFile } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';

const run = promisify(execFile);

/** Headless Chrome prints a self-contained HTML page to PDF (no network, own throw-away profile). */
export async function htmlToPdf(chromePath: string, html: string): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'report-'));
  try {
    const file = join(dir, 'report.html');
    const out = join(dir, 'report.pdf');
    writeFileSync(file, html, 'utf8');
    const args = ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--print-to-pdf-no-header', '--disable-extensions',
      '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'profile')}`,
      `--print-to-pdf=${out}`, pathToFileURL(file).href];
    if (process.env.CHROME_NO_SANDBOX === '1') args.unshift('--no-sandbox');
    await run(chromePath, args, { timeout: 30_000, windowsHide: true });
    const pdf = readFileSync(out);
    if (pdf.subarray(0, 4).toString() !== '%PDF') throw new Error('Chrome did not produce a PDF');
    return pdf;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const escHtml = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
