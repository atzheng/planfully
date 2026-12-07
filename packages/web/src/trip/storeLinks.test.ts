// Store behaviour for link URLs (CONTRACTS.md section 11): role resolution, offline cache of a
// link trip, legacy cache rows, and compaction being skipped for read links.
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  deriveLinkKeys,
  deriveTripKeys,
  encodeSecret,
  fromBase64Url,
  generateSecret,
  sealJson,
  toBase64,
  toBase64Url,
  wrapPrivateKey,
  type RecordBody,
  type StoredRecord,
  type TripMeta,
} from '@planfully/shared';
import { ApiError } from '../lib/api';
import { createOfflineDb, type OfflineDb } from '../offline/db';
import { createTripQueue, dbQueueStorage, type QueueApi } from '../offline/queue';
import { createTripStore, MESSAGES, type TripApi } from './store';

const TRIP = 't1';
const ownerSecret = generateSecret();
const linkSecret = generateSecret();
const ownerFrag = encodeSecret(ownerSecret);
const linkFrag = encodeSecret(linkSecret);

let ownerKeys: Awaited<ReturnType<typeof deriveTripKeys>>;
let linkKeys: Awaited<ReturnType<typeof deriveLinkKeys>>;
let wrapped: string;
let ownerMeta: TripMeta;

