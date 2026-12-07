// Hour-by-hour weather for a range: the web strip's location resolution plus Open-Meteo forecasts.
// Used by the agent CLI; the web strip runs the same hourlyLocations / fetchLocation / sliceSegment
// steps (useWeather), so both see the same places and hours.

import type { Event } from '../schema';
import {
  clampWindow,
  fetchLocation,
  forecastWindow,
  sliceSegment,
  type FetchOpts,
} from './openMeteo';
import { HOUR_MS, hourlyLocations, type WeatherSegment } from './resolve';

export type HourWeather = {
  /** Start of the hour (UTC epoch ms). */
  ms: number;
  lat: number;
  lng: number;
  label: string;
  /** Absent when the forecast has no data for this hour. */
  tempC?: number;
  windKph?: number;
  precipMm?: number;
};

export type NoWeatherReason =
  'no-located-events' | 'before-forecast' | 'beyond-forecast' | 'no-data';

export type HourlyWeather = { hours: HourWeather[]; reason?: NoWeatherReason };

/**
 * One entry per whole hour in [fromMs, toMs) (rounded out to whole hours) at which the trip has a
 * location, with the forecast where Open-Meteo has one (today through today + 15 days, UTC).
 * `reason` is set when no hour has a forecast. Rejects on network/HTTP errors.
 */
export async function hourlyWeather(
  events: readonly Event[],
  fromMs: number,
  toMs: number,
  opts: FetchOpts = {},
): Promise<HourlyWeather> {
  const nowMs = opts.nowMs ?? Date.now();
  const from = Math.floor(fromMs / HOUR_MS) * HOUR_MS;
  const to = Math.ceil(toMs / HOUR_MS) * HOUR_MS;
  const segments: WeatherSegment[] = hourlyLocations(events, from, to);
  if (segments.length === 0) return { hours: [], reason: 'no-located-events' };
  const hours: HourWeather[] = [];
  let anyWindow = false;
  let anyData = false;
  for (const seg of segments) {
    const byTime = new Map<number, number>();
    let series;
    if (clampWindow(seg, nowMs)) {
      anyWindow = true;
      series = sliceSegment(await fetchLocation(seg.lat, seg.lng, { ...opts, nowMs }), seg);
      series.timeMs.forEach((t, i) => byTime.set(t, i));
    }
    for (let h = seg.fromMs; h < seg.toMs; h += HOUR_MS) {
      const i = byTime.get(h);
      const hour: HourWeather = { ms: h, lat: seg.lat, lng: seg.lng, label: seg.label };
      if (series && i !== undefined) {
        hour.tempC = series.tempC[i];
        hour.windKph = series.windKph[i];
        hour.precipMm = series.precipMm[i];
        anyData = true;
      }
      hours.push(hour);
    }
  }
  if (anyData) return { hours };
  const win = forecastWindow(nowMs);
  const reason: NoWeatherReason = anyWindow
    ? 'no-data'
    : to <= Date.parse(`${win.startDate}T00:00:00Z`)
      ? 'before-forecast'
      : 'beyond-forecast';
  return { hours, reason };
}
