// `day <date>`: one calendar day of the itinerary. Pure.
// An event belongs to the day of its own local start (its own zone), not a trip-wide zone.

import { dayKey, eventInterval, toInstant, type Event } from '@planfully/shared';
import { addDays } from './when';

export type Day = {
  date: string;
  /** Events whose local start is this date, in time order. Lodging check-ins included. */
  events: Event[];
  /** Non-lodging events that started on an earlier day and still run into this date. */
  continuing: Event[];
  /** Lodging covering the night that starts on this date (check-in date <= date < check-out date). */
  lodging: Event[];
};

const live = (e: Event) => e.status !== 'cancelled';

const byStart = (a: Event, b: Event) =>
  (a.start ? toInstant(a.start) : 0) - (b.start ? toInstant(b.start) : 0) ||
  a.name.localeCompare(b.name);

/** The last local date a stay covers a night: the night of date D is covered if start <= D < end. */
export function coversNight(e: Event, date: string): boolean {
  if (e.type !== 'lodging' || !live(e) || !e.start) return false;
  const first = dayKey(e.start);
  const checkout = e.end ? dayKey(e.end) : addDays(first, 1);
  return first <= date && date < (checkout > first ? checkout : addDays(first, 1));
}

export function dayItinerary(events: readonly Event[], date: string): Day {
  const scheduled = events.filter((e) => live(e) && e.start);
  const onDay = scheduled.filter((e) => e.start && dayKey(e.start) === date).sort(byStart);
  const continuing = scheduled
    .filter((e) => {
      if (e.type === 'lodging' || !e.start || !e.end) return false;
      const iv = eventInterval(e);
      return !!iv && dayKey(e.start) < date && e.end.local > `${date}T00:00` && iv.end > iv.start;
    })
    .sort(byStart);
  const lodging = scheduled.filter((e) => coversNight(e, date)).sort(byStart);
  return { date, events: onDay, continuing, lodging };
}
