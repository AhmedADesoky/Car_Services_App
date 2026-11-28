/** Inspect tenant RLS, app object privileges, and defaults for roles that create app objects. */
import { Client } from 'pg';
import { connectDisposable, connectDisposableScenario } from '../Testing/Disposable_Db';
import { describeDatabaseAccessFinding, inspectDatabaseAccess } from './Db_Acl';
import { compareProposedDatabaseBaseline } from './Db_Acl_Baseline';
import { migrationConfig } from './Db_Env';
import { verifyRuntimeAcl } from './Verify_Runtime_Acl';

async function main(args: string[]): Promise<void> {
  const mode = args[0] ?? '--strict';
  const scenario = args[1];
  if (args.length > 2 || (scenario !== undefined && mode !== '--compare-proposed-baseline') ||
      !['--report', '--strict', '--strict-disposable', '--compare-proposed-baseline'].includes(mode)) {
    console.error('Usage: npm run Db_Rls_Check -- [--report|--strict|--strict-disposable|--compare-proposed-baseline [scenario]]');
    process.exitCode = 1;
    return;
  }
  const compare = mode === '--compare-proposed-baseline';
  const strict = mode === '--strict' || mode === '--strict-disposable';
  const fixture = compare || mode === '--strict-disposable';
  const client = scenario ? await connectDisposableScenario('migration', scenario)
    : fixture ? await connectDisposable('migration') : new Client(migrationConfig());
  try {
    if (!fixture) await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const report = await inspectDatabaseAccess(client);
    const findings = compare ? report.findings : await verifyRuntimeAcl(client, report);
    await client.query('COMMIT');
    for (const table of report.tenantRls) {
      if (table.enabled && table.forced && table.tenantPolicy && !table.extraPermissivePolicy) {
        console.log(`RLS verified: app.${table.name}`);
      }
    }
    const outcome = strict ? 'FAIL' : 'GAP';
    findings.forEach((finding) => console.log(`${outcome}: ${finding}`));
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
    } else if (findings.length === 0) {
      console.log('RLS coverage and database access checks OK');
    } else {
      console.log(`${findings.length} database access finding(s) require attention`);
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
