import { CreateLinkRequestSchema, fromBase64Url } from '@planfully/shared';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createLink, listLinks, revokeLink, toTripLink } from '../db/links';
import { allowRoles, type TripEnv } from './auth';
import { parseBody } from './trips';

/** Version byte 1 | nonce 12 | ciphertext 32 | tag 16 (CONTRACTS.md section 11). */
const WRAPPED_KEY_BYTES = 61;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function validWrappedKey(s: string): boolean {
  if (!BASE64URL.test(s) || s.length !== Math.ceil((WRAPPED_KEY_BYTES * 4) / 3)) return false;
  try {
    const bytes = fromBase64Url(s);
    return bytes.length === WRAPPED_KEY_BYTES && bytes[0] === 1;
  } catch {
    return false;
  }
}

/** Longest expiry accepted. Also keeps stored values in the fixed-width `YYYY-MM-DDTHH:MM:SS.sssZ` form. */
const MAX_EXPIRY_MS = 10 * 365 * 24 * 3600 * 1000;

/** Normalised ISO string, or null if `s` is not an ISO 8601 date-time in the future and within 10 years. */
function futureIso(s: string): string | null {
  if (!ISO_8601.test(s)) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t) || t <= Date.now() || t > Date.now() + MAX_EXPIRY_MS) return null;
  return new Date(t).toISOString();
}

export const linksRouter = new Hono<TripEnv>();

// Owner only. Auth is mounted in app.ts.
linksRouter.use('*', allowRoles('owner'));

linksRouter.get('/', async (c) => {
  const rows = await listLinks(c.env, c.get('trip').id);
  return c.json({ links: rows.map(toTripLink) });
});

linksRouter.post('/', async (c) => {
  const body = await parseBody(c.req.raw, CreateLinkRequestSchema);
  if (!validWrappedKey(body.wrappedKey)) {
    throw new HTTPException(400, { message: 'invalid wrappedKey' });
  }
  let expiresAt: string | null = null;
  if (body.expiresAt !== undefined) {
    expiresAt = futureIso(body.expiresAt);
    if (!expiresAt) throw new HTTPException(400, { message: 'expiresAt must be in the future' });
  }
  const res = await createLink(c.env, c.get('trip').id, {
    role: body.role,
    label: body.label,
    tokenHash: body.tokenHash,
    wrappedKey: body.wrappedKey,
    allowAttachments: body.allowAttachments,
    expiresAt,
  });
  if (!res.ok) {
    throw new HTTPException(409, {
      message: res.reason === 'cap' ? 'too many active links' : 'link already exists',
    });
  }
  return c.json(toTripLink(res.link), 201);
});

// Idempotent: revoking an already revoked link is 204 and keeps the first revokedAt.
linksRouter.delete('/:linkId', async (c) => {
  const found = await revokeLink(c.env, c.get('trip').id, c.req.param('linkId'));
  if (!found) throw new HTTPException(404, { message: 'not found' });
  return c.body(null, 204);
});
