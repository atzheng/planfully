import { openTrip, type Event } from '@planfully/shared';
import { describe, expect, test } from 'vitest';
import { writeCmd } from '../src/write';
import { ATT_ID, makeFixture, runJson, type Fixture } from './helpers';

/** The Worker's log folded as any client would; bookkeeping that undo cannot restore is dropped. */
async function state(f: Fixture): Promise<Event[]> {
  const { events } = await openTrip(f.privateKey, f.records);
  return events.map((e) => {
    const { pinned: _p, deleted: _d, ...rest } = e;
    return rest as Event;
  });
}

const byId = (events: Event[], id: string) => events.find((e) => e.id === id);

/** Runs the printed undo command (its args) through the CLI. */
async function undo(f: Fixture, json: { undo: { command: string; args: string[] } }) {
  expect(json.undo.command).toContain('<trip url>');
  expect(json.undo.args.at(-1)).toBe('--yes');
  const r = await runJson(f, json.undo.args);
  expect(r.code).toBe(0);
  expect(r.json.written).toBe(true);
  return r;
}

describe('write commands: preview by default', () => {
  test('without --yes nothing is POSTed, PUT or DELETEd, and the preview shows before/after', async () => {
    const f = await makeFixture();
    f.files.set('menu.pdf', new TextEncoder().encode('%PDF menu'));
    const before = JSON.stringify(f.records);
    const cases: string[][] = [
      ['add', '--name', 'Cafe', '--start', '2026-06-03T09:00', '--tz', 'Europe/Paris'],
      ['edit', 'e-dinner', '--name', 'Dinner at Frenchie', '--clear', 'notes'],
      ['cancel', 'e-dinner'],
      ['delete', 'e-dinner'],
      ['restore', 'e-cancel'],
      ['attach', 'e-dinner', 'menu.pdf'],
    ];
    for (const args of cases) {
      const r = await runJson(f, args);
      expect(r.code).toBe(0);
      expect(r.json.preview).toBe(true);
      expect(r.json.written).toBe(false);
      expect(r.json.note).toMatch(/OK/);
      expect(r.json.rerun.args.at(-1)).toBe('--yes');
      expect(r.json.rerun.args[0]).toBe(args[0]);
      expect(r.stdout).not.toContain(f.secret);
    }
    expect(f.writes()).toEqual([]);
    expect(JSON.stringify(f.records)).toBe(before);
    const e = await runJson(f, ['edit', 'e-dinner', '--name', 'Frenchie']);
    expect(e.json.before.name).toBe('Dinner at Septime');
    expect(e.json.after.name).toBe('Frenchie');
    expect(e.json.changes).toEqual([
      { field: 'name', before: 'Dinner at Septime', after: 'Frenchie' },
    ]);
    expect(e.json.warnings.join(' ')).toMatch(/pinned: name/);
  });

  test('the printed rerun command performs the previewed write', async () => {
    const f = await makeFixture();
    const p = await runJson(f, ['cancel', 'e-museum']);
    const w = await runJson(f, p.json.rerun.args);
    expect(w.json.written).toBe(true);
    expect(byId(await state(f), 'e-museum')?.status).toBe('cancelled');
  });

  test('help documents preview, --yes and the commands', async () => {
    const f = await makeFixture();
    const r = await runJson(f, ['help']);
    expect(r.stdout).toMatch(/--yes/);
    expect(r.stdout).toMatch(/OK/);
    for (const c of ['add', 'edit', 'cancel', 'delete', 'restore', 'attach']) {
      expect(r.json.commands.map((x: { name: string }) => x.name)).toContain(c);
    }
  });
});

