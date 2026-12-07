// What the current access may do (CONTRACTS.md section 11). Pure, so the UI gates on one place.

import type { TripRole } from '@planfully/shared';
import { useTrip } from './store';

export type Capabilities = {
  /** Add, edit, delete, attach, add receipt, change trip settings. */
  canWrite: boolean;
  /** Upload files (needs write and a link that allows attachments). */
  canUpload: boolean;
  /** Open or download attachments (and the original email). */
  canOpenAttachments: boolean;
  /** The trip email address and allowed-senders list are part of the trip data we were sent. */
  canSeeTripEmail: boolean;
  /** Link access that cannot write. */
  readOnly: boolean;
};

export const READ_ONLY_MESSAGE = 'This link is view-only.';

/** Unknown role (not loaded yet) fails closed for writing; nothing renders before then anyway. */
export function capabilities(role: TripRole | null, allowAttachments: boolean): Capabilities {
  const canWrite = role === 'owner' || role === 'write';
  return {
    canWrite,
    canUpload: canWrite && (role === 'owner' || allowAttachments),
    canOpenAttachments: role === 'owner' || allowAttachments,
    canSeeTripEmail: role !== 'read',
    readOnly: role === 'read',
  };
}

/** Thrown by write actions on a read link. */
export class ReadOnlyError extends Error {
  constructor() {
    super(READ_ONLY_MESSAGE);
    this.name = 'ReadOnlyError';
  }
}

export function useCapabilities(): Capabilities {
  const role = useTrip((s) => s.role);
  const allowAttachments = useTrip((s) => s.allowAttachments);
  return capabilities(role, allowAttachments);
}
