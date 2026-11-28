import { Client } from 'pg';
import { z } from 'zod';
import { migrationConfig, migrationEndpoint } from './Db_Env';

export class Provisioning_Error extends Error {}

export const Provisioning_Target = z.object({
  expectedDatabase: z.string().min(1).max(63),
  expectedHost: z.string().min(1).max(253),
  expectedPort: z.number().int().min(1).max(65_535),
  expectedLogin: z.string().min(1).max(63),
});
type Target = z.infer<typeof Provisioning_Target>;

export async function provisioningInput(): Promise<unknown> {
  if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
    throw new Provisioning_Error('Provide --apply and the reviewed JSON input on stdin');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > 64 * 1024) throw new Provisioning_Error('Provisioning input exceeds the permitted size');
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new Provisioning_Error('Provisioning input must be valid JSON');
  }
}

export function assertProvisioningEndpoint(client: Pick<Client, 'host' | 'port'>, target: Target): void {
  if (client.host.toLowerCase() !== target.expectedHost.toLowerCase() || client.port !== target.expectedPort) {
    throw new Provisioning_Error('The connection does not match the intended database host and port');
  }
}

export function provisioningClient(input: unknown): Client {
  const target = Provisioning_Target.safeParse(input);
  if (!target.success) throw new Provisioning_Error('Provide the intended database, host, port and login');
  const config = migrationConfig();
  migrationEndpoint(config.connectionString ?? '', process.env.MIGRATION_CONNECTION_MODE);
  const client = new Client(config);
  assertProvisioningEndpoint(client, target.data);
  return client;
}

export async function assertProvisioningDatabase(client: Pick<Client, 'query'>, target: Target) {
  const { rows: [identity] } = await client.query<{ database: string; login: string; effective_role: string; writable: boolean }>(
    `SELECT pg_catalog.current_database() AS database, session_user AS login, current_user AS effective_role,
            (NOT pg_catalog.pg_is_in_recovery() AND pg_catalog.current_setting('transaction_read_only') = 'off') AS writable`);
  if (identity?.database !== target.expectedDatabase || !identity.writable) {
    throw new Provisioning_Error('The selected database does not match the intended writable database');
  }
  if (identity.login !== target.expectedLogin || identity.effective_role !== target.expectedLogin) {
    throw new Provisioning_Error('The connected database login and effective role do not match the intended login');
  }
}

export function reportProvisioningFailure(error: unknown): void {
  console.error(error instanceof Provisioning_Error ? error.message : 'Platform provisioning could not complete');
  process.exitCode = 1;
}
