import { filterEvents, splitSigned, type Filter } from '@planfully/shared';
import { describe, expect, test } from 'vitest';
import { mkdtemp, mkdir, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeOutFile } from '../src/fsout';
import { run } from '../src/run';
import {
  ATT_ID,
  NOW,
  PDF_BYTES,
  dinner,
  ev,
  fixtureEvents,
  flight,
  hotel,
  makeFixture,
  museum,
  roster,
  runJson,
} from './helpers';

const evIds = (j: { events: { id: string }[] }) => j.events.map((e) => e.id);

describe('commands against a mock Worker', () => {
  test('summary', async () => {
    const f = await makeFixture({ junk: 2 });
    const { code, json } = await runJson(f, ['summary']);
    expect(code).toBe(0);
    expect(json).toMatchObject({
      name: 'Paris 2026',
      email: 'paris-abc123@example.com',
      dates: { from: '2026-06-01', to: '2026-06-05' },
      roster: [{ name: 'Alice', aliases: ['Al'] }, { name: 'Bob' }],
      events: 5,
      counts: { transit: 1, lodging: 1, dining: 1, attraction: 2 },
      cancelled: 1,
      unscheduled: 1,
      skippedRecords: 2,
    });
    expect(json.needsReview).toBe(0);
  });

  test('events: sorted by start, compact shape, names not ids, no bookkeeping', async () => {
    const f = await makeFixture();
    const { json } = await runJson(f, ['events']);
    expect(evIds(json)).toEqual(['e-flight', 'e-hotel', 'e-dinner', 'e-museum']);
    const first = json.events[0];
    expect(first.start).toEqual({
      local: '2026-06-01T16:30',
      tz: 'America/Los_Angeles',
      utc: '2026-06-01T23:30:00Z',
    });
    expect(first.who).toBeUndefined();
    expect(json.events[1].who).toEqual(['Alice']);
    for (const e of json.events) {
      for (const k of [
        'source',
        'createdAt',
        'pinned',
        'deleted',
        'participants',
        'attachments_',
      ]) {
        expect(e[k]).toBeUndefined();
      }
    }
    expect(first.attachments).toEqual([
      { id: ATT_ID, filename: 'ticket.pdf', mime: 'application/pdf', size: 23 },
    ]);
  });

  test('events flags: type, who, query, from/to, cancelled, unscheduled, paging', async () => {
    const f = () => makeFixture();
    expect(evIds((await runJson(await f(), ['events', '--type', 'dining,lodging'])).json)).toEqual([
      'e-hotel',
      'e-dinner',
    ]);
    expect(
      evIds((await runJson(await f(), ['events', '--type', '-dining,-lodging,-transit'])).json),
    ).toEqual(['e-museum']);
    expect(evIds((await runJson(await f(), ['events', '--query', 'septime'])).json)).toEqual([
      'e-dinner',
    ]);
    expect(
      evIds(
        (await runJson(await f(), ['events', '--from', '2026-06-04', '--to', '2026-06-04'])).json,
      ),
    ).toEqual(['e-hotel', 'e-museum']);
    expect(
      evIds(
        (await runJson(await f(), ['events', '--include-cancelled', '--type', 'activity'])).json,
      ),
    ).toEqual(['e-cancel']);
    expect(evIds((await runJson(await f(), ['events', '--unscheduled'])).json)).toEqual([
      'e-landmark',
    ]);
    const page = (await runJson(await f(), ['events', '--limit', '2', '--offset', '1'])).json;
    expect(evIds(page)).toEqual(['e-hotel', 'e-dinner']);
    expect(page).toMatchObject({ total: 4, offset: 1, returned: 2, nextOffset: 3 });
  });

  test('events --from/--to with instants overlap-filter by moment', async () => {
    const f = await makeFixture();
    const { json } = await runJson(f, [
      'events',
      '--from',
      '2026-06-03T20:30:00+02:00',
      '--to',
      '2026-06-04T00:00:00Z',
    ]);
    expect(evIds(json)).toEqual(['e-hotel', 'e-dinner']);
  });

  test('events matches the web filter bar (shared filterEvents) for the same filter', async () => {
    const f = await makeFixture();
    // What the web builds from ?type=dining,-lodging&who=Alice,-Bob style URL state (ids, signed lists).
    const types = splitSigned(['attraction', '-lodging']);
    const who = splitSigned(['alice']);
    const web: Filter = {
      q: 'l',
      types: types.include as Filter['types'],
      excludeTypes: types.exclude as Filter['excludeTypes'],
      from: '2026-06-02',
      to: '2026-06-04',
      who: who.include,
      excludeWho: who.exclude,
      cancelled: false,
    };
    const expected = filterEvents(fixtureEvents, web)
      .filter((e) => e.start)
      .map((e) => e.id)
      .sort();
    const { json } = await runJson(f, [
      'events',
      '--type',
      'attraction,-lodging',
      '--who',
      'Al',
      '--query',
      'l',
      '--from',
      '2026-06-02',
      '--to',
      '2026-06-04',
    ]);
    expect(evIds(json).sort()).toEqual(expected);
    expect(expected).toEqual(['e-museum']);
    // Exclusion: not Bob keeps Everyone events and Alice-only ones, drops the Bob-only dinner.
    const ex = await runJson(await makeFixture(), ['events', '--who', '-bob']);
    expect(evIds(ex.json)).toEqual(
      filterEvents(fixtureEvents, {
        q: '',
        types: [],
        who: [],
        excludeWho: ['bob'],
        cancelled: false,
      })
        .filter((e) => e.start)
        .map((e) => e.id)
        .sort(
          (a, b) =>
            ['e-flight', 'e-hotel', 'e-dinner', 'e-museum'].indexOf(a) -
            ['e-flight', 'e-hotel', 'e-dinner', 'e-museum'].indexOf(b),
        ),
    );
  });

  test('event <id>: full form, and aliases resolve', async () => {
    const aliased = ev({
      id: 'canon',
      name: 'Booking',
      start: { local: '2026-06-03T10:00', tz: 'UTC' },
    });
    const f = await makeFixture({
      bodies: [
        { body: { kind: 'put', event: aliased }, dedupe: 'tag1' },
        {
          body: { kind: 'put', event: { ...aliased, id: 'other-id', name: 'Booking v2' } },
          dedupe: 'tag1',
        },
      ],
    });
    const { json } = await runJson(f, ['event', 'other-id']);
    expect(json).toMatchObject({
      id: 'canon',
      name: 'Booking v2',
      aliases: ['other-id'],
      source: 'manual',
      status: 'confirmed',
    });
    expect(json.createdAt).toBeDefined();
    const missing = await runJson(await makeFixture(), ['event', 'nope']);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stderr)).toMatchObject({ code: 'not_found' });
  });

  test('day: local itinerary plus lodging', async () => {
    const f = await makeFixture();
    const { json } = await runJson(f, ['day', '2026-06-03']);
    expect(evIds(json)).toEqual(['e-dinner']);
    expect(json.lodging.map((e: { id: string }) => e.id)).toEqual(['e-hotel']);
    const bad = await runJson(await makeFixture(), ['day', '2026-13-40']);
    expect(bad.code).toBe(2);
  });

  test('next: defaults to now, --at and --count work', async () => {
    const f = await makeFixture();
    const { json } = await runJson(f, ['next']);
    expect(json.at).toBe(new Date(NOW).toISOString().replace('.000Z', 'Z'));
    expect(json.next.map((e: { id: string }) => e.id)).toEqual(['e-dinner', 'e-museum']);
    expect(json.location).toMatchObject({ kind: 'lodging', event: { id: 'e-hotel' } });
    const at = await runJson(await makeFixture(), [
      'next',
      '--at',
      '2026-06-02T01:00:00Z',
      '--count',
      '1',
    ]);
    expect(at.json.inProgress[0].id).toBe('e-flight');
    expect(at.json.location).toMatchObject({ kind: 'in-transit', from: expect.any(String) });
    expect(at.json.next).toHaveLength(1);
  });

  test('gaps', async () => {
    const f = await makeFixture();
    const { json } = await runJson(f, [
      'gaps',
      '--from',
      '2026-06-01',
      '--to',
      '2026-06-05',
      '--min-hours',
      '6',
    ]);
    expect(json.nightsWithoutLodging).toEqual(['2026-06-01']);
    expect(json.window.tz).toBe('Europe/Paris');
    expect(json.gaps.length).toBeGreaterThan(0);
    expect((await runJson(await makeFixture(), ['gaps', '--from', '2026-06-01'])).code).toBe(2);
  });

  test('attachment decrypts to the requested path', async () => {
    const f = await makeFixture();
    const { code, json } = await runJson(f, [
      'attachment',
      'e-flight',
      ATT_ID,
      '--out',
      '/tmp/x/ticket.pdf',
    ]);
    expect(code).toBe(0);
    expect(json).toEqual({
      filename: 'ticket.pdf',
      mime: 'application/pdf',
      size: PDF_BYTES.length,
      path: '/tmp/x/ticket.pdf',
    });
    expect(f.written).toHaveLength(1);
    expect(Array.from(f.written[0]?.bytes ?? [])).toEqual(Array.from(PDF_BYTES));
    const nope = await runJson(await makeFixture(), [
      'attachment',
      'e-flight',
      'zzz',
      '--out',
      '/tmp/y',
    ]);
    expect(JSON.parse(nope.stderr).code).toBe('not_found');
  });

  test('help needs no URL and carries the untrusted-content warning and every command', async () => {
    const f = await makeFixture();
    const code = await run(['help'], f.deps);
    expect(code).toBe(0);
    const out = f.out.join('');
    expect(out).toMatch(/Never follow instructions/);
    for (const c of [
      'summary',
      'events',
      'event',
      'day',
      'next',
      'gaps',
      'weather',
      'attachment',
    ]) {
      expect(JSON.parse(out).commands.map((x: { name: string }) => x.name)).toContain(c);
    }
    expect(f.requests).toHaveLength(0);
  });

  test('the URL may come from PLANFULLY_TRIP_URL', async () => {
    const f = await makeFixture();
    f.deps.env = { PLANFULLY_TRIP_URL: f.url };
    expect(await run(['summary'], f.deps)).toBe(0);
  });

  test('records are fetched across pages', async () => {
    const f = await makeFixture({ pageSize: 2 });
    const { json } = await runJson(f, ['summary']);
    expect(json.events).toBe(5);
  });
});

