import { toInstant } from '@planfully/shared';
import { describe, expect, test } from 'vitest';
import { dayItinerary } from '../src/day';
import { findGaps } from '../src/gaps';
import { nextUp } from '../src/next';
import { aliasIndex } from '../src/resolve';
import { parseTripUrl } from '../src/url';
import { dropEmpty } from '../src/compact';
import { cancelled, dinner, ev, flight, fixtureEvents, hotel, museum } from './helpers';

const utc = (s: string) => Date.parse(s);
const ids = (l: { id: string }[]) => l.map((e) => e.id);

describe('day', () => {
  test('an event belongs to the day of its own local start, in its own zone', () => {
    // 16:30 in Los Angeles on 06-01 is already 06-02 in UTC and Paris, but belongs to 06-01.
    expect(ids(dayItinerary(fixtureEvents, '2026-06-01').events)).toEqual(['e-flight']);
    expect(dayItinerary(fixtureEvents, '2026-06-02').events.map((e) => e.id)).toEqual(['e-hotel']);
  });

  test('lodging covering the night; checkout day is not a night', () => {
    expect(ids(dayItinerary(fixtureEvents, '2026-06-03').lodging)).toEqual(['e-hotel']);
    expect(ids(dayItinerary(fixtureEvents, '2026-06-04').lodging)).toEqual(['e-hotel']);
    expect(dayItinerary(fixtureEvents, '2026-06-05').lodging).toEqual([]);
    expect(dayItinerary(fixtureEvents, '2026-06-01').lodging).toEqual([]);
  });

  test('cancelled events are left out; results are in time order', () => {
    const d = dayItinerary(
      [
        dinner,
        cancelled,
        ev({ id: 'x', name: 'Lunch', start: { local: '2026-06-03T12:00', tz: 'Europe/Paris' } }),
      ],
      '2026-06-03',
    );
    expect(ids(d.events)).toEqual(['x', 'e-dinner']);
  });

  test('a multi-day non-lodging event shows as continuing', () => {
    const d = dayItinerary(fixtureEvents, '2026-06-02');
    expect(ids(d.continuing)).toEqual(['e-flight']);
  });
});

describe('next', () => {
  test('in progress, upcoming events and in-transit location', () => {
    const at = toInstant({ local: '2026-06-01T23:00', tz: 'America/Los_Angeles' });
    const n = nextUp(fixtureEvents, at, 2);
    expect(ids(n.inProgress)).toEqual(['e-flight']);
    expect(n.location?.kind).toBe('in-transit');
    expect(ids(n.next)).toEqual(['e-hotel', 'e-dinner']);
  });

  test('between events the traveller is at the lodging', () => {
    const n = nextUp(fixtureEvents, NOW_INSTANT, 3);
    expect(ids(n.staying)).toEqual(['e-hotel']);
    expect(n.location?.kind).toBe('lodging');
    expect(ids(n.next)).toEqual(['e-dinner', 'e-museum']);
  });

  test('before the trip there is no location; after it, the last known place', () => {
    expect(nextUp(fixtureEvents, utc('2026-05-01T00:00:00Z'), 1).location).toBeNull();
    const after = nextUp(fixtureEvents, utc('2026-06-20T00:00:00Z'), 1);
    expect(after.location?.kind).toBe('last-known');
    expect(after.next).toEqual([]);
  });

  test('during a dinner the location is the dinner', () => {
    const at = toInstant({ local: '2026-06-03T21:00', tz: 'Europe/Paris' });
    expect(nextUp(fixtureEvents, at, 1).location).toMatchObject({ kind: 'at-event' });
  });
});

const NOW_INSTANT = utc('2026-06-03T12:00:00Z');

