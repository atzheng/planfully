// Key handling in one place. Everything derived from the URL secret is registered for redaction
// here, so no later code has to remember to. A later bead swaps the inside of resolveAccess for
// the shared resolveTripAccess (CONTRACTS.md section 11); callers keep this shape.

import { deriveTripKeys, toBase64Url } from '@planfully/shared';
import { registerSecret } from './redact';
import { parseTripUrl } from './url';

export type Access = {
  origin: string;
  tripId: string;
  accessToken: string;
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  role: 'owner';
};

/** Parses the pasted trip URL and derives the keys. Throws CliError with secret-free messages. */
export async function resolveAccess(urlArg: string): Promise<Access> {
  const hash = urlArg.indexOf('#');
  if (hash >= 0) registerSecret(urlArg.slice(hash + 1));
  const url = parseTripUrl(urlArg);
  registerSecret(url.fragment);
  const keys = await deriveTripKeys(url.secret);
  registerSecret(keys.accessToken);
  registerSecret(toBase64Url(keys.privateKey));
  return {
    origin: url.origin,
    tripId: url.tripId,
    accessToken: keys.accessToken,
    privateKey: keys.privateKey,
    publicKey: keys.publicKey,
    role: 'owner',
  };
}
