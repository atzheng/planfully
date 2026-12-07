// Write commands: add, edit, cancel, delete, restore, attach (CONTRACTS.md section 10).
//
// Each command builds one RecordBody with the shared schema (the same records the web writes),
// folds it onto the loaded log to show the exact result, and only writes with --yes. Without
// --yes nothing is sent except read-only requests (geocode). Records are sealed to the trip
// public key and POSTed like the web does; there is no dedupe tag for manual events.

import { basename } from 'node:path';
import {
  ApiError,
  EVENT_TYPES,
  EventSchema,
  MAX_UPLOAD_BYTES,
  RecordBodySchema,
  TRANSIT_MODES,
  buildLocalTime,
  fold,
  seal,
  sealJson,
  toBase64,
  toInstant,
  type Attachment,
  type Event,
  type EventType,
  type LocalTime,
  type Location,
  type OpenedRecord,
  type RecordBody,
  type RosterMember,
  type TransitMode,
} from '@planfully/shared';
import { compactEvent, dropEmpty, namesFor, type Json } from './compact';
import { mainZone, parse, type Ctx } from './commands';
import { CliError, assertAttachmentsAllowed, usageError } from './errors';
import type { Trip } from './load';
import { mapError } from './load';
import { validZone } from './when';

type PatchFields = Extract<RecordBody, { kind: 'patch' }>['fields'];

/** Shown in `notes` of events created by `add`, so people can tell who wrote them. */
export const AGENT_NOTE = 'Added by agent';

/** One-liner role gate. Read links (CONTRACTS.md section 11) must never reach a write. */
function assertCanWrite(trip: { role: string }): void {
  // Fail closed: only owner and write may write; read and any unknown role are refused.
  if (trip.role !== 'owner' && trip.role !== 'write') {
    throw new CliError('unauthorized', 'This link is read-only, so it cannot make changes.');
  }
}

// ---------------------------------------------------------------------------------------------
// Command lines (undo and re-run). The trip URL holds the secret, so it is never printed.

