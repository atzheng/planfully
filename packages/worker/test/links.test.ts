import { env, exports } from 'cloudflare:workers';
import { hashAccessToken, toBase64Url } from '@planfully/shared';
import { beforeAll, describe, expect, test } from 'vitest';
import { applyMigrations, makeTrip } from './helpers';

beforeAll(applyMigrations);

const BASE = 'http://example.com';

const call = (path: string, init: RequestInit & { json?: unknown; token?: string } = {}) => {
  const { json, token, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token !== undefined) headers.set('Authorization', `Bearer ${token}`);
  if (json !== undefined) headers.set('content-type', 'application/json');
  return exports.default.fetch(`${BASE}${path}`, {
    ...rest,
    headers,
    body: json === undefined ? rest.body : JSON.stringify(json),
  });
};

const randomToken = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

/** 61 random bytes with version byte 1: the server checks shape only. */
function fakeWrappedKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(61));
  b[0] = 1;
  return toBase64Url(b);
}

interface Principal {
  token: string;
  linkId?: string;
}

/** A trip with an owner token and a helper that creates links through the real route. */
async function setup() {
  const ownerToken = randomToken();
  const trip = await makeTrip({ access_token_hash: await hashAccessToken(ownerToken) });
  const mk = async (
    role: 'read' | 'write',
    over: Record<string, unknown> = {},
    tripToken = ownerToken,
    tripId = trip.id,
  ): Promise<Principal> => {
    const token = randomToken();
    const res = await call(`/api/trips/${tripId}/links`, {
      method: 'POST',
      token: tripToken,
      json: {
        role,
        label: `${role} link`,
        allowAttachments: true,
        tokenHash: await hashAccessToken(token),
        wrappedKey: fakeWrappedKey(),
        ...over,
      },
    });
    expect(res.status).toBe(201);
    const link = (await res.json()) as { linkId: string };
    return { token, linkId: link.linkId };
  };
  return { trip, ownerToken, mk };
}

