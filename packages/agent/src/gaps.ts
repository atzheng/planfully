// `gaps`: unplanned stretches and nights with no lodging inside a window. Pure; works on instants.

import { eventInterval, type Event } from '@planfully/shared';
import { coversNight } from './day';
import { addDays, dateOf } from './when';

export type Gap = { from: number; to: number; hours: number; before?: Event; after?: Event };
export type Gaps = { gaps: Gap[]; nightsWithoutLodging: string[] };

/**
 * Busy time is every non-cancelled scheduled event except lodging (a stay spans whole nights and
 * would hide everything). An event with no end occupies a single instant. A gap is a stretch of at
 * least `minHours` between busy time inside [from, to]. A night is the night starting on date D
 * for every D from the window's first date up to, but not including, its last date; it is listed
 * when no lodging covers it.
 */
export function findGaps(
  events: readonly Event[],
  win: { from: number; to: number; tz: string },
  minHours: number,
): Gaps {
  const busy = events
    .filter((e) => e.status !== 'cancelled' && e.type !== 'lodging')
    .flatMap((e) => {
      const iv = eventInterval(e);
      return iv && iv.end >= win.from && iv.start <= win.to ? [{ e, ...iv }] : [];
    })
    .sort((a, b) => a.start - b.start);

  const minMs = minHours * 3_600_000;
  const gaps: Gap[] = [];
  let cursor = win.from;
  let prev: Event | undefined;
  for (const b of busy) {
    const s = Math.max(b.start, win.from);
    if (s - cursor >= minMs && s > cursor) {
      gaps.push({
        from: cursor,
        to: s,
        hours: round1((s - cursor) / 3_600_000),
        before: prev,
        after: b.e,
      });
    }
    if (b.end > cursor) {
      cursor = Math.min(b.end, win.to);
      prev = b.e;
    }
  }
  if (win.to - cursor >= minMs && win.to > cursor) {
    gaps.push({
      from: cursor,
      to: win.to,
      hours: round1((win.to - cursor) / 3_600_000),
      before: prev,
    });
  }

  const nights: string[] = [];
  const first = dateOf(win.from, win.tz);
  const last = dateOf(Math.max(win.from, win.to - 1), win.tz);
  for (let d = first; d < last; d = addDays(d, 1)) {
    if (!events.some((e) => coversNight(e, d))) nights.push(d);
  }
  return { gaps, nightsWithoutLodging: nights };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
