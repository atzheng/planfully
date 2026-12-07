import {
  ApiError,
  StalledError,
  createApiClient,
  eventIdMap,
  getAllRecords,
  openTrip,
  type ApiClient,
  type Event,
  type FetchLike,
  type OpenedRecord,
  type TripAuth,
  type TripMeta,
} from '@planfully/shared';
import { CliError } from './errors';
import type { Access } from './access';
import { safeMessage } from './redact';

export type Trip = {
  /** The API origin from the trip URL; used in error messages. */
  origin: string;
  meta: TripMeta;
  events: Event[];
  opened: OpenedRecord[];
  /** Records that could not be decrypted or validated. */
  skipped: number;
  /** Every event id (canonical and alias) to its canonical id. */
  idMap: Map<string, string>;
  client: ApiClient;
  auth: TripAuth;
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  role: Access['role'];
};

/** Turns an API or network failure into a CliError with a clear, secret-free message. */
export function mapError(e: unknown, origin: string): CliError {
  if (e instanceof CliError) return e;
  if (e instanceof ApiError) {
    if (e.status === 401 || e.status === 403) {
      return new CliError(
        'unauthorized',
        'The server rejected the request (HTTP 401). Either the secret after # in the URL is wrong or incomplete, the trip id in the URL is wrong, or the link was revoked or has expired.',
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
export async function loadTrip(access: Access, fetchFn: FetchLike | undefined): Promise<Trip> {
  const client = createApiClient({ baseUrl: access.origin, fetch: fetchFn });
  const auth: TripAuth = { tripId: access.tripId, accessToken: access.accessToken };
  try {
    const meta = await client.getTrip(auth);
    const { records } = await getAllRecords(client, auth, 0);
    const { events, opened, skipped } = await openTrip(access.privateKey, records);
    return {
      origin: access.origin,
      meta,
      events,
      opened,
      skipped,
      idMap: eventIdMap(opened),
      client,
      auth,
      privateKey: access.privateKey,
      publicKey: access.publicKey,
      role: access.role,
    };
  } catch (e) {
    throw mapError(e, access.origin);
  }
}
