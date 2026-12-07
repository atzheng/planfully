# Planfully spec

A trip tracker: forward booking emails to a per-trip address, an LLM turns them into events, and a web app shows them on a timeline and a map. Stored trip data is encrypted to a key that only exists in the trip URL.

## 1. Decisions

| Area | Decision |
|---|---|
| Platform | Cloudflare: Email Routing -> Worker, D1 (trip metadata + sealed event records), R2 (sealed attachments and raw emails), static assets served by the same Worker |
| Trust model | Encrypt at rest. The Worker sees an email transiently, parses it, encrypts the result to the trip public key and discards the plaintext |
| LLM | Claude Haiku 5.5 (`claude-haiku-5-5`), structured output, PDFs and images passed natively |
| Inbound senders | Per-trip allowlist; everything else is dropped before any LLM call |
| Trip creation | Admin only (admin secret held by the owner) |
| Sharing | The trip URL is the owner link (full access). The owner can create extra revocable links, each read-only or read-write, optionally expiring (section 3) |
| Participants | Per-trip roster; the LLM maps names in emails onto it |
| Rebooked/duplicate emails | Auto-merge on type + confirmation number; cancellations mark the event cancelled |
| Web edits | Edit/delete events, add events manually, upload files directly |
| Maps | Google Maps JS API, Google Geocoding/Places |
| Weather | Open-Meteo hourly forecast (no key) |
| Mobile | Installable PWA with offline access, `.ics` export, current-location dot |
| Domain | Not yet purchased; a config value (`TRIP_DOMAIN`) |

## 2. Data model

### Trip (D1, plaintext — the Worker needs it to route and parse)

