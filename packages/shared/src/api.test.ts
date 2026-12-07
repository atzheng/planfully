import { beforeEach, expect, test, vi } from 'vitest';
import {
  ApiError,
  StalledError,
  createApiClient,
  getAllRecords,
  type FetchInit,
  type FetchResponse,
} from './api';
import type { StoredRecord } from './records';

const auth = { tripId: 'abc', accessToken: 'tok' };
const fetchMock = vi.fn<(url: string, init: FetchInit) => Promise<FetchResponse>>();
const api = createApiClient({ baseUrl: '', fetch: fetchMock });

function res(body: unknown, status = 200, statusText = ''): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => {
      if (typeof body === 'string' || body === undefined) throw new SyntaxError('not json');
      return body;
    },
    arrayBuffer: async () =>
      body instanceof Uint8Array ? body.slice().buffer : new ArrayBuffer(0),
  };
}
function reply(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(res(body, status));
}
function call(): { url: string; init: FetchInit } {
  const [url, init] = fetchMock.mock.calls[0] as [string, FetchInit];
  return { url, init };
}

beforeEach(() => {
  fetchMock.mockReset();
});

test('health: no auth header', async () => {
  reply({ ok: true });
  expect(await api.health()).toEqual({ ok: true });
  const { url, init } = call();
  expect(url).toBe('/api/health');
  expect(init.method).toBe('GET');
  expect(init.headers['Authorization']).toBeUndefined();
});

test('createTrip: POST with admin secret', async () => {
  reply({ id: 't', address: 'a@b', domain: 'b' }, 201);
  const body = { name: 'n', publicKey: 'k', accessTokenHash: 'h', roster: [], allowedSenders: [] };
  expect(await api.createTrip('admin', body)).toEqual({ id: 't', address: 'a@b', domain: 'b' });
  const { url, init } = call();
  expect(url).toBe('/api/trips');
  expect(init.method).toBe('POST');
  expect(init.headers['Authorization']).toBe('Bearer admin');
  expect(init.headers['Content-Type']).toBe('application/json');
  expect(JSON.parse(init.body as string)).toEqual(body);
});

test('getTrip', async () => {
  reply({ id: 'abc' });
  await api.getTrip(auth);
  const { url, init } = call();
  expect(url).toBe('/api/trips/abc');
  expect(init.method).toBe('GET');
  expect(init.headers['Authorization']).toBe('Bearer tok');
});

test('patchTrip', async () => {
  reply({ id: 'abc' });
  await api.patchTrip(auth, { name: 'New' });
  const { url, init } = call();
  expect(url).toBe('/api/trips/abc');
  expect(init.method).toBe('PATCH');
  expect(JSON.parse(init.body as string)).toEqual({ name: 'New' });
});

test('getRecords passes since and returns more', async () => {
  reply({ records: [], latestSeq: 0, more: true });
  const r = await api.getRecords(auth, 7);
  expect(r.more).toBe(true);
  expect(call().url).toBe('/api/trips/abc/records?since=7');
});

test('getRecords defaults since to 0', async () => {
  reply({ records: [], latestSeq: 0, more: false });
  await api.getRecords(auth);
  expect(call().url).toBe('/api/trips/abc/records?since=0');
});

test('postRecord', async () => {
  reply({ seq: 3 }, 201);
  expect(await api.postRecord(auth, { ciphertext: 'c', dedupe: 'd' })).toEqual({ seq: 3 });
  const { url, init } = call();
  expect(url).toBe('/api/trips/abc/records');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body as string)).toEqual({ ciphertext: 'c', dedupe: 'd' });
});

test('deleteRecord handles 204', async () => {
  reply(undefined, 204);
  await api.deleteRecord(auth, 5);
  const { url, init } = call();
  expect(url).toBe('/api/trips/abc/records/5');
  expect(init.method).toBe('DELETE');
});

test('putBlob sends raw bytes', async () => {
  reply(undefined, 201);
  const bytes = new Uint8Array([1, 2, 3]);
  await api.putBlob(auth, 'b1', bytes);
  const { url, init } = call();
  expect(url).toBe('/api/trips/abc/blobs/b1');
  expect(init.method).toBe('PUT');
  expect(init.headers['Content-Type']).toBe('application/octet-stream');
  expect(init.body).toBe(bytes);
});

test('getBlob returns bytes', async () => {
  fetchMock.mockResolvedValueOnce(res(new Uint8Array([9, 8])));
  expect(Array.from(await api.getBlob(auth, 'b1'))).toEqual([9, 8]);
  expect(call().url).toBe('/api/trips/abc/blobs/b1');
});

test('geocode encodes query', async () => {
  reply({ results: [{ name: 'x' }] });
  await api.geocode(auth, 'Paris & co');
  expect(call().url).toBe('/api/trips/abc/geocode?q=Paris%20%26%20co');
});

test('errors become ApiError with status and message', async () => {
  reply({ error: 'nope' }, 403);
  const err = await api.getTrip(auth).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(403);
  expect((err as ApiError).message).toBe('nope');
});

test('non-JSON error body still throws ApiError', async () => {
  fetchMock.mockResolvedValueOnce(res('oops', 502, 'Bad Gateway'));
  const err = await api.health().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(502);
});

test('requests never include a URL fragment', async () => {
  reply({ id: 'abc' });
  await api.getTrip(auth);
  expect(call().url).not.toContain('#');
});

test('baseUrl is prefixed and a trailing slash trimmed', async () => {
  const c = createApiClient({ baseUrl: 'https://planfully.us/', fetch: fetchMock });
  reply({ id: 'abc' });
  await c.getTrip(auth);
  expect(call().url).toBe('https://planfully.us/api/trips/abc');
});

test('falls back to globalThis.fetch', async () => {
  const g = vi.fn<(url: string, init: FetchInit) => Promise<FetchResponse>>();
  g.mockResolvedValueOnce(res({ ok: true }));
  vi.stubGlobal('fetch', g);
  try {
    await createApiClient({ baseUrl: 'http://x' }).health();
    expect(g.mock.calls[0]?.[0]).toBe('http://x/api/health');
  } finally {
    vi.unstubAllGlobals();
  }
});

const rec = (seq: number): StoredRecord => ({ seq, dedupe: null, ciphertext: 'c', createdAt: 't' });

test('getAllRecords follows paging until more is false', async () => {
  const getRecords = vi
    .fn()
    .mockResolvedValueOnce({ records: [rec(1), rec(2)], latestSeq: 2, more: true })
    .mockResolvedValueOnce({ records: [rec(3)], latestSeq: 3, more: false });
  const out = await getAllRecords({ getRecords }, auth, 0);
  expect(out.records.map((r) => r.seq)).toEqual([1, 2, 3]);
  expect(out.cursor).toBe(3);
  expect(getRecords.mock.calls.map((c) => c[1])).toEqual([0, 2]);
});

test('getAllRecords keeps the cursor when nothing is new', async () => {
  const getRecords = vi.fn().mockResolvedValueOnce({ records: [], latestSeq: 0, more: false });
  expect(await getAllRecords({ getRecords }, auth, 5)).toEqual({ records: [], cursor: 5 });
});

test('getAllRecords throws StalledError when more is promised without progress', async () => {
  const getRecords = vi.fn().mockResolvedValue({ records: [], latestSeq: 4, more: true });
  await expect(getAllRecords({ getRecords }, auth, 4)).rejects.toBeInstanceOf(StalledError);
});
