// Command implementations: parse flags, call the pure modules, shape the output.

import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import {
  ApiError,
  dayKey,
  type FetchLike,
  eventInterval,
  open,
  hourlyWeather,
  unitsFor,
  convertTemp,
  convertWind,
  mmToIn,
  HOUR_MS,
  type Event,
  type NoWeatherReason,
  type UnitSystem,
} from '@planfully/shared';
import { compactEvent, dropEmpty, fullEvent, namesFor, type Json } from './compact';
import { dayItinerary } from './day';
import { CliError, assertAttachmentsAllowed, usageError } from './errors';
import { findGaps } from './gaps';
import type { Trip } from './load';
import { nextUp } from './next';
import { selectEvents, type EventsFlags } from './query';
import {
  isValidDate,
  isoUtc,
  parseInstant,
  parseWhen,
  startOfDate,
  validZone,
  addDays,
} from './when';

export type Ctx = {
  fetch: FetchLike | undefined;
  now: () => number;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  /** Reads a local file for `attach`. */
  readFile: (path: string) => Promise<Uint8Array>;
};

export function parse<const O extends ParseArgsOptionsConfig>(
  args: string[],
  options: O,
  min: number,
  max: number,
  usage: string,
) {
  // parseArgs rejects `--who -bob` (a value that starts with '-'); signed lists need it, so
  // glue such a value to its flag as `--who=-bob`.
  const glued: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    const next = args[i + 1];
    const opt = a.startsWith('--') && !a.includes('=') ? options[a.slice(2)] : undefined;
    if (opt?.type === 'string' && next !== undefined && /^-[^-]/.test(next)) {
      glued.push(`${a}=${next}`);
      i++;
    } else glued.push(a);
  }
  try {
    const r = parseArgs({ args: glued, options, allowPositionals: true, strict: true });
    if (r.positionals.length < min || r.positionals.length > max) {
      throw usageError(`Usage: ${usage}`);
    }
    return r;
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw usageError(`${e instanceof Error ? e.message : String(e)}. Usage: ${usage}`);
  }
}

function int(raw: string | undefined, flag: string, def: number, min: number): number {
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min)
    throw usageError(`${flag} ${raw}: expected an integer >= ${min}.`);
  return n;
}

/** Set when records exist but none could be opened (usually a wrong key for an old link or damaged data). */
function warningFor(trip: Trip): string | undefined {
  return trip.skipped > 0 && trip.opened.length === 0
    ? `None of the ${trip.skipped} stored records could be decrypted, so the trip looks empty. The key in the URL may not match this trip, or the data is damaged.`
    : undefined;
}

export function summary(trip: Trip): Json {
  const live = trip.events.filter((e) => e.status !== 'cancelled');
  const counts: Record<string, number> = {};
  for (const e of live) counts[e.type] = (counts[e.type] ?? 0) + 1;
  const spans = live.flatMap((e) => {
    const iv = eventInterval(e);
    return iv && e.start ? [{ iv, e }] : [];
  });
  let first: Event | undefined;
  let last: { e: Event; end: number } | undefined;
  let firstMs = Infinity;
  for (const { iv, e } of spans) {
    if (iv.start < firstMs) {
      firstMs = iv.start;
      first = e;
    }
    if (!last || iv.end > last.end) last = { e, end: iv.end };
  }
  const lastTime = last ? (last.e.end ?? last.e.start) : undefined;
  return (
    dropEmpty({
      name: trip.meta.name,
      role: trip.role,
      // Absent for read links: the server does not send them.
      email: trip.meta.address,
      dates:
        first?.start && lastTime ? { from: dayKey(first.start), to: dayKey(lastTime) } : undefined,
      roster: trip.meta.roster.map((m) => ({ name: m.name, aliases: m.aliases })),
      events: live.length,
      counts,
      cancelled: trip.events.length - live.length,
      unscheduled: live.filter((e) => !e.start).length,
      needsReview: live.filter((e) => e.needsReview).length,
      skippedRecords: trip.skipped,
      warning: warningFor(trip),
    }) ?? {}
  );
}

