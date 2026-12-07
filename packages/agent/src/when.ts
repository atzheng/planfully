import { DateTime } from 'luxon';
import { usageError } from './errors';

export type When = { kind: 'date'; date: string } | { kind: 'instant'; ms: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(s: string): boolean {
  return DATE_RE.test(s) && DateTime.fromISO(s, { zone: 'utc' }).isValid;
}

/** A calendar date (YYYY-MM-DD) or an instant with an explicit offset (2026-06-01T10:00:00Z). */
export function parseWhen(raw: string, flag: string): When {
  if (isValidDate(raw)) return { kind: 'date', date: raw };
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    if (!/(Z|[+-]\d{2}(:?\d{2})?)$/i.test(raw)) {
      throw usageError(
        `${flag} ${raw}: an instant needs a UTC offset, e.g. 2026-06-01T10:00:00Z or 2026-06-01T10:00:00+02:00. A date alone is YYYY-MM-DD.`,
      );
    }
    const dt = DateTime.fromISO(raw, { setZone: true });
    if (dt.isValid) return { kind: 'instant', ms: dt.toMillis() };
  }
  throw usageError(
    `${flag} ${raw}: expected a date YYYY-MM-DD or an instant like 2026-06-01T10:00:00Z.`,
  );
}

export function parseInstant(raw: string, flag: string): number {
  const w = parseWhen(raw, flag);
  if (w.kind !== 'instant')
    throw usageError(`${flag} ${raw}: expected an instant like 2026-06-01T10:00:00Z.`);
  return w.ms;
}

/** ISO instant without milliseconds, always UTC. */
export function isoUtc(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

export function validZone(tz: string): boolean {
  if (!DateTime.local().setZone(tz).isValid) return false;
  try {
    // Luxon also accepts 'local' and 'UTC+2'; the formatter used for output does not.
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Start of a calendar date in a zone, as epoch ms. */
export function startOfDate(date: string, tz: string): number {
  return DateTime.fromISO(date, { zone: tz }).startOf('day').toMillis();
}

export function addDays(date: string, n: number): string {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ days: n }).toISODate() ?? date;
}

export function dateOf(ms: number, tz: string): string {
  return DateTime.fromMillis(ms, { zone: tz }).toISODate() ?? '';
}