const shq = (s: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

type Cmd = { command: string; args: string[] };
const cmd = (args: string[]): Cmd => ({
  command: `planfully-agent "<trip url>" ${args.map(shq).join(' ')}`,
  args,
});

/** Undo of an edit: the event's old value for every field the patch set (null clears). */
function undoEdit(id: string, orig: Event, fields: PatchFields): Cmd {
  const prior: Record<string, unknown> = {};
  for (const k of Object.keys(fields)) {
    prior[k] = (orig as Record<string, unknown>)[k] ?? null;
  }
  return cmd(['edit', id, '--fields-json', JSON.stringify(prior), '--yes']);
}

// ---------------------------------------------------------------------------------------------
// Plans

type Plan = {
  action: 'add' | 'edit' | 'cancel' | 'delete' | 'restore' | 'attach';
  /** Canonical event id (a fresh one for add). */
  id: string;
  body: RecordBody;
  /** The live event before the write; null for add and for restoring a deleted event. */
  before: Event | null;
  undo: Cmd;
  warnings: string[];
  /** attach: the file to upload before the record. */
  blob?: { id: string; bytes: Uint8Array };
  attachment?: Attachment;
};

/** The log with the new record appended, as the Worker would store it. */
function applyHypothetical(trip: Trip, body: RecordBody, ctx: Ctx, seq?: number): OpenedRecord[] {
  const next = seq ?? trip.opened.reduce((m, r) => Math.max(m, r.seq), 0) + 1;
  return [
    ...trip.opened,
    { seq: next, dedupe: null, createdAt: new Date(ctx.now()).toISOString(), body },
  ];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields whose value differs, so only those become pinned (as the web's diffFields). */
function diff(orig: Event, next: PatchFields): PatchFields {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    const prev = (orig as Record<string, unknown>)[k];
    if (v === null) {
      if (prev !== undefined) out[k] = null; // clearing something already absent is no change
      continue;
    }
    if (k === 'participants') {
      if (same([...(prev as string[])].sort(), [...(v as string[])].sort())) continue;
    } else if (same(prev, v)) continue;
    out[k] = v;
  }
  return out as PatchFields;
}

// ---------------------------------------------------------------------------------------------
// Flag parsing shared by add and edit

const FIELD_FLAGS = {
  name: { type: 'string' },
  type: { type: 'string' },
  mode: { type: 'string' },
  start: { type: 'string' },
  'start-tz': { type: 'string' },
  end: { type: 'string' },
  'end-tz': { type: 'string' },
  tz: { type: 'string' },
  confirmation: { type: 'string' },
  location: { type: 'string' },
  'end-location': { type: 'string' },
  who: { type: 'string' },
  notes: { type: 'string' },
  yes: { type: 'boolean' },
} as const;

type FieldValues = {
  [K in keyof typeof FIELD_FLAGS]?: (typeof FIELD_FLAGS)[K] extends { type: 'boolean' }
    ? boolean
    : string;
};

const FIELD_USAGE =
  '[--name N] [--type T] [--mode M] [--start LOCAL] [--end LOCAL] [--tz ZONE] [--start-tz ZONE] [--end-tz ZONE] [--confirmation C] [--location TEXT] [--end-location TEXT] [--who names|everyone] [--notes T] [--yes]';

const LEGACY_MODES = ['flight', 'train', 'bus', 'ferry', 'car'];

function parseType(raw: string): { type: EventType; mode?: TransitMode } {
  const t = raw.trim().toLowerCase();
  if (LEGACY_MODES.includes(t)) return { type: 'transit', mode: t as TransitMode };
  if (!(EVENT_TYPES as readonly string[]).includes(t)) {
    throw usageError(`--type ${raw}: expected one of ${EVENT_TYPES.join(', ')}.`);
  }
  return { type: t as EventType };
}

function parseMode(raw: string): TransitMode {
  const m = raw.trim().toLowerCase();
  if (!(TRANSIT_MODES as readonly string[]).includes(m)) {
    throw usageError(`--mode ${raw}: expected one of ${TRANSIT_MODES.join(', ')}.`);
  }
  return m as TransitMode;
}

function parseLocal(flag: string, raw: string, tz: string): LocalTime {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(raw.trim());
  if (!m) {
    throw usageError(
      `${flag} ${raw}: expected local time YYYY-MM-DDTHH:mm (wall clock at the place, in --tz or ${flag}-tz).`,
    );
  }
  const r = buildLocalTime(m[1] ?? '', m[2] ?? '', tz);
  if (r.error || !r.value) throw usageError(`${flag} ${raw} (${tz}): ${r.error ?? 'invalid'}.`);
  return r.value;
}

function checkZone(flag: string, tz: string | undefined): string | undefined {
  if (tz !== undefined && !validZone(tz)) throw usageError(`${flag} ${tz}: not a valid IANA zone.`);
  return tz;
}

function parseWho(raw: string, roster: readonly RosterMember[]): string[] {
  if (raw.trim().toLowerCase() === 'everyone') return [];
  const ids: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    const m = roster.find(
      (r) =>
        r.id.toLowerCase() === name ||
        r.name.toLowerCase() === name ||
        r.aliases.some((a) => a.toLowerCase() === name),
    );
    if (!m) {
      throw usageError(
        `--who ${part.trim()}: not on the roster. Roster: ${roster.map((r) => r.name).join(', ') || '(empty)'}. Use "everyone" for no restriction.`,
      );
    }
    if (!ids.includes(m.id)) ids.push(m.id);
  }
  return ids;
}

/** Place text to a Location through the geocode route; text only when nothing is found. */
async function resolveLocation(
  trip: Trip,
  flag: string,
  text: string,
  orig: Location | undefined,
  warnings: string[],
): Promise<Location> {
  const q = text.trim();
  if (!q) throw usageError(`${flag} needs text. To remove the place use --clear ${flag.slice(2)}.`);
  // Unchanged text keeps the stored place (with its coordinates).
  if (orig && (orig.name ?? '').trim() === q) return orig;
  try {
    const { results } = await trip.client.geocode(trip.auth, q);
    const hit = results[0];
    if (hit) {
      const loc: Location = { name: hit.name || q };
      if (hit.address !== undefined) loc.address = hit.address;
      if (hit.lat !== undefined) loc.lat = hit.lat;
      if (hit.lng !== undefined) loc.lng = hit.lng;
      if (hit.placeId !== undefined) loc.placeId = hit.placeId;
      return loc;
    }
    warnings.push(`${flag} "${q}": no coordinates found; saved as text only (no map pin).`);
  } catch (e) {
    // The place is still worth saving; a failed lookup only costs the map pin.
    const why = e instanceof ApiError ? `HTTP ${e.status}` : 'network error';
    warnings.push(`${flag} "${q}": place lookup failed (${why}); saved as text only.`);
  }
  return { name: q };
}

const CLEARABLE: Record<string, keyof PatchFields | 'who'> = {
  start: 'start',
  end: 'end',
  confirmation: 'confirmation',
  location: 'location',
  'end-location': 'endLocation',
  endlocation: 'endLocation',
  notes: 'notes',
  mode: 'mode',
  who: 'who',
};

function parseClear(raw: string[] | undefined): Set<keyof PatchFields | 'who'> {
  const out = new Set<keyof PatchFields | 'who'>();
  for (const part of (raw ?? []).flatMap((r) => r.split(','))) {
    const key = part.trim().toLowerCase().replace(/_/g, '-');
    if (!key) continue;
    const f = CLEARABLE[key];
    if (!f) {
      throw usageError(`--clear ${part}: expected one of ${Object.keys(CLEARABLE).join(', ')}.`);
    }
    out.add(f);
  }
  return out;
}

/** Field values from flags; `orig` supplies defaults for zones and unchanged places. */
async function fieldsFromFlags(
  trip: Trip,
  v: FieldValues,
  clear: Set<keyof PatchFields | 'who'>,
  orig: Event | undefined,
  warnings: string[],
): Promise<PatchFields> {
  const f: Record<string, unknown> = {};
  const set = (flag: string, key: keyof PatchFields | 'who') => {
    if (clear.has(key)) throw usageError(`${flag} and --clear ${flag.slice(2)} conflict.`);
  };
  if (v.name !== undefined) {
    const name = v.name.trim();
    if (!name) throw usageError('--name must not be empty.');
    f.name = name;
  }
  if (v.type !== undefined) {
    const t = parseType(v.type);
    f.type = t.type;
    if (t.mode) f.mode = t.mode;
  }
  if (v.mode !== undefined) {
    set('--mode', 'mode');
    f.mode = parseMode(v.mode);
  }
  const finalType = (f.type as EventType | undefined) ?? orig?.type ?? 'other';
  if (f.mode !== undefined && finalType !== 'transit') {
    throw usageError('A mode only applies to transit events (--type transit).');
  }
  // The mode only exists on transit events: switching type away clears it (web rule).
  if (finalType !== 'transit' && orig?.mode !== undefined) f.mode = null;
  if (clear.has('mode')) f.mode = null;

  const tzAll = checkZone('--tz', v.tz);
  const startTzFlag = checkZone('--start-tz', v['start-tz']);
  const endTzFlag = checkZone('--end-tz', v['end-tz']);
  if (startTzFlag && v.start === undefined) throw usageError('--start-tz needs --start.');
  if (endTzFlag && v.end === undefined) throw usageError('--end-tz needs --end.');
  const fallback = mainZone(trip.events);
  const startTz = startTzFlag ?? tzAll ?? orig?.start?.tz ?? orig?.end?.tz ?? fallback;
  const endTz = endTzFlag ?? tzAll ?? orig?.end?.tz ?? orig?.start?.tz ?? startTz;
  if (v.start !== undefined) {
    set('--start', 'start');
    f.start = parseLocal('--start', v.start, startTz);
  }
  if (v.end !== undefined) {
    set('--end', 'end');
    f.end = parseLocal('--end', v.end, endTz);
  }
  if (clear.has('start')) f.start = null;
  if (clear.has('end')) f.end = null;
  // Same rules as the web form: no end before start, and no blanking a start while an end stays.
  const start = f.start === undefined ? orig?.start : (f.start as LocalTime | null);
  const end = f.end === undefined ? orig?.end : (f.end as LocalTime | null);
  if (start && end && toInstant(end) < toInstant(start)) {
    throw usageError('The end is before the start.');
  }
  if (orig?.start && f.start === null && end) {
    throw usageError('Cannot clear the start while the event has an end. Also pass --clear end.');
  }

  if (v.confirmation !== undefined) {
    set('--confirmation', 'confirmation');
    const c = v.confirmation.trim();
    if (!c) throw usageError('--confirmation must not be empty; use --clear confirmation.');
    f.confirmation = c;
  }
  if (v.notes !== undefined) {
    set('--notes', 'notes');
    const n = v.notes.trim();
    if (!n) throw usageError('--notes must not be empty; use --clear notes.');
    f.notes = n;
  }
  if (v.location !== undefined) {
    set('--location', 'location');
    f.location = await resolveLocation(trip, '--location', v.location, orig?.location, warnings);
  }
  if (v['end-location'] !== undefined) {
    set('--end-location', 'endLocation');
    f.endLocation = await resolveLocation(
      trip,
      '--end-location',
      v['end-location'],
      orig?.endLocation,
      warnings,
    );
  }
  if (v.who !== undefined) {
    set('--who', 'who');
    f.participants = parseWho(v.who, trip.meta.roster);
  }
  if (clear.has('who')) f.participants = [];
  for (const k of ['confirmation', 'location', 'endLocation', 'notes'] as const) {
    if (clear.has(k)) f[k] = null;
  }
  return f as PatchFields;
}

// ---------------------------------------------------------------------------------------------
// Finding events

type Found = { id: string; live: Event | undefined };

function lookup(trip: Trip, rawId: string): Found {
  const id = trip.idMap.get(rawId);
  if (!id) throw new CliError('not_found', `No event with id ${rawId}. List ids with: events`);
  return { id, live: trip.events.find((e) => e.id === id) };
}

function liveEvent(trip: Trip, rawId: string, what: string): Event {
  const { id, live } = lookup(trip, rawId);
  if (!live) {
    throw new CliError(
      'not_found',
      `Event ${id} is deleted, so it cannot be ${what}. Bring it back first with: restore ${id}`,
    );
  }
  return live;
}

// ---------------------------------------------------------------------------------------------
// The five plan builders

async function planAdd(trip: Trip, args: string[], ctx: Ctx) {
  const { values } = parse(
    args,
    { ...FIELD_FLAGS },
    0,
    0,
    `add --name N ${FIELD_USAGE.replace('[--name N] ', '')}`,
  );
  const clear = new Set<keyof PatchFields | 'who'>();
  if (values.name === undefined) throw usageError('add needs --name. Usage: add --name N ...');
  const warnings: string[] = [];
  const f = (await fieldsFromFlags(trip, values, clear, undefined, warnings)) as Record<
    string,
    unknown
  >;
  const id = globalThis.crypto.randomUUID();
  const notes = [f.notes as string | undefined, AGENT_NOTE].filter(Boolean).join('\n');
  const candidate = {
    attachments: [],
    participants: [],
    status: 'confirmed',
    type: 'other',
    ...f,
    notes,
    id,
    source: 'manual',
    createdAt: new Date(ctx.now()).toISOString(),
  };
  const parsed = EventSchema.safeParse(candidate);
  if (!parsed.success) {
    throw usageError(
      `Invalid event: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  const plan: Plan = {
    action: 'add',
    id,
    body: { kind: 'put', event: parsed.data as Event },
    before: null,
    undo: cmd(['delete', id, '--yes']),
    warnings,
  };
  return plan;
}

async function planEdit(trip: Trip, args: string[], ctx: Ctx) {
  void ctx;
  const { values, positionals } = parse(
    args,
    {
      ...FIELD_FLAGS,
      clear: { type: 'string', multiple: true },
      'fields-json': { type: 'string' },
    },
    1,
    1,
    `edit <id> ${FIELD_USAGE} [--clear start,end,confirmation,location,end-location,notes,mode,who]`,
  );
  const orig = liveEvent(trip, positionals[0] ?? '', 'edited');
  const warnings: string[] = [];
  let fields: PatchFields;
  if (values['fields-json'] !== undefined) {
    // Raw patch, used by the printed undo commands. Cannot be mixed with field flags.
    const others = Object.entries(values).filter(
      ([k, x]) => x !== undefined && k !== 'fields-json' && k !== 'yes',
    );
    if (others.length > 0) {
      throw usageError('--fields-json cannot be combined with other field flags.');
    }
    fields = rawFields(values['fields-json']);
    const st = fields.start === undefined ? orig.start : fields.start;
    const en = fields.end === undefined ? orig.end : fields.end;
    if (st && en && toInstant(en) < toInstant(st)) throw usageError('The end is before the start.');
  } else {
    if (
      (values.tz !== undefined ||
        values['start-tz'] !== undefined ||
        values['end-tz'] !== undefined) &&
      values.start === undefined &&
      values.end === undefined
    ) {
      throw usageError('--tz, --start-tz and --end-tz only apply together with --start or --end.');
    }
    const clear = parseClear(values.clear);
    fields = await fieldsFromFlags(trip, values, clear, orig, warnings);
  }
  fields = diff(orig, fields);
  if (Object.keys(fields).length === 0) return { noop: orig } as const;
  const plan: Plan = {
    action: 'edit',
    id: orig.id,
    body: { kind: 'patch', target: orig.id, fields },
    before: orig,
    undo: undoEdit(orig.id, orig, fields),
    warnings,
  };
  return plan;
}

const RAW_KEYS = [
  'name',
  'type',
  'mode',
  'start',
  'end',
  'confirmation',
  'location',
  'endLocation',
  'attachments',
  'participants',
  'status',
  'notes',
  'needsReview',
];

function rawFields(json: string): PatchFields {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw usageError('--fields-json: not valid JSON.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw usageError('--fields-json: expected a JSON object of event fields.');
  }
  const bad = Object.keys(raw).filter((k) => !RAW_KEYS.includes(k));
  if (bad.length)
    throw usageError(`--fields-json: unknown or protected fields: ${bad.join(', ')}.`);
  const probe = RecordBodySchema.safeParse({ kind: 'patch', target: 'x', fields: raw });
  if (!probe.success) {
    throw usageError(
      `--fields-json: ${probe.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return (probe.data as Extract<RecordBody, { kind: 'patch' }>).fields;
}

function planStatus(trip: Trip, args: string[], action: 'cancel') {
  const { positionals } = parse(args, { yes: { type: 'boolean' } }, 1, 1, `${action} <id> [--yes]`);
  const orig = liveEvent(trip, positionals[0] ?? '', 'cancelled');
  if (orig.status === 'cancelled') return { noop: orig } as const;
  const plan: Plan = {
    action,
    id: orig.id,
    body: { kind: 'patch', target: orig.id, fields: { status: 'cancelled' } },
    before: orig,
    undo: cmd(['restore', orig.id, '--yes']),
    warnings: [],
  };
  return plan;
}

function planDelete(trip: Trip, args: string[]) {
  const { positionals } = parse(args, { yes: { type: 'boolean' } }, 1, 1, 'delete <id> [--yes]');
  const { id, live } = lookup(trip, positionals[0] ?? '');
  if (!live) return { noop: null, id } as const;
  const plan: Plan = {
    action: 'delete',
    id,
    body: { kind: 'delete', target: id },
    before: live,
    undo: cmd(['restore', id, '--yes']),
    warnings: [],
  };
  return plan;
}

function planRestore(trip: Trip, args: string[]) {
  const { positionals } = parse(args, { yes: { type: 'boolean' } }, 1, 1, 'restore <id> [--yes]');
  const { id, live } = lookup(trip, positionals[0] ?? '');
  // A deleted event is brought back; a cancelled one is set back to confirmed.
  if (live && live.status !== 'cancelled') return { noop: live } as const;
  const plan: Plan = {
    action: 'restore',
    id,
    body: {
      kind: 'patch',
      target: id,
      fields: live ? { status: 'confirmed' } : { deleted: false },
    },
    before: live ?? null,
    undo: cmd([live ? 'cancel' : 'delete', id, '--yes']),
    warnings: [],
  };
  return plan;
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  json: 'application/json',
  ics: 'text/calendar',
  eml: 'message/rfc822',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** Display name for an upload: the last path segment only, control characters removed. */
export function attachmentName(path: string): string {
  const base = basename(path.replace(/\\/g, '/'))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || 'file').slice(0, 200);
}

async function planAttach(trip: Trip, args: string[], ctx: Ctx) {
  const { positionals } = parse(
    args,
    { yes: { type: 'boolean' } },
    2,
    2,
    'attach <id> <file> [--yes]',
  );
  const [rawId = '', path = ''] = positionals;
  assertAttachmentsAllowed(trip);
  const orig = liveEvent(trip, rawId, 'given an attachment');
  const bytes = await ctx.readFile(path);
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw usageError(`${path} is larger than 25 MB and cannot be attached.`);
  }
  const filename = attachmentName(path);
  const dot = filename.lastIndexOf('.');
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : '';
  const attachment: Attachment = {
    id: globalThis.crypto.randomUUID(),
    filename,
    mime: MIME[ext] ?? 'application/octet-stream',
    size: bytes.length,
    kind: 'file',
  };
  const plan: Plan = {
    action: 'attach',
    id: orig.id,
    body: {
      kind: 'patch',
      target: orig.id,
      fields: { attachments: [...orig.attachments, attachment] },
    },
    before: orig,
    undo: undoEdit(orig.id, orig, { attachments: [] }),
    warnings: [
      'Undo removes the file from the event; the encrypted file stays on the server unused.',
    ],
    blob: { id: attachment.id, bytes },
    attachment,
  };
  return plan;
}

// ---------------------------------------------------------------------------------------------
// Running a plan

const compact = (e: Event | null | undefined, roster: RosterMember[]) =>
  e ? (compactEvent(e, namesFor(roster)) as { [k: string]: Json }) : null;

function changesOf(
  before: { [k: string]: Json } | null,
  after: { [k: string]: Json } | null,
): Json[] {
  if (!before || !after) return [];
  const out: Json[] = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!same(before[k], after[k]))
      out.push({ field: k, before: before[k] ?? null, after: after[k] ?? null });
  }
  return out;
}

function pinnedWarning(newly: string[], action: Plan['action']): string[] {
  if (newly.length === 0) return [];
  const list = newly.join(', ');
  const extra =
    action === 'delete' || (action === 'restore' && newly.includes('deleted'))
      ? ' A later email for the same booking will not bring a deleted event back or delete a restored one.'
      : '';
  return [
    `These fields are now pinned: ${list}. Later forwarded emails will not overwrite them, so an update or cancellation email will not change them.${extra}`,
  ];
}

function mapWriteError(trip: Trip, e: unknown): CliError {
  if (e instanceof ApiError && e.status === 403) {
    return new CliError(
      'unauthorized',
      "The server refused the write (HTTP 403): the link's role or attachment setting does not allow it.",
    );
  }
  if (e instanceof ApiError && e.status === 413) {
    return new CliError('server', 'The server refused the write: it is too large.');
  }
  return mapError(e, trip.origin);
}

type Noop = { noop: Event | null; id?: string };

async function runPlan(
  trip: Trip,
  ctx: Ctx,
  args: string[],
  yes: boolean,
  plan: Plan | Noop,
): Promise<Json> {
  const roster = trip.meta.roster;
  if ('noop' in plan) {
    return {
      written: false,
      changed: false,
      event: compact(plan.noop, roster),
      note: 'Nothing to change: the event is already in that state. Nothing was written.',
    };
  }
  RecordBodySchema.parse(plan.body); // safety net: an invalid plan fails before anything is shown or sent
  const folded = fold(applyHypothetical(trip, plan.body, ctx)).find((e) => e.id === plan.id);
  const before = compact(plan.before, roster);
  const after = compact(folded, roster);
  const newlyPinned = (folded?.pinned ?? []).filter(
    (p) => !(plan.before?.pinned ?? []).includes(p),
  );
  // The fold drops a deleted event, so its pin is reported from the action itself.
  if (plan.action === 'delete') newlyPinned.push('deleted');
  const warnings = [...plan.warnings, ...pinnedWarning(newlyPinned, plan.action)];
  if (plan.action === 'restore' && folded?.status === 'cancelled') {
    warnings.push('The event is back but still cancelled. Run restore again to confirm it.');
  }

  if (!yes) {
    const rerun = cmd([...args, '--yes']);
    return dropEmpty({
      preview: true,
      written: false,
      action: plan.action,
      id: plan.action === 'add' ? '(assigned when written)' : plan.id,
      before,
      after,
      changes: changesOf(before, after),
      attachment: plan.attachment
        ? {
            filename: plan.attachment.filename,
            mime: plan.attachment.mime,
            size: plan.attachment.size,
          }
        : undefined,
      warnings,
      note: 'Nothing was written. Show this preview to the user and get their OK before running the rerun command, which writes it.',
      rerun,
    }) as Json;
  }

  let seq: number;
  try {
    if (plan.blob) {
      const sealed = await seal(trip.publicKey, plan.blob.bytes);
      await trip.client.putBlob(trip.auth, plan.blob.id, sealed);
    }
    const ciphertext = toBase64(await sealJson(trip.publicKey, plan.body));
    ({ seq } = await trip.client.postRecord(trip.auth, { ciphertext }));
  } catch (e) {
    throw mapWriteError(trip, e);
  }
  const result = fold(applyHypothetical(trip, plan.body, ctx, seq)).find((e) => e.id === plan.id);
  return dropEmpty({
    written: true,
    action: plan.action,
    id: plan.id,
    seq,
    event: compact(result, roster),
    attachment: plan.attachment
      ? {
          id: plan.attachment.id,
          filename: plan.attachment.filename,
          mime: plan.attachment.mime,
          size: plan.attachment.size,
        }
      : undefined,
    warnings,
    undo: plan.undo,
  }) as Json;
}

/** Entry point for the six write commands. `args` are the flags after the command word. */
export async function writeCmd(
  command: string,
  trip: Trip,
  args: string[],
  ctx: Ctx,
): Promise<Json> {
  assertCanWrite(trip);
  let plan: Plan | Noop;
  switch (command) {
    case 'add':
      plan = await planAdd(trip, args, ctx);
      break;
    case 'edit':
      plan = await planEdit(trip, args, ctx);
      break;
    case 'cancel':
      plan = planStatus(trip, args, 'cancel');
      break;
    case 'delete':
      plan = planDelete(trip, args);
      break;
    case 'restore':
      plan = planRestore(trip, args);
      break;
    default:
      plan = await planAttach(trip, args, ctx);
  }
  // The command word is part of the re-run command; --yes is added there.
  const rest = args.filter((a) => a !== '--yes');
  return runPlan(trip, ctx, [command, ...rest], args.includes('--yes'), plan);
}