describe('write commands: fold and undo round trips', () => {
  test('add: folds to the new event (manual, agent note, geocoded place); undo removes it', async () => {
    const f = await makeFixture();
    const start = await state(f);
    const r = await runJson(f, [
      'add',
      '--name',
      'Visit Orsay',
      '--type',
      'attraction',
      '--start',
      '2026-06-04T15:00',
      '--end',
      '2026-06-04T17:00',
      '--tz',
      'Europe/Paris',
      '--location',
      'Musee d Orsay',
      '--who',
      'al,Bob',
      '--notes',
      'Tickets at the door',
      '--yes',
    ]);
    expect(r.code).toBe(0);
    expect(r.json.written).toBe(true);
    const e = byId(await state(f), r.json.id);
    expect(e).toMatchObject({
      name: 'Visit Orsay',
      type: 'attraction',
      start: { local: '2026-06-04T15:00', tz: 'Europe/Paris' },
      end: { local: '2026-06-04T17:00', tz: 'Europe/Paris' },
      location: { name: "Musee d'Orsay", lat: 48.86, lng: 2.3266 },
      participants: ['alice', 'bob'],
      notes: 'Tickets at the door\nAdded by agent',
      source: 'manual',
      status: 'confirmed',
      attachments: [],
    });
    expect(f.records.at(-1)?.dedupe).toBeNull();
    expect(r.json.event.name).toBe('Visit Orsay');
    await undo(f, r.json);
    expect(await state(f)).toEqual(start);
  });

  test('add: unknown place is saved as text with a warning; bad input is a usage error', async () => {
    const f = await makeFixture();
    const r = await runJson(f, ['add', '--name', 'X', '--location', 'Nowhere Cafe', '--yes']);
    expect(byId(await state(f), r.json.id)?.location).toEqual({ name: 'Nowhere Cafe' });
    expect(r.json.warnings.join(' ')).toMatch(/no coordinates/);
    const bad = await runJson(f, ['add', '--name', 'Y', '--start', 'tomorrow', '--yes']);
    expect(bad.code).toBe(2);
    expect(f.writes().length).toBe(1);
    const noName = await runJson(f, ['add', '--yes']);
    expect(noName.code).toBe(2);
  });

  test('edit: sets and clears fields, pins them; undo restores the prior folded event', async () => {
    const f = await makeFixture();
    const start = await state(f);
    const r = await runJson(f, [
      'edit',
      'e-dinner',
      '--name',
      'Dinner at Frenchie',
      '--start',
      '2026-06-03T19:30',
      '--who',
      'everyone',
      '--clear',
      'notes,end',
      '--yes',
    ]);
    expect(r.code).toBe(0);
    const e = byId(await state(f), 'e-dinner');
    expect(e).toMatchObject({
      name: 'Dinner at Frenchie',
      start: { local: '2026-06-03T19:30', tz: 'Europe/Paris' },
      participants: [],
    });
    expect(e?.notes).toBeUndefined();
    expect(e?.end).toBeUndefined();
    const full = (await openTrip(f.privateKey, f.records)).events.find((x) => x.id === 'e-dinner');
    expect(full?.pinned).toEqual(['end', 'name', 'notes', 'participants', 'start']);
    expect(r.json.warnings.join(' ')).toMatch(/pinned.*later forwarded emails will not overwrite/i);
    await undo(f, r.json);
    expect(await state(f)).toEqual(start);
  });

  test('edit: the edited field is pinned in the folded log', async () => {
    const f = await makeFixture();
    await runJson(f, ['edit', 'e-flight', '--confirmation', 'ZZZ999', '--yes']);
    const { events } = await openTrip(f.privateKey, f.records);
    const e = events.find((x) => x.id === 'e-flight');
    expect(e?.confirmation).toBe('ZZZ999');
    expect(e?.pinned).toEqual(['confirmation']);
  });

  test('edit: no change writes nothing even with --yes; bad input is refused before any write', async () => {
    const f = await makeFixture();
    const same = await runJson(f, ['edit', 'e-dinner', '--name', 'Dinner at Septime', '--yes']);
    expect(same.json).toMatchObject({ written: false, changed: false });
    for (const args of [
      ['edit', 'e-dinner', '--start', '2026-06-03T23:00', '--yes'], // after the end
      ['edit', 'e-dinner', '--name', 'A', '--fields-json', '{}', '--yes'],
      ['edit', 'e-dinner', '--notes', 'A', '--clear', 'notes', '--yes'],
      ['edit', 'e-dinner', '--who', 'Zed', '--yes'],
      ['edit', 'e-dinner', '--type', 'spaceship', '--yes'],
      ['edit', 'e-dinner', '--mode', 'car', '--yes'], // not transit
      ['edit', 'e-dinner', '--fields-json', '{"id":"x"}', '--yes'],
      ['edit', 'nope', '--name', 'A', '--yes'],
    ]) {
      const r = await runJson(f, args);
      expect([1, 2]).toContain(r.code);
      expect(r.stderr).toMatch(/error/);
    }
    expect(f.writes()).toEqual([]);
  });

  test('edit: moving a transit event to another type drops its mode; undo brings it back', async () => {
    const f = await makeFixture();
    const r = await runJson(f, ['edit', 'e-flight', '--type', 'other', '--yes']);
    expect(r.code).toBe(0);
    expect(byId(await state(f), 'e-flight')?.mode).toBeUndefined();
    await undo(f, r.json);
    expect(byId(await state(f), 'e-flight')?.mode).toBe('flight');
  });

  test('cancel then its undo (restore) returns the event to confirmed; cancel twice is a no-op', async () => {
    const f = await makeFixture();
    const start = await state(f);
    const r = await runJson(f, ['cancel', 'e-hotel', '--yes']);
    expect(byId(await state(f), 'e-hotel')?.status).toBe('cancelled');
    expect(r.json.event.status).toBe('cancelled');
    const again = await runJson(f, ['cancel', 'e-hotel', '--yes']);
    expect(again.json.changed).toBe(false);
    expect(f.writes().length).toBe(1);
    const u = await undo(f, r.json);
    expect(u.json.undo.args[0]).toBe('cancel');
    expect(await state(f)).toEqual(start);
  });

  test('delete then undo (restore) brings the event back; restore of a live event is a no-op', async () => {
    const f = await makeFixture();
    const start = await state(f);
    const r = await runJson(f, ['delete', 'e-museum', '--yes']);
    expect(r.code).toBe(0);
    expect(byId(await state(f), 'e-museum')).toBeUndefined();
    expect(r.json.warnings.join(' ')).toMatch(/pinned/);
    const events = await runJson(f, ['events']);
    expect(events.json.events.map((e: { id: string }) => e.id)).not.toContain('e-museum');
    // The deleted event cannot be edited, but restore finds it.
    const edit = await runJson(f, ['edit', 'e-museum', '--name', 'x', '--yes']);
    expect(edit.stderr).toMatch(/restore/);
    const u = await undo(f, r.json);
    expect(u.json.event.id).toBe('e-museum');
    expect(await state(f)).toEqual(start);
    const noop = await runJson(f, ['restore', 'e-museum', '--yes']);
    expect(noop.json.changed).toBe(false);
  });

  test('restore a cancelled event; its undo is cancel', async () => {
    const f = await makeFixture();
    const before = await state(f);
    const r = await runJson(f, ['restore', 'e-cancel', '--yes']);
    expect(byId(await state(f), 'e-cancel')?.status).toBe('confirmed');
    await undo(f, r.json);
    expect(await state(f)).toEqual(before);
  });

  test('attach: seals and PUTs a blob, lists it on the event; undo removes it from the list', async () => {
    const f = await makeFixture();
    const start = await state(f);
    const bytes = new TextEncoder().encode('%PDF-1.4 reservation');
    const path = '/home/me/../me/res<1>.pdf';
    f.files.set(path, bytes);
    const r = await runJson(f, ['attach', 'e-dinner', path, '--yes']);
    expect(r.code).toBe(0);
    const e = byId(await state(f), 'e-dinner');
    expect(e?.attachments).toHaveLength(1);
    const att = e?.attachments[0];
    if (!att) throw new Error('no attachment');
    expect(att).toMatchObject({
      filename: 'res<1>.pdf',
      mime: 'application/pdf',
      size: bytes.length,
      kind: 'file',
    });
    // the blob is stored sealed and opens to the file with the trip key
    expect(f.blobs.get(att.id)?.length).toBe(bytes.length + 61);
    const got = await runJson(f, ['attachment', 'e-dinner', att.id, '--out', 'out.pdf']);
    expect(got.json.size).toBe(bytes.length);
    expect(f.written.at(-1)?.bytes).toEqual(bytes);
    // the blob is PUT before the record that names it
    expect(f.writes().map((w) => w.method)).toEqual(['PUT', 'POST']);
    await undo(f, r.json);
    expect(await state(f)).toEqual(start);
  });

  test('attach keeps existing attachments and refuses missing or oversized files', async () => {
    const f = await makeFixture();
    f.files.set('a.png', new Uint8Array([1, 2, 3]));
    const r = await runJson(f, ['attach', 'e-flight', 'a.png', '--yes']);
    const e = byId(await state(f), 'e-flight');
    expect(e?.attachments.map((a) => a.id)).toEqual([ATT_ID, r.json.attachment.id]);
    const missing = await runJson(f, ['attach', 'e-flight', 'nope.png', '--yes']);
    expect(missing.code).toBe(2);
    f.files.set('big.bin', { length: 25 * 1024 * 1024 } as Uint8Array);
    const tooBig = await runJson(f, ['attach', 'e-flight', 'big.bin', '--yes']);
    expect(tooBig.code).toBe(2);
    expect(tooBig.stderr).toMatch(/25 MB/);
    expect(f.writes().length).toBe(2); // the first attach only: blob and record
  });
});

