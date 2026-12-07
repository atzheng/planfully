// Bundle the CLI into one ESM file and pack it as a content-hashed tarball.
//
//   pnpm --filter @planfully/agent run pack
//
// Outputs:
//   dist/pack/manifest.json            { file, path, hash, bytes } (read by the page/llms.txt build)
//   dist/pack/planfully-agent-<hash>.tgz
//   ../web/dist/agent/<same tgz>       only if the web build output exists, so the Worker serves it
// Run it after `vite build` (which empties web/dist). It is idempotent.

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import console from 'node:console';
import process from 'node:process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const outDir = join(root, 'dist/pack');
const webDist = resolve(root, '../web/dist');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const stage = join(tmpdir(), `planfully-stage-${process.pid}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'bin'), { recursive: true });

await build({
  entryPoints: [join(root, 'src/cli.ts')],
  outfile: join(stage, 'bin/planfully-agent.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  minify: false,
  legalComments: 'none',
  // Some CJS deps may use require(); give the ESM bundle one.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'warning',
});

const pkg = {
  name: 'planfully-agent',
  version: '0.0.0',
  description: 'Read a Planfully trip from its URL',
  type: 'module',
  bin: { 'planfully-agent': './bin/planfully-agent.mjs' },
  engines: { node: '>=20' },
  license: 'UNLICENSED',
};
writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

const hash = createHash('sha256')
  .update(readFileSync(join(stage, 'bin/planfully-agent.mjs')))
  .update(readFileSync(join(stage, 'package.json')))
  .digest('hex')
  .slice(0, 12);
const file = `planfully-agent-${hash}.tgz`;

// npm pack writes <name>-<version>.tgz; run it from a temp cwd so nothing lands in the repo.
const packDir = join(tmpdir(), `planfully-pack-${process.pid}`);
mkdirSync(packDir, { recursive: true });
const packed = JSON.parse(
  execFileSync('npm', ['pack', stage, '--json', '--pack-destination', packDir], {
    encoding: 'utf8',
    cwd: packDir,
  }),
)[0].filename;
copyFileSync(join(packDir, packed), join(outDir, file));
rmSync(packDir, { recursive: true, force: true });
rmSync(stage, { recursive: true, force: true });

const bytes = statSync(join(outDir, file)).size;
const manifest = { file, path: `/agent/${file}`, hash, bytes };
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

if (existsSync(webDist)) {
  const dest = join(webDist, 'agent');
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(outDir, file), join(dest, file));
  console.log(`agent: ${file} (${bytes} bytes) -> web/dist/agent/`);
} else {
  console.log(`agent: ${file} (${bytes} bytes); web/dist missing, not copied`);
}
