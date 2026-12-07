// The "open a trip" pipeline: stored records -> decrypt -> validate -> fold.
// Shared by the web store and the agent CLI so both skip and count bad records the same way.

import { fromBase64, openJson } from './crypto';
import { fold } from './fold';
import { RecordBodySchema, type OpenedRecord, type StoredRecord } from './records';
import type { Event } from './schema';

/** Opens and validates stored records; returns the good ones and the number skipped. */
export async function openRecords(
  privateKey: Uint8Array,
  stored: readonly StoredRecord[],
): Promise<{ opened: OpenedRecord[]; skipped: number }> {
  const opened: OpenedRecord[] = [];
  let skipped = 0;
  for (const r of stored) {
    try {
      const raw = await openJson<unknown>(privateKey, fromBase64(r.ciphertext));
      const parsed = RecordBodySchema.safeParse(raw);
      if (!parsed.success) {
        skipped++;
        continue;
      }
      opened.push({ seq: r.seq, dedupe: r.dedupe, createdAt: r.createdAt, body: parsed.data });
    } catch {
      skipped++;
    }
  }
  return { opened, skipped };
}

/** openRecords, then fold into events. */
export async function openTrip(
  privateKey: Uint8Array,
  stored: readonly StoredRecord[],
): Promise<{ events: Event[]; opened: OpenedRecord[]; skipped: number }> {
  const { opened, skipped } = await openRecords(privateKey, stored);
  return { events: fold(opened), opened, skipped };
}
