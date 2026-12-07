import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import type { LinkRole, TripLink } from '@planfully/shared';
import { ApiError, createLink, listLinks, revokeLink } from '../lib/api';
import { useTrip } from '../trip/store';
import {
  buildLink,
  expiryFor,
  labelError,
  linkStatus,
  type LinkExpiry,
  type LinkStatus,
} from '../trip/links';
import { Badge, type BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import styles from './LinksSection.module.css';

const STATUS_TONE: Record<LinkStatus, BadgeTone> = {
  active: 'success',
  expired: 'warning',
  revoked: 'danger',
};
const ROLE_LABEL: Record<LinkRole, string> = { read: 'Read only', write: 'Read and write' };

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function createError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409)
      return 'This trip already has 50 active links. Revoke one you no longer need, then try again.';
    return `The server rejected the link: ${err.message}`;
  }
  return 'Could not reach the server. Check your connection and try again.';
}

function LinkRow({ link, now, onRevoked }: { link: TripLink; now: Date; onRevoked: () => void }) {
  const { tripId = '' } = useParams();
  const accessToken = useTrip((s) => s.keys?.accessToken);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = linkStatus(link, now);

  async function revoke() {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      await revokeLink({ tripId, accessToken }, link.linkId);
      setConfirming(false);
      onRevoked();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `Could not revoke: ${err.message}`
          : 'Could not reach the server. The link is not revoked yet; try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.item} data-status={status}>
      <div className={styles.itemHead}>
        <span className={styles.itemLabel}>{link.label}</span>
        <Badge tone={STATUS_TONE[status]}>{status}</Badge>
      </div>
      <p className={styles.meta}>
        {ROLE_LABEL[link.role]} &middot;{' '}
        {link.allowAttachments ? 'attachments on' : 'no attachments'}
      </p>
      <p className={styles.meta}>
        Created {fmtDate(link.createdAt)} &middot;{' '}
        {link.expiresAt ? `expires ${fmtDate(link.expiresAt)}` : 'never expires'}
        {link.revokedAt ? ` · revoked ${fmtDate(link.revokedAt)}` : ''}
      </p>
      {status === 'active' &&
        (confirming ? (
          <div className={styles.confirm} role="alert">
            <span>
              Revoke &ldquo;{link.label}&rdquo;? It stops working for everyone who has it. Anyone
              who already opened it may have kept the data.
            </span>
            <Button variant="danger" disabled={busy} onClick={() => void revoke()}>
              {busy ? 'Revoking...' : 'Revoke link'}
            </Button>
            <Button disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            className={styles.revoke}
            aria-label={`Revoke ${link.label}`}
            onClick={() => setConfirming(true)}
          >
            Revoke
          </Button>
        ))}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </li>
  );
}

function NewLinkNotice({ url, onClose }: { url: string; onClose: () => void }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function doCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }
  return (
    <div className={styles.created} role="status" aria-label="New link">
      <strong>Link created.</strong>
      <code className={styles.url} data-testid="new-link-url">
        {url}
      </code>
      <p className={styles.meta}>
        This is the only time the link is shown. Planfully does not keep it and cannot show it
        again, so copy it now. If you lose it, revoke the link and create another.
      </p>
      {copy === 'failed' && (
        <p role="alert" className={styles.error}>
          Could not copy automatically. Select the link and copy it by hand.
        </p>
      )}
      <div className={styles.actions}>
        <Button variant="primary" onClick={() => void doCopy()}>
          {copy === 'copied' ? 'Copied' : 'Copy link'}
        </Button>
        <Button onClick={onClose}>Done</Button>
      </div>
    </div>
  );
}

