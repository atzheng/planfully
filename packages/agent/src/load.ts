import {
  ApiError,
  StalledError,
  createApiClient,
  deriveTripKeys,
  getAllRecords,
  openTrip,
  toBase64Url,
  type ApiClient,
  type Event,
  type FetchLike,
  type OpenedRecord,
  type TripAuth,
  type TripMeta,
} from '@planfully/shared';
import { CliError } from './errors';
import { registerSecret, safeMessage } from './redact';
import type { TripUrl } from './url';

export type Trip = {
  meta: TripMeta;
  events: Event[];
  opened: OpenedRecord[];
  /** Records that could not be decrypted or validated. */
  skipped: number;
  client: ApiClient;
  auth: TripAuth;
  privateKey: Uint8Array;
};

/** Turns an API or network failure into a CliError with a clear, secret-free message. */
export function mapError(e: unknown, origin: string): CliError {
  if (e instanceof CliError) return e;
  if (e instanceof ApiError) {
    if (e.status === 401 || e.status === 403) {
      return new CliError(
        'unauthorized',
        'The server rejected the key (HTTP 401). The secret after # in the URL is wrong, incomplete, or the link was revoked.',
      );
    }
    if (e.status === 404) {
      return new CliError(
        'not_found',
        `No such trip at ${origin}. Check the trip id in the URL (/t/<id>).`,
      );
    }
    return new CliError(
      'server',
      `The server returned an error (HTTP ${e.status}): ${safeMessage(e)}`,
    );
  }
  if (e instanceof StalledError) {
    return new CliError('server', 'The server kept promising more records without returning any.');
  }
  return new CliError('network', `Cannot reach ${origin}: ${safeMessage(e)}`);
}

/** One full sync: trip meta, every record, decrypt, fold. Nothing is cached or written. */
export async function loadTrip(url: TripUrl, fetchFn: FetchLike | undefined): Promise<Trip> {
  const keys = await deriveTripKeys(url.secret);
  // Derived material must never be printed either.
  registerSecret(keys.accessToken);
  registerSecret(toBase64Url(keys.privateKey));
  const client = createApiClient({ baseUrl: url.origin, fetch: fetchFn });
  const auth: TripAuth = { tripId: url.tripId, accessToken: keys.accessToken };
  try {
    const meta = await client.getTrip(auth);
    const { records } = await getAllRecords(client, auth, 0);
    const { events, opened, skipped } = await openTrip(keys.privateKey, records);
    return { meta, events, opened, skipped, client, auth, privateKey: keys.privateKey };
  } catch (e) {
    throw mapError(e, url.origin);
  }
}
