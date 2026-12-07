import { expect, test } from 'vitest';
import { deriveTripKeys, generateSecret, sealJson, toBase64 } from './crypto';
import { openRecords, openTrip } from './open';
import type { StoredRecord } from './records';

const event = {
  id: 'e1',
  name: 'Louvre',
  type: 'activity',
  attachments: [],
  participants: [],
  status: 'confirmed',
  source: 'manual',
  createdAt: '2026-01-01T00:00:00.000Z',
};

async function stored(seq: number, publicKey: Uint8Array, body: unknown): Promise<StoredRecord> {
  const ct = await sealJson(publicKey, body);
  return { seq, dedupe: null, ciphertext: toBase64(ct), createdAt: '2026-01-01T00:00:00.000Z' };
}

test('openRecords skips and counts bad records; openTrip folds the rest', async () => {
  const keys = await deriveTripKeys(generateSecret());
  const other = await deriveTripKeys(generateSecret());
  const good = await stored(1, keys.publicKey, { kind: 'put', event });
  const invalid = await stored(2, keys.publicKey, { kind: 'nope' });
  const wrongKey = await stored(3, other.publicKey, { kind: 'put', event });
  const garbage: StoredRecord = { seq: 4, dedupe: null, ciphertext: '!!!', createdAt: 't' };
  const all = [good, invalid, wrongKey, garbage];

  const r = await openRecords(keys.privateKey, all);
  expect(r.skipped).toBe(3);
  expect(r.opened.map((o) => o.seq)).toEqual([1]);

  const t = await openTrip(keys.privateKey, all);
  expect(t.skipped).toBe(3);
  expect(t.events.map((e) => e.id)).toEqual(['e1']);
});
