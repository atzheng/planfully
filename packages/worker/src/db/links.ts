import type { LinkRole, TripLink } from '@planfully/shared';
import type { Env } from '../env';

/** At most this many live (not revoked, not expired) links per trip. */
export const MAX_LIVE_LINKS = 50;

/** Full row, camelCase. Contains secrets (tokenHash, wrappedKey): never serialise directly, use toTripLink. */
export interface LinkRow {
  linkId: string;
  tripId: string;
  role: LinkRole;
  label: string;
  tokenHash: string;
  /** base64url */
  wrappedKey: string;
  allowAttachments: boolean;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

interface RawLinkRow {
  link_id: string;
  trip_id: string;
  role: LinkRole;
  label: string;
  token_hash: string;
  wrapped_key: string;
  allow_attachments: number;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

function fromRaw(r: RawLinkRow): LinkRow {
  return {
    linkId: r.link_id,
    tripId: r.trip_id,
    role: r.role,
    label: r.label,
    tokenHash: r.token_hash,
    wrappedKey: r.wrapped_key,
    allowAttachments: r.allow_attachments !== 0,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
  };
}

/** The public view: no tokenHash, no wrappedKey. */
export function toTripLink(r: LinkRow): TripLink {
  return {
    linkId: r.linkId,
    role: r.role,
    label: r.label,
    allowAttachments: r.allowAttachments,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
  };
}

/** True while the link may be used: not revoked and not past its expiry. */
export function isLive(r: LinkRow, now: Date = new Date()): boolean {
  if (r.revokedAt !== null) return false;
  return r.expiresAt === null || Date.parse(r.expiresAt) > now.getTime();
}

export interface NewLink {
  role: LinkRole;
  label: string;
  tokenHash: string;
  wrappedKey: string;
  allowAttachments: boolean;
  /** ISO 8601 UTC */
  expiresAt: string | null;
}

export type CreateLinkResult =
  { ok: true; link: LinkRow } | { ok: false; reason: 'duplicate' | 'cap' };

function isTokenHashCollision(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.message} ${String(err.cause ?? '')}` : String(err);
  return /UNIQUE constraint failed: trip_links\.token_hash/i.test(msg);
}

/**
 * Inserts a link unless the trip already has MAX_LIVE_LINKS live ones. The cap check and the insert
 * are one statement, so concurrent creates cannot exceed it.
 */
export async function createLink(
  env: Env,
  tripId: string,
  input: NewLink,
): Promise<CreateLinkResult> {
  const now = new Date().toISOString();
  const row: LinkRow = {
    linkId: crypto.randomUUID(),
    tripId,
    role: input.role,
    label: input.label,
    tokenHash: input.tokenHash,
    wrappedKey: input.wrappedKey,
    allowAttachments: input.allowAttachments,
    createdAt: now,
    expiresAt: input.expiresAt,
    revokedAt: null,
  };
  try {
    const res = await env.DB.prepare(
      `INSERT INTO trip_links (link_id, trip_id, role, label, token_hash, wrapped_key, allow_attachments, created_at, expires_at, revoked_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL
       WHERE (SELECT count(*) FROM trip_links
              WHERE trip_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)) < ?`,
    )
      .bind(
        row.linkId,
        tripId,
        row.role,
        row.label,
        row.tokenHash,
        row.wrappedKey,
        row.allowAttachments ? 1 : 0,
        row.createdAt,
        row.expiresAt,
        tripId,
        now,
        MAX_LIVE_LINKS,
      )
      .run();
    if (res.meta.changes === 0) return { ok: false, reason: 'cap' };
  } catch (err) {
    if (isTokenHashCollision(err)) return { ok: false, reason: 'duplicate' };
    throw err;
  }
  return { ok: true, link: row };
}

/** Newest first, including revoked and expired. */
export async function listLinks(env: Env, tripId: string): Promise<LinkRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM trip_links WHERE trip_id = ? ORDER BY created_at DESC, rowid DESC',
  )
    .bind(tripId)
    .all<RawLinkRow>();
  return results.map(fromRaw);
}

/** Scoped to the trip: a link's token hash only resolves under its own trip. */
export async function getLinkByTokenHash(
  env: Env,
  tripId: string,
  tokenHash: string,
): Promise<LinkRow | null> {
  const r = await env.DB.prepare('SELECT * FROM trip_links WHERE token_hash = ? AND trip_id = ?')
    .bind(tokenHash, tripId)
    .first<RawLinkRow>();
  return r ? fromRaw(r) : null;
}

/** Sets revoked_at if it is null. Returns false when the link does not belong to this trip. Idempotent. */
export async function revokeLink(env: Env, tripId: string, linkId: string): Promise<boolean> {
  await env.DB.prepare(
    'UPDATE trip_links SET revoked_at = ? WHERE link_id = ? AND trip_id = ? AND revoked_at IS NULL',
  )
    .bind(new Date().toISOString(), linkId, tripId)
    .run();
  const r = await env.DB.prepare('SELECT 1 AS x FROM trip_links WHERE link_id = ? AND trip_id = ?')
    .bind(linkId, tripId)
    .first();
  return r !== null;
}
