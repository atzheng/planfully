import { clearWeatherCache } from '@planfully/shared';
import { beforeEach, describe, expect, test } from 'vitest';
import { ev, fixtureEvents, makeFixture, runJson } from './helpers';

const located = [
  ev({
    id: 'w1',
    name: 'Louvre',
    start: { local: '2026-06-04T10:00', tz: 'Europe/Paris' },
    end: { local: '2026-06-04T13:00', tz: 'Europe/Paris' },
    location: { name: 'Louvre', lat: 48.8606, lng: 2.3376 },
  }),
];

const meteoRes = (ok: boolean, body: unknown) => ({
  ok,
  status: ok ? 200 : 500,
  statusText: ok ? 'OK' : 'err',
  json: async () => body,
  arrayBuffer: async () => new ArrayBuffer(0),
});

/** The fixture's mock Worker, plus a mock Open-Meteo (NOW is 2026-06-03T12:00Z). */
async function withMeteo(events = located, failing = false) {
  const f = await makeFixture({ events });
  const worker = f.deps.fetch as NonNullable<typeof f.deps.fetch>;
  const meteo: string[] = [];
  f.deps.fetch = async (url, init) => {
    if (!url.startsWith('https://api.open-meteo.com/')) return worker(url, init);
    meteo.push(url);
    if (failing) return meteoRes(false, {});
    const time: string[] = [];
    for (let d = 3; d <= 18; d++)
      for (let h = 0; h < 24; h++) {
        time.push(`2026-06-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00`);
      }
    return meteoRes(true, {
      hourly: {
        time,
        temperature_2m: time.map(() => 20),
        wind_speed_10m: time.map(() => 16.09344),
        precipitation: time.map(() => 2.54),
      },
    });
  };
  return { f, meteo };
}

describe('weather', () => {
  beforeEach(() => clearWeatherCache());

  test('a date gives 24 hourly entries at the strip location, metric by default', async () => {
    const { f, meteo } = await withMeteo();
    const { code, json } = await runJson(f, ['weather', '2026-06-04']);
    expect(code).toBe(0);
    expect(json).toMatchObject({
      date: '2026-06-04',
      tz: 'Europe/Paris',
      units: { temp: 'C', wind: 'km/h', precip: 'mm' },
    });
    expect(json.hours).toHaveLength(24);
    expect(json.hours[10]).toEqual({
      at: { local: '2026-06-04T10:00', tz: 'Europe/Paris', utc: '2026-06-04T08:00:00Z' },
      place: { name: 'Louvre', lat: 48.86, lng: 2.34 },
      temp: 20,
      wind: 16.1,
      precip: 2.5,
    });
    expect(meteo).toHaveLength(1);
    expect(meteo[0]).not.toContain(f.secret);
  });

  test('--units imperial and an instant', async () => {
    const { f } = await withMeteo();
    const { json } = await runJson(f, [
      'weather',
      '2026-06-04T10:30:00+02:00',
      '--units',
      'imperial',
    ]);
    expect(json.hours).toHaveLength(1);
    expect(json.units).toEqual({ temp: 'F', wind: 'mph', precip: 'in' });
    expect(json.hours[0]).toMatchObject({ temp: 68, wind: 10, precip: 0.1 });
    expect(json.hours[0].at.utc).toBe('2026-06-04T08:00:00Z');
  });

  test('beyond the forecast: empty with a reason, no request', async () => {
    const { f, meteo } = await withMeteo();
    const far = await runJson(f, ['weather', '2026-08-01']);
    expect(far.json).toMatchObject({ hours: [], reason: 'beyond-forecast' });
    expect(meteo).toHaveLength(0);
  });

  test('bad units are a usage error; a failing Open-Meteo is a network error', async () => {
    const { f } = await withMeteo();
    expect((await runJson(f, ['weather', '2026-06-04', '--units', 'x'])).code).toBe(2);
    const bad = await withMeteo(located, true);
    const r = await runJson(bad.f, ['weather', '2026-06-04']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('"code":"network"');
  });

  test('a trip with no coordinates has no places to forecast', async () => {
    const { f } = await withMeteo(fixtureEvents);
    const { json } = await runJson(f, ['weather', '2026-06-04']);
    expect(json).toMatchObject({ hours: [], reason: 'no-located-events' });
  });
});
