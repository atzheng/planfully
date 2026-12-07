// Fail (non-zero) if the built web output lacks the agent tarball named in the pack manifest.
import { existsSync, readFileSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const manifest = JSON.parse(readFileSync(resolve(root, 'dist/pack/manifest.json'), 'utf8'));
const served = resolve(root, '../web/dist/agent', manifest.file);
if (!existsSync(served)) {
  console.error(`agent: ${served} is missing from the web build; refusing to deploy`);
  process.exit(1);
}
console.log(`agent: ${manifest.file} present in web/dist/agent`);
