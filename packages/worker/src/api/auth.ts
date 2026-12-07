import { hashAccessToken } from '@planfully/shared';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { Env } from '../env';
import { getLinkByTokenHash, isLive, type LinkRow } from '../db/links';
import { getTripById, type TripRow } from '../db/trips';

export type Role = 'owner' | 'write' | 'read';

/**
 * Hono env for routers under /api/trips/:id/*: `c.get('trip')` is the authenticated row,
 * `role` the caller's role and `link` the link row (null for the owner).
 */
export type TripEnv = {
  Bindings: Env;
  Variables: { trip: TripRow; role: Role; link: LinkRow | null };
};

export function bearerToken(header: string | undefined): string | null {
  const m = /^Bearer +(\S+)$/i.exec(header ?? '');
  return m?.[1] ?? null;
}

/** Constant-time equality for strings of any length (compares SHA-256 digests). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 1);
  return diff === 0;
}

const unauthorized = () => new HTTPException(401, { message: 'unauthorized' });

/** Refuses when ADMIN_SECRET is unset/empty or the bearer token does not match. */
export async function requireAdmin(env: Env, header: string | undefined): Promise<void> {
  const token = bearerToken(header);
  if (!env.ADMIN_SECRET || !token || !(await safeEqual(token, env.ADMIN_SECRET))) {
    throw unauthorized();
  }
}

/**
 * Access-token auth for /api/trips/:id/*. Unknown trip, bad token, another trip's link, revoked and
 * expired links are indistinguishable (all 401). Sets `trip`, `role` and `link` on the context.
 * Expiry and revocation are checked on every request.
 */
export const requireTrip = createMiddleware<TripEnv>(async (c, next) => {
  const token = bearerToken(c.req.header('Authorization'));
  const tripId = c.req.param('id') ?? '';
  const trip = await getTripById(c.env, tripId);
  // Always hash, compare and look up the link, so timing does not reveal which check failed.
  const hash = await hashAccessToken(token ?? '');
  const isOwner = await safeEqual(hash, trip?.accessTokenHash ?? '');
  const link = await getLinkByTokenHash(c.env, tripId, hash);
  if (!token || !trip) throw unauthorized();
  if (isOwner) {
    c.set('trip', trip);
    c.set('role', 'owner');
    c.set('link', null);
  } else if (link && isLive(link)) {
    c.set('trip', trip);
    c.set('role', link.role);
    c.set('link', link);
  } else {
    throw unauthorized();
  }
  await next();
});

/** Role guard: 403 unless the caller's role is one of `roles`. Use after requireTrip. */
export const allowRoles = (...roles: Role[]) =>
  createMiddleware<TripEnv>(async (c, next) => {
    if (!roles.includes(c.get('role'))) throw new HTTPException(403, { message: 'forbidden' });
    await next();
  });

/** Blob guard: a non-owner link needs allow_attachments, else 403. */
export const requireAttachments = createMiddleware<TripEnv>(async (c, next) => {
  const link = c.get('link');
  if (link && !link.allowAttachments) throw new HTTPException(403, { message: 'forbidden' });
  await next();
});
