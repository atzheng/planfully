#!/usr/bin/env node
// Entry point: ESM, no dynamic requires, so it can be bundled into a single file.

import { writeFile } from 'node:fs/promises';
import { printError, run } from './run';

const io = {
  stdout: (s: string) => void process.stdout.write(s),
  stderr: (s: string) => void process.stderr.write(s),
};

// Crashes print a redacted one-line JSON error, never a stack trace (which could hold the key).
const crash = (e: unknown) => {
  process.exitCode = printError(io, e);
  process.exit();
};
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

process.exitCode = await run(process.argv.slice(2), {
  ...io,
  env: process.env,
  writeFile: (path, bytes) => writeFile(path, bytes),
  now: () => Date.now(),
});