export function eventsCmd(trip: Trip, args: string[]): Json {
  const usage =
    'events [--type a,b] [--from D] [--to D] [--who n,..] [--query t] [--include-cancelled] [--unscheduled] [--limit N] [--offset N]';
  const { values } = parse(
    args,
    {
      type: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      who: { type: 'string' },
      query: { type: 'string' },
      'include-cancelled': { type: 'boolean' },
      unscheduled: { type: 'boolean' },
      limit: { type: 'string' },
      offset: { type: 'string' },
    },
    0,
    0,
    usage,
  );
  const flags: EventsFlags = {
    type: values.type,
    from: values.from,
    to: values.to,
    who: values.who,
    query: values.query,
    includeCancelled: values['include-cancelled'],
    unscheduled: values.unscheduled,
  };
  const limit = int(values.limit, '--limit', 100, 1);
  const offset = int(values.offset, '--offset', 0, 0);
  const sel = selectEvents(trip.events, trip.meta.roster, flags);
  const names = namesFor(trip.meta.roster);
  const page = sel.events.slice(offset, offset + limit);
  return (
    dropEmpty({
      total: sel.total,
      offset,
      returned: page.length,
      nextOffset: offset + page.length < sel.total ? offset + page.length : undefined,
      events: page.map((e) => compactEvent(e, names)),
      skippedRecords: trip.skipped,
      warning: warningFor(trip),
    }) ?? {}
  );
}

export function eventCmd(trip: Trip, args: string[]): Json {
  const { positionals } = parse(args, {}, 1, 1, 'event <id>');
  const id = positionals[0] ?? '';
  const e = findEvent(trip, id);
  if (!e) throw new CliError('not_found', `No event with id ${id}. List ids with: events`);
  return fullEvent(e, namesFor(trip.meta.roster), aliasesOf(trip, e));
}

export function dayCmd(trip: Trip, args: string[]): Json {
  const { positionals } = parse(args, {}, 1, 1, 'day <YYYY-MM-DD>');
  const date = positionals[0] ?? '';
  if (!isValidDate(date)) throw usageError(`day ${date}: expected a date YYYY-MM-DD.`);
  const d = dayItinerary(trip.events, date);
  const names = namesFor(trip.meta.roster);
  const c = (l: Event[]) => l.map((e) => compactEvent(e, names));
  return (
    dropEmpty({
      date,
      events: c(d.events),
      continuing: c(d.continuing),
      lodging: c(d.lodging),
      note:
        d.events.length === 0 && d.lodging.length === 0
          ? 'Nothing planned on this date.'
          : undefined,
    }) ?? {}
  );
}

export function nextCmd(trip: Trip, args: string[], ctx: Ctx): Json {
  const { values } = parse(
    args,
    { at: { type: 'string' }, count: { type: 'string' } },
    0,
    0,
    'next [--at INSTANT] [--count N]',
  );
  const at = values.at ? parseInstant(values.at, '--at') : ctx.now();
  const count = int(values.count, '--count', 3, 1);
  const n = nextUp(trip.events, at, count);
  const names = namesFor(trip.meta.roster);
  const c = (l: Event[]) => l.map((e) => compactEvent(e, names));
  let location: Json | undefined;
  if (n.location) {
    const w = n.location;
    const loc =
      w.kind === 'last-known' ? w.location : w.kind === 'in-transit' ? undefined : w.event.location;
    location = dropEmpty({
      kind: w.kind,
      event: { id: w.event.id, name: w.event.name },
      place: loc ? { name: loc.name, address: loc.address, lat: loc.lat, lng: loc.lng } : undefined,
      from: w.kind === 'in-transit' ? w.event.location?.name : undefined,
      to: w.kind === 'in-transit' ? w.event.endLocation?.name : undefined,
    });
  }
  return (
    dropEmpty({
      at: isoUtc(at),
      inProgress: c(n.inProgress),
      staying: c(n.staying),
      next: c(n.next),
      location: location ?? null,
    }) ?? {}
  );
}

