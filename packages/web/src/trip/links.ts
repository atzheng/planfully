// Pure helpers for the Links section of trip settings (CONTRACTS.md section 11).
import {
  deriveLinkKeys,
  encodeSecret,
  generateSecret,
  hashAccessToken,
  toBase64Url,
  wrapPrivateKey,
  type CreateLinkRequest,
  type LinkRole,
  type TripLink,
} from '@planfully/shared';

export type LinkStatus = 'active' | 'expired' | 'revoked';
export type LinkExpiry = '7d' | '30d' | 'never';

export type LinkDraft = {
  role: LinkRole;
  label: string;
  /** ISO 8601, or undefined for a link that never expires. */
  expiresAt: string | undefined;
  allowAttachments: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Revoked wins over expired. A link is expired once `expiresAt` is reached. */
export function linkStatus(link: Pick<TripLink, 'revokedAt' | 'expiresAt'>, now: Date): LinkStatus {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt && Date.parse(link.expiresAt) <= now.getTime()) return 'expired';
  return 'active';
}

/** ISO expiry for a choice, or undefined for "never". */
export function expiryFor(choice: LinkExpiry, now: Date): string | undefined {
  if (choice === 'never') return undefined;
  const days = choice === '7d' ? 7 : 30;
  return new Date(now.getTime() + days * DAY_MS).toISOString();
}

/** An error message if the trimmed label is not 1-80 chars, else null. */
export function labelError(label: string): string | null {
  const t = label.trim();
  if (t.length === 0) return 'Give the link a label so you can tell it apart later.';
  if (t.length > 80) return 'The label can be at most 80 characters.';
  return null;
}

/**
 * Generates a fresh link secret in the browser, wraps the trip private key for it and returns the
 * request body plus the URL to hand out. The secret exists only in the returned URL; the caller
 * must show it once and drop it.
 */
export async function buildLink(
  tripId: string,
  draft: LinkDraft,
  privateKey: Uint8Array,
): Promise<{ request: CreateLinkRequest; url: string }> {
  const secret = generateSecret();
  const { accessToken, wrapKey } = await deriveLinkKeys(secret);
  const tokenHash = await hashAccessToken(accessToken);
  const wrapped = await wrapPrivateKey(wrapKey, privateKey, tripId);
  const request: CreateLinkRequest = {
    role: draft.role,
    label: draft.label.trim(),
    allowAttachments: draft.allowAttachments,
    tokenHash,
    wrappedKey: toBase64Url(wrapped),
    ...(draft.expiresAt ? { expiresAt: draft.expiresAt } : {}),
  };
  const url = `${location.origin}/t/${encodeURIComponent(tripId)}#${encodeSecret(secret)}`;
  return { request, url };
}
