import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CreateLinkRequest, TripLink } from '@planfully/shared';

const state = {
  role: 'owner' as string | null,
  status: 'ready',
  keys: { accessToken: 'tok', privateKey: new Uint8Array(32).fill(7) },
};
vi.mock('../trip/store', () => ({
  useTrip: (sel: (s: typeof state) => unknown) => sel(state),
}));

import { LinksSection } from './LinksSection';

const LINK: TripLink = {
  linkId: 'l1',
  role: 'read',
  label: 'Agent',
  allowAttachments: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
};
const REVOKED: TripLink = {
  ...LINK,
  linkId: 'l2',
  label: 'Old one',
  revokedAt: '2026-01-02T00:00:00.000Z',
};
const EXPIRED: TripLink = {
  ...LINK,
  linkId: 'l3',
  label: 'Stale',
  expiresAt: '2026-01-03T00:00:00.000Z',
};

let links: TripLink[];
let fetchMock: ReturnType<typeof vi.fn>;
let createStatus: number;
beforeEach(() => {
  state.role = 'owner';
  state.status = 'ready';
  links = [LINK, REVOKED, EXPIRED];
  createStatus = 201;
  fetchMock = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url.endsWith('/links'))
      return new Response(JSON.stringify({ links }), { status: 200 });
    if (method === 'POST') {
      if (createStatus !== 201)
        return new Response(JSON.stringify({ error: 'link limit reached' }), {
          status: createStatus,
        });
      return new Response(JSON.stringify({ ...LINK, linkId: 'new' }), { status: 201 });
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderIt() {
  render(
    <MemoryRouter initialEntries={['/t/t1/settings']}>
      <Routes>
        <Route path="/t/:tripId/settings" element={<LinksSection />} />
      </Routes>
    </MemoryRouter>,
  );
}

function posted(): CreateLinkRequest {
  const call = fetchMock.mock.calls.find((c) => (c[1] as { method?: string })?.method === 'POST');
  return JSON.parse((call?.[1] as { body: string }).body) as CreateLinkRequest;
}

test('renders nothing unless the role is owner and the trip is ready', () => {
  state.role = 'write';
  renderIt();
  expect(screen.queryByRole('heading', { name: 'Links' })).toBeNull();
  cleanup();
  state.role = 'owner';
  state.status = 'loading';
  renderIt();
  expect(screen.queryByRole('heading', { name: 'Links' })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('lists links with derived status', async () => {
  renderIt();
  const list = await screen.findByRole('list', { name: 'Links' });
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[0]?.dataset.status).toBe('active');
  expect(items[1]?.dataset.status).toBe('revoked');
  expect(items[2]?.dataset.status).toBe('expired');
  expect(screen.getByRole('button', { name: 'Revoke Agent' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Revoke Old one' })).toBeNull();
});

test('creating a link posts a wrapped key, shows the URL once with Copy, and drops it on Done', async () => {
  renderIt();
  await screen.findByRole('list', { name: 'Links' });
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: ' Planner ' } });
  fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));

  const urlEl = await screen.findByTestId('new-link-url');
  expect(urlEl.textContent).toMatch(/\/t\/t1#[A-Za-z0-9_-]{43}$/);
  const body = posted();
  expect(body.label).toBe('Planner');
  expect(body.role).toBe('read');
  expect(body.allowAttachments).toBe(false);
  expect(body.expiresAt).toBeTruthy();
  expect(body.wrappedKey).toBeTruthy();
  // The secret is not in the request.
  const secret = (urlEl.textContent ?? '').split('#')[1] ?? '';
  expect(JSON.stringify(body)).not.toContain(secret);
  expect(screen.getByText(/cannot show it\s+again/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
  await waitFor(() =>
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(urlEl.textContent),
  );

  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByTestId('new-link-url')).toBeNull();
});

test('an empty label is refused without a request', async () => {
  renderIt();
  await screen.findByRole('list', { name: 'Links' });
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findByText(/Give the link a label/)).toBeTruthy();
  expect(fetchMock.mock.calls.some((c) => (c[1] as { method?: string })?.method === 'POST')).toBe(
    false,
  );
});

test('a 409 shows the cap message and no URL', async () => {
  createStatus = 409;
  renderIt();
  await screen.findByRole('list', { name: 'Links' });
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'x' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findByText(/already has 50 active links/)).toBeTruthy();
  expect(screen.queryByTestId('new-link-url')).toBeNull();
});

test('a network error on create is shown', async () => {
  renderIt();
  await screen.findByRole('list', { name: 'Links' });
  fetchMock.mockImplementation(async () => {
    throw new TypeError('offline');
  });
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'x' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findByText(/Could not reach the server/)).toBeTruthy();
});

test('revoke asks for confirmation, then sends DELETE and reloads', async () => {
  renderIt();
  await screen.findByRole('list', { name: 'Links' });
  fireEvent.click(screen.getByRole('button', { name: 'Revoke Agent' }));
  expect(screen.getByRole('alert').textContent).toMatch(/Revoke .Agent/);
  expect(fetchMock.mock.calls.some((c) => (c[1] as { method?: string })?.method === 'DELETE')).toBe(
    false,
  );
  links = [{ ...LINK, revokedAt: '2026-06-01T00:00:00.000Z' }];
  fireEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        (c) =>
          (c[1] as { method?: string })?.method === 'DELETE' &&
          String(c[0]).endsWith('/api/trips/t1/links/l1'),
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke Agent' })).toBeNull());
});