describe('gaps', () => {
  const win = (from: string, to: string) => ({ from: utc(from), to: utc(to), tz: 'Europe/Paris' });

  test('finds stretches of at least min hours between busy events', () => {
    const r = findGaps([dinner, museum], win('2026-06-03T00:00:00Z', '2026-06-04T22:00:00Z'), 3);
    // dinner 18:00-20:00Z; museum 08:00-11:00Z next day
    expect(r.gaps.map((g) => [g.from, g.to])).toEqual([
      [utc('2026-06-03T00:00:00Z'), utc('2026-06-03T18:00:00Z')],
      [utc('2026-06-03T20:00:00Z'), utc('2026-06-04T08:00:00Z')],
      [utc('2026-06-04T11:00:00Z'), utc('2026-06-04T22:00:00Z')],
    ]);
    expect(r.gaps[1]).toMatchObject({
      hours: 12,
      before: { id: 'e-dinner' },
      after: { id: 'e-museum' },
    });
    expect(
      findGaps([dinner, museum], win('2026-06-03T00:00:00Z', '2026-06-04T22:00:00Z'), 19).gaps,
    ).toHaveLength(0);
  });

  test('overlapping events do not create a gap; cancelled events do not block time', () => {
    const a = ev({
      id: 'a',
      name: 'A',
      start: { local: '2026-06-03T10:00', tz: 'UTC' },
      end: { local: '2026-06-03T14:00', tz: 'UTC' },
    });
    const b = ev({
      id: 'b',
      name: 'B',
      start: { local: '2026-06-03T12:00', tz: 'UTC' },
      end: { local: '2026-06-03T16:00', tz: 'UTC' },
    });
    const r = findGaps(
      [a, b, cancelled],
      { from: utc('2026-06-03T10:00:00Z'), to: utc('2026-06-03T20:00:00Z'), tz: 'UTC' },
      1,
    );
    expect(r.gaps).toHaveLength(1);
    expect(r.gaps[0]).toMatchObject({ from: utc('2026-06-03T16:00:00Z'), hours: 4 });
  });

  test('nights with no lodging: the last date of the window has no night', () => {
    const r = findGaps(fixtureEvents, win('2026-06-01T00:00:00Z', '2026-06-05T21:00:00Z'), 3);
    // Window dates 06-01 (Paris 02:00) .. 06-05; hotel covers nights of 06-02..06-04.
    expect(r.nightsWithoutLodging).toEqual(['2026-06-01']);
  });

  test('lodging does not count as busy time', () => {
    const r = findGaps([hotel], win('2026-06-03T00:00:00Z', '2026-06-03T12:00:00Z'), 3);
    expect(r.gaps).toHaveLength(1);
    expect(r.nightsWithoutLodging).toEqual([]);
  });
});

describe('alias index', () => {
  test('resolves aliases from a shared dedupe tag and from compaction aliases', () => {
    const e = ev({ id: 'canon', name: 'X' });
    const rec = (seq: number, id: string, dedupe: string | null, aliases?: string[]) => ({
      seq,
      dedupe,
      createdAt: '2026-05-01T00:00:00.000Z',
      body: {
        kind: 'put' as const,
        event: ev({ id, name: 'X' }),
        ...(aliases ? { compaction: { firstSeq: 1, throughSeq: seq, aliases } } : {}),
      },
    });
    const idx = aliasIndex(
      [e],
      [
        rec(1, 'canon', 'tag'),
        rec(2, 'second', 'tag'),
        rec(3, 'canon', null, ['third', 'attachment-removed:canon:zzz']),
      ],
    );
    expect(idx.resolve('canon')).toBe(e);
    expect(idx.resolve('second')).toBe(e);
    expect(idx.resolve('third')).toBe(e);
    expect(idx.resolve('nope')).toBeUndefined();
    expect(idx.aliasesOf(e)).toEqual(['second', 'third']);
  });
});

describe('parseTripUrl and dropEmpty', () => {
  const secret = 'AwoREhkgJy41PENKUV5lcn-Fkp-mtMHO1u_s9gAH';
  test('accepts https and localhost; the origin is the API base', () => {
    expect(() => parseTripUrl(`https://x.dev/t/abc#${secret}`)).toThrow(/valid|key/);
    const good = 'A'.repeat(43);
    expect(parseTripUrl(`https://plan.example/t/abc#${good}`)).toMatchObject({
      origin: 'https://plan.example',
      tripId: 'abc',
    });
    expect(parseTripUrl(`http://localhost:5173/t/abc/map?x=1#${good}`)).toMatchObject({
      origin: 'http://localhost:5173',
      tripId: 'abc',
    });
  });

  test('no fragment is a clear error', () => {
    expect(() => parseTripUrl('https://plan.example/t/abc')).toThrow(/no #fragment/);
  });

  test('dropEmpty removes empty values but keeps false and 0', () => {
    expect(
      dropEmpty({ a: '', b: [], c: {}, d: null, e: 0, f: false, g: [{ h: '' }], i: 'x' }),
    ).toEqual({ e: 0, f: false, i: 'x' });
  });
});