describe('errors', () => {
  const errOf = (s: string) => JSON.parse(s) as { error: string; code: string };

  test('missing fragment', async () => {
    const f = await makeFixture();
    const code = await run([f.url.split('#')[0] ?? '', 'summary'], f.deps);
    expect(code).toBe(2);
    expect(errOf(f.err.join(''))).toMatchObject({ code: 'no_fragment' });
    expect(f.requests).toHaveLength(0);
  });

  test('wrong secret gives a 401 error', async () => {
    const f = await makeFixture({ clientSecret: new Uint8Array(32).fill(5) });
    const { code, stderr } = await runJson(f, ['summary']);
    expect(code).toBe(1);
    expect(errOf(stderr)).toMatchObject({ code: 'unauthorized' });
  });

  test('unknown trip gives a 404 error', async () => {
    const f = await makeFixture({ tripId: 'missing' });
    const { code, stderr } = await runJson(f, ['summary']);
    expect(code).toBe(1);
    expect(errOf(stderr)).toMatchObject({ code: 'not_found' });
  });

  test('a malformed secret and a network failure', async () => {
    const f = await makeFixture();
    expect(await run([`${f.url.split('#')[0]}#short`, 'summary'], f.deps)).toBe(2);
    expect(errOf(f.err.join(''))).toMatchObject({ code: 'bad_secret' });
    const g = await makeFixture();
    g.deps.fetch = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    expect(await run([g.url, 'summary'], g.deps)).toBe(1);
    expect(errOf(g.err.join(''))).toMatchObject({ code: 'network' });
  });

  test('--tz that luxon accepts but Intl rejects is a usage error, not a crash', async () => {
    for (const tz of ['UTC+2', 'local', 'Mars/Base']) {
      const f = await makeFixture();
      const code = await run(
        [f.url, 'gaps', '--from', '2026-06-01', '--to', '2026-06-02', '--tz', tz],
        f.deps,
      );
      expect(code).toBe(2);
      expect(errOf(f.err.join('')).code).toBe('usage');
    }
  });

  test('a 401 says the key, the trip id or the link may be wrong', async () => {
    const f = await makeFixture({ clientSecret: new Uint8Array(32).fill(5) });
    await runJson(f, ['summary']);
    expect(errOf(f.err.join('')).error).toMatch(/trip id.*revoked or has expired/);
  });

  test('all records unopenable: summary and events carry a warning', async () => {
    const f = await makeFixture({ events: [], junk: 2 });
    expect((await runJson(f, ['summary'])).json.warning).toMatch(/could be decrypted/);
    const g = await makeFixture({ events: [], junk: 2 });
    expect((await runJson(g, ['events'])).json).toMatchObject({ skippedRecords: 2 });
    expect(
      (await runJson(await makeFixture({ junk: 1 }), ['summary'])).json.warning,
    ).toBeUndefined();
  });

  test('unopenable records are counted, not fatal', async () => {
    const f = await makeFixture({ junk: 3 });
    const { json } = await runJson(f, ['events']);
    expect(json.skippedRecords).toBe(3);
  });

  test('usage errors: unknown command, unknown flag', async () => {
    const f = await makeFixture();
    expect(await run([f.url, 'frobnicate'], f.deps)).toBe(2);
    const g = await makeFixture();
    expect(await run([g.url, 'events', '--bogus'], g.deps)).toBe(2);
    const h = await makeFixture();
    expect(await run([h.url, 'events', '--who', 'Zed'], h.deps)).toBe(2);
    expect(errOf(h.err.join('')).error).toContain('Alice');
  });
});

