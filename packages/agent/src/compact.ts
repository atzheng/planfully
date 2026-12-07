// Compact JSON shapes for token efficiency. See CONTRACTS.md section 10.

import {
  toInstant,
  type Attachment,
  type Event,
  type Location,
  type LocalTime,
  type RosterMember,
} from '@planfully/shared';
import { isoUtc } from './when';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Removes undefined, null, '' , [] and {} recursively (false and 0 are kept). */
export function dropEmpty(v: unknown): Json | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (Array.isArray(v)) {
    const a = v.map(dropEmpty).filter((x): x is Json => x !== undefined);
    return a.length ? a : undefined;
  }
  if (typeof v === 'object') {
    const o: { [k: string]: Json } = {};
    for (const [k, x] of Object.entries(v)) {
      const d = dropEmpty(x);
      if (d !== undefined) o[k] = d;
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v as Json;
}

export function timeOut(t: LocalTime | undefined): Json | undefined {
  if (!t) return undefined;
  let utc: string | undefined;
  try {
    utc = isoUtc(toInstant(t));
  } catch {
    utc = undefined;
  }
  return utc ? { local: t.local, tz: t.tz, utc } : { local: t.local, tz: t.tz };
}

function locOut(l: Location | undefined) {
  if (!l) return undefined;
  return { name: l.name, address: l.address, lat: l.lat, lng: l.lng };
}

function attOut(a: Attachment) {
  return {
    id: a.id,
    filename: a.filename,
    mime: a.mime,
    size: a.size,
    kind: a.kind === 'source-email' ? a.kind : undefined,
  };
}

export type Names = (id: string) => string;

export function namesFor(roster: readonly RosterMember[]): Names {
  const byId = new Map(roster.map((m) => [m.id, m.name]));
  return (id) => byId.get(id) ?? id;
}

/** The compact event: roster names for participants (omitted = everyone), no bookkeeping fields. */
export function compactEvent(e: Event, names: Names): Json {
  return (
    dropEmpty({
      id: e.id,
      name: e.name,
      type: e.type,
      mode: e.type === 'transit' ? e.mode : undefined,
      start: timeOut(e.start),
      end: timeOut(e.end),
      confirmation: e.confirmation,
      location: locOut(e.location),
      endLocation: locOut(e.endLocation),
      attachments: e.attachments.map(attOut),
      who: e.participants.map(names),
      status: e.status === 'cancelled' ? 'cancelled' : undefined,
      notes: e.notes,
      needsReview: e.needsReview ? true : undefined,
    }) ?? {}
  );
}

/** The full form for `event <id>`: the compact event plus source, createdAt, pinned and aliases. */
export function fullEvent(e: Event, names: Names, aliases: string[]): Json {
  const base = compactEvent(e, names) as { [k: string]: Json };
  return (
    dropEmpty({
      ...base,
      aliases,
      source: e.source,
      createdAt: e.createdAt,
      pinned: e.pinned,
      // Status is always shown in the full form.
      status: e.status,
    }) ?? {}
  );
}
