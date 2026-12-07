import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Event } from '@planfully/shared';
import { AppBar } from './AppBar';
import { AddEventButton, AddEventProvider } from '../event/AddEvent';
import { EventSheet } from '../event/EventSheet';

let state: Record<string, unknown> = {};
vi.mock('../trip/store', () => ({
  TripProvider: ({ children }: { children: ReactNode }) => children,
  useTripStore: () => ({ getState: () => state }),
  useTrip: (sel?: (s: unknown) => unknown) => (sel ? sel(state) : state),
}));
vi.mock('../event/UploadButtons', () => ({
  AddReceiptAction: () => null,
  AttachButton: () => <button type="button">Attach</button>,
}));

const EVENT: Event = {
  id: 'e1',
  name: 'Dinner',
  type: 'dining',
  attachments: [{ id: 'b1', filename: 'res.pdf', mime: 'application/pdf', size: 7, kind: 'file' }],
  participants: [],
  status: 'confirmed',
  source: 'manual',
  createdAt: '2026-07-01T00:00:00.000Z',
};
const meta = (extra: object = {}) => ({
  id: 't1',
  name: 'Trip',
  domain: 'b.c',
  publicKey: '',
  roster: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
const stateFor = (role: string, allowAttachments = true) => ({
  status: 'ready',
  error: null,
  meta: role === 'read' ? meta({ role }) : meta({ role, address: 'a@b.c', allowedSenders: [] }),
  events: [EVENT],
  pending: 3,
  queueStalled: true,
  queueAccessLost: false,
  lastError: null,
  role,
  allowAttachments,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mountBar() {
  return render(
    <MemoryRouter initialEntries={['/t/x#abc']}>
      <AddEventProvider>
        <AppBar view="timeline" setView={() => {}} />
        <AddEventButton />
      </AddEventProvider>
    </MemoryRouter>,
  );
}
function mountSheet() {
  return render(
    <MemoryRouter initialEntries={['/t/x?e=e1#abc']}>
      <AddEventProvider>
        <EventSheet />
      </AddEventProvider>
    </MemoryRouter>,
  );
}

describe('app bar and add button', () => {
  test('read link: View only, no Add, no sync chip', () => {
    state = stateFor('read');
    mountBar();
    expect(screen.getByTestId('view-only').textContent).toBe('View only');
    expect(screen.queryByRole('button', { name: 'Add event' })).toBeNull();
    expect(screen.queryByTestId('sync-waiting')).toBeNull();
  });
  test('owner: Add event and sync chip, no View only', () => {
    state = stateFor('owner');
    mountBar();
    expect(screen.queryByTestId('view-only')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add event' })).toBeTruthy();
    expect(screen.getByTestId('sync-waiting')).toBeTruthy();
  });
  test('trip info shows the forwarding address to the owner but not on a read link', () => {
    for (const [role, shown] of [
      ['owner', true],
      ['read', false],
    ] as const) {
      state = stateFor(role);
      const { unmount } = mountBar();
      fireEvent.click(screen.getByRole('button', { name: /Trip/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Trip info' }));
      expect(screen.queryByText('Forward emails to') !== null).toBe(shown);
      unmount();
    }
  });
});

describe('event sheet', () => {
  test('read link: no Edit, Delete or Attach', () => {
    state = stateFor('read');
    mountSheet();
    expect(screen.getByText('res.pdf')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Attach/ })).toBeNull();
  });
  test('owner: Edit, Delete and Attach are there', () => {
    state = stateFor('owner');
    mountSheet();
    expect(screen.getByRole('button', { name: /Edit/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Delete/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Attach/ })).toBeTruthy();
  });
  test('without attachments the file is not a button and says so; no fetch', () => {
    state = stateFor('read', false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mountSheet();
    expect(screen.queryByRole('button', { name: 'res.pdf' })).toBeNull();
    expect(screen.getByTestId('attachment-unavailable').textContent).toBe(
      'Attachments are not available with this link',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  test('with attachments the file is a button', () => {
    state = stateFor('read', true);
    mountSheet();
    expect(screen.getByRole('button', { name: 'res.pdf' })).toBeTruthy();
  });
});