export function gapsCmd(trip: Trip, args: string[]): Json {
  const { values } = parse(
    args,
    {
      from: { type: 'string' },
      to: { type: 'string' },
      'min-hours': { type: 'string' },
      tz: { type: 'string' },
    },
    0,
    0,
    'gaps --from DATE|INSTANT --to DATE|INSTANT [--min-hours H] [--tz ZONE]',
  );
  if (!values.from || !values.to)
    throw usageError(
      'gaps needs --from and --to. Usage: gaps --from DATE|INSTANT --to DATE|INSTANT [--min-hours H] [--tz ZONE]',
    );
  const minHours = values['min-hours'] === undefined ? 3 : Number(values['min-hours']);
  if (!Number.isFinite(minHours) || minHours < 0)
    throw usageError(`--min-hours ${values['min-hours']}: expected a number >= 0.`);
  // Dates are read in --tz, else the zone most scheduled events use (the trip's main zone), else UTC.
  const tz = values.tz ?? mainZone(trip.events);
  if (!validZone(tz)) throw usageError(`--tz ${tz}: not a valid IANA zone.`);
  const from = parseWhen(values.from, '--from');
  const to = parseWhen(values.to, '--to');
  const fromMs = from.kind === 'date' ? startOfDate(from.date, tz) : from.ms;
  // A date --to is inclusive: the window runs to the end of that day.
  const toMs = to.kind === 'date' ? startOfDate(addDays(to.date, 1), tz) : to.ms;
  if (toMs <= fromMs) throw usageError('--to must be after --from.');
  const r = findGaps(trip.events, { from: fromMs, to: toMs, tz }, minHours);
  const ref = (e: Event | undefined) => (e ? { id: e.id, name: e.name } : undefined);
  const t = (ms: number) => ({ local: toLocal(ms, tz), tz, utc: isoUtc(ms) });
  return (
    dropEmpty({
      window: { from: t(fromMs), to: t(toMs), tz },
      minHours,
      gaps: r.gaps.map((g) => ({
        from: t(g.from),
        to: t(g.to),
        hours: g.hours,
        previous: ref(g.before),
        next: ref(g.after),
      })),
      nightsWithoutLodging: r.nightsWithoutLodging,
    }) ?? {}
  );
}

const WEATHER_REASONS: Record<NoWeatherReason, string> = {
  'no-located-events':
    'No event in the trip has coordinates, so there is no place to forecast for.',
  'before-forecast': 'That time is in the past; the forecast starts today (UTC).',
  'beyond-forecast':
    'That time is beyond the forecast, which covers today (UTC) through the next 15 days.',
  'no-data': 'Open-Meteo returned no data for those hours.',
};

/**
 * Hourly weather at the place the web weather strip uses for each hour (the event in progress, else
 * the most recent one), from Open-Meteo called directly with the injected fetch.
 */
