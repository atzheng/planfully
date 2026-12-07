// `events` selection. Filtering is the shared filterEvents, so results match the web filter bar;
// this adds flag parsing, instant bounds, unscheduled handling, sorting and paging.

import {
  EVENT_TYPES,
  eventInterval,
  filterEvents,
  splitSigned,
  type Event,
  type EventType,
  type Filter,
  type RosterMember,
} from '@planfully/shared';
import { usageError } from './errors';
import { parseWhen, type When } from './when';

export type EventsFlags = {
  type?: string;
  from?: string;
  to?: string;
  who?: string;
  query?: string;
  includeCancelled?: boolean;
  unscheduled?: boolean;
  limit?: number;
  offset?: number;
};

const LEGACY_TRANSIT = ['flight', 'train', 'bus', 'ferry', 'car'];
const csv = (s: string | undefined) =>
  (s ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const uniq = <T>(l: T[]) => l.filter((t, i, a) => a.indexOf(t) === i);

function parseTypes(raw: string | undefined) {
  const { include, exclude } = splitSigned(csv(raw));
  const map = (l: string[]): EventType[] =>
    uniq(
      l.map((t) => {
        const lower = t.toLowerCase();
        const mapped = LEGACY_TRANSIT.includes(lower) ? 'transit' : lower;
        if (!(EVENT_TYPES as readonly string[]).includes(mapped)) {
          throw usageError(`--type ${t}: unknown type. Types are ${EVENT_TYPES.join(', ')}.`);
        }
        return mapped as EventType;
      }),
    );
  const inc = map(include);
  return { include: inc, exclude: map(exclude).filter((t) => !inc.includes(t)) };
}

/** Roster names, aliases or ids (case-insensitive) to roster ids. A leading '-' excludes. */
function parseWho(raw: string | undefined, roster: readonly RosterMember[]) {
  const toId = (name: string): string => {
    const n = name.toLowerCase();
    const m = roster.find(
      (r) =>
        r.id.toLowerCase() === n ||
        r.name.toLowerCase() === n ||
        r.aliases.some((a) => a.toLowerCase() === n),
    );
    if (!m) {
      throw usageError(
        `--who ${name}: not on the roster. Roster: ${roster.map((r) => r.name).join(', ') || '(empty)'}.`,
      );
    }
    return m.id;
  };
  const { include, exclude } = splitSigned(csv(raw));
  const inc = uniq(include.map(toId));
  return { include: inc, exclude: uniq(exclude.map(toId)).filter((x) => !inc.includes(x)) };
}

export type Selection = { filter: Filter; instantFrom?: number; instantTo?: number };

/** Builds the shared Filter (and any instant bounds, which Filter cannot express) from flags. */
export function buildFilter(flags: EventsFlags, roster: readonly RosterMember[]): Selection {
  const types = parseTypes(flags.type);
  const who = parseWho(flags.who, roster);
  const from: When | undefined = flags.from ? parseWhen(flags.from, '--from') : undefined;
  const to: When | undefined = flags.to ? parseWhen(flags.to, '--to') : undefined;
  let fromDate = from?.kind === 'date' ? from.date : undefined;
  let toDate = to?.kind === 'date' ? to.date : undefined;
  // The web swaps a reversed range; so do we.
  if (fromDate && toDate && fromDate > toDate) [fromDate, toDate] = [toDate, fromDate];
  return {
    filter: {
      q: flags.query ?? '',
      types: types.include,
      excludeTypes: types.exclude,
      from: fromDate,
      to: toDate,
      who: who.include,
      excludeWho: who.exclude,
      cancelled: flags.includeCancelled === true,
    },
    instantFrom: from?.kind === 'instant' ? from.ms : undefined,
    instantTo: to?.kind === 'instant' ? to.ms : undefined,
  };
}

/** Sort key: start instant (unscheduled last), then name, then id. */
export function sortByStart(events: readonly Event[]): Event[] {
  const key = (e: Event) => eventInterval(e)?.start ?? Number.POSITIVE_INFINITY;
  return [...events].sort((a, b) => {
    const d = key(a) - key(b);
    if (d !== 0 && !Number.isNaN(d)) return d;
    return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
  });
}

export function selectEvents(
  events: readonly Event[],
  roster: readonly RosterMember[],
  flags: EventsFlags,
): { total: number; events: Event[] } {
  const sel = buildFilter(flags, roster);
  let list = filterEvents(events, sel.filter);
  if (sel.instantFrom !== undefined || sel.instantTo !== undefined) {
    list = list.filter((e) => {
      const iv = eventInterval(e);
      if (!iv) return false;
      if (sel.instantFrom !== undefined && iv.end < sel.instantFrom) return false;
      if (sel.instantTo !== undefined && iv.start > sel.instantTo) return false;
      return true;
    });
  }
  list = list.filter((e) => (flags.unscheduled ? !e.start : !!e.start));
  const sorted = sortByStart(list);
  return { total: sorted.length, events: sorted };
}
