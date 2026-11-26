import { ClientConfig } from 'pg';

export type Migration_Connection_Mode = 'direct' | 'session';
export class Migration_Connection_Error extends Error {}

export function assertMigrationConnectionMode(mode: unknown, host: string, port: number): asserts mode is Migration_Connection_Mode {
  if (mode !== 'direct' && mode !== 'session') {
    throw new Migration_Connection_Error('Set MIGRATION_CONNECTION_MODE to direct or session for a session-affine endpoint');
  }
  const hostname = host.toLowerCase().replace(/\.$/, '');
  if (hostname.endsWith('.pooler.supabase.com') && (port !== 5432 || mode !== 'session')) {
    throw new Migration_Connection_Error('Use the Supabase session pooler on port 5432 with migration connection mode session');
  }
}

export function migrationEndpoint(connectionString: string, mode: unknown): Migration_Connection_Mode {
  const url = URL.parse(connectionString);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw new Migration_Connection_Error('Use a PostgreSQL URL for the session-affine migration connection');
  }
  for (const [name, value] of url.searchParams) {
    const option = name.toLowerCase();
    const setting = value.trim().toLowerCase();
    if ((['pool_mode', 'pooling_mode'].includes(option) && setting !== 'session') ||
        (option === 'pgbouncer' && !['false', '0', 'off'].includes(setting))) {
      throw new Migration_Connection_Error('Transaction or statement pooling is unsupported for migrations');
    }
  }
  assertMigrationConnectionMode(mode, url.hostname, Number(url.port || 5432));
  return mode;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.includes('YOUR-')) {
    throw new Error(`Missing ${name} in Backend/.env (see .env.example)`);
  }
  return value;
}

// Supabase requires TLS. For dev we accept the pooler certificate; in production pin the Supabase CA
// by setting DB_SSL_CA_PATH (see Docs/Setup_Guide.md).
export function sslOption(): ClientConfig['ssl'] {
  return { rejectUnauthorized: false };
}

/** Admin connection for the standalone migration and ACL commands, through a session-affine endpoint. */
export function migrationConfig(): ClientConfig {
  // Library callers in the disposable fixture supply their own connection without loading a dotenv file.
  require('dotenv/config');
  return { connectionString: required('MIGRATION_DATABASE_URL'), ssl: sslOption() };
}
