// Key handling in one place. Everything derived from the URL secret is registered for redaction
// here, so no later code has to remember to. The URL secret is either the owner secret or a
// revocable link secret (CONTRACTS.md section 11); the shared resolveTripAccess tells them apart
// by the server's answer, so the CLI never derives trip keys directly.

import {
  createApiClient,
  deriveLinkKeys,
  resolveTripAccess,
  toBase64Url,
  type FetchLike,
  type TripMeta,
  type TripRole,
} from '@planfully/shared';
import { mapError } from './load';
import { registerSecret } from './redact';
import { parseTripUrl } from './url';

export type Access = {
  origin: string;
  tripId: string;
  accessToken: string;
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  role: TripRole;
  /** False for a link made without attachments; always true for the owner. */
  allowAttachments: boolean;
  /** The trip meta fetched while resolving (loadTrip reuses it instead of asking again). */
  meta: TripMeta;
};

/**
 * Parses the pasted trip URL, asks the server for the role and recovers the trip key (derived
 * for the owner, unwrapped for a link). One GET /api/trips/:id. Throws CliError with
 * secret-free messages.
 */
export async function resolveAccess(urlArg: string, fetchFn?: FetchLike): Promise<Access> {
  const hash = urlArg.indexOf('#');
  if (hash >= 0) registerSecret(urlArg.slice(hash + 1));
  const url = parseTripUrl(urlArg);
  registerSecret(url.fragment);
  // Register everything derived before any request or unwrap can fail and echo it.
  const { accessToken, wrapKey } = await deriveLinkKeys(url.secret);
  registerSecret(accessToken);
  registerSecret(toBase64Url(wrapKey));
  const client = createApiClient({ baseUrl: url.origin, fetch: fetchFn });
  try {
    const a = await resolveTripAccess(client, url.tripId, url.secret);
    registerSecret(a.accessToken);
    registerSecret(toBase64Url(a.privateKey));
    return {
      origin: url.origin,
      tripId: url.tripId,
      accessToken: a.accessToken,
      privateKey: a.privateKey,
      publicKey: a.publicKey,
      role: a.role,
      allowAttachments: a.allowAttachments,
      meta: a.meta,
    };
  } catch (e) {
    throw mapError(e, url.origin);
  }
}