- `id` — random, appears in the URL path
- `address` — the full lowercase trip email address, `<slug>-<6 random chars>@<TRIP_DOMAIN>` (not just the local part)
- `public_key` — X25519
- `access_token_hash` — SHA-256 of the access token derived from the URL secret
- `dedupe_key` — per-trip random HMAC key, server-side only
- `allowed_senders` — list of email addresses
- `roster` — list of `{id, name, aliases[]}`
- `name`, `created_at`
- extra links, one row each in `trip_links`: `link_id`, `role`, `label`, `token_hash`, `wrapped_key` (the trip private key sealed under the link's own key, opaque to the server), `allow_attachments`, `created_at`, `expires_at`, `revoked_at`

### Event (encrypted)

All fields except `id`, `name` and `type` are optional.

```ts
type Event = {
  id: string
  name: string
  type: 'transit' | 'lodging' | 'dining'
      | 'activity' | 'attraction' | 'receipt' | 'other'
  mode?: 'flight' | 'train' | 'bus' | 'ferry' | 'car' | 'other'   // transit only
  start?: { local: string; tz: string }   // ISO local time + IANA zone
  end?:   { local: string; tz: string }
  confirmation?: string
  location?:    { name?: string; address?: string; lat?: number; lng?: number; placeId?: string }
  endLocation?: Location                  // arrival point for transport
  attachments: { id: string; filename: string; mime: string; size: number }[]
  participants: string[]                  // roster ids; empty = everyone
  status: 'confirmed' | 'cancelled'
  notes?: string
  source: 'email' | 'manual'
}
```

Times are stored as local time plus zone so a flight shows departure and arrival in their own zones. Unscheduled events (landmarks) have no `start` and appear only on the map and in an "unscheduled" list.

## 3. Keys and the trip URL

`https://<app>/t/<tripId>#<secret>`

- `secret` is 32 random bytes generated in the browser when the trip is created. It lives in the URL fragment, which browsers never send to the server.
- From `secret`, via HKDF:
  - the X25519 **private key** (public key is uploaded at creation)
  - an **access token**, sent as a bearer token on every API call; the server stores only its hash
- Records are sealed to the public key (ephemeral X25519 + HKDF + AES-256-GCM). The Worker can write but never read back.
- Attachments are encrypted the same way, one R2 object each.

Losing the URL loses the trip. There is no recovery.

### Extra links (revocable)

The trip URL above is the **owner link**. It is the only link that can manage other links, and it cannot be revoked. The owner can mint more links from trip settings; each has its own random 32-byte `linkSecret` and the same URL format, `https://<app>/t/<tripId>#<linkSecret>`.

- From `linkSecret`, via HKDF: an **access token** (same derivation as the owner's, info `planfully/access/v1`) and a **wrapping key** (info `planfully/wrap/v1`).
- The owner's browser wraps the trip private key with the wrapping key (AES-256-GCM) and uploads the link's role, label, expiry, attachment flag, token hash and the wrapped key. The server stores only the hash and the wrapped key. It still cannot decrypt anything, and the wrapping key cannot be derived from the token the server sees.
- Opening any trip URL: derive the token, call `GET /api/trips/:id`. The response says which role the token has. An owner derives the private key from the fragment as before. Any other link receives its wrapped key and unwraps it with the wrapping key derived from the fragment. The public key (needed to write) is derived from the private key.
- Roles: **owner** (everything, including link management), **write** (everything except link management), **read** (GET routes only; the trip email address and allowed-senders list are withheld; web and agent never write). A link can also be created with attachments off, which blocks attachment downloads (and uploads) for that link, whatever its role. The full per-route table is in `CONTRACTS.md` section 11.
- Expiry: 7 days, 30 days or never. **Revoking** (owner only) or expiry makes the server reject the link's token with the same 401 as a wrong token and stop serving its wrapped key.
- Offline: a link trip is cached like an owner trip (link secret plus wrapped key). A 401 on sync marks the cached trip as "link no longer works".

**Limitation, stated in the UI too.** Anyone who opened a link while it was valid held the trip private key and may have saved the decrypted data or the key. Revocation stops all future access through Planfully, but it cannot recall what was already seen. Roles and the attachment flag are enforced by the server, not by cryptography: a read-link holder can decrypt everything it can download, and could seal records if it bypassed the server. A leaked **owner** link cannot be revoked at all.

**Future work: key rotation.** For a full cutoff the owner's browser would generate a new key pair, download and open every record and attachment, re-seal them all to the new public key, replace the trip's public key and owner token hash (a new owner URL), and re-wrap the private key for each link the owner chooses to keep. Links not re-wrapped die. This is not specified in `CONTRACTS.md` yet.

**Agents.** Give an agent a read-only link, not the owner link. If it leaks or misbehaves, revoke that one link.

## 4. Storage: append-only encrypted log

Because the Worker cannot decrypt, it cannot update an event in place. Each trip is a log of sealed records, one D1 row each: `(trip_id, seq, dedupe, ciphertext, created_at)`. `seq` is a per-trip counter, so the browser syncs with "everything after seq N". Attachments and raw emails are too large for rows and live in R2. Record kinds (inside the ciphertext):

- `put` — full event, tagged with `dedupe = HMAC(dedupe_key, type + confirmation)` when a confirmation number exists
- `patch` / `delete` — written by the browser when someone edits

The original email (`.eml`) is stored as a sealed blob and listed as a `source-email` attachment on the events it produced.

The browser decrypts the log and folds it: records sharing a `dedupe` tag merge into one event (newer fields win, attachments union, `cancelled` sticks, fields edited by hand are not overwritten by later emails). The browser may compact the log by writing one merged record and deleting the ones it replaces. Exact rules are in `CONTRACTS.md` section 3.

## 5. Email ingest

1. Mail arrives at `<address>[+suffix]@TRIP_DOMAIN`. Unknown address -> reject.
2. Sender must be on the allowlist and pass SPF or DKIM. Otherwise drop silently.
3. Seal and store the raw email first, so a parsing failure never loses it.
4. Route on suffix:
   - **none** — send body + attachments + roster to the LLM, which returns `Event[]`. Geocode each location. Seal and append each event.
   - **`+receipts`** — no LLM call. One event with `type: 'receipt'`, `name` = subject, attachments = the email's files (or the email itself if it has none).
5. If parsing fails or returns nothing, append an `other` event named after the subject with the raw email attached, flagged "needs review".

Limits: 25 MB per email (Cloudflare's cap).

CPU budget: the Workers free plan allows about 10 ms of CPU per invocation. Keep ingest cheap — bulk encryption through native WebCrypto AES-GCM (the `@noble` code only does the 32-byte key agreement), and no re-encoding of attachments beyond what the LLM call requires. Measure real emails on the free plan before deciding whether the paid plan is needed.

## 6. API (Worker)

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/trips` | admin secret | create trip: name, public key, access-token hash, roster, allowlist |
| `GET /api/trips/:id` | any link | metadata plus the caller's `role`; wrapped key and attachment flag for non-owner links |
| `PATCH /api/trips/:id` | owner or write | edit name, roster and allowlist |
| `GET /api/trips/:id/records?since=` | any link | sealed records |
| `POST /api/trips/:id/records` | owner or write | append a sealed record (edits, manual events) |
| `DELETE /api/trips/:id/records/:rid` | owner or write | compaction |
| `GET /api/trips/:id/blobs/:bid` | any link with attachments | sealed attachments |
| `PUT /api/trips/:id/blobs/:bid` | owner or write, with attachments | upload sealed attachment |
| `GET /api/trips/:id/geocode` | owner or write | proxy to Google Geocoding for manual events |
| `GET/POST /api/trips/:id/links`, `DELETE /api/trips/:id/links/:linkId` | owner | list, create, revoke extra links |

Request and response shapes are in `CONTRACTS.md` section 5.

## 7. Web app

React + TypeScript + Vite, one responsive app for desktop and phone.

**Shared**
- Filter bar on both views: name search, type, start/end range, participant. Filter state lives in the URL query so it survives reloads.
- Event sheet on click: all fields, attachment links (decrypted in the browser on open), edit, delete.
- Add event, upload file, trip settings (roster, allowed senders, trip address, and for the owner a Links section).
- Read-only links: every write affordance (add, edit, delete, upload, settings edits, and the trip address and allowed senders) is hidden, and the app never compacts or sends queued writes.
- Links section (owner only): create a link with label, role, expiry (7 days, 30 days, never) and an attachments toggle; the URL is shown once, with a copy button; each link can be revoked after a confirmation. The section and the create dialog repeat the limitation above.
- Export: PDF and `.ics` of the currently filtered events, both generated in the browser.

**Timeline**
- Vertical time axis; opens scrolled to today (or the trip's first day if today is outside it).
- Zoom from hours to weeks (pinch, ctrl-scroll, buttons).
- Lanes: single, split by type, or split by participant — side-by-side columns.
- Weather strip alongside the axis, toggleable: hourly temperature, wind, rain. Location for each hour is taken from the event in progress or the most recent one. Forecasts only exist ~16 days ahead; later dates show nothing.
- Cancelled events are struck through and hidden by default.

**Map**
- A pin for every event with coordinates, coloured by type; transport draws a line from start to end location.
- Same event sheet on click. Current-location dot on request.

**Offline (PWA)**
- Installable. Service worker caches the app shell; the sealed log, attachments and the trip secret are kept in IndexedDB so the trip opens with no signal.
- Edits made offline queue and sync on reconnect.

**PDF**
- Day-by-day itinerary: time, name, type, confirmation, location, participants. Attachments listed by filename, not embedded.

## 8. What third parties see

- **Anthropic**: the content of every parsed email and its attachments.
- **Google**: addresses being geocoded, and map tile requests from the browser.
- **Open-Meteo**: coordinates and dates.
- **Cloudflare**: emails in transit; at rest, only trip name, address, roster names and allowed senders in plaintext.

## 9. Repo layout

```
packages/shared   event schema, crypto (seal/open, key derivation), log folding
packages/worker   email handler, API, LLM parsing, geocoding, D1 migrations
packages/web      React app
```

Crypto via `@noble/curves` / `@noble/hashes` so the Worker and browser share one implementation.

File paths, exported names, API shapes and library choices are fixed in `CONTRACTS.md`. Work is tracked in beads (`bd ready`).

## 10. Needed before deploy

- A domain on Cloudflare DNS with Email Routing enabled
- Cloudflare account (Workers, R2, D1)
- Anthropic API key
- Google Maps key (Maps JS, Geocoding, Places), billing enabled
- An admin secret

## 11. Build order

1. `shared`: schema, crypto, log folding, with tests
2. Worker: trip creation, records/blobs API, local dev with Miniflare
3. Web: trip creation, decrypt, timeline, event sheet, filters
4. Email ingest + LLM parsing, tested against sample emails
5. Map view, geocoding
6. Weather strip
7. Edits, manual events, uploads
8. PDF, `.ics`
9. PWA/offline
10. Deploy docs
