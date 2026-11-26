/** Inspect tenant RLS, app object privileges, and defaults for roles that create app objects. */
import { Client } from 'pg';
import { connectDisposable } from '../Testing/Disposable_Db';
import { describeDatabaseAccessFinding, inspectDatabaseAccess } from './Db_Acl';
import { compareProposedDatabaseBaseline } from './Db_Acl_Baseline';
import { migrationConfig } from './Db_Env';

async function main(args: string[]): Promise<void> {
  const mode = args[0] ?? '--strict';
  if (args.length > 1 || !['--report', '--strict', '--compare-proposed-baseline'].includes(mode)) {
    console.error('Usage: npm run Db_Rls_Check -- [--report|--strict|--compare-proposed-baseline]');
    process.exitCode = 1;
    return;
  }
  const compare = mode === '--compare-proposed-baseline';
  const strict = mode === '--strict';
  const client = compare ? await connectDisposable('migration') : new Client(migrationConfig());
  try {
    if (!compare) await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const report = await inspectDatabaseAccess(client);
    await client.query('COMMIT');
    for (const table of report.tenantRls) {
      if (table.enabled && table.forced && table.tenantPolicy && !table.extraPermissivePolicy) {
        console.log(`RLS verified: app.${table.name}`);
      }
    }
    const outcome = strict ? 'FAIL' : 'GAP';
    report.findings.forEach((finding) => console.log(`${outcome}: ${finding}`));
    if (compare) {
      let drift: ReturnType<typeof compareProposedDatabaseBaseline>;
      try {
        drift = compareProposedDatabaseBaseline(report.normalizedFindings);
      } catch {
        console.error('The unapproved database access proposal could not be read or validated.');
        process.exitCode = 1;
        return;
      }
      const { added, removed } = drift;
      added.forEach((finding) => console.error(`ADDED: ${describeDatabaseAccessFinding(finding)}`));
      removed.forEach((finding) => console.error(`REMOVED: ${describeDatabaseAccessFinding(finding)}`));
      if (added.length > 0 || removed.length > 0) {
        console.error('Disposable database findings differ from the unapproved review proposal. Review the changes.');
        process.exitCode = 1;
      } else {
        console.log(`Disposable database findings match the unapproved review proposal (${report.findings.length} findings). Security approval remains pending.`);
      }
    } else if (report.findings.length === 0) {
      console.log('RLS coverage and database access checks OK');
    } else {
      console.log(`${report.findings.length} database access finding(s) require attention`);
      if (strict) process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Database access inspection could not complete. Check the migration connection and arguments.');
    process.exitCode = 1;
  });
}
