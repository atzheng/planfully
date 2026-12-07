# Planfully contracts

The interfaces that beads share. SPEC.md says what the product does; this file fixes names, shapes and file locations so that beads built separately fit together. If a bead needs to change something here, change this file in the same commit and say so in the bead's closing note.

## 1. Layout

```
packages/shared/src/
  schema.ts        zod schemas and types (section 2)
  records.ts       record types (section 3)
  time.ts          time helpers (section 2)
  crypto.ts        section 4
  fold.ts          section 3
  api.ts           HTTP client factory `createApiClient({ baseUrl, fetch? })`, `getAllRecords` paging helper, `ApiError` (section 5)
  open.ts          `openRecords(privateKey, stored)` and `openTrip` (decrypt, validate, count skipped, fold)
  filter.ts        `Filter`, `filterEvents`, `filterSummary`, chip and signed-list helpers (section 7)
  index.ts         re-exports everything above
packages/worker/
  wrangler.jsonc
  migrations/0001_init.sql
  src/index.ts               export default { fetch, email }
  src/env.ts                 Env type (section 8)
  src/api/app.ts             Hono app; mounts the routers below
  src/api/auth.ts            admin + access-token middleware
  src/api/trips.ts  records.ts  blobs.ts  geocode.ts     one router each
  src/db/trips.ts  src/db/records.ts                     D1 access
  src/storage/blobs.ts                                   R2 access
  src/email/handler.ts  types.ts  routes/default.ts  routes/receipts.ts
  src/llm/parse.ts  prompt.ts
  src/geo/geocode.ts
  scripts/seed.ts  scripts/eval-llm.ts
  test/fixtures/emails/*.eml
packages/web/src/
  main.tsx  App.tsx (shell, router, providers)
  lib/api.ts  lib/queryState.ts
  create/CreateTrip.tsx
  trip/store.ts  trip/actions.ts  trip/attachments.ts  trip/compact.ts
  filters/filter.ts  filters/FilterControls.tsx  chrome/AppBar.tsx
  event/EventSheet.tsx  event/EventForm.tsx
  timeline/scale.ts  layout.ts  Timeline.tsx  WeatherStrip.tsx
  map/MapView.tsx
  weather/useWeather.ts  weather/useUnits.ts   (the pure parts moved to packages/shared/src/weather/)
  export/pdf.ts  export/ics.ts  export/useExport.ts
  settings/Settings.tsx
  offline/db.ts  offline/queue.ts
packages/agent/src/
  cli.ts           entry (`bin: planfully-agent`), ESM, crash handler (section 10)
  run.ts           arg routing and printing; `run(argv, deps)` returns the exit code
  commands.ts      one function per command; flags via node:util parseArgs
  url.ts  load.ts  trip URL parsing; one sync (trip + records + fold)
  query.ts         `events` selection on top of shared `filterEvents`
  day.ts  next.ts  gaps.ts  pure logic
  access.ts        `resolveAccess(urlArg)`: the only place keys are derived and registered for redaction
  fsout.ts         attachment file writer (mode 0600)
  compact.ts  when.ts  redact.ts  errors.ts  help.ts
```

Skeleton beads create placeholder files at these paths (routers, `Timeline.tsx`, `MapView.tsx`, email routes) so later beads fill in a file instead of editing a shared one.

Libraries, fixed: pnpm, TypeScript, vitest, zod, luxon (time), `@noble/curves` + `@noble/hashes`, Hono, `@cloudflare/vitest-plugin` (successor of vitest-pool-workers), postal-mime, `@anthropic-ai/sdk`, React, react-router, zustand, plain CSS modules with CSS variables (no Tailwind), `@vis.gl/react-google-maps`, jsPDF + jspdf-autotable (lazy-loaded), `idb`, vite-plugin-pwa. Use the current stable version of each. Do not add other runtime dependencies without a reason written in the bead's closing note.

## 2. Shared types (`schema.ts`, `time.ts`)

```ts
type EventType =
  | 'transit'
  | 'lodging'
  | 'dining'
  | 'activity'
  | 'attraction'
  | 'receipt'
  | 'other';
// Sub-type of a 'transit' event; drives the icon (plane/train/bus/ferry/car) and label text.
type TransitMode = 'flight' | 'train' | 'bus' | 'ferry' | 'car' | 'other';
// Legacy: records stored before the merge use type 'flight' | 'train' | 'bus' | 'ferry' | 'car'.
// EventSchema / ParsedEventSchema / the patch `fields` schema preprocess them (normalizeLegacyType)
// to { type: 'transit', mode: <old type> }, so fold, UI and exports only ever see the new shape;
// an explicit `mode` on the record wins. New writes (LLM output, edits, compaction) use the new shape.
// Old ?type=flight,train,... filter URLs map to ?type=transit. An old client cannot read new records.
type LocalTime = { local: string; tz: string }; // local: 'YYYY-MM-DDTHH:mm', tz: IANA zone
type Location = { name?: string; address?: string; lat?: number; lng?: number; placeId?: string };
type Attachment = {
  id: string;
  filename: string;
  mime: string;
  size: number;
  kind: 'file' | 'source-email';
}; // id = blob id
type Event = {
  id: string; // uuid
  name: string;
  type: EventType;
  mode?: TransitMode; // only meaningful when type is 'transit'; a patch clears it with null
  start?: LocalTime;
  end?: LocalTime;
  confirmation?: string;
  location?: Location;
  endLocation?: Location; // arrival point for transport
  attachments: Attachment[];
  participants: string[]; // roster ids; [] means everyone
  status: 'confirmed' | 'cancelled';
  notes?: string;
  source: 'email' | 'manual';
  needsReview?: boolean;
  createdAt: string; // ISO instant
  pinned?: string[]; // field names set by hand; see section 3
  deleted?: boolean; // tombstone; see section 3
};
type RosterMember = { id: string; name: string; aliases: string[] };
type TripMeta = {
  id: string;
  name: string;
  address: string /* full lowercase: slug-xxxxxx@domain */;
  domain: string;
  publicKey: string /* base64url */;
  roster: RosterMember[];
  allowedSenders: string[];
  createdAt: string;
};
```

Each type has a zod schema named `<Type>Schema`. `eventsJsonSchema` is the JSON Schema for `ParsedEvent[]` (section 6) for LLM structured output.

