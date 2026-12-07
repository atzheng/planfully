// Typed HTTP client for CONTRACTS.md section 5, usable from the browser, Workers and Node.
//
// The trip secret (URL fragment) is never sent here; only the access token
// derived from it goes in the Authorization header. No DOM types: fetch is passed in
// (or taken from globalThis) and described structurally.

import type { StoredRecord } from './records';
import type { CreateLinkRequest, Location, RosterMember, TripLink, TripMeta } from './schema';

export type TripAuth = { tripId: string; accessToken: string };

export type CreateTripRequest = {
  name: string;
  publicKey: string;
  accessTokenHash: string;
  roster: RosterMember[];
  allowedSenders: string[];
};

/** What the client needs from an AbortSignal; a DOM or Node AbortSignal satisfies it. */
export type AbortSignalLike = { readonly aborted: boolean };

export type FetchInit = {
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignalLike;
};

/** The slice of Response the client reads. */
export type FetchResponse = {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponse>;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export type ApiClientOptions = {
  /** Prefix for every path, e.g. 'https://planfully.us' or '' for same-origin. */
  baseUrl: string;
  /** Defaults to globalThis.fetch, looked up on each call. */
  fetch?: FetchLike;
};

export type RecordsPage = { records: StoredRecord[]; latestSeq: number; more: boolean };

export type ApiClient = ReturnType<typeof createApiClient>;

export function globalFetch(): FetchLike {
  // globalThis has no fetch in the DOM-free lib, so go through a structural cast.
  const f = (globalThis as unknown as { fetch?: FetchLike }).fetch;
  if (!f) throw new Error('No global fetch available; pass one to createApiClient');
  return f;
}

export function createApiClient(opts: ApiClientOptions) {
  const base = opts.baseUrl.replace(/\/+$/, '');

  async function request(
    path: string,
    token: string | undefined,
    init: {
      method?: string;
      json?: unknown;
      body?: Uint8Array;
      contentType?: string;
      signal?: AbortSignalLike;
    } = {},
  ): Promise<FetchResponse> {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
    let body: string | Uint8Array | undefined = init.body;
    if (init.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.json);
    } else if (init.contentType) {
      headers['Content-Type'] = init.contentType;
    }
    const doFetch = opts.fetch ?? globalFetch();
    const res = await doFetch(base + path, {
      method: init.method ?? 'GET',
      headers,
      body,
      signal: init.signal,
    });
    if (!res.ok) {
      let message = res.statusText || `HTTP ${res.status}`;
      try {
        const data: unknown = await res.json();
        if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') {
          message = data.error;
        }
      } catch {
        // non-JSON error body; keep statusText
      }
      throw new ApiError(res.status, message);
    }
    return res;
  }

  async function json<T>(res: FetchResponse): Promise<T> {
    return (await res.json()) as T;
  }

  const trip = (id: string) => `/api/trips/${encodeURIComponent(id)}`;

  return {
    async health(): Promise<{ ok: true }> {
      return json(await request('/api/health', undefined));
    },

    async createTrip(
      adminSecret: string,
      body: CreateTripRequest,
    ): Promise<{ id: string; address: string; domain: string }> {
      return json(await request('/api/trips', adminSecret, { method: 'POST', json: body }));
    },

    async getTrip(a: TripAuth): Promise<TripMeta> {
      return json(await request(trip(a.tripId), a.accessToken));
    },

    async patchTrip(
      a: TripAuth,
      patch: { name?: string; roster?: RosterMember[]; allowedSenders?: string[] },
    ): Promise<TripMeta> {
      return json(await request(trip(a.tripId), a.accessToken, { method: 'PATCH', json: patch }));
    },

    async getRecords(a: TripAuth, since = 0): Promise<RecordsPage> {
      return json(await request(`${trip(a.tripId)}/records?since=${since}`, a.accessToken));
    },

    async postRecord(
      a: TripAuth,
      body: { ciphertext: string; dedupe?: string },
      signal?: AbortSignalLike,
    ): Promise<{ seq: number }> {
      return json(
        await request(`${trip(a.tripId)}/records`, a.accessToken, {
          method: 'POST',
          json: body,
          signal,
        }),
      );
    },

    async deleteRecord(a: TripAuth, seq: number): Promise<void> {
      await request(`${trip(a.tripId)}/records/${seq}`, a.accessToken, { method: 'DELETE' });
    },

    async putBlob(
      a: TripAuth,
      blobId: string,
      bytes: Uint8Array,
      signal?: AbortSignalLike,
    ): Promise<void> {
      await request(`${trip(a.tripId)}/blobs/${encodeURIComponent(blobId)}`, a.accessToken, {
        method: 'PUT',
        body: bytes,
        contentType: 'application/octet-stream',
        signal,
      });
    },

    async getBlob(a: TripAuth, blobId: string): Promise<Uint8Array> {
      const res = await request(
        `${trip(a.tripId)}/blobs/${encodeURIComponent(blobId)}`,
        a.accessToken,
      );
      return new Uint8Array(await res.arrayBuffer());
    },

    /** Owner only. Newest first, including revoked and expired links. */
    async listLinks(a: TripAuth): Promise<{ links: TripLink[] }> {
      return json(await request(`${trip(a.tripId)}/links`, a.accessToken));
    },

    /** Owner only. Returns the link row only: the caller keeps the secret. */
    async createLink(a: TripAuth, body: CreateLinkRequest): Promise<TripLink> {
      return json(
        await request(`${trip(a.tripId)}/links`, a.accessToken, { method: 'POST', json: body }),
      );
    },

    /** Owner only. Idempotent (204). */
    async revokeLink(a: TripAuth, linkId: string): Promise<void> {
      await request(`${trip(a.tripId)}/links/${encodeURIComponent(linkId)}`, a.accessToken, {
        method: 'DELETE',
      });
    },

    async geocode(a: TripAuth, q: string): Promise<{ results: Location[] }> {
      return json(
        await request(`${trip(a.tripId)}/geocode?q=${encodeURIComponent(q)}`, a.accessToken),
      );
    },
  };
}

/** Most pages getAllRecords follows before it gives up. */
export const MAX_RECORD_PAGES = 1000;

/** The server promised more records but a page made no progress. */
export class StalledError extends Error {
  constructor() {
    super('Record paging stalled');
    this.name = 'StalledError';
  }
}

/**
 * Follows record paging (`more: true`) from `since` to the end.
 * Returns every stored record and the cursor to pass as `since` next time.
 */
export async function getAllRecords(
  client: Pick<ApiClient, 'getRecords'>,
  auth: TripAuth,
  since = 0,
): Promise<{ records: StoredRecord[]; cursor: number }> {
  let cursor = since;
  const records: StoredRecord[] = [];
  for (let i = 0; i < MAX_RECORD_PAGES; i++) {
    const page = await client.getRecords(auth, cursor);
    records.push(...page.records);
    const next = Math.max(cursor, page.latestSeq);
    if (!page.more) return { records, cursor: next };
    // More pages promised but no progress: bail out instead of hammering the server.
    if (page.records.length === 0 && next <= cursor) throw new StalledError();
    cursor = next;
  }
  return { records, cursor };
}