function CreateForm({ onCreated }: { onCreated: (url: string) => void }) {
  const { tripId = '' } = useParams();
  const keys = useTrip((s) => s.keys);
  const [label, setLabel] = useState('');
  const [role, setRole] = useState<LinkRole>('read');
  const [expiry, setExpiry] = useState<LinkExpiry>('30d');
  const [attachments, setAttachments] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const invalid = touched ? labelError(label) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (labelError(label) || !keys) return;
    setBusy(true);
    setError(null);
    try {
      const { request, url } = await buildLink(
        tripId,
        {
          role,
          label,
          expiresAt: expiryFor(expiry, new Date()),
          allowAttachments: attachments,
        },
        keys.privateKey,
      );
      await createLink({ tripId, accessToken: keys.accessToken }, request);
      setLabel('');
      setTouched(false);
      onCreated(url);
    } catch (err) {
      setError(createError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <h3 className={styles.h3}>Create a link</h3>
      <Field label="Label" error={invalid}>
        {(p) => (
          <Input
            {...p}
            maxLength={80}
            placeholder="e.g. Travel agent, Mum"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        )}
      </Field>
      <div className={styles.group}>
        <span className={styles.groupLabel}>Access</span>
        <SegmentedControl<LinkRole>
          label="Access"
          value={role}
          onChange={setRole}
          options={[
            { value: 'read', label: 'Read only' },
            { value: 'write', label: 'Read and write' },
          ]}
        />
      </div>
      <div className={styles.group}>
        <span className={styles.groupLabel}>Expires</span>
        <SegmentedControl<LinkExpiry>
          label="Expires"
          value={expiry}
          onChange={setExpiry}
          options={[
            { value: '7d', label: '7 days' },
            { value: '30d', label: '30 days' },
            { value: 'never', label: 'Never' },
          ]}
        />
      </div>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={attachments}
          onChange={(e) => setAttachments(e.target.checked)}
        />
        <span>Allow attachments (downloads, and uploads for read and write links)</span>
      </label>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy || !keys}>
          {busy ? 'Creating...' : 'Create link'}
        </Button>
      </div>
    </form>
  );
}

/** Owner only. Lists, creates and revokes extra links to the trip. */
export function LinksSection() {
  const { tripId = '' } = useParams();
  const role = useTrip((s) => s.role);
  const status = useTrip((s) => s.status);
  const accessToken = useTrip((s) => s.keys?.accessToken);
  const visible = role === 'owner' && status === 'ready';

  const [links, setLinks] = useState<TripLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The one-time URL. Held only until the notice is closed.
  const [newUrl, setNewUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken) return;
    try {
      setLinks((await listLinks({ tripId, accessToken })).links);
      setLoadError(null);
    } catch (err) {
      setLoadError(
        err instanceof ApiError
          ? `Could not load links: ${err.message}`
          : 'Could not reach the server to load links.',
      );
    }
  }, [tripId, accessToken]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // Leaving the page (or losing owner status) drops the secret.
  useEffect(() => () => setNewUrl(null), []);

  if (!visible) return null;
  const now = new Date();

  return (
    <section className={styles.section} aria-labelledby="links-h">
      <h2 id="links-h" className={styles.h2}>
        Links
      </h2>
      <p className={styles.note}>
        Share the trip without sharing the owner link. Give an agent a read-only link: if it leaks
        or misbehaves, revoke just that one.
      </p>
      <p className={styles.note}>
        Revoking a link stops all future access through Planfully, but it cannot recall what was
        already downloaded: anyone who opened the link while it worked may have kept the data. A
        leaked owner link cannot be revoked.
      </p>

      {newUrl && <NewLinkNotice url={newUrl} onClose={() => setNewUrl(null)} />}

      {loadError && (
        <p role="alert" className={styles.error}>
          {loadError}{' '}
          <Button size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </p>
      )}
      {links && links.length === 0 && <p className={styles.meta}>No extra links yet.</p>}
      {links && links.length > 0 && (
        <ul className={styles.list} aria-label="Links">
          {links.map((l) => (
            <LinkRow key={l.linkId} link={l} now={now} onRevoked={() => void load()} />
          ))}
        </ul>
      )}

      <CreateForm
        onCreated={(url) => {
          setNewUrl(url);
          void load();
        }}
      />
    </section>
  );
}
