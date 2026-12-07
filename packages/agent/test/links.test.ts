// Revocable link URLs (CONTRACTS.md sections 10 and 11) against the mock Worker.

import { AccessError } from '@planfully/shared';
import { describe, expect, test } from 'vitest';
import { mapError } from '../src/load';
import { run } from '../src/run';
import { ATT_ID, makeFixture, runJson, type Fixture, type FixtureOpts } from './helpers';

const errOf = (s: string) => JSON.parse(s) as { error: string; code: string };

const WRITES: string[][] = [
  ['add', '--name', 'X', '--yes'],
  ['add', '--name', 'X'],
  ['edit', 'e-dinner', '--name', 'Y', '--yes'],
  ['cancel', 'e-dinner', '--yes'],
  ['delete', 'e-dinner', '--yes'],
  ['restore', 'e-cancel', '--yes'],
  ['attach', 'e-dinner', 'a.png', '--yes'],
];

describe('owner URL', () => {
  test('is unchanged: role owner, address shown, writes work', async () => {
    const f = await makeFixture();
    const s = await runJson(f, ['summary']);
    expect(s.json).toMatchObject({ role: 'owner', email: 'paris-abc123@example.com' });
    // Resolving the access fetched the trip once and the sync reused it.
    expect(f.requests.filter((r) => r.url.endsWith('/api/trips/trip-1')).length).toBe(1);
    const w = await runJson(f, ['cancel', 'e-dinner', '--yes']);
    expect(w.json.written).toBe(true);
  });
});

describe('owner URL against an older server', () => {
  test('meta without role is treated as owner', async () => {
    const f = await makeFixture({ legacyNoRole: true });
    const s = await runJson(f, ['summary']);
    expect(s.json).toMatchObject({ role: 'owner' });
  });
});

describe('write link', () => {
  test('reads and writes', async () => {
    const f = await makeFixture({ link: { role: 'write' } });
    const s = await runJson(f, ['summary']);
    expect(s.json).toMatchObject({ role: 'write', events: 5, email: 'paris-abc123@example.com' });
    const ev = await runJson(f, ['event', 'e-dinner']);
    expect(ev.json.name).toBe('Dinner at Septime');
    const w = await runJson(f, ['cancel', 'e-dinner', '--yes']);
    expect(w.json.written).toBe(true);
    const a = await runJson(f, ['attachment', 'e-flight', ATT_ID, '--out', 'o.pdf']);
    expect(a.code).toBe(0);
    f.files.set('a.png', new Uint8Array([1, 2, 3]));
    const up = await runJson(f, ['attach', 'e-dinner', 'a.png', '--yes']);
    expect(up.json.written).toBe(true);
    // What the link wrote opens with the unwrapped key: a fresh read sees the cancellation.
    const after = await runJson(f, ['event', 'e-dinner']);
    expect(after.json.status).toBe('cancelled');
  });
});

describe('read link', () => {
  test('reads; the summary omits address and senders and reports the role', async () => {
    const f = await makeFixture({ link: { role: 'read' } });
    const s = await runJson(f, ['summary']);
    expect(s.code).toBe(0);
    expect(s.json.role).toBe('read');
    expect(s.json.events).toBe(5);
    expect('email' in s.json).toBe(false);
    expect(s.stdout).not.toContain('allowedSenders');
    expect(s.stdout).not.toContain('paris-abc123');
    const ev = await runJson(f, ['events']);
    expect(ev.json.total).toBe(4);
    const a = await runJson(f, ['attachment', 'e-flight', ATT_ID, '--out', 'o.pdf']);
    expect(a.code).toBe(0);
  });

  test('every write command is refused and sends no POST, PUT or DELETE', async () => {
    const f = await makeFixture({ link: { role: 'read' } });
    f.files.set('a.png', new Uint8Array([1, 2, 3]));
    const before = f.records.length;
    for (const c of WRITES) {
      const r = await runJson(f, c);
      expect(r.code).toBe(1);
      expect(errOf(r.stderr)).toMatchObject({ code: 'unauthorized' });
      expect(r.stderr).toMatch(/read-only/);
    }
    expect(f.writes()).toEqual([]);
    expect(f.records.length).toBe(before);
  });
});