describe('write commands: access and secrets', () => {
  test('a read-only role is refused before anything else happens', async () => {
    const f = await makeFixture();
    const trip = { role: 'read', events: [], idMap: new Map() } as never;
    const ctx = {
      fetch: undefined,
      now: () => 0,
      writeFile: async () => {},
      readFile: f.deps.readFile,
    };
    for (const c of ['add', 'edit', 'cancel', 'delete', 'restore', 'attach']) {
      await expect(writeCmd(c, trip, ['x'], ctx)).rejects.toMatchObject({ code: 'unauthorized' });
    }
  });

  test('an unknown role is refused too (fails closed)', async () => {
    const trip = { role: 'admin', events: [], idMap: new Map() } as never;
    const ctx = {
      fetch: undefined,
      now: () => 0,
      writeFile: async () => {},
      readFile: async () => new Uint8Array(),
    };
    await expect(writeCmd('add', trip, ['--name', 'x'], ctx)).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  test('a server refusal is a clean error without the secret', async () => {
    const f = await makeFixture();
    const real = f.deps.fetch;
    if (!real) throw new Error('no fetch');
    f.deps.fetch = async (url, init) =>
      init.method === 'POST'
        ? {
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            json: async () => ({ error: 'no' }),
            arrayBuffer: async () => new ArrayBuffer(0),
          }
        : real(url, init);
    const r = await runJson(f, ['cancel', 'e-museum', '--yes']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/does not allow it/);
    expect(r.stderr).not.toContain(f.secret);
  });

  test('output is redacted: a secret pasted into notes is not echoed', async () => {
    const f = await makeFixture();
    const r = await runJson(f, ['edit', 'e-hotel', '--notes', `see ${f.secret}`, '--yes']);
    expect(r.stdout).not.toContain(f.secret);
    expect(r.stdout).toContain('[redacted]');
  });

  test('--fields-json cannot delete, and applies the end-before-start check', async () => {
    const f = await makeFixture();
    const del = await runJson(f, [
      'edit',
      'e-dinner',
      '--fields-json',
      '{"deleted":true}',
      '--yes',
    ]);
    expect(del.code).toBe(2);
    const bad = await runJson(f, [
      'edit',
      'e-dinner',
      '--fields-json',
      '{"start":{"local":"2026-06-03T23:00","tz":"Europe/Paris"}}',
      '--yes',
    ]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(/end is before the start/i);
    expect(f.writes()).toEqual([]);
  });

  test('edit --tz with no time flag is a usage error, not "nothing to change"', async () => {
    const f = await makeFixture();
    const r = await runJson(f, ['edit', 'e-dinner', '--tz', 'Asia/Tokyo', '--yes']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--start or --end/);
  });

  test('a geocode hit with extra fields is reduced to known location fields', async () => {
    const f = await makeFixture();
    const real = f.deps.fetch;
    if (!real) throw new Error('no fetch');
    f.deps.fetch = async (url, init) =>
      url.includes('/geocode')
        ? {
            ok: true,
            status: 200,
            statusText: 'OK',
            json: async () => ({ results: [{ name: 'Spot', lat: 1, lng: 2, evil: 'x' }] }),
            arrayBuffer: async () => new ArrayBuffer(0),
          }
        : real(url, init);
    const r = await runJson(f, ['add', '--name', 'S', '--location', 'spot', '--yes']);
    expect(r.code).toBe(0);
    const e = (await state(f)).find((x) => x.id === r.json.id);
    expect(e?.location).toEqual({ name: 'Spot', lat: 1, lng: 2 });
  });

  test('an invalid plan (geocode lat out of range) fails before preview or write', async () => {
    const f = await makeFixture();
    const real = f.deps.fetch;
    if (!real) throw new Error('no fetch');
    f.deps.fetch = async (url, init) =>
      url.includes('/geocode')
        ? {
            ok: true,
            status: 200,
            statusText: 'OK',
            json: async () => ({ results: [{ name: 'Bad', lat: 999, lng: 2 }] }),
            arrayBuffer: async () => new ArrayBuffer(0),
          }
        : real(url, init);
    for (const extra of [[], ['--yes']]) {
      const r = await runJson(f, ['add', '--name', 'S', '--location', 'bad', ...extra]);
      expect(r.code).not.toBe(0);
      expect(r.stdout).toBe('');
    }
    expect(f.writes()).toEqual([]);
  });
});
