import type { PoolClient } from 'pg';

/** Serialize invitation changes and station status transitions for the same station. */
export function lockOwnerInvitation(tx: Pick<PoolClient, 'query'>, stationId: string) {
  return tx.query('SELECT pg_catalog.pg_advisory_xact_lock(170320, pg_catalog.hashtext($1))', [stationId]);
}
