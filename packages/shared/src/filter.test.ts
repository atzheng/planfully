import { describe, expect, test } from 'vitest';
import type { Event } from './schema';
import { filterEvents, filterSummary, type Filter } from './filter';

const mk = (id: string, over: Partial<Event> = {}): Event => ({
  id,
  name: id,
  type: 'activity',
  attachments: [],
  participants: [],
  status: 'confirmed',
  source: 'manual',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const at = (local: string, tz = 'Europe/Paris') => ({ local, tz });
const F = (over: Partial<Filter> = {}): Filter => ({
  q: '',
  types: [],
  who: [],
  cancelled: false,
  ...over,
});
const ids = (es: Event[]) => es.map((e) => e.id);

const EVENTS: Event[] = [
  mk('museum', {
    name: 'Louvre',
    location: { name: 'Musée du Louvre', address: 'Rue de Rivoli' },
    start: at('2026-05-02T10:00'),
    end: at('2026-05-02T12:00'),
    notes: 'bring umbrella',
  }),
  mk('hotel', {
    name: 'Hotel Lutetia',
    type: 'lodging',
    confirmation: 'ABC123',
    start: at('2026-05-01T15:00'),
    end: at('2026-05-05T11:00'),
    participants: ['a'],
  }),
  mk('dinner', { type: 'dining', start: at('2026-05-03T19:00'), participants: ['a', 'b'] }),
  mk('later', { start: at('2026-05-10T09:00'), participants: ['b'] }),
  mk('idea'),
  mk('gone', { status: 'cancelled', start: at('2026-05-02T09:00') }),
];

describe('filterEvents', () => {
  test('empty filter keeps all but cancelled', () => {
    expect(ids(filterEvents(EVENTS, F()))).toEqual(['museum', 'hotel', 'dinner', 'later', 'idea']);
  });
  test('cancelled toggle', () => {
    expect(ids(filterEvents(EVENTS, F({ cancelled: true })))).toContain('gone');
  });
  test('q is case-insensitive over name, location, address, confirmation, notes', () => {
    const q = (s: string) => ids(filterEvents(EVENTS, F({ q: s })));
    expect(q('LOUVRE')).toEqual(['museum']);
    expect(q('rivoli')).toEqual(['museum']);
    expect(q('abc1')).toEqual(['hotel']);
    expect(q('umbrella')).toEqual(['museum']);
    expect(q('lutetia')).toEqual(['hotel']);
    expect(q('nothing')).toEqual([]);
  });
  test('types: empty is all, otherwise membership', () => {
    expect(ids(filterEvents(EVENTS, F({ types: ['lodging', 'dining'] })))).toEqual([
      'hotel',
      'dinner',
    ]);
  });
  test('who: everyone events always match; others intersect', () => {
    expect(ids(filterEvents(EVENTS, F({ who: ['b'] })))).toEqual([
      'museum',
      'dinner',
      'later',
      'idea',
    ]);
    expect(ids(filterEvents(EVENTS, F({ who: ['a'] })))).toEqual([
      'museum',
      'hotel',
      'dinner',
      'idea',
    ]);
  });
  test('date range edges are inclusive on local dates', () => {
    const r = (from?: string, to?: string) => ids(filterEvents(EVENTS, F({ from, to })));
    expect(r('2026-05-02', '2026-05-02')).toEqual(['museum', 'hotel']);
    expect(r('2026-05-03', '2026-05-03')).toEqual(['hotel', 'dinner']);
    expect(r('2026-05-10', '2026-05-10')).toEqual(['later']);
    expect(r('2026-05-06', '2026-05-09')).toEqual([]);
  });
  test('multi-day lodging overlaps a range inside, at either end, and spanning it', () => {
    const r = (from?: string, to?: string) =>
      ids(
        filterEvents(
          EVENTS.filter((e) => e.id === 'hotel'),
          F({ from, to }),
        ),
      );
    expect(r('2026-05-03', '2026-05-04')).toEqual(['hotel']); // inside
    expect(r('2026-04-20', '2026-05-01')).toEqual(['hotel']); // touches start day
    expect(r('2026-05-05', '2026-06-01')).toEqual(['hotel']); // touches end day
    expect(r('2026-04-01', '2026-04-30')).toEqual([]);
    expect(r('2026-05-06')).toEqual([]);
  });
  test('open-ended ranges', () => {
    expect(ids(filterEvents(EVENTS, F({ from: '2026-05-04' })))).toEqual(['hotel', 'later']);
    expect(ids(filterEvents(EVENTS, F({ to: '2026-05-01' })))).toEqual(['hotel']);
  });
  test('event without end counts as one day; uses own local date, not instant', () => {
    // 23:30 Paris is still 2026-05-03 locally even though it is earlier than midnight UTC+0 of the 4th
    const e = mk('late', { start: at('2026-05-03T23:30') });
    expect(filterEvents([e], F({ from: '2026-05-03', to: '2026-05-03' }))).toHaveLength(1);
    expect(filterEvents([e], F({ from: '2026-05-04' }))).toHaveLength(0);
  });
  test('unscheduled events pass only without a date filter', () => {
    const idea = [mk('idea')];
    expect(filterEvents(idea, F())).toHaveLength(1);
    expect(filterEvents(idea, F({ from: '2026-05-01' }))).toHaveLength(0);
    expect(filterEvents(idea, F({ to: '2026-05-01' }))).toHaveLength(0);
  });
  test('criteria combine with AND', () => {
    expect(ids(filterEvents(EVENTS, F({ types: ['activity'], from: '2026-05-10' })))).toEqual([
      'later',
    ]);
  });
});

describe('filterEvents excludes', () => {
  const run = (f: Partial<Filter>) => ids(filterEvents(EVENTS, F(f)));
  test('exclude-only type filter keeps everything else', () => {
    expect(run({ excludeTypes: ['dining'] })).toEqual(['museum', 'hotel', 'later', 'idea']);
  });
  test('include and exclude types combine', () => {
    expect(run({ types: ['lodging', 'dining'], excludeTypes: ['dining'] })).toEqual(['hotel']);
  });
  test('excluded person: only events whose participants are all excluded are dropped', () => {
    // dinner is shared with a; museum and idea are Everyone events
    expect(run({ excludeWho: ['b'] })).toEqual(['museum', 'hotel', 'dinner', 'idea']);
    expect(run({ excludeWho: ['a', 'b'] })).toEqual(['museum', 'idea']);
  });
  test('include who and exclude type mix', () => {
    expect(run({ who: ['b'], excludeTypes: ['dining'] })).toEqual(['museum', 'later', 'idea']);
  });
  test('exclude who with include who', () => {
    expect(run({ who: ['a'], excludeWho: ['a'] })).toEqual(['museum', 'dinner', 'idea']);
  });
});

describe('filterSummary', () => {
  const roster = [{ id: 'a', name: 'Alex' }];
  test('empty when nothing is filtered', () => {
    expect(filterSummary(F(), roster)).toBe('');
  });
  test('lists types, people, dates, search and cancelled', () => {
    expect(filterSummary(F({ types: ['dining'], who: ['a'] }), roster)).toBe('Dining, Alex');
    expect(
      filterSummary(F({ q: ' bar ', from: '2026-05-02', to: '2026-05-09', cancelled: true }), []),
    ).toBe('"bar", 2026-05-02 to 2026-05-09, Cancelled');
    expect(filterSummary(F({ from: '2026-05-02', who: ['zz'] }), roster)).toBe(
      'zz, from 2026-05-02',
    );
    expect(
      filterSummary(F({ types: ['lodging'], excludeTypes: ['dining'], excludeWho: ['a'] }), roster),
    ).toBe('Lodging, not Dining, not Alex');
  });
});
