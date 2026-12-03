import { HttpStatus } from '@nestjs/common';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';

/**
 * Optimistic concurrency for edits (If-Match: <version>). Two managers editing the same record cannot silently
 * overwrite each other: the second save gets 412 VERSION_CONFLICT and reloads. Missing header = last write wins
 * (old app versions); the apps always send it.
 */
export function expectedVersion(ifMatch: string | undefined, current: number): void {
  if (ifMatch === undefined || ifMatch === '' || ifMatch === '*') return;
  const wanted = Number(String(ifMatch).replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(wanted)) throw new Api_Error(HttpStatus.BAD_REQUEST, 'IF_MATCH_INVALID', 'If-Match must be the record version');
  if (wanted !== current) {
    throw new Api_Error(HttpStatus.PRECONDITION_FAILED, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.', [{ currentVersion: current }]);
  }
}
