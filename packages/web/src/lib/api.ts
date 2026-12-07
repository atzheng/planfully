// Web wrapper around the shared API client (CONTRACTS.md section 5): same-origin base URL and
// the browser's fetch, looked up per call so tests can stub it.

import { createApiClient, type FetchLike } from '@planfully/shared';

export {
  ApiError,
  type CreateTripRequest,
  type Location,
  type RosterMember,
  type StoredRecord,
  type TripAuth,
  type TripMeta,
} from '@planfully/shared';

// The shared FetchLike is DOM-free; the browser's fetch accepts the same shapes.
const browserFetch: FetchLike = (url, init) => fetch(url, init as RequestInit);

const client = createApiClient({ baseUrl: '', fetch: browserFetch });

export const {
  health,
  createTrip,
  getTrip,
  patchTrip,
  getRecords,
  postRecord,
  deleteRecord,
  putBlob,
  getBlob,
  geocode,
  listLinks,
  createLink,
  revokeLink,
} = client;