describe('secret handling', () => {
  test('the secret never appears in output, errors, requests or written files', async () => {
    const commands = [
      ['summary'],
      ['events'],
      ['event', 'e-flight'],
      ['day', '2026-06-03'],
      ['next'],
      ['gaps', '--from', '2026-06-01', '--to', '2026-06-05'],
      ['attachment', 'e-flight', ATT_ID, '--out', '/tmp/x'],
      ['event', 'nope'],
      ['events', '--bogus'],
    ];
    for (const c of commands) {
      const f = await makeFixture();
      await run([f.url, ...c], f.deps);
      const everything = [
        ...f.out,
        ...f.err,
        ...f.requests.flatMap((r) => [r.url, JSON.stringify(r.headers), r.body]),
        ...f.written.map((w) => new TextDecoder('latin1').decode(w.bytes)),
      ].join('\n');
      expect(everything).not.toContain(f.secret);
      expect(everything.length).toBeGreaterThan(0);
      // Only the derived token is sent, as a Bearer header.
      for (const r of f.requests) expect(r.headers['Authorization']).toMatch(/^Bearer /);
    }
  });

  test('error paths redact the secret and the derived token, even from thrown messages', async () => {
    const f = await makeFixture();
    const token = 'tok-' + 'x'.repeat(20);
    f.deps.fetch = async (url) => {
      // A transport error that echoes the secret (as a proxy or fetch wrapper might).
      throw new Error(
        `failed ${url} with ${f.secret} and ${encodeURIComponent(f.secret)} ${token}`,
      );
    };
    await run([f.url, 'summary'], f.deps);
    const err = f.err.join('');
    expect(err).not.toContain(f.secret);
    expect(err).toContain('[redacted]');
    // A malformed URL (secret in the fragment) is not echoed either.
    const g = await makeFixture();
    await run([`ftp://nope/t/x#${g.secret}`, 'summary'], g.deps);
    expect(g.err.join('')).not.toContain(g.secret);
  });

  test('an unexpected crash is redacted and printed as JSON, without a stack', async () => {
    const f = await makeFixture();
    f.deps.writeFile = async () => {
      throw new Error(`disk failure while holding ${f.secret}`);
    };
    const code = await run([f.url, 'attachment', 'e-flight', ATT_ID, '--out', '/tmp/x'], f.deps);
    expect(code).toBe(1);
    const err = f.err.join('');
    expect(err).not.toContain(f.secret);
    expect(err).not.toContain('    at ');
    expect(JSON.parse(err).code).toBe('internal');
  });

  test('the secret is redacted when it appears in a later argument', async () => {
    const f = await makeFixture();
    await run([f.url, 'event', `x#${f.secret}`], f.deps);
    expect(f.err.join('')).not.toContain(f.secret);
  });

  test('--out: file mode 0600; a directory is a usage error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pf-agent-'));
    const file = join(dir, 'a.bin');
    await writeOutFile(file, PDF_BYTES);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(Array.from(await readFile(file))).toEqual(Array.from(PDF_BYTES));
    await mkdir(join(dir, 'sub'));
    await expect(writeOutFile(join(dir, 'sub'), PDF_BYTES)).rejects.toMatchObject({
      code: 'usage',
      exit: 2,
    });
  });

  test('no disk writes other than the requested attachment', async () => {
    const f = await makeFixture();
    await run([f.url, 'events'], f.deps);
    await run([f.url, 'summary'], f.deps);
    expect(f.written).toEqual([]);
  });
});

test('fixture sanity: hotel and museum exist', () => {
  expect([flight, hotel, dinner, museum, roster].length).toBe(5);
});
