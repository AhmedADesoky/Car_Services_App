import { readFileSync } from 'fs';
import { ConnectionOptions } from 'tls';
import type { ClientBase } from 'pg';

/** node-postgres takes parsed URL settings over explicit Client/Pool settings. */
export function isSafeDatabaseUrl(connectionString: string): boolean {
  const url = URL.parse(connectionString);
  return Boolean(url && ['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname &&
    url.username && url.pathname.length > 1 && !url.hash &&
    [...url.searchParams.keys()].every((key) => key === 'application_name') &&
    url.searchParams.getAll('application_name').length <= 1);
}

/** Use the configured trust anchor, or the system trust store for non-production. */
export function dbSslOptions(caPath = process.env.DB_SSL_CA_PATH): ConnectionOptions {
  if (!caPath) {
    if (process.env.NODE_ENV === 'production') throw new Error('DB_SSL_CA_PATH is required in production');
    return { rejectUnauthorized: true };
  }
  try {
    const ca = readFileSync(caPath, 'utf8');
    if (ca.trim()) return { ca, rejectUnauthorized: true };
  } catch {
    // Report the configuration key without a filesystem path or underlying error.
  }
  throw new Error('DB_SSL_CA_PATH must point to a readable CA certificate');
}

export function verifiedDatabaseOptions(connectionString: string, caPath?: string) {
  if (!isSafeDatabaseUrl(connectionString)) {
    throw new Error('Use a PostgreSQL URL with no connection overrides; configure TLS separately');
  }
  return { connectionString, ssl: dbSslOptions(caPath) };
}

export function verifyRuntimeLogin(expectedRole: 'app_rw' | 'platform_rw' | 'usage_rw') {
  return async (client: ClientBase): Promise<void> => {
    const query = {
      text: `
        SELECT current_user = $1 AND session_user = $1 AND r.rolcanlogin
           AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit)
           AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid) AS verified
          FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
      values: [expectedRole],
      query_timeout: 1000,
    };
    const { rows: [identity] } = await client.query<{ verified: boolean }>(query);
    if (!identity?.verified) throw new Error('Unexpected database runtime identity');
  };
}
