import { beforeEach, expect, test, vi } from 'vitest';
import type { Event } from '../schema';
import { clearWeatherCache, fetchLocation, sliceSegment } from './openMeteo';
import { hourlyWeather } from './hourly';
import { hourlyLocations, HOUR_MS } from './resolve';

const NOW = Date.parse('2026-06-10T12:00:00Z');
const at = (iso: string) => Date.parse(`${iso}:00Z`);

function ev(id: string, start: string, end: string, lat: number, lng: number, name: string): Event {
  return {
    id,
    name,
    type: 'activity',
    start: { local: start, tz: 'UTC' },
    end: { local: end, tz: 'UTC' },
    location: { name, lat, lng },
    attachments: [],
    participants: [],
    status: 'confirmed',
    source: 'manual',
    createdAt: '2026-05-01T00:00:00.000Z',
  };
}
const events = [
  ev('a', '2026-06-11T08:00', '2026-06-11T12:00', 48.8566, 2.3522, 'Paris'),
  ev('b', '2026-06-11T14:00', '2026-06-11T18:00', 45.764, 4.8357, 'Lyon'),
];

/** A fake Open-Meteo: temperature encodes the latitude so places are distinguishable. */
function mockFetch() {
  return vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const lat = Number(q.get('latitude'));
    const time: string[] = [];
    for (let d = 10; d <= 25; d++)
      for (let h = 0; h < 24; h++) time.push(`2026-06-${d}T${String(h).padStart(2, '0')}:00`);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        hourly: {
          time,
          temperature_2m: time.map(() => lat),
          wind_speed_10m: time.map(() => 10),
          precipitation: time.map(() => 0),
        },
      }),
    };
  });
}

beforeEach(() => clearWeatherCache());

test('hourlyWeather uses the same locations and hours as the web strip pipeline', async () => {
  const from = at('2026-06-11T06:00');
  const to = at('2026-06-11T20:00');
  const opts = { nowMs: NOW, fetchFn: mockFetch() as unknown as typeof fetch };
  const cli = await hourlyWeather(events, from, to, opts);

  // What useWeather does: segments, then a sliced whole-window series per segment.
  const web: { ms: number; lat: number; lng: number; label: string; temp: number }[] = [];
  for (const seg of hourlyLocations(events, from, to)) {
    const s = sliceSegment(await fetchLocation(seg.lat, seg.lng, opts), seg);
    s.timeMs.forEach((ms, i) =>
      web.push({ ms, lat: seg.lat, lng: seg.lng, label: seg.label, temp: s.tempC[i] as number }),
    );
  }
  expect(cli.reason).toBeUndefined();
  expect(
    cli.hours.map((h) => ({ ms: h.ms, lat: h.lat, lng: h.lng, label: h.label, temp: h.tempC })),
  ).toEqual(web);
  expect(cli.hours).toHaveLength(14);
  // 13:00 is between events: the most recent one (Paris) still applies; 14:00 is Lyon.
  expect(cli.hours.find((h) => h.ms === at('2026-06-11T13:00'))?.label).toBe('Paris');
  expect(cli.hours.find((h) => h.ms === at('2026-06-11T14:00'))?.label).toBe('Lyon');
  expect(cli.hours.every((h) => h.ms % HOUR_MS === 0)).toBe(true);
});

test('reasons: no located events, past, beyond the forecast', async () => {
  const opts = { nowMs: NOW, fetchFn: mockFetch() as unknown as typeof fetch };
  const day = (d: string) => [at(`${d}T00:00`), at(`${d}T00:00`) + 24 * HOUR_MS] as const;
  expect((await hourlyWeather([], ...day('2026-06-11'), opts)).reason).toBe('no-located-events');
  expect((await hourlyWeather(events, ...day('2026-06-01'), opts)).reason).toBe('before-forecast');
  expect((await hourlyWeather(events, ...day('2026-08-01'), opts)).reason).toBe('beyond-forecast');
});
