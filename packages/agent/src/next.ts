// `next`: what is happening at an instant, what comes next, and where the traveller is. Pure.

import { eventInterval, type Event, type Location } from '@planfully/shared';

export type Where =
  | { kind: 'in-transit'; event: Event }
  | { kind: 'at-event'; event: Event }
  | { kind: 'lodging'; event: Event }
  | { kind: 'last-known'; event: Event; location: Location };

export type NextUp = {
  at: number;
  /** Non-lodging events that have started and not ended (those with end > start). */
  inProgress: Event[];
  /** Lodging stays covering the instant. */
  staying: Event[];
  /** The next `count` events that start after `at`, soonest first. */
  next: Event[];
  location: Where | null;
};

function scheduled(events: readonly Event[]) {
  return events
    .filter((e) => e.status !== 'cancelled')
    .flatMap((e) => {
      const iv = eventInterval(e);
      return iv ? [{ e, ...iv }] : [];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end || a.e.name.localeCompare(b.e.name));
}

const hasLoc = (l: Location | undefined) => !!l && (l.name || l.address || l.lat !== undefined);

export function nextUp(events: readonly Event[], at: number, count: number): NextUp {
  const all = scheduled(events);
  const running = all.filter((x) => x.start <= at && at < x.end);
  const inProgress = running.filter((x) => x.e.type !== 'lodging').map((x) => x.e);
  const staying = running.filter((x) => x.e.type === 'lodging').map((x) => x.e);
  const next = all
    .filter((x) => x.start > at)
    .slice(0, count)
    .map((x) => x.e);

  let location: Where | null = null;
  const transit = inProgress.find((e) => e.type === 'transit');
  const atEvent = inProgress.find((e) => hasLoc(e.location));
  if (transit) location = { kind: 'in-transit', event: transit };
  else if (atEvent) location = { kind: 'at-event', event: atEvent };
  else if (staying[0]) location = { kind: 'lodging', event: staying[0] };
  else {
    // The most recently finished event with a place; arrival point first.
    const done = all.filter((x) => x.end <= at && x.e.type !== 'lodging').reverse();
    for (const x of done) {
      const loc = hasLoc(x.e.endLocation) ? x.e.endLocation : x.e.location;
      if (loc && hasLoc(loc)) {
        location = { kind: 'last-known', event: x.e, location: loc };
        break;
      }
    }
  }
  return { at, inProgress, staying, next, location };
}