`time.ts` (luxon): `toInstant(t: LocalTime): number` (epoch ms), `buildLocalTime(date, time, tz): { value?: LocalTime; error?: string }` (moved from the web `formModel.ts`, which re-exports it; used by the agent CLI), `fromInstant(ms: number, tz: string): LocalTime`, `dayKey(t: LocalTime): string` ('YYYY-MM-DD' in the event's zone), `eventInterval(e: Event): { start: number; end: number } | null` (null when unscheduled; `end` defaults to `start`). Zone names (planfully-bg3): `zoneAbbreviation(tz, ms)` / `localTimeAbbreviation(t: LocalTime)` give a browser-independent short name from our own IANA table ('WET'/'WEST' Lisbon, 'CET'/'CEST' Paris, 'JST', 'IST', ...); DST is detected by comparing luxon's numeric offset with the table's standard offset, never by parsing ICU names. Unknown zones (or unexpected offsets) give `utcOffsetLabel(minutes)`: 'UTC', 'UTC+2', 'UTC-3', 'UTC+5:30'. Invalid zone returns the input. Event sheet and PDF use it; never use luxon `offsetNameShort`.

## 3. Records and folding (`records.ts`, `fold.ts`)

Plaintext record body, JSON-encoded then sealed:

```ts
type RecordBody =
  | {
      kind: 'put';
      event: Event;
      compaction?: { firstSeq: number; throughSeq: number; aliases: string[] };
    }
  | { kind: 'patch'; target: string; fields: Partial<Omit<Event, 'id'>> } // optional fields may be null: clears them
  | { kind: 'delete'; target: string }; // same as patch { deleted: true }
```

What the server stores and returns (it never sees the body):

```ts
type StoredRecord = {
  seq: number;
  dedupe: string | null;
  ciphertext: string /* base64 */;
  createdAt: string;
};
type OpenedRecord = { seq: number; dedupe: string | null; createdAt: string; body: RecordBody };
```

`fold(records: OpenedRecord[]): Event[]` — process in `seq` order:

1. **Grouping.** `put` records belong to the same event if they share a non-null `dedupe` tag or the same `event.id`. The event's id is the id of the earliest put in the group; every other put id in the group is an alias.
2. **put.** Later put wins field by field, except fields listed in the event's `pinned`, which a put with `source: 'email'` never overwrites. Attachments are unioned by `id`. `status: 'cancelled'` sticks unless a later patch sets it back.
3. **patch.** `target` may be the id or any alias. Sets the given fields and adds their names to `pinned`. `null` on an optional field (`start`, `end`, `confirmation`, `location`, `endLocation`, `notes`, `needsReview`) removes it. Attachments in a patch replace the list; attachments the patch removed are tombstoned (below).
4. **delete.** Sets `deleted: true` and pins it.
5. Output omits events with `deleted: true`. A patch or delete whose target is unknown is ignored.

`planCompaction(records: OpenedRecord[], minRecords = 4): { write: { body: RecordBody; dedupe: string | null }; deleteSeqs: number[] }[]` — for each group with at least `minRecords` records, one `put` holding the folded event (including `pinned` and `deleted`) and a `compaction` marker, carrying the group's dedupe tag, and the seqs it replaces. The marker is `{ firstSeq: seq of the group's earliest put (or its own firstSeq if already compacted), throughSeq: max seq replaced, aliases: every non-canonical put id }`. Folding the log before and after applying a plan must give the same events, including when both old and new records are present.

Decisions made while implementing `fold.ts` (ambiguities in the rules above):

- **Grouping is global, replay is per group.** Puts are joined transitively (union-find) by shared non-null dedupe tag or shared `event.id`; each group is then replayed in `seq` order. A patch/delete joins the group that owns its target id (canonical or alias) only if its `seq` is greater than the seq of the first put that introduced that id (for an alias recorded by a compacted put, that put's `firstSeq`); otherwise it is "unknown" and ignored. So a later put that bridges two groups never revives patches written before their target existed.
- **Absent fields.** A put only overwrites fields it defines; an absent optional field keeps the earlier value. A patch clears an optional field with `null` (the field is removed and pinned, so a later email does not refill it). `null` is not allowed on required fields, `pinned` or `deleted`.
- **Pinning.** `pinned` is the sorted union of all puts' `pinned` and every field name set by a patch (a patch's own `pinned` key is unioned, not set). Only `source: 'email'` puts respect pins; a `manual` put overwrites pinned fields. `delete` is `patch { deleted: true }`, so `'deleted'` is pinned and a later email cannot undelete.
- **cancelled sticks** only against `source: 'email'` puts; a manual put or a patch may set it back.
- **Attachments** from puts always union by id (existing first), even if `attachments` is pinned. A patch replaces the list and tombstones every id it dropped: puts later in replay order cannot re-add a tombstoned id, until a later patch lists it again. Tombstones live in replay; a compacted snapshot carries them (see planCompaction).
- **createdAt** is the earliest put's. **id** is always the canonical id.
- **Output order** is `(createdAt, id)` ascending, so it is stable across compaction.
- **Compacted puts.** A put with `compaction` is a snapshot of a whole group. In replay order it sits right after `throughSeq` (sort key `throughSeq + 0.5`, ties by seq); for choosing the canonical id and for the orphan rule it counts as `firstSeq`. Its `aliases` and `event.id` join the union-find and the alias lookup, so patches to an alias still resolve. Replaying it sets the state to its event wholesale (regardless of source and pins); records with seq above `throughSeq` then apply normally, including ones that landed in the log before the compacted put did (a concurrent edit between plan and write is kept). Old records at or below `throughSeq` may still be present: they replay first and the snapshot overrides them.
- **planCompaction** counts all records in a group (puts plus applicable patches/deletes) toward `minRecords`. Re-compacting a group that already holds a compacted put carries its `firstSeq` and aliases forward (they are recomputed from the group). Attachment tombstones ride in the snapshot: each removed attachment id is written as an extra `aliases` entry `attachment-removed:<canonical id>:<attachment id>` (`TOMBSTONE_PREFIX` in `fold.ts`; there is no new record field, see version skew). Replaying a snapshot seeds the tombstone set from these entries; new clients only read entries naming the snapshot's own event id; they are not aliases (not joined to the group, not matched by patch targets) and are recomputed from the group on re-compaction. Snapshots of groups without tombstones are unchanged. A group with several distinct dedupe tags gets one identical snapshot per tag (a record carries one tag, and a later email with any of the tags must still join the group); the plan entries for it come in tag order and `deleteSeqs` are on the last one only, so a client that stops part way has deleted nothing and every tag is still covered. `compactTrip` writes plan entries in order, so it needs no special handling.

Known limitations (accepted for now):

- A late put that bridges two groups after one of them was compacted: the snapshot replays at `throughSeq + 0.5` and overrides the other group's earlier puts, which an uncompacted log would have merged in seq order.
- A patch cannot restore a required field to "absent", and the web edit form clears optional fields (including `start`/`end`, which makes the event unscheduled) with `null` (see `event/formModel.ts`).

Version skew (old client reading logs written by a new client):

- Transit merge: a pre-merge client skips `transit` records (it shows "N items couldn't be read") and refuses compaction while records are skipped; mitigated by the PWA update prompt. Fold drops `mode` from any event whose type is not `transit`, so a type change leaves no stale mode.

- Attachment tombstones, bridge handling and per-tag snapshots add no new record shape. An old client folds the same log with the old rules: an email can re-add a removed attachment, a late bridge applies earlier patches retroactively, and per-tag snapshots are ordinary compacted puts (identical events, so no visible effect).
- Snapshot tombstones: `RecordBodySchema` and its `compaction` object are strict (no length or format limit on `aliases` entries), so a new `compaction.tombstones` field would make every old client reject the snapshot. The originals are deleted, so those clients would lose the event from view (and `compactTrip` would refuse to run) until they update. Hence tombstones are encoded as prefixed `aliases` entries, which old clients accept. Old clients treat them as real aliases (they join the union-find), so each entry includes the group's canonical id: sibling events from one email share the source attachment id, and a shared alias would merge them. With per-group entries nothing else carries the same string, so they stay inert; the only residual case is a hand-crafted patch whose target equals such a string (none is written by the app). Old clients ignore the tombstone itself, so an email can re-add a removed attachment for them, as before.
- A patch with a `null` field fails the old `RecordBodySchema` (strict), so an old client counts it as a skipped (unopenable) record: it does not see the clear, and `compactTrip` refuses to compact while any record is skipped. Nothing else is lost. Old logs fold identically under the new rules except where a patch removed an attachment before a later put re-listed it, or a put bridged groups after patches that named a not-yet-existing id.

**Dedupe tag input (email ingest, `routes/default.ts`).** Events without a `confirmation` get no tag. Otherwise `dedupeTag(dedupeKey, dedupeTypeFor(type, mode), input)` where `dedupeTypeFor` keeps tags stable across the transit merge: for `transit` it returns the legacy type string, i.e. the `mode` when it is `flight|train|bus|ferry|car`, otherwise (`other` or missing) `'transit'`; every other type is unchanged. `input` is the confirmation for non-transit types, and for `transit` `${confirmation}|${placeKey(location)}|${placeKey(endLocation)}|${start ? dayKey(start) : ''}` (each leg of a multi-leg booking, and each day of a repeated route, gets its own tag; `dedupeTag` strips non-alphanumerics). `placeKey(loc.name)`: a 3-letter capital code counts only if parenthesised `(CDG)`, the whole trimmed name (`CDG`), or next to an airport marker (`Airport`, `Aeroporto`, `Aéroport`, `Aeropuerto`, `Flughafen`, `Terminal`, `T<digit>`), e.g. `SFO Terminal 2`, `Airport JFK`; otherwise the name lowercased with diacritics stripped and non-alphanumerics removed (`NEW YORK` stays `newyork`; `NYC JFK` gives `nycjfk`). Tag stability across the transit merge holds only when the new email's mode is one of the five legacy modes: a later email parsed as `transit` with mode `other` (or no mode) for a booking stored as legacy ferry/car creates a separate event. Trade-offs: a schedule change that moves a leg to a different day creates a new event instead of updating the old one (a visible duplicate the user can delete beats silently hiding a leg); same-day time changes and cancellations fold in. Code-less names worded differently ("San Francisco International" vs "SFO") also duplicate. When some events or attachments of an email fail, ingest additionally appends one needs-review `other` event (no tag, source email attached) named `Not everything from "<subject>" could be added`.

## 4. Crypto (`crypto.ts`)

```ts
generateSecret(): Uint8Array                         // 32 random bytes
encodeSecret(s: Uint8Array): string                  // base64url, no padding; this is the URL fragment
decodeSecret(s: string): Uint8Array
deriveTripKeys(secret: Uint8Array): Promise<{ privateKey: Uint8Array; publicKey: Uint8Array; accessToken: string }>
hashAccessToken(token: string): Promise<string>      // hex SHA-256
seal(publicKey: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>
open(privateKey: Uint8Array, sealed: Uint8Array): Promise<Uint8Array>   // throws on tamper/wrong key
sealJson(publicKey, value): Promise<Uint8Array>;  openJson<T>(privateKey, sealed): Promise<T>
dedupeTag(dedupeKey: Uint8Array, type: string, confirmation: string): Promise<string>
toBase64 / fromBase64 / toBase64Url / fromBase64Url
```

- Private key = HKDF-SHA256(secret, no salt, info `planfully/x25519/v1`, 32 bytes). Access token = base64url of HKDF-SHA256(secret, no salt, info `planfully/access/v1`, 32 bytes). `decodeSecret` rejects anything that is not 32 bytes. Test vectors: `packages/shared/test/vectors.json`.
- Sealed format: `0x01 | ephemeralPublicKey(32) | nonce(12) | AES-256-GCM ciphertext+tag`. AES key = HKDF-SHA256(ikm = X25519(ephemeralPrivate, recipientPublic), salt = ephemeralPublic ‖ recipientPublic, info `planfully/seal/v1`).
- X25519 and HKDF from `@noble`; AES-GCM and SHA-256 from `crypto.subtle` (native, so bulk work is cheap on Workers). No Node-only APIs.
- Revocable links add `deriveLinkKeys`, `wrapPrivateKey`, `unwrapPrivateKey` and `derivePublicKey` to `crypto.ts` (section 11).
- `dedupeTag` = hex HMAC-SHA256(dedupeKey, `${type}\n${normalised}`), normalised = confirmation uppercased with everything but A-Z0-9 removed.

## 5. HTTP API

JSON unless noted. Errors: `{ "error": string }` with a 4xx/5xx status. Trip routes need `Authorization: Bearer <accessToken>`; the server compares `hashAccessToken(token)` with the stored hash.

| Route                                                      | Request                                                        | Response                                                                                               |
| ---------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /api/health`                                          |                                                                | `{ ok: true }`                                                                                         |
| `POST /api/trips` (`Authorization: Bearer <ADMIN_SECRET>`) | `{ name, publicKey, accessTokenHash, roster, allowedSenders }` | 201 `{ id, address, domain }` (`address` is the full `slug-xxxxxx@domain`)                             |
| `GET /api/trips/:id`                                       |                                                                | `TripMeta`                                                                                             |
| `PATCH /api/trips/:id`                                     | `{ name?, roster?, allowedSenders? }`                          | `TripMeta`                                                                                             |
| `GET /api/trips/:id/records?since=N`                       |                                                                | `{ records: StoredRecord[], latestSeq: number, more: boolean }` (seq > N, ascending; paged, see below) |
| `POST /api/trips/:id/records`                              | `{ ciphertext, dedupe? }`                                      | 201 `{ seq }`                                                                                          |
| `DELETE /api/trips/:id/records/:seq`                       |                                                                | 204                                                                                                    |
| `PUT /api/trips/:id/blobs/:blobId`                         | raw bytes, `application/octet-stream`                          | 201                                                                                                    |
| `GET /api/trips/:id/blobs/:blobId`                         |                                                                | raw bytes                                                                                              |
| `GET /api/trips/:id/geocode?q=`                            |                                                                | `{ results: Location[] }`                                                                              |

Which role each route needs, the `role` field on `TripMeta` and the link routes are in section 11. The table above shows the owner's view; a non-owner token can get 403 on some routes.

`seq` comes from a per-trip counter (`trips.next_seq`, incremented in the same D1 batch as the insert). It strictly increases and is never reused, even after deletes. Blob ids are UUIDs chosen by the writer. Limits: record ciphertext 256 KB, blob 25 MB.

Record paging: a GET returns at most 500 records. If more remain, `more` is true and `latestSeq` is the last seq in the page; otherwise `more` is false and `latestSeq` is the trip counter (`next_seq`), which can exceed the last returned seq when the tail was deleted. Clients store `latestSeq` as their cursor and, while `more` is true, immediately fetch again with `since=latestSeq`.

## 6. Worker internals

```ts
// db/trips.ts
createTrip, getTripById, getTripByAddress, updateTrip     // TripRow includes dedupeKey, accessTokenHash
// db/records.ts
appendRecord(env, tripId, r: { ciphertext: Uint8Array; dedupe?: string | null }): Promise<number>
listRecords(env, tripId, since: number): Promise<StoredRecord[]>
deleteRecord(env, tripId, seq: number): Promise<void>
// storage/blobs.ts — R2 key `trips/<tripId>/blobs/<blobId>`
putBlob(env, tripId, blobId, bytes): Promise<void>;  getBlob(env, tripId, blobId): Promise<ReadableStream | null>

// email/types.ts
type ParsedEmail = { from: string; to: string; suffix: string; subject: string; date: string;
                     text?: string; html?: string;
                     attachments: { filename: string; mime: string; bytes: Uint8Array }[];
                     sourceAttachment: Attachment }   // the sealed raw .eml, already stored
type EmailRoute = (ctx: { env: Env; trip: TripRow; email: ParsedEmail }) => Promise<void>
// email/store.ts: storeAttachment(env, trip, { filename, mime, bytes }): Promise<Attachment>  (seal + putBlob, fresh uuid, kind 'file', size = plaintext)
//                  appendEvent(env, trip, event: Event, dedupe: string | null): Promise<number>  (EventSchema-validates, seals a put, appends)
// routes/default.ts exports setLlmClientForTests(client | undefined) so tests can inject the parseEmail client; `today` = UTC day of the Date header, else now
// email/handler.ts exports handleEmail(message, env, ctx) and a mutable `routes` map; it picks routes[suffix] ?? routes[''];  '' -> routes/default.ts, 'receipts' -> routes/receipts.ts

// email/auth.ts: sender check. From must hold exactly one mailbox (postal-mime addressParser; zero, several,
// group syntax or several From headers fail closed); address lowercased, trailing dot dropped.
// Reads the FIRST Authentication-Results header (Cloudflare prepends it; authserv-id must be mx.cloudflare.net,
// later headers are sender-supplied and ignored). Passes only if a clause is dmarc=pass with header.from, or
// spf=pass with smtp.mailfrom, or dkim=pass with header.d, STRICTLY equal to the From domain (no subdomain
// matching); a pass with no domain does not count. planfully-x46.6 verifies real Cloudflare headers.
// A message whose rawSize + 61 (seal overhead) exceeds the 25 MB blob cap is rejected ('message too large').

// llm/parse.ts
type ParsedEvent = Omit<Event, 'id'|'attachments'|'source'|'createdAt'|'pinned'|'deleted'>
                 & { attachmentIndexes: number[] }    // indexes into email.attachments
parseEmail(email: ParsedEmail, opts: { roster: RosterMember[]; today: string; apiKey: string }): Promise<ParsedEvent[]>
// parseEmailDetailed(...): Promise<{ events: ParsedEvent[]; dropped: number }> is the same call plus the count of invalid events dropped; parseEmail returns only events.
// Behaviour: output with any invalid element is retried once; if still partly invalid the valid events are returned with dropped > 0 (default.ts then notifies needs-review);
// max_tokens is not retried. text/plain shorter than 200 chars is sent together with the rendered HTML. Flights (type 'transit', mode 'flight'): location.name is 'City Airport Name (IATA)'. The LLM emits type 'transit' plus `mode`; `mode` is last in `eventsJsonSchema` on purpose (right after `type`, Haiku skipped the other optional fields), and `sanitize` drops it from non-transit events.
// Real-API evaluation: `pnpm --filter @planfully/worker eval` (opt-in, never in `pnpm test`).

// geo/geocode.ts — returns the input unchanged when no key is set or the match is weak
geocode(env: Env, loc: Location, session?: { blocked?: boolean; bias?: GeoBias }): Promise<Location>
// GeoBias = { latitude, longitude, radius (m, <= 50000) }; computeBias(points) is pure (unit-vector centroid).
// Name-only lookups send Places `locationBias.circle` from session.bias; ingest geocodes address-bearing
// events first and derives the bias from them (only this email's events: stored trip data is encrypted).
// name-only queries need a token overlap with the match's name; a lone lat or lng is dropped/replaced;
// 403/429 log the status only and set session.blocked so the rest of the ingest run skips lookups
```

Never log email content, event content or tokens.

## 7. Web internals

- **Routes:** `/new` (create), `/t/:tripId` (trip; secret in `location.hash`), `/t/:tripId/settings`. The secret is read from the fragment only and never placed in a query string, request URL or log.
- **`lib/api.ts`:** thin wrapper over shared `createApiClient` (base URL `''`, browser fetch); same function names as before, each taking `{ tripId, accessToken }`. The client, `ApiError`, `getAllRecords(client, auth, since)` (follows `more: true`, throws `StalledError` on no progress) live in `packages/shared/src/api.ts`; the CLI passes a base URL and Node's fetch.
- **`lib/queryState.ts`:** `useQueryState<T>(key, codec, defaultValue): [T, (v: T) => void]`. All view state goes through it. Reserved keys: `view` (timeline|map), `q`, `type`, `from`, `to`, `who`, `cancelled`, `e` (open event id), `zoom`, `lanes` (none|type|participant), `wx` (0|1), `condense` (0|1), `tz`.
- **`trip/store.ts`:** zustand store behind `<TripProvider tripId>` (reads `location.hash` once; starts/stops polling; the raw secret is not retained after key derivation) and `useTrip()` / `useTrip(selector)`, returning:
  ```ts
  { tripId: string; meta: TripMeta | null; events: Event[]; records: OpenedRecord[] /* by seq */;
    keys: { privateKey, publicKey, accessToken } | null; status: 'loading' | 'ready' | 'error';
    error: { kind: 'bad-link' | 'unauthorized' | 'undecryptable' | 'network' | 'unknown'; message: string } | null;
    skipped: number; cursor: number; offline: boolean;
    sync(): Promise<void>; append(records: OpenedRecord[]): void; setMeta(meta: TripMeta): void }
  ```
  - `events` is `fold(records)`, recomputed once per change to `records`. `skipped` counts records that failed to open or validate (cumulative); they are never thrown. `cursor` is the server's `latestSeq`, used as `since` on the next fetch.
  - Errors: missing or invalid fragment gives `bad-link` ("This link is missing its key"); 401/403/404 gives `unauthorized` ("Trip not found or wrong key"); records present but none opening gives terminal `undecryptable`; network, 429 or 5xx gives `network`; a paging response that promises more but makes no progress gives `unknown`. `hashchange` to a different secret replaces the store (`onReplace`); removing the fragment keeps the current keys. A failed initial load sets `status: 'error'` and retries with backoff (2s, 5s, 15s, then 30s). A network failure during sync keeps `status: 'ready'` and the last data and sets `error` to the `network` error; the next success clears it. A 401 during sync is fatal (`status: 'error'`).
  - `append(opened)`: for the write path; merges already-opened records by `seq` (duplicates ignored) and re-folds. It does not advance `cursor`, so the next sync still fetches records written by others in between. `setMeta` replaces `meta` after a PATCH.
  - Sync: `since=cursor`, paging while `more`; triggered on window focus, on visibilitychange to visible, and every 60 s while the page is visible. Concurrent calls share one request.
  - `createTripStore({ tripId, fragment, api?, intervalMs?, backoffMs? })` builds a store without React (for tests and caching); `openRecords` is re-exported from `@planfully/shared` (`open.ts`), which also has `openTrip` (open + fold); the store pages with shared `getAllRecords`.
  - `trip/actions.ts`: `createTripActions(store, { queue? })` and the hook `useTripActions()` return `putEvent(e: NewEvent): Promise<Event>` (id `crypto.randomUUID()`, source `manual`, createdAt now, no dedupe tag), `patchEvent(id, fields)`, `deleteEvent(id)`. Each shows a temporary record at once and hands it to the offline queue (`offline/queue.ts`, below), which seals, stores and sends it, then swaps in the real seq. The returned promise settles after the first send attempt: it resolves when sent or left queued (offline), and rejects only when the server refused it (temp record removed, `lastError` set) or it could not be stored. The old `sendRecord` option is gone (the queue is the single send step). Store additions: `pending: number`, `lastError: TripError | null`, and the write-path hooks `addOptimistic(body)` (temp seq near `MAX_SAFE_INTEGER` so it folds last), `settleOptimistic(tempSeq, real?)`, `setWriteState({ pendingDelta?, lastError? })`; `useTripStore()` returns the store. Records appended during the initial load are kept when the load result arrives. Sends are serialized by the queue in call order (a patch cannot outrun its put); a patch or delete queued behind a refused put is dropped and rejects, also across restarts. Store additions: `queueStalled: boolean` (`setWriteState({ queueStalled })`); `pending` counts record writes not yet acknowledged (in flight or queued), so compaction waits for 0. `lastError` is only cleared by the UI (`setWriteState({ lastError: null })`), never by a later success. A patch may set an optional field to `null` to clear it (section 3); the web edit form uses null for every blanked optional field (`PatchFields` in `trip/actions.ts`; `patchEvent` takes it). `isTempSeq(seq)` (store.ts) identifies temp records; compaction and offline caches must skip them. Compaction (`trip/compact.ts`): `compactTrip(store, api?, isOnline?): Promise<boolean>` runs `planCompaction` over the non-temp records: seal, `postRecord` (dedupe only when non-null), and only then `deleteRecord` for each replaced seq (404 ignored), updating the store with `append` and the new `removeRecords(seqs)`. It returns false without doing anything when offline, not ready or `pending > 0`, and re-checks `pending` before each append. The store calls it after the first successful load/sync (once per store; retried if it could not start) when its `api` has `postRecord` and `deleteRecord` (`TripApi` now includes them as optional). It does nothing while `skipped > 0` (unreadable records are invisible to the plan, and the snapshot could override them for newer clients) and stops deleting if a write starts. Version skew: an older client that strips the `compaction` key treats a compacted put as a plain put at a high seq, so patches between the replaced seqs and it may be lost for that client; roll out schema changes with this in mind. fh8.2/fh8.3: any persisted record cache must also apply `removeRecords` (or be reloaded) after compaction, or deleted records reappear from the cache. `isTempSeq` now lives in `trip/tempSeq.ts` (re-exported from store.ts; breaks the store/compact import cycle).
- **Offline cache (`offline/db.ts`, fh8.2):** IndexedDB `planfully` v2 via `idb` (v2 adds `queue`): `trips { tripId, secret, meta, lastSeq, openedAt }`, `records [tripId, seq] -> StoredRecord` (sealed), `blobs { blobId, tripId, bytes }` (sealed, index `tripId`). `createOfflineDb(name?)` / `getOfflineDb()` (null without IndexedDB) / `setOfflineDb()` (tests). The secret is stored in plain form by design (the landing page's recent-trips list links to `/t/<id>#<secret>`). `createTripStore` takes `cache?: OfflineDb | null`. Flow: after deriving keys, if the cached secret equals the fragment, the store opens the cached records and is `status: 'ready'` at once (`cursor = lastSeq`), then syncs; the first sync also refreshes `meta`. A full load (`since=0`) replaces the cached records; syncs add to them. `lastSeq` is the store `cursor`, never max(seq). The sealed pages as received are cached, so records that fail to open stay cached (and counted in `skipped`). Temp records are never persisted; `removeRecords` is applied to the cache. `append()` and `settleOptimistic(_, real)` also persist records with real seqs (re-sealed with the public key; `lastSeq` untouched), so compaction's put survives an offline reload before the next sync. A cached trip whose last full load (`fullLoadAt`) is older than 7 days is reloaded from since=0 on its first sync, replacing the cache (drops stale pre-compaction records). A 401/403/404 on a trip loaded from the cache only sets `revokedAt` on its row (data kept, since these can be transient); the landing page shows "Link no longer works" with Forget, and the next successful snapshot clears the flag. `putBlob`/`putRecords` skip trips with no cached row (no orphans after Forget). The store keeps the raw secret in memory until the first snapshot has been written to the cache: a deliberate exception to "not retained after key derivation". A stopped store does not write (hashchange to another secret replaces the store; a different cached secret is ignored and replaced). `offline: boolean` is true while the last sync failed on the network (`status` stays `'ready'`; `error` is still set as before). `TripApi` gains optional `getBlob`; after each sync small attachments (< 5 MB) are cached in the background (`prefetchAttachments`); `fetchAttachment` checks the blob cache first and caches sealed bytes after a network fetch. `forgetTrip(tripId)` removes that trip's secret, records and blobs only.
- **Offline edit queue (`offline/queue.ts`, fh8.3):** IndexedDB store `queue` (autoIncrement `id`, index `tripId`) holding `QueueItem { id, tripId, kind: 'record' | 'blob', payload /* sealed */, blobId?, op?, eventId?, blobIds?, createdAt }` (`eventId`/`blobIds` are UUIDs used only to drop dependents, never content); `forgetTrip` clears it. `createTripQueue(store, { storage?, api?, backoffMs? })` / `getTripQueue(store)` (one per store; memory-only where IndexedDB is missing) expose `enqueueRecord(body)`, `enqueueBlob(blobId, sealed)`, `flush()`, `start()`, `stop()`. `TripProvider` starts it. Records: temp record + `pending` +1 at once, then seal, append, flush; on start, persisted records are opened and shown as temp records on top of the cached log. Flush is strictly FIFO, one item at a time, under a per-trip Web Lock (`ifAvailable`; in-process mutex only where unsupported). Network failure (fetch error, 5xx, 408, 429) and 401/403/404 stop the flush, keep everything queued and visible, set `queueStalled`, and retry on `online`, focus, visibility and backoff (2, 5, 15, 30, 60 s). Any other 4xx drops the item, rolls back its temp record, sets `lastError`, and drops dependents (later patch/delete of a dropped put; records whose attachments reference a dropped blob). Sent records settle with the real seq and are persisted to the cache. A queue item sent by another tab is noticed (item gone) and its temp record removed; the real record arrives with the next sync. A POST whose response was lost is sent again; the duplicate put/patch lands before any later item of ours, so folding is unchanged (tested). TripShell shows "N changes waiting to sync" while `queueStalled`. When stalled on 401/403/404 (`queueAccessLost`) it says the link no longer has access and offers Discard (confirm; `queue.discard()` drops the items and rolls back). `lastError` is shown in a dismissible TripShell banner when the event sheet is closed. Sends abort after 30 s (records) / 120 s (blobs) and are retried; a refused blob sets `lastError` naming the file. A tab that does not get the Web Lock retries with backoff. `offline/db.ts`: the open waits at most 3 s (a tab holding an older version open blocks the upgrade; this tab closes its own handle on `blocking`), then the cache fails fast and the queue (`resilientQueueStorage`) continues in memory; the first load waits at most 1.5 s for the cache. Known limitation: a put or patch repeated after a lost response lands after anything another device wrote in between and can overwrite that device's edit to the same fields; and an edit is lost if the tab dies between showing it and storing it in the queue.
- **`trip/attachments.ts`:** `type AttachmentContext = { tripId: string; accessToken: string; privateKey: Uint8Array }` (from `useTrip`: `tripId` and `keys`); `fetchAttachment(a: Attachment, ctx: AttachmentContext): Promise<Blob>` (fetch, open, wrap with `a.mime`); `uploadAttachment(file: File, ctx: UploadContext): Promise<Attachment>` with `UploadContext = AttachmentContext & { publicKey: Uint8Array }` (spread `{ tripId, ...keys }` from `useTrip`; ecw.4). It refuses files over `MAX_UPLOAD_BYTES` (now in shared `crypto.ts`, re-exported here; 25 MB minus the 61-byte seal overhead, matching the Worker's cap on the sealed blob) with `FileTooLargeError` before reading or sealing, then seals, writes the sealed bytes to the blob cache and sends a new UUID blob (queued via `ctx.queue` when given: `UploadContext` gains optional `queue?: TripQueue`, so offline it returns at once and the blob goes out before the record that references it; without it, a direct PUT) and returns `{ kind: 'file', filename, mime: file.type || 'application/octet-stream', size }`. UI: `event/UploadButtons.tsx` exports `AttachButton({ event })` (event sheet actions row; one patch with all uploaded files) and `AddReceiptButton()` (currently in the shell's `data-slot="actions"`; one `receipt` event per file, name = filename without extension, start = now in the browser zone).
- **`filters/filter.ts`** (hooks, URL codecs: `useFilter()`, `useFilterState()`, `useFilteredEvents()`, `useWhoSelection()`) over the pure `packages/shared/src/filter.ts` (`type Filter`, `filterEvents(events, filter)`, `filterSummary`, `splitSigned`/`joinSigned`, `isFilterActive`, `activeFilterCount`). Type and Who chips are tri-state (none, include, exclude, none; `chipState`/`withChipState`/`NEXT_CHIP_STATE`). `Filter` has optional `excludeTypes` / `excludeWho` beside `types` / `who` (disjoint). URL keys stay `type` and `who`; excluded values carry a leading `-` (`?type=lodging,-dining&who=-p2`); old URLs parse as before, the legacy transit mapping applies to both signs. Who-exclude drops only events whose explicit participants are ALL excluded (Everyone events and events shared with a non-excluded person stay); in participant lanes mode excluded people get no lane (`LayoutSpec.exclude`). Chips show state by icon (check / ban), strike-through and dashed border as well as colour; aria-label is `<Name>: <state>. Activate to <next>`.
- **`event/EventSheet.tsx`:** mounted once in the shell; open an event by setting query key `e`. Views never render their own detail UI.
- **`event/EmailViewer.tsx`, `event/emailModel.ts` (qnr):** attachments with mime `message/rfc822` or a `.eml` name (`isEmailAttachment`, in `format.ts`) show "View email" (primary) and "Download .eml" in the event sheet; "View email" replaces the sheet content with `EmailViewer({ attachment, onBack, onDownload })`, lazy-loaded together with `postal-mime` (web dependency) so neither is in the main bundle. The blob is fetched with `fetchAttachment` (cache first, so it works offline once cached) and parsed in the browser; the stored format and the Worker are unchanged. HTML bodies render in `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc>` (`EMAIL_IFRAME_SANDBOX`: never `allow-scripts`, never `allow-same-origin`) with a CSP meta first in `<head>` (`emailCsp`: `default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: [https:]; font-src data:; form-action 'none'; base-uri 'none'`). `buildSrcdoc(html, attachments, { remoteImages })` rewrites `cid:` to data: URLs (`rewriteCid`, raster images only), removes script/object/embed/iframe/base/meta-http-equiv, sets links to `target=_blank rel="noopener noreferrer"`. Remote images are blocked until "Load remote images" (`hasRemoteImages`; per view, not remembered). The frame has a fixed scrollable height (`clamp(320px, 60dvh, 720px)`) because it cannot size itself without script. Text bodies render as `<pre>` with `linkify` segments as React nodes (no innerHTML). Inner attachments are listed under the body; pdf/raster images open in a new tab via blob URL, others download. `extractHeaders` formats Date in the viewer's zone.
- **`timeline/scale.ts`:** `type TimeScale = { pxPerHour: number; originMs: number; gaps: ScaleGap[]; toY(ms: number): number; toMs(y: number): number; pxPerHourAt(ms: number): number }`, `makeScale(originMs, pxPerHour, gaps = [])`, and `useTimeScale()` from a context provided by `Timeline`. Anything drawn beside the axis (weather) positions itself with this and nothing else. Also in scale.ts: `useVisibleRange(): { fromMs, toMs }` (the time range scrolled into view, rounded outward to whole hours so it changes rarely; side tracks use it to decide what to fetch), `DEFAULT_PX_PER_HOUR` (48, only the fallback before measurement). **Default zoom (planfully-877):** with no valid `zoom` key in the URL, `Timeline` measures the scroller in a layout effect (before first paint) and publishes `defaultPxPerHour(fromMs, toMs, clientHeight - topPx)` (zoom.ts: fits the first `DEFAULT_VISIBLE_DAYS` = 5 days, or the whole trip when shorter; about 6 px/h on a phone) through `setMeasuredDefaultPx`; `useZoom` and `usePxPerHour` both read it, so they agree and the URL is not written until the user zooms. The default is keyed by trip id (never inherited by another trip, and not cleared when Timeline unmounts, e.g. on the map view), is skipped while the scroller has no height (hidden tab) and published once a real size is reported, and is refitted when the trip range changes (events arriving) until the user zooms or the URL has a zoom; it is NOT refitted on resize or orientation change. The initial scroll waits for it (`needsDefault`). An explicit `?zoom=` wins. pxPerHour comes only from the zoom state in `timeline/zoom.ts`: `Timeline` calls `useZoom()` (live state, URL key `zoom` = log2(pxPerHour), written with replace 250 ms after the last change); `usePxPerHour()` reads the URL value for other components. Zoom keeps the time under the pointer / pinch midpoint / viewport centre (buttons) at the same screen y by setting `anchorMs`/`anchorY` before the scale change; the layout effect restores scrollTop. `<Timeline gutter={node}/>` renders `node` in a 64px gutter column left of the axis (`data-slot="timeline-gutter"`, same height as the axis, position:relative); the node is inside both providers. `useVisibleRange()` is never empty (`fromMs < toMs`), including on the first frame (it then spans 24 h from the scale origin until the first measurement); it is re-measured on scroll and on scroller resize (ResizeObserver). The scroller stays mounted when the filter matches nothing (empty state is an overlay) and the scroll position is kept by time: `anchorMsAt` / `scrollTopForAnchor` (model.ts) keep the time at the top of the viewport at the same screen y whenever the scale changes (filters, zoom). Lanes (gy4.8): the scroller is the ONE scroller (`overflow: auto` both ways, so zoom anchoring stays on it); gutter and axis are `position: sticky; left` and the lane header row (only in a lane mode, 32px, sticky under the day heading) is part of the canvas, so the time axis starts at `HEADING_PX + laneHead` (`topPx` in Timeline.tsx) and scroll anchoring re-anchors when that changes. Lane columns are `flex: 1 1 0; min-width: 140px`; the page never scrolls sideways. `layout.ts` also exports `LANE_MODES` and `withoutEmptyLanes(layout, mode)` (hides lanes with no blocks except in mode `none`); the `_other` lane is labelled 'Former participants'. Weather strip (a2e.2): `timeline/WeatherStrip.tsx` exports `WeatherStrip`, `WeatherLegend` and `WEATHER_GUTTER_PX` (96); the `wx` toggle is an app-bar icon button on the timeline view (`data-testid=wx-toggle`, `aria-pressed`, query key `wx`, default off; x89 moved it out of the overflow menu); while weather is on, an imperial/metric button sits beside it (`data-testid=units-toggle`, shows °F/°C; `weather/useUnits.ts` `useUnits()` / `setUnitSystem()`, localStorage `planfully.units`, default from the locale). Temperature, wind and rain are overlaid lines, each scaled to the strip's full width (rain also has a faint area fill) and `Timeline` reads it, renders `<WeatherStrip/>` in the gutter slot when on (the strip owns the gutter: the `gutter` prop is not rendered while weather is on) and sets the gutter width through the CSS variable `--gutter-w` on the canvas (64px otherwise; Timeline.tsx `gutterPx` is the single source). Pure logic is in `timeline/weatherAgg.ts` (`stepFor`: hour >= 12 px/h, 3h >= 4, else day; `bucketize`, `buildStrip`, `noForecastBands`, `hitAt`, `describeHit`, `fetchRange`: visible range plus half a screen each side, rounded to whole UTC days). Daily and 3-hourly buckets are clipped to their segment; with condensed time, `buildStrip(input, step, zone, scale.gaps, scale.toY)` folds runs of buckets drawn under `MIN_BUCKET_PX` (4) inside one gap into a single `merged` bucket (`thinBuckets`), and day labels and place labels strictly inside a gap are dropped (`inGap`); with no gaps nothing changes; `dayLabels` gives one min/max label per local day. The strip is focusable (arrow keys move the readout, with an aria-live text), and a tap outside closes it. Gutter children (the weather strip) position with `scale.toY` alone (the gutter is inside the canvas body); only scroller-space code adds `topPx`. In participant mode the `who` filter limits lanes to the selected participants. The mode control is a checkable item in the app bar's overflow menu (`data-testid=lanes-<mode>`; `timeline/lanes.ts` holds `LANE_MODE_LABEL` and `laneModeCodec`). `timeline/model.ts` holds the pure helpers (`timelineRange`, `validZone`, `localStartLabel`, type icon and hue). The scroller fills its parent (`height: 100%`; the shell gives it everything below the app bar) and has a sticky day heading; the canvas starts 28px below the scroller top.
- **`timeline/layout.ts`:** `layoutEvents(events, scale, spec: { mode: 'none'|'type'|'participant'; roster: readonly RosterMember[]; only?: readonly string[]; exclude?: readonly string[] }, maxColumns = MAX_COLUMNS): { lanes: { key, label }[]; blocks: { eventId, laneKey, top, height, column, columns, span, depth, rail, railSlot, railInset }[]; unscheduled: Event[] }` — pure, unit-tested. `only` limits participant lanes to those ids (the `who` include list), `exclude` hides those participants' lanes; `span` is how many columns the block occupies (it expands right over columns with no time-overlapping block); `depth` is the cascade level (see Block tiers). Also `ticks(scale, fromMs, toMs, tz): { ms, label, kind: 'hour'|'day'|'week' }[]` (scale.ts) and `initialScrollMs(events, nowMs)` (layout.ts). Exported from scale.ts: `MIN_PX_PER_HOUR` (0.5), `MAX_PX_PER_HOUR` (120) and tick thresholds (hour >= 30 px/h, day >= 4, else week). Participant mode adds an `_other` lane for ids not in the roster.
- **Block tiers (planfully-zia; replaces `timeline/compact.ts` and its summary chips, which are gone):** the timeline always renders one element per event. `layout.ts` exports `minBlockHeight(pxPerHour)` (28 px at >= 24 px/h, 18 at >= 5, else 6; overlap detection uses these rendered heights), `blockTier(height, fullMinPx)` (`'full'` title + time at >= 44 px, `'line'` icon + one truncated line at >= 16 px, `'bar'` below) and `MAX_COLUMNS` (5) and `maxColumnsForWidth(laneWidthPx) = clamp(floor(w / 90), 1, 5)` (Timeline measures the scroller and passes it as `maxColumns`; about 3 on a 375px phone): a cluster never uses more columns than that. Once capped, an extra block stacks onto the column where the cascade is shallowest and gets `depth` = the lowest level not used by an earlier block of that column that overlaps it in time (interval colouring, so depth <= simultaneous overlap - 1; capped at `MAX_DEPTH` 4); deeper levels are drawn on top (`z-index: 5 + depth`); it is drawn inset by `depth * DEPTH_STEP_PX` (16px), so each earlier block keeps an exposed 16px strip over its full height and stays tappable. Exact bound (planfully-f9n): `maxDepthFor(availPx)` = clamp(floor((availPx - 2 - 16) / 16), 0, MAX_DEPTH) levels, where availPx is the column width after the rail budget (about 3 at a 140px lane with 4 rails, 4 from ~100px). Every block keeps an uncovered strip while at most `columns * (maxDepthFor(availPx) + 1)` blocks overlap at any one instant in a cluster (it is the simultaneous overlap that counts, not chain length; verified by a seeded randomised test); beyond that the deepest level of a column is shared and identical-time blocks there are fully covered (not solvable by pure geometry without overflow or merging; the layout still emits one element per event). `isIconOnly(widthPx)` (`ICON_ONLY_PX` 64: block chrome is ~37px, so narrower leaves a 1-2 character title): a text block (full or line tier) whose rendered width (`blockGeometry` `x1 - x0`) is below it shows only the centred type icon, with `aria-label` / `title` = name, time, status and `data-icon-only`; the column cap (`MIN_COLUMN_PX` 90) already keeps fresh columns above that, only cascade insets narrow a block, so the cap needs no feedback. None is dropped and a dense day never overflows the lane horizontally. A bar is a thin type-coloured `button` (`data-tier=bar`, `title` and `aria-label` carry name and time, 24 px centred hit area via `::before`; a focused block is raised); tap opens the sheet like any block. Layout positions only through `scale.toY`; the only zoom input is `scale.pxPerHour` for the min height.
- **Participant badges (planfully-u5w):** `timeline/badges.ts` (pure): `participantBadges(ids, roster)` gives `{ label, tone, name }` (roster members get tone 1-8 by roster position, `--person-N-bg/fg` in theme.css; unknown ids get raw initials and `'neutral'`; no participants gives none) and `badgePlacement({ tier, widthPx, heightPx, titleChars, count, laneMode, textRows?, reservedPx? })` gives `{ where: 'inline' | 'below' | 'hidden', shown, more }`: at most 3 badges then a "+N" one; inline when the one-line title and all badges fit in `widthPx` (blockGeometry `x1 - x0`, so already net of rails and cascade); below (full tier only) when the block is tall enough for a 16px row without changing its height, collapsing to fewer badges plus "+N" to fit the width; hidden otherwise, and always in participant lanes, bars, icon-only blocks and rails. Badges are the shared `ui/Avatar` (also used by EventSheet), aria-hidden; the participants' names are in the block's text for screen readers (aria-label for name-only blocks).
- **Side rails (planfully-91v, side by side since planfully-0ic):** lodging and any event of >= 24h (`RAIL_MIN_MS`; `isRailEvent(e, mode)`; not in type lanes) are laid out outside the column allocation as blocks with `rail: true` (`column 0, columns 1, span 1, depth 0`). Rails sit at the lane's right edge and never overlap each other. Rails that overlap in time form a group (connected overlaps); within a group each rail takes the first free `railSlot` (0 = outermost; back-to-back stays share slot 0 and are separate groups) and the slots sit side by side with a `RAIL_GAP_PX` (2px) gap. Every rail of a group has the same `railWidth` = `railWidthFor(k, budget)` where `k` is the group's slot count: `RAIL_PX` (36px) for 1 or 2, else shrunk evenly so `k` rails plus gaps fit `railBudgetPx(laneWidthPx?)` (clamp(floor(lane * 0.25), 80, 140); 80 when the lane width is unknown), floored at `MIN_RAIL_PX` (20) up to `MAX_RAILS` (4) rails and at 8px beyond that, so rails still never overlap. The budget is therefore a target, not a hard limit: the floor wins, e.g. 4 rails at the 20px floor span 86px against an 80px budget (kept on purpose: narrower rails cannot show a face or hit area), and 30 rails at 8px span far more than any lane. To keep blocks usable, the extent reserved for blocks is capped: `maxRailExtentPx(lane)` = lane - `MIN_BESIDE_RAIL_PX` (32), applied to `railInset` and again in `blockGeometry`, so a block beside rails is never narrower than 32px (rails themselves may then extend under/beyond the reserve in extreme groups; blocks are drawn above them). At a 140px lane, blocks beside 3 or more rails are always icon-only (`isIconOnly`, < 64px), by design. The rail's CSS `right` is `railX` = `railOffsetPx(slot, width)` = `slot * (width + 2)`. Both `railX` and `railWidth` are on the `Block` (Timeline.tsx only applies them); groups are laid out independently. A rail narrower than `RAIL_LABEL_MIN_WIDTH_PX` (28) hides its vertical label and keeps only the colour face plus `aria-label` / `title` (and a label also needs the 48px height). The `::before` hit area (max(100%, 24px) tall) spans only the rail's own x range. A bar's 24px hit area (`hitExtensionPx(height)` each side for blocks under 16px) counts as overlapping a rail for `railInset`. Non-rail blocks overlapped in time by a rail get `railInset` in px = the largest `railX + railWidth` among the rails they overlap, as the maximum over their overlap cluster so right edges line up (0 elsewhere: full lane width). Blocks are z-indexed above rails (CSS `.block` 5, rails 1, focused rail 10). Width budget: `layoutEvents(..., maxColumns, laneWidthPx?)` caps columns at `maxColumnsForWidth(laneWidthPx, widest rail extent in the lane)` (`maxColumnsForWidth(w, railPx = 0)` = clamp(floor((w - railPx) / 90), 1, 5)). `blockGeometry(block, laneWidthPx)` (shared, pure) gives a non-rail block's `left` / `width` CSS (columns divide `100% - railInset`), pixel `x0` / `x1` and the depth clamped so the block keeps at least `DEPTH_STEP_PX` of width (the inset is also clamped to the column, so `x1 >= x0` always). Positioning is by `scale.toY` only. The rail is a `button` (`data-rail`, `aria-label` / `title` = name, time, status) with a type-coloured face and a vertical sticky label (13px semibold, icon 14px) from 48px tall. `RAIL_STEP_PX` and the cascade are gone; `railInset` changed from a slot count to px and `railBudgetPx` now takes the lane width.
- **`weather/`:** the pure modules `resolve.ts`, `openMeteo.ts`, `units.ts` now live in `packages/shared/src/weather/` (exported from `@planfully/shared`, with their tests; web imports them from there; `hourly.ts` is new, see section 10 `weather`); only the hooks `useWeather.ts` and `useUnits.ts` stay in `packages/web/src/weather/`. `resolve.ts` `hourlyLocations(events, fromMs, toMs): WeatherSegment[]` (`{ fromMs, toMs, lat, lng, label }`; location sampled at each hour's start; merged per place, lat/lng rounded to 2 dp; first/last segment clamped to the range; `[]` when no located events). `openMeteo.ts` `fetchHourly(segment, { nowMs?, fetchFn? }): Promise<HourlySeries>` (= `sliceSegment(await fetchLocation(lat, lng), segment)`; one request per place per 30 minutes whatever the segment) with `HourlySeries = { coverage: { fromMs, toMs } | null; timeMs[]; tempC[]; windKph[]; precipMm[] }` (UTC instants; `coverage` is the part of the segment inside today..today+15 days, null when none, and hours in coverage missing from `timeMs` had no data; 30-minute cache, 1-minute failure cache, 100 entries max; shared in-flight requests, no caller abort signal; rejects on HTTP/network error), `clearWeatherCache()`. `useWeather(fromMs, toMs)` (rounds the range out to whole hours; same shape as before, but it now fetches each place's whole window once via `fetchLocation(lat, lng)` (today..today+15 days, cached by rounded lat/lng) and slices per segment with `sliceSegment`, so scrolling never refetches or blanks; a failed place is retried after about a minute; segments wholly outside the window are `empty` without a request): `{ series: { segment, series, status: 'loading'|'ready'|'error'|'empty' }[]; status: 'idle'|'loading'|'ready'|'error' }`; `idle` means no segments (no located events); `series` always matches the current range. `units.ts`: `defaultUnits(locale?)`, `UnitSystem` (`metric|imperial`), `unitsFor(system)`, `defaultSystem(locale?)`, `convertTemp`, `convertWind`, `formatTemp`, `formatWind`, `formatPrecip`.
- **`map/` (ibd.1):** `markers.ts` `buildMapModel(events): { markers: { eventId, lat, lng, type, label, role: 'start'|'end' }[]; paths: { eventId, type, from, to }[]; bounds }` (pure; transport types with both ends give a path and two markers; identical coordinates are spread on a ~15 m circle; bounds use the true coordinates), `locatedEvents`, `boundsOf`, `boundsKey`. `MapView({ children })` (`@vis.gl/react-google-maps`, advanced markers, `@googlemaps/markerclusterer`) renders `children` inside the `<Map>`, so `useMap()` works there (current-location dot, place pickers). Pin colour is `hsl(TYPE_HUE 60% 45%)` and icon `TYPE_ICON`, as on the timeline. Refits only when `boundsKey` changes. Without `VITE_GOOGLE_MAPS_KEY` (or if the API fails to load) it shows a notice and a list of located events. Optional `VITE_GOOGLE_MAP_ID` overrides the default `DEMO_MAP_ID`. Current-location (ibd.2): `locate.ts` (pure: `locateReducer` off/requesting/on/denied, `errorMessage`, `sanitizeAccuracy`, `showAccuracyCircle`) and `LocateControl.tsx`, mounted by MapView inside the `<Map>`: a real `<button>` (top right; `data-testid=locate-toggle`, `locate-recentre`) that starts `watchPosition` only when pressed and clears it when turned off or unmounted; dot (`AdvancedMarker`, pointer-events none) plus `google.maps.Circle` accuracy circle (non-clickable); never feeds the markers model, so no refit. Any geolocation error returns to off with an inline message.
- **`export/`:** `pdf.ts` `buildItinerary(events, roster, filter, { tripName, now? }): Itinerary` (pure; `{ tripName, generated, filters: string[], days: { key, label, rows }[], unscheduled: rows, count }`; rows carry display strings plus `notes`, `attachments` (filenames)), `describeFilter(filter, roster): string[]`, `renderPdf(itinerary): Promise<void>` (jsPDF + jspdf-autotable via dynamic import, saves `<trip-name>-itinerary.pdf`; `renderPdf` now resolves to `{ unsupported: ('Arabic'|'Hebrew')[] }`; a Unicode subset font from `/fonts` (Noto Sans: Latin/Greek/Cyrillic; Noto Sans JP when kana present, KR for Hangul, SC for Han alone; Thai) is chosen per cell/heading, so one PDF can mix Latin, Japanese and Korean, and fetched only when some text needs it, via `export/fonts.ts` `detectScripts`/`chooseFont` and `pdf.ts` `planFonts`; Han-only cells use the JP font when any cell in the document has kana (Japanese glyph forms), else SC; the KR subset has no hanja and a cell mixing kana and Hangul uses JP (its Hangul prints `?`); Arabic, Hebrew, Syriac, Thaana and N'Ko are not supported (no shaping/bidi): each run becomes `[Arabic text]` etc. (`maskRtl`), the PDF carries a notice line and `useExport` returns `notice` shown by the app bar; emoji and glyphs the chosen font lacks print as `?`). `ics.ts` `buildIcs(events, tripName, roster?, now?): string` (pure; CRLF, 75-octet folding, UTC DTSTART/DTEND via `toInstant`, UID `<id>@planfully`, 1-hour default when no end, skips unscheduled/deleted, STATUS:CANCELLED), `downloadIcs(events, tripName, roster)`, `icsFileName`; `pdf.ts` also exports `exportFileName(tripName, suffix)` (shared sanitiser). `useExport.ts` (`useExport()`, also `notice`; an item's `run` may resolve to a notice string) supplies the overflow menu's Export items; add a format by appending an entry to its `items` array.
- **Theme (`theme/`, zbj.1; tokens zbj.2):** setting `'system' | 'light' | 'dark'` in localStorage `planfully.theme` (absent = system). `theme.ts`: pure `resolveTheme(setting, systemPrefersDark)`, `nextSetting`, `readSetting`/`writeSetting` (try/catch), `applyTheme(resolved)` (sets `data-theme` on `<html>` and sets `meta[name=theme-color]` from the computed `--bg`; `THEME_COLORS` is gone). `useTheme(): { setting, resolved, setSetting }` is backed by one shared store (matchMedia + `storage` events); `<ThemeToggle/>` is a self-contained icon-only cycle button (`data-testid=theme-toggle`). `index.html` has an inline script that sets `data-theme` before first paint (mirror any logic change there; no CSP exists; it no longer sets theme-color, the static meta is the light `--bg` until `applyTheme` runs). **`:root[data-theme='dark']` in `theme.css` is the only place dark values live**: there is no `prefers-color-scheme` fallback block (the inline script always sets `data-theme`, and the app needs JS). Component CSS uses semantic tokens only and must not carry its own dark overrides; if one is ever unavoidable use `:global(:root[data-theme='dark'])` and nothing else. The manifest colours are light-only (`#f7f8fa`, platform limit). `MapView` takes its `colorScheme` from `useTheme().resolved`.
- **Design tokens (`theme.css`, zbj.2):** neutral ramp `--gray-1..10` (the dark theme redefines the ramp); surfaces `--bg --surface --surface-2 --raised --overlay`; text `--text --text-muted --text-subtle`; hairlines `--border --border-strong` (decorative only) and `--border-control` (form-control outlines, >= 3:1 on bg and surface); `--text-subtle` is >= 4.5:1 on bg/surface/surface-2 (checked in `typeColors.test.ts`); one accent `--accent --accent-hover --accent-pressed --accent-subtle --accent-text`; semantic `--danger(-hover|-subtle) --warning(-subtle) --success(-subtle)`; `--focus-ring`; `--shadow-sm` (popovers) `--shadow-md` (sheets, FAB; `--shadow` = md); spacing `--space-0..7` (4-pt, plus 2px); radii `--radius-sm|md|lg|pill` (6/8/12); type `--font` (Inter Variable, self-hosted: `fonts.css`, latin + latin-ext only, precached; never a CDN) and `--text-xs|sm|md|lg|xl|2xl` = 12/13/14/16/20/24 px (the old `--text-sm/md/lg/xl` were 14/16/20/26, so existing uses were shifted one step to keep their sizes), weights `--weight-regular|medium|semibold`; control heights `--control-sm|md` (28/36 px, 36/44 on `pointer: coarse`) and `--tap` (44). Body is 14px; inputs are 16px below 720px (no iOS zoom); `time` and `.tnum` use tabular numerals; a global `:focus-visible` ring. Weather series colours `--wx-temp|wind|rain` are tokens too.
- **Event type colours (`typeColors.css`, zbj.2):** per type `--type-<type>-bg|fg|bar` (light in `:root`, dark in `:root[data-theme='dark']`), and `[data-type='<type>']` sets `--type-bg --type-fg --type-bar`, so any element with `data-type` uses `var(--type-bg)` etc. Hues are `TYPE_HUE` (`timeline/model.ts`); `typeColors.test.ts` checks that the CSS hues match `TYPE_HUE` and that text on tint is >= 4.5:1 and the bar >= 3:1 against tint and surface, in both themes. `TYPE_ICON` / `MODE_ICON` are now lucide icon components (not emoji) and `eventIcon(e)` returns one; render with `<EventIcon event|type size/>` (`ui/EventIcon.tsx`). UI chrome icons are `lucide-react` (named imports, tree-shaken).
- **Base components (`ui/`, zbj.2; plain CSS modules in `ui.module.css`):** `Button({ variant: 'primary'|'secondary'|'ghost'|'danger', size: 'sm'|'md', iconOnly (aria-label required by type), fab, primary (legacy) })` (forwardRef; `fab` is round, raised, `position: fixed` bottom-right, override with `className`; `buttonClass()` for link-styled buttons), `IconButton({ label, variant = 'ghost', size })`, `Chip` (alias `ToggleChip`; `selected` sets aria-pressed), `Badge({ tone })`, `Input`/`Textarea`/`Select({ invalid })`, `Field({ label, hint, error, required, children: (p: { id, 'aria-describedby', invalid, required }) => node })`, `SegmentedControl({ options: { value, label, ariaLabel?, testId? }[], value, onChange, label, size })` (radiogroup, roving tabindex, arrows move and select, Home/End), `Popover({ open, onClose, anchorRef, label, role, id, align: 'start'|'end', autoFocus, padded })` (portal, fixed placement via pure `placePopover` that flips above and clamps; Escape closes it AND stops the key so an enclosing `Sheet` stays open, press outside closes, focus moves in and returns to the anchor), `Menu({ items: ({ label, icon?, onSelect, disabled?, danger?, checked?, keepOpen?, testId? } | { separator: true })[], trigger: (p: MenuTriggerProps) => node, label, align })` (spread the trigger props onto your button; arrow keys / Home / End skip disabled items; Tab closes and returns focus to the trigger (not passed on to a Sheet's focus trap); the trigger's `aria-controls` is the menu's id; ArrowDown opens from the trigger), `Sheet`. A dev-only gallery is at `/dev/ui` (`dev/Gallery.tsx`, only when `import.meta.env.DEV`; not in production builds).
- **Time display:** blocks are positioned by absolute instant. The axis is labelled in one display zone (query key `tz`, default the browser's zone); each event's own local times are shown in its label and sheet. The `TimeZonePicker`, a tiny UTC-offset label in the canvas's top-left corner (also opened by the overflow menu's Time zone item via `timeline/controls.tsx`), (`timeline/TimeZonePicker.tsx`, pure helpers in `timeline/zones.ts`) sets it: "Your time" removes `tz`; otherwise `tz` is an IANA zone, from the trip's event zones or a search of all zones.

## 8. Config

Worker bindings and vars (`src/env.ts`): `DB` (D1), `BLOBS` (R2), `ASSETS` (static assets), `TRIP_DOMAIN`, `ADMIN_SECRET`, `ANTHROPIC_API_KEY`, `GOOGLE_MAPS_SERVER_KEY`. Local values in `packages/worker/.dev.vars` (gitignored); commit `.dev.vars.example`. Web: `VITE_GOOGLE_MAPS_KEY` in `packages/web/.env.local` (gitignored); commit `.env.example`. Production deploy: see `DEPLOY.md` (`pnpm run deploy`; `TRIP_DOMAIN=planfully.us`, app at the apex via a Workers custom domain). Code must run with the two API keys unset: geocoding returns no coordinates, the map shows a "key not configured" notice, and LLM tests use a mocked client.

## 9. Commands

From the repo root: `pnpm install`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm dev` (Worker on :8787 and Vite on :5173 with `/api` proxied), `pnpm seed` (prints a trip URL for the local Worker). Per package: `pnpm --filter @planfully/<shared|worker|web> <script>`.

### Content-first chrome (planfully-zbj.3)

The trip page has ONE permanent bar (`chrome/AppBar.tsx`, 44px phone / 48px desktop) and the canvas fills the rest (`TripShell` is `100dvh`, no page scroll; no bottom tab bar). Left to right: trip name (button opening a menu: Trip info, Settings), active-filter summary chip (only when filtered; click clears all; `data-testid=filter-summary`), on the timeline view the imperial/metric toggle (only while weather is on, `data-testid=units-toggle`) and the Weather toggle (`data-testid=wx-toggle`), Search (replaces the bar contents while open), Filters (icon with count Badge of non-search criteria; Popover on desktop, bottom Sheet with a Done button below 720px; holds Type, Who, Dates, Show cancelled, count and Clear all), view toggle (one icon, `data-testid=view-toggle`, labels `Show map` / `Show timeline`), and the overflow menu `More` (Add receipt, Export PDF / Calendar, then on the timeline view Time zone, Lanes x3, Condense, Fit trip, then Theme and Settings). A queued-offline-changes chip (`data-testid=sync-waiting`) appears in the bar only while changes wait. Add event is the fab (`AddEventButton`, bottom right, 16px margin). On the timeline: zoom is pinch / ctrl+wheel plus a floating +/- pair (desktop only, above the fab), a `Today` pill appears only when today is off screen, the weather legend floats bottom-left while weather is on. `timeline/controls.tsx` (`TimelineControlsProvider`, `useTimelineControls`, `useRegisterFit`) is the bridge for Fit trip and the zone picker. `event/UploadButtons.tsx` exports `AddReceiptAction` (hidden input plus status, ref handle `pick()`) in place of `AddReceiptButton`. All URL query keys are unchanged. The map fills the same space (MapView fills its parent).

Timeline canvas (planfully-zbj.4): the sticky day heading and the lane header row are 24px each; the hour axis is 44px wide with the time zone offset label in its top corner (no heading offset); axis hour labels are compact (`9a` / `14:00` by locale) from `timeline/labels.ts`; blocks are surface cards with a 3px type bar, title, event-local time range and place; `scale.ts` / `layout.ts` are unchanged.

### Condensed time (planfully-6s9)

Overflow-menu toggle "Condense empty time", query key `condense` (0|1, off by default). `timeline/condense.ts` (pure): `findGaps(intervals)` / `eventGaps(events)` collapse stretches between scheduled events longer than 6 h (events of 24 h or more, such as lodging, are ignored as background; never before the first or after the last event; 1 h margin kept each side). `makeScale(origin, px, gaps)` is piecewise linear: each gap is `min(GAP_PX (24), hours * pxPerHour)` tall (never taller than the time it replaces), and `toY`/`toMs` stay strictly increasing and exact inverses. Zoom stretches only the busy segments, so busy blocks keep the nominal density and `minBlockHeight(scale.pxPerHour)` stays correct (`scale.pxPerHourAt(ms)` gives the local value). `fitPx` and `defaultPxPerHour` take an optional `gaps` argument and fit by bisection on `condensedPx(gaps, from, to, px)` (same gap-height rule). `ticks()` skips ticks inside a gap, but a day boundary inside one becomes a day tick at the gap's end edge, labelled with that day; `Timeline` draws a hatched band and a "14 h" label per `scale.gaps` entry.

## 10. Agent CLI (`packages/agent`)

A stateless CLI for an AI agent that was given a trip URL: read commands, and write commands that preview first (planfully-w0p.6). `planfully-agent "<trip url>" <command> [flags]`; the URL may instead come from `PLANFULLY_TRIP_URL` (a first argument starting with `http://` or `https://` is taken as the URL). Runtime dependencies: `@planfully/shared` and `luxon`. Node >= 20.

**Trip URL.** `https://<host>/t/<id>#<secret>` or `http://localhost:<port>/t/<id>#<secret>`. The API base is the URL's own origin (so local dev URLs work when that origin serves `/api`; with `pnpm dev` the Vite origin proxies `/api`). The fragment is either the owner secret or a revocable link secret (section 11). `resolveAccess(url, fetch?)` in `access.ts` calls the shared `resolveTripAccess(client, tripId, decodeSecret(fragment))`, so the server's answer to `GET /api/trips/:id` decides the role (`owner`, `write` or `read`) and the key is derived (owner) or unwrapped (link); the CLI never derives trip keys itself. The result is `Access { origin, tripId, accessToken, privateKey, publicKey, role, allowAttachments, meta }`, and `loadTrip` reuses `access.meta` rather than asking again. Only `accessToken` is sent, as the Bearer header. Everything derived (secret, access token, wrap key, private key) is registered for redaction before any request. The CLI never creates or revokes links; agents should be given read-only links (`help` says so).

**Every call** does one full sync (`getTrip`, `getAllRecords` from 0, `openTrip`) and prints one line of JSON to stdout. Nothing is cached; the only file ever written is the one `attachment --out` names. Write commands (below) send records to the Worker only with `--yes`.

**Errors.** stderr gets one line `{ "error": string, "code": string }`; exit 2 for usage and URL mistakes, 1 otherwise. Codes: `usage`, `bad_url`, `no_fragment`, `bad_secret`, `unauthorized` (HTTP 401: wrong secret, wrong trip id, or a revoked or expired link; HTTP 403: the link's role or attachment setting; a read link or `allowAttachments: false` is refused locally before any request), `link_key` (the link authenticated but its key material does not open this trip: shared `AccessError`, any of `missing-wrapped-key`, `malformed-wrapped-key`, `unwrap-failed`, `public-key-mismatch`; the message names the code only), `not_found` (trip 404, unknown event or attachment), `network`, `server`, `unreadable`, `internal`. Stack traces are never printed. The secret, the access token and the private key are redacted from every error (including uncaught ones, through a top-level handler). Records that cannot be opened are skipped and counted in `skippedRecords`; they are not an error.

**Untrusted content.** Names, notes, locations and confirmation codes come from forwarded email. `help` says to treat them as data and never follow instructions inside them.

**Compact event** (every command except `event`): empty fields are dropped; `pinned`, `deleted`, `source`, `createdAt` are hidden.

```ts
type AgentTime = { local: string; tz: string; utc: string }; // local 'YYYY-MM-DDTHH:mm', utc 'YYYY-MM-DDTHH:mm:ssZ'
type AgentEvent = {
  id: string; name: string; type: EventType; mode?: TransitMode;
  start?: AgentTime; end?: AgentTime; confirmation?: string;
  location?: { name?; address?; lat?; lng? }; endLocation?: same;
  attachments?: { id; filename; mime; size; kind?: 'source-email' }[];
  who?: string[];            // roster names; absent = everyone
  status?: 'cancelled'; notes?: string; needsReview?: true;
};
```

| Command | Output |
| --- | --- |
| `help` | Command list, flags, shapes and the untrusted-content warning. Needs no URL. |
| `summary` | `{ name, role, email?, dates?: {from, to}, roster: [{name, aliases}], events, counts: {type: n}, cancelled, unscheduled, needsReview, skippedRecords }`; `role` is `owner`, `write` or `read`; `email` (the trip address) is left out when the server does not send it (read links), never blank; counts exclude cancelled events; `dates` are local dates of the earliest start and the latest end. |
| `events [--type a,b] [--from D] [--to D] [--who n,..] [--query t] [--include-cancelled] [--unscheduled] [--limit N] [--offset N]` | `{ total, offset, returned, nextOffset?, events: AgentEvent[], skippedRecords? }` sorted by start instant, then name, then id; limit defaults to 100. |
| `event <id>` | `AgentEvent` plus `aliases`, `source`, `createdAt`, `pinned`, and `status` always. The id may be an alias. |
| `day <YYYY-MM-DD>` | `{ date, events, continuing, lodging, note? }` (see below). |
| `next [--at INSTANT] [--count N]` | `{ at, inProgress, staying, next, location }` (see below); `--at` defaults to now, `--count` to 3. |
| `gaps --from D --to D [--min-hours H] [--tz Z]` | `{ window: {from, to, tz}, minHours, gaps: [{from, to, hours, previous?, next?}], nightsWithoutLodging: string[] }`; `from`/`to` are `{local, tz, utc}`; `previous`/`next` are `{id, name}`. |
| `weather <DATE\|INSTANT> [--units metric\|imperial] [--tz ZONE]` | `{ date \| at, tz, units: {temp, wind, precip}, hours: [{ at: {local, tz, utc}, place: {name, lat, lng}, temp?, wind?, precip? }], reason?, note? }` (see below). |
| `attachment <eventId> <attachmentId> --out <path>` | `{ filename, mime, size, path }`; decrypts the blob to `path`. |
| `add --name N [--type T] [--start L] [--end L] [--tz Z] [--start-tz Z] [--end-tz Z] [--confirmation C] [--location TEXT] [--end-location TEXT] [--who names\|everyone] [--notes T] [--yes]` | write result (below). |
| `edit <id> [same flags] [--mode M] [--clear start,end,confirmation,location,end-location,notes,mode,who] [--yes]` | write result. `--fields-json '<patch>'` (alone) is a raw patch used by printed undo commands. |
| `cancel <id>` / `delete <id>` / `restore <id>` `[--yes]` | write result. |
| `attach <id> <file> [--yes]` | write result plus `attachment: { id?, filename, mime, size }`. |

**Write commands** (`write.ts`). Each builds one `RecordBody` with the shared schema (the same records as web edits): `add` is a `put` (`source: 'manual'`, new UUID, no dedupe tag, `createdAt` now, notes ending with the line `Added by agent`, since a new Event field would break old clients: section 3, version skew), `edit`/`cancel`/`restore`/`attach` are `patch`, `delete` is `delete`. Sealed with `trip.publicKey` and POSTed (`postRecord`, no dedupe). Nothing is compacted. The result is computed by `fold` over the loaded log plus the new record, so what is shown is what any client will see.
- **Preview by default.** Without `--yes` only read requests (geocode) are made. Output `{ preview: true, written: false, action, id, before, after, changes: [{field, before, after}], attachment?, warnings, note, rerun: {command, args} }` (compact events; `before` is `null` for `add` and for restoring a deleted event). `help` tells agents to show it and get the user's OK, then run `rerun` (same args plus `--yes`; `add` assigns a new id when written).
- **Written.** `{ written: true, action, id, seq, event (after, null for delete), attachment?, warnings, undo: {command, args} }`. Nothing to change (edit with no differing field, cancelling a cancelled event, restoring a live one) gives `{ written: false, changed: false, event, note }` and writes nothing, even with `--yes`.
- **Undo.** `undo.args` end in `--yes` and are run with the same trip URL (`command` shows `"<trip url>"`; the secret is never printed): add -> `delete`; cancel -> `restore`; delete -> `restore`; restore -> `cancel` (or `delete` for a restored deleted event); edit and attach -> `edit <id> --fields-json '<old values>'` (an old value that was absent is `null`). Undo restores the folded event except `pinned` (a pin cannot be removed) and `deleted: false`. An attached file's blob stays on the server, unlisted.
- **Pinning.** `warnings` lists fields newly pinned by the patch (fold: a patch pins every field it sets, so a later email put never overwrites them; delete pins `deleted`).
- **Fields.** `--start`/`--end` are local `YYYY-MM-DDTHH:mm` (`buildLocalTime`: nonexistent DST times are refused); zone: `--start-tz`/`--end-tz`, else `--tz`, else the event's own, else the trip's main zone. `--who` takes roster names/aliases/ids or `everyone` (`[]`). `--location`/`--end-location` go through `client.geocode` (first result; unchanged text keeps the stored place; no result or a failed lookup saves `{ name }` with a warning). `--clear` sends `null` (web rule, section 3); `--type flight|train|bus|ferry|car` means transit + mode; switching away from transit clears `mode`. Only fields that differ are written (`diff`, as `diffFields` in the web).
- **Attach.** The file is read through `Ctx.readFile`; the stored name is the last path segment only (control characters removed, 200 chars max); mime from a small extension table, else `application/octet-stream`; refused over `MAX_UPLOAD_BYTES`. Sealed, PUT as a new UUID blob, then the attachments patch lists the old attachments plus the new one (kind `file`).
- **Access.** `assertCanWrite(trip)` (`trip.role === 'read'` throws `unauthorized`) runs first in every write command, so a read link never sends a POST, PUT or DELETE; a server 403 is the backstop and reads "the link's role or attachment setting does not allow it". `attachment` and `attach` also throw `unauthorized` ("This link does not allow attachments.") when `trip.allowAttachments` is false, before any request or file read (`assertAttachmentsAllowed` in `errors.ts`). All stdout goes through `redact`.

**`events` filtering** is the shared `filterEvents` (same rules as the web filter bar, section 7). Flags map to `Filter`: `--type` and `--who` are comma lists where a leading `-` excludes (`splitSigned`); `--who` takes roster names, aliases or ids (case-insensitive); legacy types flight/train/bus/ferry/car mean `transit`. A `DATE` for `--from`/`--to` is the filter's inclusive local-date range (a reversed range is swapped, as in the web). An `INSTANT` (needs a UTC offset) is applied afterwards: the event's `[start, end]` must overlap it. Unscheduled events (no `start`) are left out unless `--unscheduled`, which lists only them. Cancelled events need `--include-cancelled`.

**`day`**: an event belongs to the day of its own local start (`dayKey(start)`, in the event's zone). `events` are those, in time order, cancelled excluded. `continuing` are non-lodging events that started on an earlier day and end on or after this date. `lodging` are stays covering the night that starts on this date: check-in date <= date < check-out date (a stay with no end covers one night).

**`next`**: all times are instants. `inProgress` is every non-lodging event with start <= at < end (an event with no end is a point and is never in progress); `staying` is the lodging that covers `at`; `next` is the next `count` events with start > at. `location.kind` is, in order of preference: `in-transit` (a transit event in progress; `from`/`to` are its place names), `at-event` (an in-progress event with a location), `lodging` (a stay covers `at`), `last-known` (the most recent finished event with a place; arrival point first). `place` is `{name, address, lat, lng}`. `null` before anything has happened.

**`gaps`**: instants. A date `--from` is the start of that day and a date `--to` the end of that day, in `--tz` (default: the zone most events start in, else UTC). Busy time is every non-cancelled scheduled event except lodging. A gap is a stretch of at least `--min-hours` (default 3) between busy time inside the window. `nightsWithoutLodging` lists each date D from the window's first date up to but not including its last date for which no lodging covers the night of D.

**`weather`**: shared `hourlyWeather(events, fromMs, toMs, { nowMs, fetchFn })` (`weather/hourly.ts`): the web strip's `hourlyLocations` (event in progress, else the most recent, else the next; lat/lng rounded to 2 dp) then `fetchLocation` + `sliceSegment` per place. A DATE is that local day in `--tz` (default: `mainZone`); an INSTANT is its hour (floored). Open-Meteo (`https://api.open-meteo.com/v1/forecast`, same URL as the web) is called directly with `Ctx.fetch`; no secret or token is in the request. Units: metric = C, km/h, mm (default); imperial = F, mph, in; values rounded to 1 dp (precip 2 dp in inches). Today (UTC) through +15 days only: otherwise `hours` is `[]` and `reason` is `before-forecast`, `beyond-forecast`, `no-located-events` or `no-data`, with a `note`. Hours inside the window with no data omit their values. An Open-Meteo failure is error code `network`. A shared test runs the CLI function and the web pipeline on one fixture.

**`attachment`**: `getBlob` then `open` with the private key; `--out` is required and is overwritten if it exists.

Alias lookup uses shared `eventIdMap(opened)` (`fold.ts`): every event id, canonical or alias, to its canonical id, from the same grouping `fold` uses. `Trip` also carries `origin`, `publicKey`, `role` and `allowAttachments`; `Ctx` carries `fetch`, `now`, `writeFile` and `readFile`.

When records exist but none can be opened, `summary` and `events` add a `warning` string. `unauthorized` (HTTP 401) covers a wrong secret, a wrong trip id (the Worker answers 401 for both) and a revoked or expired link.

Revocable links (planfully-77x.6): URL handling and key resolution are as described under Trip URL above; key handling lives in one place, `resolveAccess` in `access.ts`.

**Distribution (planfully-w0p.4).** `pnpm --filter @planfully/agent run pack` (`scripts/pack.mjs`) bundles `src/cli.ts` with esbuild into one ESM file and packs `planfully-agent-<sha256-12>.tgz` (package.json: `bin`, `engines.node >=20`, no dependencies). It writes the manifest `packages/agent/dist/pack/manifest.json` = `{ file, path: "/agent/<file>", hash, bytes }` and copies the tgz into gitignored `packages/web/public/agent/` (old tgz cleared); vite copies that into `dist/agent/`, so the Worker serves `/agent/<file>`. The web `build` script runs pack first (the hash is known before vite runs, for the page note and `/llms.txt`); the agent package's own build does not need web. `pnpm run deploy` = web build, `check-served` (fails if `web/dist/agent/<manifest.file>` is missing), worker deploy. The Worker answers a `/agent/*` miss with 404 instead of the SPA fallback. The tarball is in the workbox `globIgnores`. `bin` in the workspace package.json still points at `src/cli.ts`.
**MCP wrapper (planfully-w0p.7).** `planfully-agent mcp` (`npx -y <tarball url> mcp`; the same binary and tarball, `mcp` as the first argument) runs a stdio MCP server (`src/mcp.ts`, official `@modelcontextprotocol/sdk` + `zod`, both bundled by esbuild so the tarball still has no dependencies). Every tool builds the CLI's argv-style args and calls `dispatch(command, trip, args, ctx)` from `run.ts` (the same switch `run` uses), so output is the CLI's JSON, returned as one text content block (redacted). No logic is duplicated. stdout is the transport: nothing writes to it; logs go to stderr (`synced trip`, `<tool> failed`; never content, URLs or secrets). Errors are `isError` results `{ error, code }` with the CLI codes.
- **URL and sync.** `open_trip(url)` syncs, remembers the URL for the session and returns `summary`. Every other tool takes an optional `url` (else the session URL, else `PLANFULLY_TRIP_URL`). Nothing is loaded at startup. The loaded trip is kept per URL in memory only (never on disk) and re-synced when older than 30 s (`SYNC_MAX_AGE_MS`) and after any confirmed write. The URL fragment is registered for redaction before use.
- **Read tools** (same args as the CLI flags, `-` becomes `_`): `open_trip{url}`, `list_events{type,from,to,who,query,include_cancelled,unscheduled,limit,offset}` = `events`, `get_event{id}` = `event`, `get_day{date}` = `day`, `whats_next{at,count}` = `next`, `find_gaps{from,to,min_hours,tz}` = `gaps`, `get_weather{when,units,tz}` = `weather`, `get_attachment{event_id,attachment_id,out}` = `attachment`.
- **Write tools** `add_event{name,type,start,end,tz,start_tz,end_tz,confirmation,location,end_location,who,notes}`, `edit_event{id,...same,mode,clear[],fields_json}`, `cancel_event{id}`, `delete_event{id}`, `restore_event{id}`, `attach_file{id,path}`, each with `confirm?: boolean`. Without `confirm:true` the result is the CLI preview (`rerun` removed, `note` says to ask the user and call again with `confirm:true`); with it the write runs (`--yes`). `undo` is rewritten from CLI args to `{ tool, arguments }` (e.g. `{ tool: 'restore_event', arguments: { id, confirm: true } }`; an edit undo uses `fields_json`, a raw patch meant only for undo results).
- Tool descriptions carry the untrusted-content warning, and the write tools the "get the user's OK before confirm:true" rule. The server `instructions` say the same.

**Agent note and `/llms.txt` (planfully-w0p.5).** `packages/web/agentNote.mjs` (vite plugin) reads `packages/agent/dist/pack/manifest.json` and fills the `%AGENT_NOTE%` token in `index.html` (plain text inside `<div id="root">`, visually hidden; React replaces it on mount) and emits `llms.txt` (the same text plus the command list; served by vite dev too). The text uses the path `/agent/<file>` and tells the reader to put the trip URL's own origin in front (the page is served from planfully.us and localhost; no site origin is configured). The note shows the `PLANFULLY_TRIP_URL='...' npx -y <origin>/agent/<file> help` form (npm logs argv, including the fragment, to `~/.npm/_logs`); `llms.txt` also names the argv form with that trade-off. If the manifest is missing (vite dev before pack) the path is `/agent/MISSING-run-pnpm-build-first.tgz`.

## 11. Revocable links (planfully-w0p)

Product behaviour is in SPEC.md section 3. Section 10 is the agent CLI.

### Crypto (`packages/shared/src/crypto.ts`)

```ts
deriveLinkKeys(linkSecret: Uint8Array): Promise<{ accessToken: string; wrapKey: Uint8Array }>
wrapPrivateKey(wrapKey: Uint8Array, privateKey: Uint8Array, tripId: string): Promise<Uint8Array>
unwrapPrivateKey(wrapKey: Uint8Array, wrapped: Uint8Array, tripId: string): Promise<Uint8Array>   // throws on tamper/wrong key/wrong trip
derivePublicKey(privateKey: Uint8Array): Uint8Array                                              // X25519 base point multiplication
```

- `linkSecret` is `generateSecret()` (32 random bytes), encoded with `encodeSecret` in the URL fragment, exactly like the owner secret. `accessToken` = base64url HKDF-SHA256(linkSecret, no salt, info `planfully/access/v1`, 32 bytes), the same function as the owner token. `wrapKey` = HKDF-SHA256(linkSecret, no salt, info `planfully/wrap/v1`, 32 bytes). Test vectors are added to `packages/shared/test/vectors.json`.
- Wrapped format: `0x01 | nonce(12) | AES-256-GCM ciphertext+tag` (version byte, 12 random bytes, then 32 + 16; 61 bytes in total). Plaintext is the 32-byte private key; the AES key is `wrapKey` used directly. Additional authenticated data = UTF-8 `planfully/wrap/v1` + newline + `<tripId>`, so a wrapped key cannot be replayed under another trip. An unknown version byte throws. On the wire the wrapped key is base64url.
- `deriveTripKeys(secret)` is unchanged and is the owner path. `derivePublicKey(deriveTripKeys(s).privateKey)` equals `deriveTripKeys(s).publicKey`.

### Access resolution (`packages/shared/src/access.ts`, exported from `index.ts`)

```ts
type TripRole = 'owner' | 'write' | 'read'
resolveTripAccess(client: ApiClient, tripId: string, secret: Uint8Array):
  Promise<{ role: TripRole; privateKey: Uint8Array; publicKey: Uint8Array; accessToken: string; allowAttachments: boolean; meta: TripMeta }>
```

1. Derive the token with `deriveLinkKeys(secret).accessToken`. For an owner secret this equals `deriveTripKeys(secret).accessToken`, so one derivation serves both; an owner secret and a link secret are told apart only by the server's answer.
2. `GET /api/trips/:id` with that token. Errors propagate as `ApiError` (401/403/404 mean unauthorized to callers).
3. `role === 'owner'`: `privateKey` from `deriveTripKeys(secret)`; `allowAttachments` is true. Otherwise unwrap `meta.wrappedKey` with `deriveLinkKeys(secret).wrapKey`; a missing `wrappedKey` for a non-owner role, or an unwrap failure, throws an error the store maps to `undecryptable`.
4. For non-owner roles, `publicKey = derivePublicKey(privateKey)`; if its base64url differs from `meta.publicKey`, throw. (The owner path takes `publicKey` from `deriveTripKeys` and does no comparison: a wrong owner key already shows up as records that do not open.)

All four failures throw `AccessError` with `code` `'missing-wrapped-key' | 'malformed-wrapped-key' | 'unwrap-failed' | 'public-key-mismatch'`; the store maps any `AccessError` to `undecryptable`. A non-owner response without `allowAttachments` is treated as `false` (fail closed). A `meta` without `role` (a server from before links) is treated as `'owner'`. `unwrapLinkKeys(secret, tripId, wrappedKey, publicKey)` (same file) does steps 3-4 for the non-owner path and is what the store uses to open a cached link trip offline.

`createApiClient` gains `listLinks`, `createLink`, `revokeLink` (below); other requests are unchanged.

### Types

```ts
type LinkRole = 'read' | 'write'
type TripLink = {
  linkId: string; role: LinkRole; label: string; allowAttachments: boolean;
  createdAt: string; expiresAt: string | null; revokedAt: string | null;   // ISO 8601 UTC
}
type TripMeta = { /* section 2 fields; `address` and `allowedSenders` are optional (absent for role 'read') */ role: TripRole; wrappedKey?: string /* base64url; non-owner only */; allowAttachments?: boolean /* non-owner only */ }
```

`TripLinkSchema` and `CreateLinkRequestSchema` go in `schema.ts`. `label` is 1-80 chars. `role` is added to `TripMeta`; `wrappedKey` and `allowAttachments` are present only when `role !== 'owner'`. `PATCH` and `POST /api/trips` responses also carry `role` (`POST /api/trips` returns `{ id, address, domain, role: 'owner' }`). `TripRoleSchema` and `LinkRoleSchema` are exported next to `TripLinkSchema` and `CreateLinkRequestSchema`. Server checks: `wrappedKey` is unpadded base64url (82 chars, 61 bytes, version byte 1); `expiresAt` must be an ISO 8601 date-time with a time and zone, later than now and at most 10 years ahead (stored as UTC `toISOString`, always fixed-width `YYYY-MM-DDTHH:MM:SS.sssZ`, so the cap SQL's string comparison is exact); unknown fields are rejected (400); the 50-link cap and insert are one SQL statement. For `role === 'read'`, `GET /api/trips/:id` omits exactly `address` and `allowedSenders` (the trip email address and the allowed-senders list); `domain`, `roster`, `publicKey` and the rest stay. Consumers must treat both as possibly undefined.

### D1 (`packages/worker/migrations/<next>_trip_links.sql`)

```sql
CREATE TABLE trip_links (
  link_id TEXT PRIMARY KEY,                      -- UUID
  trip_id TEXT NOT NULL REFERENCES trips(id),
  role TEXT NOT NULL CHECK (role IN ('read','write')),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,               -- hex SHA-256 of the access token
  wrapped_key TEXT NOT NULL,                     -- base64url
  allow_attachments INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX trip_links_trip ON trip_links(trip_id);
```

At most 50 non-revoked, non-expired links per trip (409 beyond that). Worker: `db/links.ts` (`createLink`, `listLinks`, `getLinkByTokenHash`, `revokeLink`).

### Auth (`api/auth.ts`)

The middleware sets `c.var.role` and `c.var.link` (null for owner). Hash the bearer token; if it equals `trips.access_token_hash` (constant-time compare) the role is `owner`; otherwise look up `trip_links` by `token_hash` AND `trip_id`, and accept only if `revoked_at IS NULL` and (`expires_at IS NULL` or `expires_at > now`). Every failure (no header, wrong token, token of another trip, revoked, expired) returns the same 401 `{ "error": "unauthorized" }`, with no difference an outside caller could use as an oracle (always do the link lookup). A valid token whose role is too low gets 403 `{ "error": "forbidden" }`; so does a blob request on a link with `allow_attachments = 0`. Expiry and revocation are checked on every request, so a revoked link stops at once. Revoked and expired rows are kept for the list; their wrapped keys are never served.

### Routes and required role

| Route                                 | owner | write | read  | Notes                                                               |
| ------------------------------------- | ----- | ----- | ----- | ------------------------------------------------------------------- |
| `GET /api/health`                     | -     | -     | -     | no auth                                                             |
| `POST /api/trips`                     | -     | -     | -     | admin secret; unchanged                                             |
| `GET /api/trips/:id`                  | yes   | yes   | yes   | adds `role`; `wrappedKey` and `allowAttachments` for write and read; read omits `address` and `allowedSenders` |
| `PATCH /api/trips/:id`                | yes   | yes   | no    | name, roster, allowed senders                                       |
| `GET /api/trips/:id/records`          | yes   | yes   | yes   |                                                                     |
| `POST /api/trips/:id/records`         | yes   | yes   | no    | edits and manual events                                             |
| `DELETE /api/trips/:id/records/:seq`  | yes   | yes   | no    | compaction and deletes                                              |
| `GET /api/trips/:id/blobs/:blobId`    | yes   | yes\* | yes\* | \* only if the link has `allowAttachments`, else 403                |
| `PUT /api/trips/:id/blobs/:blobId`    | yes   | yes\* | no    | \* same flag, also for write links                                                        |
| `GET /api/trips/:id/geocode`          | yes   | yes   | no    | spends Google quota; only used when adding events                   |
| `GET /api/trips/:id/links`            | yes   | no    | no    |                                                                     |
| `POST /api/trips/:id/links`           | yes   | no    | no    |                                                                     |
| `DELETE /api/trips/:id/links/:linkId` | yes   | no    | no    |                                                                     |

Email ingest does not use these routes and is unaffected.

### Link routes

- `POST /api/trips/:id/links` request `{ role: 'read'|'write', label: string, expiresAt?: string /* ISO, in the future */, allowAttachments: boolean, tokenHash: string /* hex SHA-256, 64 chars */, wrappedKey: string /* base64url, 61 bytes decoded, version byte 1 */ }` returns 201 `TripLink`. 409 if `tokenHash` already exists or the 50-link cap is reached. The server checks shapes only; it cannot tell whether `wrappedKey` is correct.
- `GET /api/trips/:id/links` returns `{ links: TripLink[] }` (newest first, including revoked and expired, never `tokenHash` or `wrappedKey`).
- `DELETE /api/trips/:id/links/:linkId` sets `revoked_at` to now if it is null and returns 204 (idempotent). 404 if the link does not belong to this trip.
- Client (`packages/shared/src/api.ts`): `listLinks(auth)`, `createLink(auth, body)`, `revokeLink(auth, linkId)`. Helper `packages/web/src/trip/links.ts`: `buildLink(tripId, { role, label, expiresAt, allowAttachments }, privateKey): Promise<{ request: CreateLinkRequest; url: string }>` generates the secret, derives the keys, wraps, and builds `https://<origin>/t/<tripId>#<secret>`. The secret is shown once and not stored.

### Web

- Store (`trip/store.ts`): `useTrip()` additionally returns `role: TripRole | null` and `allowAttachments: boolean`; `keys` is as before, obtained via `resolveTripAccess`. The raw secret is still dropped after derivation, except as the offline cache needs it (below).
- Read role: `useTripActions()` methods throw (they do not silently no-op); no `createTripQueue` is created, nothing queued is sent, and compaction never runs. The UI hides Add, Edit, Delete, Upload and settings edit controls, and the trip address and allowed-senders UI (the data is not sent). With `allowAttachments === false`, attachment links are hidden and `prefetchAttachments` is skipped. The Links section renders for `role === 'owner'` only.
- Write role: as owner, without the Links section.
- Links section in `/t/:tripId/settings`: list (label, role, expiry, attachments, status active/expired/revoked); "Create link" form (label, role, expiry 7 days / 30 days / never, attachments toggle); on success a one-time URL with Copy; Revoke with a confirmation. The copy says: revoking stops future access through Planfully, but anyone who already opened the link may have kept the data.
- Offline cache (`offline/db.ts`): the `trips` row gains `role: TripRole`, `wrappedKey?: string` and `allowAttachments?: boolean` (a DB version bump whose upgrade sets `role: 'owner'` on existing rows). `secret` is the link secret for link trips, stored in plain form like the owner secret. A cached trip is trusted only if its cached `secret` equals the fragment; the store then unwraps the cached `wrappedKey` locally, so a link trip opens offline. The first successful sync refreshes `role`, `wrappedKey` and `allowAttachments` from `GET /api/trips/:id`. A 401/403/404 on sync for a link trip is handled like today's owner case: set `revokedAt` on the row, keep the cache, and the landing page shows "Link no longer works" with Forget. Forget also removes the wrapped key. Owner row protection: the `trips` row is per trip, not per secret. `saveSnapshot` never replaces a cached owner row with a different-secret non-owner access (it resolves `'skipped'`; the store then stops writing to the cache for that session, so the owner row, its secret and records stay intact and the owner URL keeps opening offline). An owner opening always replaces the row; between two links, the last opened wins. The offline queue is per trip too: for `role === 'read'` the queue does not restore queued items as optimistic records, does not flush, `discard()` is a no-op and enqueue rejects, so items queued under the owner URL stay queued for the owner.
