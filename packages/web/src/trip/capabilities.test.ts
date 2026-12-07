import { describe, expect, test } from 'vitest';
import { capabilities, ReadOnlyError } from './capabilities';
import { createTripActions } from './actions';
import { describeError, MESSAGES, type TripStore } from './store';

describe('capabilities', () => {
  test('owner can do everything', () => {
    expect(capabilities('owner', true)).toEqual({
      canWrite: true,
      canUpload: true,
      canOpenAttachments: true,
      canSeeTripEmail: true,
      readOnly: false,
    });
  });
  test('write link without attachments writes but cannot upload or open files', () => {
    const c = capabilities('write', false);
    expect(c.canWrite).toBe(true);
    expect(c.canUpload).toBe(false);
    expect(c.canOpenAttachments).toBe(false);
    expect(c.canSeeTripEmail).toBe(true);
  });
  test('read link is read-only and has no trip email', () => {
    const c = capabilities('read', true);
    expect(c.canWrite).toBe(false);
    expect(c.canUpload).toBe(false);
    expect(c.canOpenAttachments).toBe(true);
    expect(c.canSeeTripEmail).toBe(false);
    expect(c.readOnly).toBe(true);
  });
  test('an unknown role fails closed for writing', () => {
    expect(capabilities(null, true).canWrite).toBe(false);
  });
});

describe('read-only actions', () => {
  const fakeStore = (role: 'read' | 'write') =>
    ({ getState: () => ({ role, allowAttachments: true }) }) as unknown as TripStore;
  const noQueue = {
    enqueueRecord: () => {
      throw new Error('must not be reached');
    },
  } as never;

  test('every write rejects with ReadOnlyError on a read link', async () => {
    const actions = createTripActions(fakeStore('read'), { queue: noQueue });
    await expect(actions.putEvent({ name: 'x', type: 'other' })).rejects.toBeInstanceOf(
      ReadOnlyError,
    );
    await expect(actions.patchEvent('e', { name: 'y' })).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(actions.deleteEvent('e')).rejects.toBeInstanceOf(ReadOnlyError);
  });
});

describe('describeError', () => {
  const unauthorized = { kind: 'unauthorized', message: MESSAGES.unauthorized } as const;
  test('link roles get the revoked-or-expired text', () => {
    expect(describeError(unauthorized, 'read').message).toMatch(/revoked or has expired/);
    expect(describeError(unauthorized, 'write').message).toMatch(/new one/);
  });
  test('owner and unknown keep the existing text', () => {
    expect(describeError(unauthorized, 'owner')).toBe(unauthorized);
    expect(describeError(unauthorized, null)).toBe(unauthorized);
  });
});
