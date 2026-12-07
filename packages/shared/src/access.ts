// Key resolution for owner and link URLs (CONTRACTS.md section 11, "Access resolution").
// The fragment secret is either the owner secret or a link secret; the server's answer to
// GET /api/trips/:id (the role) tells them apart.

import type { ApiClient } from './api';
import {
  derivePublicKey,
  deriveLinkKeys,
  deriveTripKeys,
  fromBase64Url,
  toBase64Url,
  unwrapPrivateKey,
} from './crypto';
import type { TripMeta, TripRole } from './schema';

export type TripAccess = {
  role: TripRole;
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  accessToken: string;
  allowAttachments: boolean;
  meta: TripMeta;
};

export type AccessErrorCode =
  'missing-wrapped-key' | 'malformed-wrapped-key' | 'unwrap-failed' | 'public-key-mismatch';

/** The secret authenticated, but its key material does not open this trip. The store maps it to `undecryptable`. */
export class AccessError extends Error {
  readonly code: AccessErrorCode;
  constructor(code: AccessErrorCode, message: string) {
    super(message);
    this.name = 'AccessError';
    this.code = code;
  }
}

/**
 * Recovers the trip private key for a link: unwrap `wrappedKey` (base64url) with the link
 * secret's wrap key, bound to `tripId`, and check it against `publicKey` (base64url).
 * Throws AccessError. Also used to open a cached link trip offline.
 */
export async function unwrapLinkKeys(
  secret: Uint8Array,
  tripId: string,
  wrappedKey: string | undefined,
  publicKey: string,
): Promise<{ privateKey: Uint8Array; publicKey: Uint8Array }> {
  if (!wrappedKey) throw new AccessError('missing-wrapped-key', 'link has no wrapped key');
  let wrapped: Uint8Array;
  try {
    wrapped = fromBase64Url(wrappedKey);
  } catch {
    throw new AccessError('malformed-wrapped-key', 'wrapped key is not valid base64url');
  }
  let privateKey: Uint8Array;
  try {
    const { wrapKey } = await deriveLinkKeys(secret);
    privateKey = await unwrapPrivateKey(wrapKey, wrapped, tripId);
  } catch {
    throw new AccessError('unwrap-failed', 'could not unwrap the trip key');
  }
  const pub = derivePublicKey(privateKey);
  if (toBase64Url(pub) !== publicKey) {
    throw new AccessError('public-key-mismatch', 'unwrapped key does not match the trip');
  }
  return { privateKey, publicKey: pub };
}

export async function resolveTripAccess(
  client: Pick<ApiClient, 'getTrip'>,
  tripId: string,
  secret: Uint8Array,
): Promise<TripAccess> {
  const { accessToken } = await deriveLinkKeys(secret);
  const meta = await client.getTrip({ tripId, accessToken });
  // Meta from before link support has no role: it came from an owner-only server.
  const role: TripRole = meta.role ?? 'owner';
  if (role === 'owner') {
    // No public-key comparison here: the owner key is derived, not unwrapped, so a mismatch
    // can only mean wrong trip data, which already surfaces as undecryptable records.
    const { privateKey, publicKey } = await deriveTripKeys(secret);
    return { role, privateKey, publicKey, accessToken, allowAttachments: true, meta };
  }
  const keys = await unwrapLinkKeys(secret, tripId, meta.wrappedKey, meta.publicKey);
  return {
    role,
    ...keys,
    accessToken,
    // Fail closed if a non-owner response lacks the flag.
    allowAttachments: meta.allowAttachments ?? false,
    meta,
  };
}