beforeAll(async () => {
  ownerKeys = await deriveTripKeys(ownerSecret);
  linkKeys = await deriveLinkKeys(linkSecret);
  wrapped = toBase64Url(await wrapPrivateKey(linkKeys.wrapKey, ownerKeys.privateKey, TRIP));
  ownerMeta = {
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

const linkMeta = (role: 'read' | 'write', allowAttachments = true): TripMeta => {
  const { address: _a, allowedSenders: _s, ...rest } = ownerMeta;
  return {
    ...(role === 'read' ? rest : ownerMeta),
    role,
    wrappedKey: wrapped,
    allowAttachments,
  };
};

const put = (id: string, name: string): RecordBody => ({
  kind: 'put',
  event: {
    id,
    type: 'activity',
    name,
    status: 'confirmed',
    attachments: [],
    participants: [],
    source: 'manual',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
});
const patch = (n: number): RecordBody => ({
  kind: 'patch',
  target: 'e1',
  fields: { name: `Dinner ${n}` },
});

async function stored(seq: number, body: RecordBody): Promise<StoredRecord> {
  return {
    seq,
    dedupe: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ciphertext: toBase64(await sealJson(ownerKeys.publicKey, body)),
  };
}

async function fakeApi(meta: TripMeta | Error, bodies: RecordBody[] = [put('e1', 'Dinner')]) {
  const recs = await Promise.all(bodies.map((b, i) => stored(i + 1, b)));
  const getTrip = vi.fn<TripApi['getTrip']>();
  if (meta instanceof Error) getTrip.mockRejectedValue(meta);
  else getTrip.mockResolvedValue(meta);
  const getRecords = vi
    .fn<TripApi['getRecords']>()
    .mockResolvedValue({ records: recs, latestSeq: recs.length, more: false });
  const postRecord = vi.fn<NonNullable<TripApi['postRecord']>>(async () => ({ seq: 100 }));
  const deleteRecord = vi.fn<NonNullable<TripApi['deleteRecord']>>(async () => undefined);
  return {
    api: { getTrip, getRecords, postRecord, deleteRecord },
    getTrip,
    postRecord,
    deleteRecord,
  };
}

let db: OfflineDb;
let n = 0;
let dbName = '';
beforeEach(() => {
  dbName = `links-${n++}`;
  db = createOfflineDb(dbName);
});
afterEach(() => db.close());

async function run(api: TripApi, frag: string, cache: OfflineDb | null = null) {
  const store = createTripStore({ tripId: TRIP, fragment: '#' + frag, api, cache });
  store.start();
  await vi.waitFor(() => expect(store.getState().status).not.toBe('loading'));
  return store;
}

describe('link URLs', () => {
  test('a write link loads, exposes role and the unwrapped keys', async () => {
    const f = await fakeApi(linkMeta('write'));
    const s = await run(f.api, linkFrag);
    s.stop();
    const st = s.getState();
    expect(st.status).toBe('ready');
    expect(st.role).toBe('write');
    expect(st.allowAttachments).toBe(true);
    expect(st.events.map((e) => e.name)).toEqual(['Dinner']);
    expect(st.keys?.privateKey).toEqual(ownerKeys.privateKey);
    expect(st.keys?.accessToken).toBe(linkKeys.accessToken);
    expect(f.getTrip).toHaveBeenCalledWith({ tripId: TRIP, accessToken: linkKeys.accessToken });
  });

  test('a read link without attachments', async () => {
    const f = await fakeApi(linkMeta('read', false));
    const s = await run(f.api, linkFrag);
    s.stop();
    expect(s.getState().role).toBe('read');
    expect(s.getState().allowAttachments).toBe(false);
    expect(s.getState().meta?.address).toBeUndefined();
    expect(s.getState().events).toHaveLength(1);
  });

  test('owner URL is unchanged: role owner, attachments allowed', async () => {
    const f = await fakeApi(ownerMeta);
    const s = await run(f.api, ownerFrag);
    s.stop();
    const st = s.getState();
    expect(st.role).toBe('owner');
    expect(st.allowAttachments).toBe(true);
    expect(st.keys?.accessToken).toBe(ownerKeys.accessToken);
    expect(st.events).toHaveLength(1);
  });

  test('meta without role (before links) is treated as owner', async () => {
    const { role: _r, ...legacy } = ownerMeta;
    const f = await fakeApi(legacy as TripMeta);
    const s = await run(f.api, ownerFrag);
    s.stop();
    expect(s.getState().role).toBe('owner');
    expect(s.getState().status).toBe('ready');
  });

  test('a tampered wrapped key is undecryptable, not a crash', async () => {
    const bytes = fromBase64Url(wrapped);
    bytes[20] = (bytes[20] ?? 0) ^ 1;
    const f = await fakeApi({
      ...linkMeta('write'),
      wrappedKey: toBase64Url(bytes),
    });
    const s = await run(f.api, linkFrag);
    s.stop();
    expect(s.getState().status).toBe('error');
    expect(s.getState().error).toEqual({ kind: 'undecryptable', message: MESSAGES.undecryptable });
    expect(f.api.getRecords).not.toHaveBeenCalled();
  });

  test('a refused link is unauthorized', async () => {
    const f = await fakeApi(new ApiError(401, 'unauthorized'));
    const s = await run(f.api, linkFrag);
    s.stop();
    expect(s.getState().error?.kind).toBe('unauthorized');
  });
});

describe('compaction', () => {
  const bodies = [put('e1', 'Dinner'), patch(1), patch(2), patch(3), patch(4)];

  test('runs for an owner and a write link (control)', async () => {
    for (const [meta, frag] of [
      [ownerMeta, ownerFrag],
      [linkMeta('write'), linkFrag],
    ] as const) {
      const f = await fakeApi(meta, bodies);
      const s = await run(f.api, frag);
      await vi.waitFor(() => expect(f.postRecord).toHaveBeenCalled());
      s.stop();
    }
  });

  test('never runs for a read link', async () => {
    const f = await fakeApi(linkMeta('read'), bodies);
    const s = await run(f.api, linkFrag);
    // A later sync must not start it either.
    await s.getState().sync();
    await new Promise((r) => setTimeout(r, 50));
    s.stop();
    expect(s.getState().events).toHaveLength(1);
    expect(f.postRecord).not.toHaveBeenCalled();
    expect(f.deleteRecord).not.toHaveBeenCalled();
  });
});

describe('offline cache', () => {
  async function cacheLinkTrip(role: 'read' | 'write', allowAttachments: boolean) {
    const f = await fakeApi(linkMeta(role, allowAttachments));
    const s = await run(f.api, linkFrag, db);
    await vi.waitFor(async () => expect((await db.loadRecords(TRIP)).length).toBe(1));
    s.stop();
  }

  test('persists role, wrappedKey and allowAttachments with the link secret', async () => {
    await cacheLinkTrip('read', false);
    expect(await db.getTrip(TRIP)).toMatchObject({
      secret: linkFrag,
      role: 'read',
      wrappedKey: wrapped,
      allowAttachments: false,
    });
  });

  test('a cached link trip opens offline by unwrapping the cached key', async () => {
    await cacheLinkTrip('read', false);
    const down = await fakeApi(new TypeError('offline'));
    const s = await run(down.api, linkFrag, db);
    s.stop();
    const st = s.getState();
    expect(st.status).toBe('ready');
    expect(st.role).toBe('read');
    expect(st.allowAttachments).toBe(false);
    expect(st.events.map((e) => e.name)).toEqual(['Dinner']);
    expect(st.keys?.privateKey).toEqual(ownerKeys.privateKey);
    expect(st.keys?.accessToken).toBe(linkKeys.accessToken);
    await vi.waitFor(() => expect(s.getState().offline).toBe(true));
  });

  test('the cache is trusted only when its secret equals the fragment', async () => {
    await cacheLinkTrip('write', true);
    const down = await fakeApi(new TypeError('offline'));
    const other = encodeSecret(generateSecret());
    const store = createTripStore({
      tripId: TRIP,
      fragment: '#' + other,
      api: down.api,
      cache: db,
    });
    store.start();
    await vi.waitFor(() => expect(down.api.getTrip).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    store.stop();
    expect(store.getState().events).toHaveLength(0);
    expect(store.getState().keys).toBeNull();
    expect(store.getState().status).toBe('error');
  });

  test('a cached link whose wrapped key no longer opens is not used', async () => {
    await cacheLinkTrip('write', true);
    const raw = await openDB(dbName);
    const row = await raw.get('trips', TRIP);
    await raw.put('trips', {
      ...row,
      wrappedKey: wrapped.slice(0, 40),
      meta: { ...row.meta, wrappedKey: undefined },
    });
    raw.close();
    db.close();
    db = createOfflineDb(dbName);
    const down = await fakeApi(new TypeError('offline'));
    const store = createTripStore({
      tripId: TRIP,
      fragment: '#' + linkFrag,
      api: down.api,
      cache: db,
    });
    store.start();
    await vi.waitFor(() => expect(down.api.getTrip).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    store.stop();
    expect(store.getState().events).toHaveLength(0);
  });

  test('a legacy cached row without role opens as owner', async () => {
    const f = await fakeApi(ownerMeta);
    const s1 = await run(f.api, ownerFrag, db);
    await vi.waitFor(async () => expect((await db.loadRecords(TRIP)).length).toBe(1));
    s1.stop();
    const raw = await openDB(dbName);
    const row = await raw.get('trips', TRIP);
    delete row.role;
    const { role: _r, ...legacyMeta } = row.meta;
    await raw.put('trips', { ...row, meta: legacyMeta });
    raw.close();
    db.close();
    db = createOfflineDb(dbName);
    const down = await fakeApi(new TypeError('offline'));
    const s2 = await run(down.api, ownerFrag, db);
    s2.stop();
    expect(s2.getState().status).toBe('ready');
    expect(s2.getState().role).toBe('owner');
    expect(s2.getState().allowAttachments).toBe(true);
    expect(s2.getState().keys?.privateKey).toEqual(ownerKeys.privateKey);
  });

  test('a 401 on sync for a cached link trip flags revokedAt and keeps the cache', async () => {
    await cacheLinkTrip('write', true);
    const refused = await fakeApi(new ApiError(401, 'unauthorized'));
    const s = await run(refused.api, linkFrag, db);
    await vi.waitFor(async () => expect((await db.getTrip(TRIP))?.revokedAt).toBeTruthy());
    s.stop();
    expect(s.getState().error?.kind).toBe('unauthorized');
    expect((await db.loadRecords(TRIP)).length).toBe(1);
  });

  test('the first sync refreshes role and allowAttachments from the server', async () => {
    await cacheLinkTrip('write', true);
    // The server answers with a different flag than the cached row; the cache follows it.
    const f = await fakeApi(linkMeta('write', false));
    const s = await run(f.api, linkFrag, db);
    await vi.waitFor(() => expect(s.getState().allowAttachments).toBe(false));
    await vi.waitFor(async () => expect((await db.getTrip(TRIP))?.allowAttachments).toBe(false));
    s.stop();
  });
});

describe('owner row protection', () => {
  test('a link opened online does not replace the cached owner row; the owner URL still opens offline', async () => {
    const f1 = await fakeApi(ownerMeta);
    const s1 = await run(f1.api, ownerFrag, db);
    await vi.waitFor(async () => expect((await db.loadRecords(TRIP)).length).toBe(1));
    s1.stop();
    const before = await db.getTrip(TRIP);

    const f2 = await fakeApi(linkMeta('read', false), [put('e1', 'Dinner'), put('e2', 'Lunch')]);
    const s2 = await run(f2.api, linkFrag, db);
    await s2.getState().sync();
    await new Promise((r) => setTimeout(r, 60));
    s2.stop();
    expect(s2.getState().role).toBe('read');
    expect(s2.getState().events).toHaveLength(2);

    const after = await db.getTrip(TRIP);
    expect(after).toEqual(before);
    expect(after).toMatchObject({ secret: ownerFrag, role: 'owner' });
    expect((await db.loadRecords(TRIP)).map((r) => r.seq)).toEqual([1]);

    const down = await fakeApi(new TypeError('offline'));
    const s3 = await run(down.api, ownerFrag, db);
    s3.stop();
    expect(s3.getState().status).toBe('ready');
    expect(s3.getState().role).toBe('owner');
    expect(s3.getState().events.map((e) => e.name)).toEqual(['Dinner']);
  });

  test('an owner opening replaces a cached link row', async () => {
    const f1 = await fakeApi(linkMeta('read'));
    const s1 = await run(f1.api, linkFrag, db);
    await vi.waitFor(async () => expect((await db.getTrip(TRIP))?.role).toBe('read'));
    s1.stop();
    const f2 = await fakeApi(ownerMeta);
    const s2 = await run(f2.api, ownerFrag, db);
    await vi.waitFor(async () => expect((await db.getTrip(TRIP))?.role).toBe('owner'));
    s2.stop();
    expect((await db.getTrip(TRIP))?.secret).toBe(ownerFrag);
  });
});

describe('offline queue with a read link', () => {
  test('items queued under the owner URL are neither shown, sent nor discarded', async () => {
    // Owner session, offline: one edit is queued.
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const ownerApi = await fakeApi(ownerMeta);
    const so = await run(ownerApi.api, ownerFrag);
    const qo = createTripQueue(so, {
      api: { postRecord: down, putBlob: down } as unknown as QueueApi,
      storage: dbQueueStorage(db),
      backoffMs: [10],
    });
    qo.start();
    await qo.enqueueRecord(put('e9', 'Queued'));
    expect(await db.queueList(TRIP)).toHaveLength(1);
    qo.stop();
    so.stop();

    // Read link session on the same device.
    const f = await fakeApi(linkMeta('read'));
    const sr = await run(f.api, linkFrag);
    const postRecord = vi.fn(async () => ({ seq: 1 }));
    const qr = createTripQueue(sr, {
      api: { postRecord, putBlob: vi.fn() } as unknown as QueueApi,
      storage: dbQueueStorage(db),
      backoffMs: [10],
    });
    qr.start();
    await qr.flush();
    await new Promise((r) => setTimeout(r, 60));
    expect(sr.getState().events.map((e) => e.name)).toEqual(['Dinner']);
    expect(sr.getState().pending).toBe(0);
    expect(postRecord).not.toHaveBeenCalled();
    await expect(qr.enqueueRecord(put('e8', 'Nope'))).rejects.toThrow(/read-only/);
    await qr.discard();
    expect(await db.queueList(TRIP)).toHaveLength(1);
    qr.stop();
    sr.stop();
  });
});
