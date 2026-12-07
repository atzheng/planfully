import { RosterMemberSchema, fromBase64Url, type TripMeta } from '@planfully/shared';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import type { LinkRow } from '../db/links';
import { createTrip, updateTrip, type TripRow } from '../db/trips';
import { allowRoles, requireAdmin, type Role, type TripEnv } from './auth';

const publicKey = z.string().refine((s) => {
  try {
    return fromBase64Url(s).length === 32;
  } catch {
    return false;
  }
}, 'publicKey must be 32 bytes, base64url');

const roster = z.array(RosterMemberSchema).max(50);

/** Trim, lowercase, drop empties and duplicates. */
const allowedSenders = z
  .array(z.string().max(320))
  .max(100)
  .transform((a) => [...new Set(a.map((s) => s.trim().toLowerCase()).filter(Boolean))]);

const name = z.string().trim().min(1).max(200);

const CreateBody = z.strictObject({
  name,
  publicKey,
  accessTokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  roster,
  allowedSenders,
});

const PatchBody = z.strictObject({
  name: name.optional(),
  roster: roster.optional(),
  allowedSenders: allowedSenders.optional(),
});

const MAX_BODY_BYTES = 64 * 1024;

/** Reads the body as text, rejecting with 413 once it exceeds MAX_BODY_BYTES. */
async function readLimitedText(req: Request): Promise<string> {
  const tooLarge = () => new HTTPException(413, { message: 'body too large' });
  const declared = req.headers.get('Content-Length');
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) throw tooLarge();
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    all.set(ch, off);
    off += ch.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const text = await readLimitedText(req);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HTTPException(400, { message: 'invalid JSON' });
  }
  const r = schema.safeParse(json);
  if (!r.success) throw new HTTPException(400, { message: 'invalid body' });
  return r.data;
}

/**
 * Public view of a trip for a caller of the given role; never includes dedupeKey or accessTokenHash.
 * Non-owner roles get their link's wrappedKey and allowAttachments; 'read' does not get the trip
 * address or allowed senders.
 */
export function toTripMeta(
  row: TripRow,
  env: Env,
  role: Role = 'owner',
  link: LinkRow | null = null,
): TripMeta {
  const meta: TripMeta = {
    id: row.id,
    name: row.name,
    domain: env.TRIP_DOMAIN,
    publicKey: row.publicKey,
    roster: row.roster,
    createdAt: row.createdAt,
    role,
  };
  if (role !== 'read') {
    meta.address = row.address;
    meta.allowedSenders = row.allowedSenders;
  }
  if (role !== 'owner' && link) {
    meta.wrappedKey = link.wrappedKey;
    meta.allowAttachments = link.allowAttachments;
  }
  return meta;
}

export const tripsRouter = new Hono<TripEnv>();

// Admin-guarded; not under :id so the access-token middleware does not apply.
tripsRouter.post('/', async (c) => {
  await requireAdmin(c.env, c.req.header('Authorization'));
  const body = await parseBody(c.req.raw, CreateBody);
  const row = await createTrip(c.env, body);
  return c.json(
    { id: row.id, address: row.address, domain: c.env.TRIP_DOMAIN, role: 'owner' as const },
    201,
  );
});

tripsRouter.get('/:id', allowRoles('owner', 'write', 'read'), (c) =>
  c.json(toTripMeta(c.get('trip'), c.env, c.get('role'), c.get('link'))),
);

tripsRouter.patch('/:id', allowRoles('owner', 'write'), async (c) => {
  const patch = await parseBody(c.req.raw, PatchBody);
  const row = await updateTrip(c.env, c.get('trip').id, patch);
  if (!row) throw new HTTPException(404, { message: 'not found' });
  return c.json(toTripMeta(row, c.env, c.get('role'), c.get('link')));
});
