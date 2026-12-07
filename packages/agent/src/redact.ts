// The trip secret must never reach stdout, stderr, a request or a file. Anything printed as an
// error goes through redact(), which replaces every registered secret (and its URL-encoded form).

const secrets = new Set<string>();

/** Register a value that must never be printed. Short values are ignored (nothing to protect). */
export function registerSecret(s: string | undefined): void {
  if (!s || s.length < 8) return;
  secrets.add(s);
  secrets.add(encodeURIComponent(s));
}

export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('[redacted]');
  return out;
}

/** The message of any thrown value, redacted. Stack traces are never printed. */
export function safeMessage(e: unknown): string {
  return redact(e instanceof Error ? e.message : String(e));
}