export async function weatherCmd(trip: Trip, args: string[], ctx: Ctx): Promise<Json> {
  const usage = 'weather <DATE|INSTANT> [--units metric|imperial] [--tz ZONE]';
  const { values, positionals } = parse(
    args,
    { units: { type: 'string' }, tz: { type: 'string' } },
    1,
    1,
    usage,
  );
  const system = (values.units ?? 'metric') as UnitSystem;
  if (system !== 'metric' && system !== 'imperial')
    throw usageError(`--units ${values.units}: expected metric or imperial.`);
  const tz = values.tz ?? mainZone(trip.events);
  if (!validZone(tz)) throw usageError(`--tz ${tz}: not a valid IANA zone.`);
  const when = parseWhen(positionals[0] ?? '', 'weather');
  let fromMs: number;
  let toMs: number;
  if (when.kind === 'date') {
    fromMs = startOfDate(when.date, tz);
    toMs = startOfDate(addDays(when.date, 1), tz);
  } else {
    fromMs = Math.floor(when.ms / HOUR_MS) * HOUR_MS;
    toMs = fromMs + HOUR_MS;
  }
  const f = ctx.fetch;
  let result;
  try {
    result = await hourlyWeather(trip.events, fromMs, toMs, {
      nowMs: ctx.now(),
      fetchFn: f
        ? (((url: string) => f(url, { method: 'GET', headers: {} })) as unknown as typeof fetch)
        : undefined,
    });
  } catch (e) {
    throw new CliError(
      'network',
      `Could not get the forecast from Open-Meteo: ${(e as Error).message}`,
    );
  }
  const u = unitsFor(system);
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const t = (ms: number) => ({ local: toLocal(ms, tz), tz, utc: isoUtc(ms) });
  const out: { [k: string]: Json } = {
    ...(when.kind === 'date' ? { date: when.date } : { at: t(when.ms) }),
    tz,
    units: {
      temp: u.temp,
      wind: u.wind === 'mph' ? 'mph' : 'km/h',
      precip: u.temp === 'F' ? 'in' : 'mm',
    },
    hours: result.reason
      ? []
      : result.hours.map(
          (h) =>
            dropEmpty({
              at: t(h.ms),
              place: { name: h.label, lat: h.lat, lng: h.lng },
              temp: h.tempC === undefined ? undefined : r1(convertTemp(h.tempC, u.temp)),
              wind: h.windKph === undefined ? undefined : r1(convertWind(h.windKph, u.wind)),
              precip:
                h.precipMm === undefined
                  ? undefined
                  : u.temp === 'F'
                    ? r2(mmToIn(h.precipMm))
                    : r1(h.precipMm),
            }) as Json,
        ),
  };
  if (result.reason) {
    out['reason'] = result.reason;
    out['note'] = WEATHER_REASONS[result.reason];
  }
  return out;
}

function toLocal(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(ms));
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`;
}

export async function attachmentCmd(trip: Trip, args: string[], ctx: Ctx): Promise<Json> {
  const { values, positionals } = parse(
    args,
    { out: { type: 'string' } },
    2,
    2,
    'attachment <eventId> <attachmentId> --out <path>',
  );
  if (!values.out)
    throw usageError(
      'attachment needs --out <path>. Usage: attachment <eventId> <attachmentId> --out <path>',
    );
  const [eventId = '', attId = ''] = positionals;
  assertAttachmentsAllowed(trip);
  const e = findEvent(trip, eventId);
  if (!e) throw new CliError('not_found', `No event with id ${eventId}. List ids with: events`);
  const att = e.attachments.find((a) => a.id === attId);
  if (!att) {
    throw new CliError(
      'not_found',
      `Event ${e.id} has no attachment ${attId}. It has: ${e.attachments.map((a) => a.id).join(', ') || '(none)'}.`,
    );
  }
  let plain: Uint8Array;
  try {
    const sealed = await trip.client.getBlob(trip.auth, att.id);
    plain = await open(trip.privateKey, sealed);
  } catch (err) {
    if (err instanceof ApiError) {
      throw new CliError(
        'not_found',
        'The attachment file is not on the server (or cannot be read).',
      );
    }
    throw new CliError('unreadable', 'The attachment could not be decrypted; it may be damaged.');
  }
  await ctx.writeFile(values.out, plain);
  return { filename: att.filename, mime: att.mime, size: plain.length, path: values.out };
}

/** The most common start zone among live scheduled events; ties go to the earlier zone name. */
export function mainZone(events: readonly Event[]): string {
  const n = new Map<string, number>();
  for (const e of events) {
    if (e.start && e.status !== 'cancelled') n.set(e.start.tz, (n.get(e.start.tz) ?? 0) + 1);
  }
  const best = [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best?.[0] ?? 'UTC';
}

/** An event by canonical id or alias (the shared fold's grouping, via `eventIdMap`). */
export function findEvent(trip: Pick<Trip, 'events' | 'idMap'>, id: string): Event | undefined {
  const canonical = trip.idMap.get(id) ?? id;
  return trip.events.find((e) => e.id === canonical);
}

function aliasesOf(trip: Pick<Trip, 'idMap'>, e: Event): string[] {
  return [...trip.idMap]
    .filter(([id, canon]) => canon === e.id && id !== e.id)
    .map(([id]) => id)
    .sort();
}
