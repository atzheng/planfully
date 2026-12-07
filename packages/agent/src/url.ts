import { decodeSecret } from '@planfully/shared';
import { CliError } from './errors';
import { registerSecret } from './redact';

export type TripUrl = { origin: string; tripId: string; secret: Uint8Array; fragment: string };

/**
 * Parses https://<host>/t/<id>#<secret> (or http://localhost:<port>/t/<id>#<secret>).
 * The API base is the URL's own origin. Error messages never include the input (it holds the key).
 */
export function parseTripUrl(input: string): TripUrl {
  const hash = input.indexOf('#');
  const fragment = hash >= 0 ? input.slice(hash + 1) : '';
  registerSecret(fragment);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new CliError(
      'bad_url',
      'The trip URL is not a valid URL. Expected https://<host>/t/<trip id>#<key>.',
      2,
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CliError(
      'bad_url',
      'The trip URL must start with https:// (or http://localhost).',
      2,
    );
  }
  const m = /^\/t\/([^/]+)/.exec(url.pathname);
  if (!m?.[1]) {
    throw new CliError('bad_url', 'The trip URL path must look like /t/<trip id>.', 2);
  }
  if (!fragment) {
    throw new CliError(
      'no_fragment',
      'The trip URL has no #fragment. The part after # is the key to the trip, so paste the full URL including it.',
      2,
    );
  }
  let secret: Uint8Array;
  try {
    secret = decodeSecret(fragment);
  } catch {
    throw new CliError(
      'bad_secret',
      'The key in the URL fragment is not valid (expected 43 characters). Check the URL was copied completely.',
      2,
    );
  }
  let tripId: string;
  try {
    tripId = decodeURIComponent(m[1]);
  } catch {
    throw new CliError('bad_url', 'The trip id in the URL is malformed.', 2);
  }
  return { origin: url.origin, tripId, secret, fragment };
}