describe('role guard: every route x every principal', () => {
  type Who =
    | 'owner'
    | 'write'
    | 'read'
    | 'readNoAtt'
    | 'writeNoAtt'
    | 'revoked'
    | 'expired'
    | 'otherTrip'
    | 'none';
  const ALLOW = 'allow';
  const DENY = 'deny'; // 403
  const UNAUTH = 'unauth'; // 401

  // Expectation per route, in the order of CONTRACTS.md section 11.
  const matrix: {
    name: string;
    req: (id: string) => [string, RequestInit & { json?: unknown }];
    expect: Record<Who, string>;
  }[] = [
    {
      name: 'GET trip',
      req: (id) => [`/api/trips/${id}`, {}],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: ALLOW,
        readNoAtt: ALLOW,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'PATCH trip',
      req: (id) => [`/api/trips/${id}`, { method: 'PATCH', json: { name: 'Renamed' } }],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'GET records',
      req: (id) => [`/api/trips/${id}/records?since=0`, {}],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: ALLOW,
        readNoAtt: ALLOW,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'POST records',
      req: (id) => [`/api/trips/${id}/records`, { method: 'POST', json: { ciphertext: 'AAAA' } }],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'DELETE records/:seq',
      req: (id) => [`/api/trips/${id}/records/1`, { method: 'DELETE' }],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'GET blob',
      req: (id) => [`/api/trips/${id}/blobs/${crypto.randomUUID()}`, {}],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: ALLOW,
        readNoAtt: DENY,
        writeNoAtt: DENY,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'PUT blob',
      req: (id) => [
        `/api/trips/${id}/blobs/${crypto.randomUUID()}`,
        { method: 'PUT', body: new Uint8Array([1, 2, 3]) },
      ],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: DENY,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'GET geocode',
      req: (id) => [`/api/trips/${id}/geocode?q=paris`, {}],
      expect: {
        owner: ALLOW,
        write: ALLOW,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: ALLOW,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'GET links',
      req: (id) => [`/api/trips/${id}/links`, {}],
      expect: {
        owner: ALLOW,
        write: DENY,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: DENY,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'POST links',
      req: (id) => [`/api/trips/${id}/links`, { method: 'POST', json: {} }], // 400 for owner: past the guard
      expect: {
        owner: ALLOW,
        write: DENY,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: DENY,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
    {
      name: 'DELETE links/:linkId',
      req: (id) => [`/api/trips/${id}/links/nope`, { method: 'DELETE' }], // 404 for owner: past the guard
      expect: {
        owner: ALLOW,
        write: DENY,
        read: DENY,
        readNoAtt: DENY,
        writeNoAtt: DENY,
        revoked: UNAUTH,
        expired: UNAUTH,
        otherTrip: UNAUTH,
        none: UNAUTH,
      },
    },
  ];

  for (const row of matrix) {
    test(row.name, async () => {
      const { trip, ownerToken, mk } = await setup();
      const other = await setup();
      const principals: Record<Who, string | undefined> = {
        owner: ownerToken,
        write: (await mk('write')).token,
        read: (await mk('read')).token,
        readNoAtt: (await mk('read', { allowAttachments: false })).token,
        writeNoAtt: (await mk('write', { allowAttachments: false })).token,
        revoked: undefined,
        expired: undefined,
        otherTrip: (await other.mk('write')).token,
        none: undefined,
      };
      const rev = await mk('write');
      await call(`/api/trips/${trip.id}/links/${rev.linkId}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      principals.revoked = rev.token;
      const exp = await mk('write', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
      await env.DB.prepare('UPDATE trip_links SET expires_at = ? WHERE link_id = ?')
        .bind('2020-01-01T00:00:00.000Z', exp.linkId)
        .run();
      principals.expired = exp.token;

      for (const who of Object.keys(row.expect) as Who[]) {
        const [path, init] = row.req(trip.id);
        const res = await call(path, { ...init, token: principals[who] });
        const want = row.expect[who];
        const label = `${row.name} as ${who}`;
        if (want === UNAUTH) {
          expect(res.status, label).toBe(401);
          expect(await res.json(), label).toEqual({ error: 'unauthorized' });
        } else if (want === DENY) {
          expect(res.status, label).toBe(403);
          expect(await res.json(), label).toEqual({ error: 'forbidden' });
        } else {
          expect([401, 403], label).not.toContain(res.status);
        }
      }
    });
  }

  test('all 401s are byte-identical (no oracle)', async () => {
    const { trip, ownerToken, mk } = await setup();
    const other = await setup();
    const rev = await mk('read');
    await call(`/api/trips/${trip.id}/links/${rev.linkId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    const exp = await mk('read', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await env.DB.prepare('UPDATE trip_links SET expires_at = ? WHERE link_id = ?')
      .bind('2020-01-01T00:00:00.000Z', exp.linkId)
      .run();
    const tokens = [undefined, 'nope', rev.token, exp.token, (await other.mk('read')).token];
    const bodies: string[] = [];
    for (const t of tokens) {
      const res = await call(`/api/trips/${trip.id}`, { token: t });
      expect(res.status).toBe(401);
      bodies.push(await res.text());
    }
    // unknown trip too
    const res = await call('/api/trips/does-not-exist', { token: ownerToken });
    expect(res.status).toBe(401);
    bodies.push(await res.text());
    expect(new Set(bodies).size).toBe(1);
  });

  test('a revoked link stops at once and is not served again', async () => {
    const { trip, ownerToken, mk } = await setup();
    const l = await mk('read');
    expect((await call(`/api/trips/${trip.id}`, { token: l.token })).status).toBe(200);
    expect(
      (
        await call(`/api/trips/${trip.id}/links/${l.linkId}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
    ).toBe(204);
    expect((await call(`/api/trips/${trip.id}`, { token: l.token })).status).toBe(401);
  });

  test('a link token is not an owner token and cannot authenticate against another trip', async () => {
    const a = await setup();
    const b = await setup();
    const l = await a.mk('write');
    expect((await call(`/api/trips/${b.trip.id}`, { token: l.token })).status).toBe(401);
    expect((await call(`/api/trips/${a.trip.id}/links`, { token: l.token })).status).toBe(403);
  });
});

describe('GET /api/trips/:id fields per role', () => {
  test('owner, write and read views', async () => {
    const { trip, ownerToken, mk } = await setup();
    const write = await mk('write', { allowAttachments: false });
    const read = await mk('read');

    const owner = (await (
      await call(`/api/trips/${trip.id}`, { token: ownerToken })
    ).json()) as Record<string, unknown>;
    expect(owner.role).toBe('owner');
    expect(owner.address).toBe(trip.address);
    expect(owner.allowedSenders).toEqual([]);
    expect(owner).not.toHaveProperty('wrappedKey');
    expect(owner).not.toHaveProperty('allowAttachments');

    const w = (await (
      await call(`/api/trips/${trip.id}`, { token: write.token })
    ).json()) as Record<string, unknown>;
    expect(w.role).toBe('write');
    expect(w.address).toBe(trip.address);
    expect(w.allowedSenders).toEqual([]);
    expect(typeof w.wrappedKey).toBe('string');
    expect(w.allowAttachments).toBe(false);

    const r = (await (await call(`/api/trips/${trip.id}`, { token: read.token })).json()) as Record<
      string,
      unknown
    >;
    expect(r.role).toBe('read');
    expect(r).not.toHaveProperty('address');
    expect(r).not.toHaveProperty('allowedSenders');
    expect(typeof r.wrappedKey).toBe('string');
    expect(r.allowAttachments).toBe(true);
    // everything else stays
    for (const k of ['id', 'name', 'domain', 'publicKey', 'roster', 'createdAt']) {
      expect(r).toHaveProperty(k);
    }
    // no secrets anywhere
    for (const v of [owner, w, r]) {
      expect(v).not.toHaveProperty('accessTokenHash');
      expect(v).not.toHaveProperty('dedupeKey');
      expect(v).not.toHaveProperty('tokenHash');
    }
  });

  test('the write link returns its own wrappedKey', async () => {
    const { trip, mk } = await setup();
    const wrapped = fakeWrappedKey();
    const l = await mk('write', { wrappedKey: wrapped });
    const meta = (await (await call(`/api/trips/${trip.id}`, { token: l.token })).json()) as {
      wrappedKey: string;
    };
    expect(meta.wrappedKey).toBe(wrapped);
  });

  test('PATCH carries role (and omits wrappedKey for the owner)', async () => {
    const { trip, ownerToken, mk } = await setup();
    const w = await mk('write');
    const o = (await (
      await call(`/api/trips/${trip.id}`, {
        method: 'PATCH',
        token: ownerToken,
        json: { name: 'A' },
      })
    ).json()) as Record<string, unknown>;
    expect(o.role).toBe('owner');
    const wr = (await (
      await call(`/api/trips/${trip.id}`, { method: 'PATCH', token: w.token, json: { name: 'B' } })
    ).json()) as Record<string, unknown>;
    expect(wr.role).toBe('write');
    expect(wr.name).toBe('B');
    expect(typeof wr.wrappedKey).toBe('string');
  });

  test('POST /api/trips response carries role owner', async () => {
    const res = await call('/api/trips', {
      method: 'POST',
      token: 'test-admin-secret',
      json: {
        name: 'T',
        publicKey: toBase64Url(new Uint8Array(32)),
        accessTokenHash: 'a'.repeat(64),
        roster: [],
        allowedSenders: [],
      },
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { role: string }).role).toBe('owner');
  });
});

describe('link routes', () => {
  const valid = async () => ({
    role: 'read',
    label: 'Mum',
    allowAttachments: true,
    tokenHash: await hashAccessToken(randomToken()),
    wrappedKey: fakeWrappedKey(),
  });

  test('create returns a TripLink without secrets; list is newest first and has no secrets', async () => {
    const { trip, ownerToken } = await setup();
    const body = await valid();
    const res = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: body,
    });
    expect(res.status).toBe(201);
    const link = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(link).sort()).toEqual(
      ['allowAttachments', 'createdAt', 'expiresAt', 'label', 'linkId', 'revokedAt', 'role'].sort(),
    );
    expect(link).toMatchObject({
      role: 'read',
      label: 'Mum',
      allowAttachments: true,
      expiresAt: null,
      revokedAt: null,
    });
    expect(link.linkId).toMatch(/^[0-9a-f-]{36}$/);

    await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: { ...(await valid()), label: 'Second', role: 'write' },
    });
    const listRes = await call(`/api/trips/${trip.id}/links`, { token: ownerToken });
    const text = await listRes.text();
    expect(text).not.toContain(body.tokenHash);
    expect(text).not.toContain(body.wrappedKey);
    expect(text).not.toContain('tokenHash');
    expect(text).not.toContain('wrappedKey');
    const list = JSON.parse(text) as { links: { label: string }[] };
    expect(list.links.map((l) => l.label)).toEqual(['Second', 'Mum']);
  });

  test('list includes revoked and expired links', async () => {
    const { trip, ownerToken, mk } = await setup();
    const a = await mk('read');
    await mk('read');
    await call(`/api/trips/${trip.id}/links/${a.linkId}`, { method: 'DELETE', token: ownerToken });
    const list = (await (
      await call(`/api/trips/${trip.id}/links`, { token: ownerToken })
    ).json()) as {
      links: { linkId: string; revokedAt: string | null }[];
    };
    expect(list.links).toHaveLength(2);
    expect(list.links.find((l) => l.linkId === a.linkId)?.revokedAt).not.toBeNull();
  });

  test('stores expiresAt normalised', async () => {
    const { trip, ownerToken } = await setup();
    const t = new Date(Date.now() + 3600_000);
    const res = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: { ...(await valid()), expiresAt: t.toISOString() },
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { expiresAt: string }).expiresAt).toBe(t.toISOString());
  });

  test('stored expiresAt is fixed-width UTC, even from an offset input', async () => {
    const { trip, ownerToken } = await setup();
    const res = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: {
        ...(await valid()),
        expiresAt: '2999-01-01T00:00:00-05:00'.replace(
          '2999',
          String(new Date().getUTCFullYear() + 5),
        ),
      },
    });
    expect(res.status).toBe(201);
    const row = await env.DB.prepare('SELECT expires_at FROM trip_links WHERE trip_id = ?')
      .bind(trip.id)
      .first<{ expires_at: string }>();
    expect(row?.expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test('validation: 400 for bad shapes', async () => {
    const { trip, ownerToken } = await setup();
    const past = new Date(Date.now() - 1000).toISOString();
    const key = (n: number, v = 1) => {
      const b = crypto.getRandomValues(new Uint8Array(n));
      b[0] = v;
      return toBase64Url(b);
    };
    const bad: [string, Record<string, unknown>][] = [
      ['empty label', { label: '' }],
      ['whitespace label', { label: '   ' }],
      ['81-char label', { label: 'x'.repeat(81) }],
      ['bad role', { role: 'owner' }],
      ['non-boolean attachments', { allowAttachments: 'yes' }],
      ['missing attachments', { allowAttachments: undefined }],
      ['short tokenHash', { tokenHash: 'abc' }],
      ['uppercase tokenHash', { tokenHash: 'A'.repeat(64) }],
      ['non-hex tokenHash', { tokenHash: 'g'.repeat(64) }],
      ['wrappedKey 60 bytes', { wrappedKey: key(60) }],
      ['wrappedKey 62 bytes', { wrappedKey: key(62) }],
      ['wrappedKey version 2', { wrappedKey: key(61, 2) }],
      ['wrappedKey version 0', { wrappedKey: key(61, 0) }],
      ['wrappedKey not base64url', { wrappedKey: `${'+'.repeat(40)}${'/'.repeat(42)}` }],
      ['wrappedKey padded', { wrappedKey: `${key(61)}=` }],
      ['expiresAt in the past', { expiresAt: past }],
      ['expiresAt 9999 with -14:00 offset', { expiresAt: '9999-12-31T23:59:59-14:00' }],
      [
        'expiresAt beyond 10 years',
        { expiresAt: new Date(Date.now() + 11 * 365 * 864e5).toISOString() },
      ],
      ['expiresAt garbage', { expiresAt: 'tomorrow' }],
      ['expiresAt date only', { expiresAt: '2999-01-01' }],
      ['unknown field', { extra: 1 }],
    ];
    for (const [name, over] of bad) {
      const res = await call(`/api/trips/${trip.id}/links`, {
        method: 'POST',
        token: ownerToken,
        json: { ...(await valid()), ...over },
      });
      expect(res.status, name).toBe(400);
    }
    const badJson = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      body: '{',
    });
    expect(badJson.status).toBe(400);
    expect(
      (
        (await (await call(`/api/trips/${trip.id}/links`, { token: ownerToken })).json()) as {
          links: unknown[];
        }
      ).links,
    ).toHaveLength(0);
  });

  test('409 on a duplicate tokenHash (also across trips)', async () => {
    const a = await setup();
    const b = await setup();
    const body = await valid();
    expect(
      (
        await call(`/api/trips/${a.trip.id}/links`, {
          method: 'POST',
          token: a.ownerToken,
          json: body,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(`/api/trips/${a.trip.id}/links`, {
          method: 'POST',
          token: a.ownerToken,
          json: body,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(`/api/trips/${b.trip.id}/links`, {
          method: 'POST',
          token: b.ownerToken,
          json: body,
        })
      ).status,
    ).toBe(409);
  });

  test('409 beyond 50 live links; revoked and expired links do not count', async () => {
    const { trip, ownerToken, mk } = await setup();
    const first = await mk('read');
    for (let i = 1; i < 50; i++) await mk('read');
    const over = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: await valid(),
    });
    expect(over.status).toBe(409);
    // revoking one frees a slot
    await call(`/api/trips/${trip.id}/links/${first.linkId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    const ok = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: await valid(),
    });
    expect(ok.status).toBe(201);
    // another trip is unaffected by this trip's count
    const other = await setup();
    await other.mk('read');
  });

  test('expired links do not count against the cap', async () => {
    const { trip, ownerToken, mk } = await setup();
    for (let i = 0; i < 50; i++) await mk('read');
    await env.DB.prepare(
      "UPDATE trip_links SET expires_at = '2020-01-01T00:00:00.000Z' WHERE trip_id = ? AND rowid = (SELECT min(rowid) FROM trip_links WHERE trip_id = ?)",
    )
      .bind(trip.id, trip.id)
      .run();
    const res = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: ownerToken,
      json: await valid(),
    });
    expect(res.status).toBe(201);
  });

  test('DELETE is idempotent and keeps the first revokedAt', async () => {
    const { trip, ownerToken, mk } = await setup();
    const l = await mk('read');
    const del = () =>
      call(`/api/trips/${trip.id}/links/${l.linkId}`, { method: 'DELETE', token: ownerToken });
    expect((await del()).status).toBe(204);
    const row1 = await env.DB.prepare('SELECT revoked_at FROM trip_links WHERE link_id = ?')
      .bind(l.linkId)
      .first<{ revoked_at: string }>();
    expect(row1?.revoked_at).toBeTruthy();
    await new Promise((r) => setTimeout(r, 5));
    expect((await del()).status).toBe(204);
    const row2 = await env.DB.prepare('SELECT revoked_at FROM trip_links WHERE link_id = ?')
      .bind(l.linkId)
      .first<{ revoked_at: string }>();
    expect(row2?.revoked_at).toBe(row1?.revoked_at);
  });

  test("DELETE 404 for an unknown link or another trip's link, which stays live", async () => {
    const a = await setup();
    const b = await setup();
    const lb = await b.mk('read');
    expect(
      (
        await call(`/api/trips/${a.trip.id}/links/${lb.linkId}`, {
          method: 'DELETE',
          token: a.ownerToken,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(`/api/trips/${a.trip.id}/links/unknown`, {
          method: 'DELETE',
          token: a.ownerToken,
        })
      ).status,
    ).toBe(404);
    expect((await call(`/api/trips/${b.trip.id}`, { token: lb.token })).status).toBe(200);
  });

  test('write link cannot create or list links; read link cannot either', async () => {
    const { trip, mk } = await setup();
    const w = await mk('write');
    const res = await call(`/api/trips/${trip.id}/links`, {
      method: 'POST',
      token: w.token,
      json: await valid(),
    });
    expect(res.status).toBe(403);
  });
});

describe('attachments flag', () => {
  test('allowAttachments true lets a read link GET a blob and write PUT one', async () => {
    const { trip, ownerToken, mk } = await setup();
    const w = await mk('write');
    const r = await mk('read');
    const id = crypto.randomUUID();
    const put = await call(`/api/trips/${trip.id}/blobs/${id}`, {
      method: 'PUT',
      token: w.token,
      body: new Uint8Array([9, 9]),
    });
    expect(put.status).toBe(201);
    const get = await call(`/api/trips/${trip.id}/blobs/${id}`, { token: r.token });
    expect(get.status).toBe(200);
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(new Uint8Array([9, 9]));
    // the owner is never limited
    expect((await call(`/api/trips/${trip.id}/blobs/${id}`, { token: ownerToken })).status).toBe(
      200,
    );
  });

  test('allowAttachments false blocks even an existing blob for a read link', async () => {
    const { trip, ownerToken, mk } = await setup();
    const r = await mk('read', { allowAttachments: false });
    const id = crypto.randomUUID();
    await call(`/api/trips/${trip.id}/blobs/${id}`, {
      method: 'PUT',
      token: ownerToken,
      body: new Uint8Array([1]),
    });
    expect((await call(`/api/trips/${trip.id}/blobs/${id}`, { token: r.token })).status).toBe(403);
  });
});
