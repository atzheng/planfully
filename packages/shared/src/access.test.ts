import { beforeAll, describe, expect, test, vi } from 'vitest';
import { AccessError, resolveTripAccess } from './access';
import { ApiError } from './api';
import {
  deriveLinkKeys,
  derivePublicKey,
  deriveTripKeys,
  generateSecret,
  toBase64Url,
  wrapPrivateKey,
} from './crypto';
import type { TripMeta } from './schema';

const TRIP = 't1';
const ownerSecret = generateSecret();
const linkSecret = generateSecret();

let ownerKeys: Awaited<ReturnType<typeof deriveTripKeys>>;
let linkKeys: Awaited<ReturnType<typeof deriveLinkKeys>>;
let wrapped: string;
let base: TripMeta;

beforeAll(async () => {
  ownerKeys = await deriveTripKeys(ownerSecret);
  linkKeys = await deriveLinkKeys(linkSecret);
  wrapped = toBase64Url(await wrapPrivateKey(linkKeys.wrapKey, ownerKeys.privateKey, TRIP));
  base = {
    id: TRIP,
    name: 'Lisbon',
    address: 'a@b.c',
    domain: 'b.c',
    publicKey: toBase64Url(ownerKeys.publicKey),
    roster: [],
    allowedSenders: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    role: 'owner',
  };
});

const clientFor = (meta: TripMeta | Error) => ({
  getTrip: vi.fn(async () => {
    if (meta instanceof Error) throw meta;
    return meta;
  }),
});
const linkMeta = (over: Partial<TripMeta> = {}): TripMeta => ({
  ...base,
  role: 'write',
  wrappedKey: wrapped,
  allowAttachments: true,
  ...over,
});
const codeOf = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AccessError);
  return (e as AccessError).code;
};

describe('resolveTripAccess', () => {
  test('owner: keys derived from the secret, token sent, attachments allowed', async () => {
    const client = clientFor(base);
    const a = await resolveTripAccess(client, TRIP, ownerSecret);
    expect(client.getTrip).toHaveBeenCalledWith({
      tripId: TRIP,
      accessToken: ownerKeys.accessToken,
    });
    expect(a.role).toBe('owner');
    expect(a.privateKey).toEqual(ownerKeys.privateKey);
    expect(a.publicKey).toEqual(ownerKeys.publicKey);
    expect(a.accessToken).toBe(ownerKeys.accessToken);
    expect(a.allowAttachments).toBe(true);
    expect(a.meta).toBe(base);
  });

  test('meta without role (pre-links server) is an owner', async () => {
    const { role: _role, ...legacy } = base;
    const a = await resolveTripAccess(clientFor(legacy as TripMeta), TRIP, ownerSecret);
    expect(a.role).toBe('owner');
    expect(a.privateKey).toEqual(ownerKeys.privateKey);
  });

  test('write link: unwraps the trip key and uses the link token', async () => {
    const client = clientFor(linkMeta());
    const a = await resolveTripAccess(client, TRIP, linkSecret);
    expect(client.getTrip).toHaveBeenCalledWith({
      tripId: TRIP,
      accessToken: linkKeys.accessToken,
    });
    expect(a.role).toBe('write');
    expect(a.privateKey).toEqual(ownerKeys.privateKey);
    expect(a.publicKey).toEqual(derivePublicKey(ownerKeys.privateKey));
    expect(a.accessToken).toBe(linkKeys.accessToken);
    expect(a.allowAttachments).toBe(true);
  });

  test('read link without attachments; meta omits address and allowedSenders', async () => {
    const { address: _a, allowedSenders: _s, ...rest } = linkMeta();
    const a = await resolveTripAccess(
      clientFor({ ...rest, role: 'read', allowAttachments: false }),
      TRIP,
      linkSecret,
    );
    expect(a.role).toBe('read');
    expect(a.allowAttachments).toBe(false);
    expect(a.privateKey).toEqual(ownerKeys.privateKey);
  });

  test('non-owner without allowAttachments fails closed', async () => {
    const { allowAttachments: _x, ...rest } = linkMeta();
    const a = await resolveTripAccess(clientFor(rest), TRIP, linkSecret);
    expect(a.allowAttachments).toBe(false);
  });

  test('missing wrappedKey for a non-owner', async () => {
    const { wrappedKey: _w, ...rest } = linkMeta();
    expect(await codeOf(resolveTripAccess(clientFor(rest), TRIP, linkSecret))).toBe(
      'missing-wrapped-key',
    );
  });

  test('malformed base64 in wrappedKey', async () => {
    const code = await codeOf(
      resolveTripAccess(clientFor(linkMeta({ wrappedKey: '!!!not base64!!!' })), TRIP, linkSecret),
    );
    expect(code).toBe('malformed-wrapped-key');
  });

  test('wrong trip id (AAD) fails to unwrap', async () => {
    const code = await codeOf(resolveTripAccess(clientFor(linkMeta()), 'other-trip', linkSecret));
    expect(code).toBe('unwrap-failed');
  });

  test('tampered wrappedKey fails to unwrap', async () => {
    const bytes = Uint8Array.from(Buffer.from(wrapped, 'base64url'));
    bytes[30] = (bytes[30] ?? 0) ^ 1;
    const code = await codeOf(
      resolveTripAccess(
        clientFor(linkMeta({ wrappedKey: Buffer.from(bytes).toString('base64url') })),
        TRIP,
        linkSecret,
      ),
    );
    expect(code).toBe('unwrap-failed');
  });

  test('wrong-length wrappedKey fails to unwrap', async () => {
    const code = await codeOf(
      resolveTripAccess(
        clientFor(linkMeta({ wrappedKey: wrapped.slice(0, 40) })),
        TRIP,
        linkSecret,
      ),
    );
    expect(['unwrap-failed', 'malformed-wrapped-key']).toContain(code);
  });

  test('wrapped under a different link secret fails to unwrap', async () => {
    const code = await codeOf(resolveTripAccess(clientFor(linkMeta()), TRIP, generateSecret()));
    expect(code).toBe('unwrap-failed');
  });

  test('public key of the unwrapped key must match meta.publicKey', async () => {
    const other = await deriveTripKeys(generateSecret());
    const code = await codeOf(
      resolveTripAccess(
        clientFor(linkMeta({ publicKey: toBase64Url(other.publicKey) })),
        TRIP,
        linkSecret,
      ),
    );
    expect(code).toBe('public-key-mismatch');
  });

  test.each([401, 403, 404])('ApiError %i propagates', async (status) => {
    const err = new ApiError(status, 'nope');
    await expect(resolveTripAccess(clientFor(err), TRIP, linkSecret)).rejects.toBe(err);
  });
});
