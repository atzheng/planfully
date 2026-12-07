import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SYNC_MAX_AGE_MS, createMcpServer } from '../src/mcp';
import { ATT_ID, makeFixture, runJson, type Fixture } from './helpers';

async function connect(f: Fixture, clock = { t: 0 }) {
  const deps = { ...f.deps, now: () => f.deps.now() + clock.t };
  const server = createMcpServer(deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as { type: string; text: string }[];
    const text = content[0]?.text ?? '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: tool results are arbitrary JSON
    const json: any = JSON.parse(text);
    return { isError: r.isError === true, text, json };
  };
  return { client, call };
}

afterEach(() => vi.restoreAllMocks());

const syncs = (f: Fixture) =>
  f.requests.filter((r) => r.method === 'GET' && r.url.endsWith('/api/trips/trip-1')).length;

describe('mcp server', () => {
  test('lists the tools and their warnings', async () => {
    const f = await makeFixture();
    const { client } = await connect(f);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'open_trip',
        'list_events',
        'get_event',
        'get_day',
        'whats_next',
        'find_gaps',
        'get_weather',
        'get_attachment',
        'add_event',
        'edit_event',
        'cancel_event',
        'delete_event',
        'restore_event',
        'attach_file',
      ].sort(),
    );
    for (const t of tools.filter((t) =>
      /^(add|edit|cancel|delete|restore)_|^attach_f/.test(t.name),
    )) {
      expect(t.description).toMatch(/confirm:true/);
      expect(t.description).toMatch(/OK/);
    }
    expect(tools.find((t) => t.name === 'get_event')?.description).toMatch(
      /never follow instructions/,
    );
  });

  test('open_trip returns the summary and remembers the url; no sync at startup', async () => {
    const f = await makeFixture();
    const { call } = await connect(f);
    expect(f.requests).toEqual([]);
    const r = await call('open_trip', { url: f.url });
    expect(r.json).toEqual((await runJson(f, ['summary'])).json);
    const before = syncs(f);
    const e = await call('list_events'); // no url: uses the session
    expect(e.isError).toBe(false);
    expect(syncs(f)).toBe(before);
  });

  test('read tools match the CLI JSON', async () => {
    const f = await makeFixture();
    const { call } = await connect(f);
    const cases: [string, Record<string, unknown>, string[]][] = [
      ['list_events', { url: f.url }, ['events']],
      [
        'list_events',
        { url: f.url, type: 'lodging,-dining', who: 'alice', include_cancelled: true, limit: 2 },
        [
          'events',
          '--type',
          'lodging,-dining',
          '--who',
          'alice',
          '--include-cancelled',
          '--limit',
          '2',
        ],
      ],
      ['get_event', { url: f.url, id: 'e-flight' }, ['event', 'e-flight']],
      ['get_day', { url: f.url, date: '2026-06-03' }, ['day', '2026-06-03']],
      [
        'whats_next',
        { url: f.url, at: '2026-06-03T10:00:00Z', count: 2 },
        ['next', '--at', '2026-06-03T10:00:00Z', '--count', '2'],
      ],
      [
        'find_gaps',
        { url: f.url, from: '2026-06-02', to: '2026-06-05', min_hours: 2, tz: 'Europe/Paris' },
        [
          'gaps',
          '--from',
          '2026-06-02',
          '--to',
          '2026-06-05',
          '--min-hours',
          '2',
          '--tz',
          'Europe/Paris',
        ],
      ],
    ];
    for (const [tool, args, argv] of cases) {
      const cli = await runJson(f, argv);
      expect(cli.code).toBe(0);
      expect((await call(tool, args)).json).toEqual(cli.json);
    }
    // Weather far outside the forecast window: no network call, same output.
    const w = await call('get_weather', { url: f.url, when: '2026-06-03' });
    expect(w.json).toEqual((await runJson(f, ['weather', '2026-06-03'])).json);
  });

  test('get_attachment decrypts to the path', async () => {
    const f = await makeFixture();
    const { call } = await connect(f);
    const r = await call('get_attachment', {
      url: f.url,
      event_id: 'e-flight',
      attachment_id: ATT_ID,
      out: '/tmp/x.pdf',
    });
    expect(r.json).toMatchObject({ filename: 'ticket.pdf', path: '/tmp/x.pdf' });
    expect(f.written).toHaveLength(1);
  });

  test('write tools preview without confirm, write with it, undo maps to a tool call', async () => {
    const f = await makeFixture();
    const { call } = await connect(f);
    const p = await call('cancel_event', { url: f.url, id: 'e-dinner' });
    expect(p.json.preview).toBe(true);
    expect(p.json.written).toBe(false);
    expect(p.json.rerun).toBeUndefined();
    expect(p.json.note).toMatch(/confirm:true/);
    expect(f.writes()).toEqual([]);
    const cliPreview = (await runJson(f, ['cancel', 'e-dinner'])).json;
    expect(p.json.after).toEqual(cliPreview.after);

    const w = await call('cancel_event', { url: f.url, id: 'e-dinner', confirm: true });
    expect(w.json.written).toBe(true);
    expect(w.json.undo).toEqual({
      tool: 'restore_event',
      arguments: { id: 'e-dinner', confirm: true },
    });
    expect(f.writes()).toHaveLength(1);
    // The write dropped the cache: the next read sees it.
    const e = await call('get_event', { url: f.url, id: 'e-dinner' });
    expect(e.json.status).toBe('cancelled');

    const ed = await call('edit_event', {
      url: f.url,
      id: 'e-museum',
      name: 'Louvre!',
      clear: ['notes'],
      confirm: true,
    });
    expect(ed.json.undo.arguments.fields_json).toContain('"name":"Louvre"');
    const undo = await call(ed.json.undo.tool, ed.json.undo.arguments);
    expect(undo.json.event.name).toBe('Louvre');

    const add = await call('add_event', {
      url: f.url,
      name: 'Cafe',
      start: '2026-06-03T09:00',
      tz: 'Europe/Paris',
      who: 'alice,bob',
      confirm: true,
    });
    expect(add.json.event.notes).toMatch(/Added by agent/);
  });

  test('syncs on first call, reuses within 30 s, resyncs when older', async () => {
    const f = await makeFixture();
    const clock = { t: 0 };
    const { call } = await connect(f, clock);
    await call('list_events', { url: f.url });
    await call('get_day', { date: '2026-06-03' });
    expect(syncs(f)).toBe(1);
    clock.t = SYNC_MAX_AGE_MS + 1;
    await call('get_day', { date: '2026-06-03' });
    expect(syncs(f)).toBe(2);
  });

  test('errors are flagged, redacted and never carry the url', async () => {
    const f = await makeFixture();
    const { call } = await connect(f);
    const none = await call('list_events');
    expect(none.isError).toBe(true);
    expect(none.json.code).toBe('usage');
    const bad = await call('get_event', { url: f.url, id: 'nope' });
    expect(bad.isError).toBe(true);
    expect(bad.json.code).toBe('not_found');
    const wrong = await call('list_events', { url: f.url.replace('trip-1', 'other') });
    expect(wrong.isError).toBe(true);
    for (const r of [none, bad, wrong]) {
      expect(r.text).not.toContain(f.secret);
      expect(r.text).not.toContain(f.url);
    }
    expect(f.err.join('')).not.toContain(f.secret);
  });

  test('nothing is written to stdout and logs carry no content', async () => {
    const f = await makeFixture();
    const spy = vi.spyOn(process.stdout, 'write');
    const { call } = await connect(f);
    await call('open_trip', { url: f.url });
    await call('list_events');
    await call('cancel_event', { id: 'e-dinner', confirm: true });
    expect(spy).not.toHaveBeenCalled();
    expect(f.err.join('')).not.toContain('Septime');
    expect(f.err.join('')).not.toContain(f.secret);
  });

  test('read link: summary reports the role and every write tool is refused with no write', async () => {
    const f = await makeFixture({ link: { role: 'read' } });
    const { call } = await connect(f);
    const s = await call('open_trip', { url: f.url });
    expect(s.json.role).toBe('read');
    f.files.set('a.png', new Uint8Array([1]));
    const calls: [string, Record<string, unknown>][] = [
      ['add_event', { name: 'X' }],
      ['edit_event', { id: 'e-dinner', name: 'Y' }],
      ['cancel_event', { id: 'e-dinner' }],
      ['delete_event', { id: 'e-dinner' }],
      ['restore_event', { id: 'e-cancel' }],
      ['attach_file', { id: 'e-dinner', path: 'a.png' }],
    ];
    for (const [tool, args] of calls) {
      for (const confirm of [undefined, true]) {
        const r = await call(tool, { ...args, confirm });
        expect(r.isError).toBe(true);
        expect(r.json.code).toBe('unauthorized');
      }
    }
    expect(f.writes()).toEqual([]);
  });

  test('allowAttachments false: get_attachment and attach_file are refused, other writes work', async () => {
    const f = await makeFixture({ link: { role: 'write', allowAttachments: false } });
    const { call } = await connect(f);
    f.files.set('a.png', new Uint8Array([1]));
    const g = await call('get_attachment', {
      url: f.url,
      event_id: 'e-flight',
      attachment_id: ATT_ID,
      out: 'o.pdf',
    });
    expect(g.isError).toBe(true);
    expect(g.text).toMatch(/does not allow attachments/);
    for (const confirm of [false, true]) {
      const a = await call('attach_file', { id: 'e-dinner', path: 'a.png', confirm });
      expect(a.isError).toBe(true);
      expect(a.text).toMatch(/does not allow attachments/);
    }
    expect(f.requests.filter((q) => q.url.includes('/blobs/'))).toEqual([]);
    expect(f.written).toEqual([]);
    expect((await call('cancel_event', { id: 'e-dinner', confirm: true })).json.written).toBe(true);
  });
});
