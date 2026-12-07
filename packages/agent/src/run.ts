// The CLI layer: pick the command, load the trip, print JSON. No filesystem or network access
// except through `deps`, so tests can run it with a mock fetch and a fake writer.

import type { FetchLike } from '@planfully/shared';
import {
  attachmentCmd,
  dayCmd,
  eventCmd,
  eventsCmd,
  gapsCmd,
  nextCmd,
  summary,
  weatherCmd,
  type Ctx,
} from './commands';
import { writeCmd } from './write';
import { CliError, usageError } from './errors';
import { help } from './help';
import { loadTrip, type Trip } from './load';
import type { Json } from './compact';
import { redact, registerSecret, safeMessage } from './redact';
import { resolveAccess } from './access';

export type Deps = {
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  readFile: (path: string) => Promise<Uint8Array>;
  now: () => number;
};

export const COMMANDS = [
  'help',
  'summary',
  'events',
  'event',
  'day',
  'next',
  'gaps',
  'weather',
  'attachment',
  'add',
  'edit',
  'cancel',
  'delete',
  'restore',
  'attach',
];

const looksLikeUrl = (s: string) => /^https?:\/\//i.test(s);

/** Prints a JSON error on stderr, redacted. Exported for the top-level crash handlers. */
export function printError(deps: Pick<Deps, 'stderr'>, e: unknown): number {
  const code = e instanceof CliError ? e.code : 'internal';
  const message = e instanceof CliError ? e.message : `Unexpected error: ${safeMessage(e)}`;
  deps.stderr(redact(JSON.stringify({ error: message, code })) + '\n');
  return e instanceof CliError ? e.exit : 1;
}

/**
 * Runs one command against a loaded trip. Shared by the CLI and the MCP server (mcp.ts), so
 * both produce the same JSON from the same argv-style `args`. `command` is not `help`.
 */
export async function dispatch(
  command: string,
  trip: Trip,
  args: string[],
  ctx: Ctx,
): Promise<Json> {
  switch (command) {
    case 'summary':
      return summary(trip);
    case 'events':
      return eventsCmd(trip, args);
    case 'event':
      return eventCmd(trip, args);
    case 'day':
      return dayCmd(trip, args);
    case 'next':
      return nextCmd(trip, args, ctx);
    case 'gaps':
      return gapsCmd(trip, args);
    case 'weather':
      return await weatherCmd(trip, args, ctx);
    case 'attachment':
      return await attachmentCmd(trip, args, ctx);
    default:
      return await writeCmd(command, trip, args, ctx);
  }
}

export async function run(argv: string[], deps: Deps): Promise<number> {
  try {
    const args = [...argv];
    let urlArg: string | undefined;
    if (args[0] !== undefined && looksLikeUrl(args[0])) urlArg = args.shift();
    else urlArg = deps.env['PLANFULLY_TRIP_URL'];
    // Register before anything can fail, so no error message can carry the key.
    for (const a of [...argv, deps.env['PLANFULLY_TRIP_URL'] ?? '']) {
      const hash = a.indexOf('#');
      if (hash >= 0) registerSecret(a.slice(hash + 1));
    }

    const command = args.shift();
    if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
      deps.stdout(JSON.stringify(help()) + '\n');
      return 0;
    }
    if (!COMMANDS.includes(command)) {
      throw usageError(`Unknown command "${command}". Commands: ${COMMANDS.join(', ')}. Run: help`);
    }
    if (!urlArg) {
      throw usageError(
        'No trip URL. Pass it as the first argument ("https://host/t/<id>#<key>") or set PLANFULLY_TRIP_URL.',
      );
    }
    const ctx: Ctx = {
      fetch: deps.fetch,
      now: deps.now,
      writeFile: deps.writeFile,
      readFile: deps.readFile,
    };
    const trip = await loadTrip(await resolveAccess(urlArg, ctx.fetch), ctx.fetch);

    const out = await dispatch(command, trip, args, ctx);
    deps.stdout(redact(JSON.stringify(out)) + '\n');
    return 0;
  } catch (e) {
    return printError(deps, e);
  }
}
