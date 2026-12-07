import { describe, expect, test } from 'vitest';
import {
  CreateLinkRequestSchema,
  decodeSecret,
  deriveLinkKeys,
  deriveTripKeys,
  fromBase64Url,
  generateSecret,
  hashAccessToken,
  toBase64Url,
  unwrapLinkKeys,
} from '@planfully/shared';
import { buildLink, expiryFor, labelError, linkStatus } from './links';

const NOW = new Date('2026-06-01T00:00:00.000Z');

describe('linkStatus', () => {
  test('active, expired, revoked; revoked wins', () => {
    expect(linkStatus({ revokedAt: null, expiresAt: null }, NOW)).toBe('active');
    expect(linkStatus({ revokedAt: null, expiresAt: '2026-06-02T00:00:00.000Z' }, NOW)).toBe(
      'active',
    );
    expect(linkStatus({ revokedAt: null, expiresAt: '2026-05-31T00:00:00.000Z' }, NOW)).toBe(
      'expired',
    );
    expect(linkStatus({ revokedAt: null, expiresAt: NOW.toISOString() }, NOW)).toBe('expired');
    expect(
      linkStatus(
        { revokedAt: '2026-05-01T00:00:00.000Z', expiresAt: '2026-05-31T00:00:00.000Z' },
        NOW,
      ),
    ).toBe('revoked');
  });
});

describe('expiryFor', () => {
  test('7 days, 30 days, never', () => {
    expect(expiryFor('7d', NOW)).toBe('2026-06-08T00:00:00.000Z');
    expect(expiryFor('30d', NOW)).toBe('2026-07-01T00:00:00.000Z');
    expect(expiryFor('never', NOW)).toBeUndefined();
  });
});

describe('labelError', () => {
  test('1-80 chars after trimming', () => {
    expect(labelError('   ')).not.toBeNull();
    expect(labelError('Agent')).toBeNull();
    expect(labelError('x'.repeat(80))).toBeNull();
    expect(labelError('x'.repeat(81))).not.toBeNull();
  });
});

describe('buildLink', () => {
  test('request matches the schema and the URL secret opens the wrapped key', async () => {
    const owner = await deriveTripKeys(generateSecret());
    const { request, url } = await buildLink(
      't1',
      {
        role: 'read',
        label: ' Agent ',
        expiresAt: '2030-01-01T00:00:00.000Z',
        allowAttachments: false,
      },
      owner.privateKey,
    );
    expect(CreateLinkRequestSchema.safeParse(request).success).toBe(true);
    expect(request.label).toBe('Agent');
    expect(request.role).toBe('read');
    expect(request.allowAttachments).toBe(false);
    expect(request.expiresAt).toBe('2030-01-01T00:00:00.000Z');
    expect(fromBase64Url(request.wrappedKey).length).toBe(61);

    const m = /^https?:\/\/[^/]+\/t\/t1#([A-Za-z0-9_-]+)$/.exec(url);
    expect(m).not.toBeNull();
    const secret = decodeSecret(m?.[1] ?? '');
    const { accessToken } = await deriveLinkKeys(secret);
    expect(request.tokenHash).toBe(await hashAccessToken(accessToken));
    const opened = await unwrapLinkKeys(
      secret,
      't1',
      request.wrappedKey,
      toBase64Url(owner.publicKey),
    );
    expect(opened.privateKey).toEqual(owner.privateKey);
  });

  test('omits expiresAt for never, and each call uses a new secret', async () => {
    const owner = await deriveTripKeys(generateSecret());
    const d = { role: 'write', label: 'a', expiresAt: undefined, allowAttachments: true } as const;
    const a = await buildLink('t1', d, owner.privateKey);
    const b = await buildLink('t1', d, owner.privateKey);
    expect('expiresAt' in a.request).toBe(false);
    expect(a.url).not.toBe(b.url);
    expect(a.request.tokenHash).not.toBe(b.request.tokenHash);
  });
});
