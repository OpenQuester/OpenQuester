import { ClientResponse } from "domain/enums/ClientResponse";
import { ClientError } from "domain/errors/ClientError";

/** Old packages may carry one extension. Only the digest identifies stored bytes. */
export const MEDIA_FILENAME = /^[a-f0-9]{32}(?:\.[a-z0-9]+)?$/i;

/** Match the database migration for immutable pre-migration game snapshots.
 * The old object key builder dropped everything after the last dot.
 */
export function snapshotMediaDigest(filename: string): string | undefined {
  return /^([a-f0-9]{32})(?:\.[^.]*)?$/i.exec(filename)?.[1].toLowerCase();
}

export function mediaDigest(filename: string): string {
  if (!MEDIA_FILENAME.test(filename)) {
    throw new ClientError(ClientResponse.INVALID_INPUT);
  }

  return filename.slice(0, 32).toLowerCase();
}