describe('attachments disabled', () => {
  test.each(['read', 'write'] as const)(
    '%s link: attachment refuses before any blob request',
    async (role) => {
      const f = await makeFixture({ link: { role, allowAttachments: false } });
      const r = await runJson(f, ['attachment', 'e-flight', ATT_ID, '--out', 'o.pdf']);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/does not allow attachments/);
      expect(f.requests.filter((q) => q.url.includes('/blobs/'))).toEqual([]);
      expect(f.written).toEqual([]);
    },
  );

  test('write link: attach refuses (preview or --yes) with no blob request and no write', async () => {
    const f = await makeFixture({ link: { role: 'write', allowAttachments: false } });
    f.files.set('a.png', new Uint8Array([1, 2, 3]));
    for (const extra of [[], ['--yes']]) {
      const r = await runJson(f, ['attach', 'e-dinner', 'a.png', ...extra]);
      expect(errOf(r.stderr).code).toBe('unauthorized');
      expect(r.stderr).toMatch(/does not allow attachments/);
    }
    expect(f.requests.filter((q) => q.url.includes('/blobs/'))).toEqual([]);
    expect(f.writes()).toEqual([]);
    // Other writes still work.
    expect((await runJson(f, ['cancel', 'e-dinner', '--yes'])).json.written).toBe(true);
  });
});

describe('bad links', () => {
  test('a revoked or expired link is a 401 that says so', async () => {
    const f = await makeFixture({ link: { role: 'read', revoked: true } });
    const r = await runJson(f, ['summary']);
    expect(r.code).toBe(1);
    const e = errOf(r.stderr);
    expect(e.code).toBe('unauthorized');
    expect(e.error).toMatch(/HTTP 401/);
    expect(e.error).toMatch(/revoked or has expired/);
  });

  test('a tampered wrapped key gives a clear secret-free error', async () => {
    const f = await makeFixture({ link: { role: 'read', tamper: true } });
    const r = await runJson(f, ['summary']);
    expect(r.code).toBe(1);
    const e = errOf(r.stderr);
    expect(e.code).toBe('link_key');
    expect(e.error).toMatch(/does not open this trip/);
    expect(e.error).toMatch(/unwrap-failed/);
    expect(r.stderr).not.toContain(f.secret);
    expect(f.writes()).toEqual([]);
  });

  test('every AccessError code maps to link_key without echoing its message', () => {
    for (const code of [
      'missing-wrapped-key',
      'malformed-wrapped-key',
      'unwrap-failed',
      'public-key-mismatch',
    ] as const) {
      const e = mapError(new AccessError(code, 'secret-ish detail'), 'http://x');
      expect(e).toMatchObject({ code: 'link_key' });
      expect(e.message).toContain(code);
      expect(e.message).not.toContain('secret-ish');
    }
  });
});

describe('secret handling for links', () => {
  const commands = [
    ['summary'],
    ['events'],
    ['event', 'e-flight'],
    ['attachment', 'e-flight', ATT_ID, '--out', '/tmp/x'],
    ['cancel', 'e-dinner', '--yes'],
    ['add', '--name', 'X'],
    ['event', 'nope'],
  ];
  const cases: [string, FixtureOpts['link']][] = [
    ['read', { role: 'read' }],
    ['write', { role: 'write' }],
    ['read without attachments', { role: 'read', allowAttachments: false }],
    ['revoked', { role: 'read', revoked: true }],
    ['tampered', { role: 'write', tamper: true }],
  ];
  test.each(cases)(
    '%s link: secret, wrap key and private key never leave; the token only in the header',
    async (_name, link) => {
      for (const c of commands) {
        const f: Fixture = await makeFixture({ link });
        await run([f.url, ...c], f.deps);
        const everything = [
          ...f.out,
          ...f.err,
          ...f.requests.flatMap((r) => [
            r.url,
            JSON.stringify({ ...r.headers, Authorization: '' }),
            r.body,
          ]),
          ...f.written.map((w) => new TextDecoder('latin1').decode(w.bytes)),
        ].join('\n');
        expect(everything).not.toContain(f.secret);
        expect(everything).not.toContain(f.derived.accessToken);
        expect(everything).not.toContain(f.derived.wrapKey);
        expect(everything).not.toContain(f.derived.privateKey);
        for (const r of f.requests) {
          expect(r.headers['Authorization']).toBe(`Bearer ${f.derived.accessToken}`);
        }
      }
    },
  );

  test('a transport error echoing the secret, token and wrap key is redacted', async () => {
    const f = await makeFixture({ link: { role: 'read' } });
    f.deps.fetch = async () => {
      throw new Error(`boom ${f.secret} ${f.derived.accessToken} ${f.derived.wrapKey}`);
    };
    await run([f.url, 'summary'], f.deps);
    const err = f.err.join('');
    for (const v of [f.secret, f.derived.accessToken, f.derived.wrapKey]) {
      expect(err).not.toContain(v);
    }
    expect(err).toContain('[redacted]');
  });
});
