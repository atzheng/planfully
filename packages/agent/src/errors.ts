/** An error with a stable code; printed as JSON `{ error, code }` on stderr. */
export class CliError extends Error {
  readonly code: string;
  /** Process exit code: 2 for usage mistakes, 1 for everything else. */
  readonly exit: number;
  constructor(code: string, message: string, exit = 1) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exit = exit;
  }
}

export const usageError = (message: string) => new CliError('usage', message, 2);

/** Links can be made without attachment access; refuse before any request or file read. */
export function assertAttachmentsAllowed(trip: { allowAttachments: boolean }): void {
  if (!trip.allowAttachments) {
    throw new CliError('unauthorized', 'This link does not allow attachments.');
  }
}
