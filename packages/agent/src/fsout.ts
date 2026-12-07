import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MAX_UPLOAD_BYTES } from '@planfully/shared';
import { CliError, usageError } from './errors';

/** Writes the decrypted attachment: owner-only (0o600); a directory or unwritable path is a usage error. */
export async function writeOutFile(path: string, bytes: Uint8Array): Promise<void> {
  const isDir = await stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );
  if (isDir) throw usageError(`--out ${path} is a directory; give a file path.`);
  await mkdir(dirname(path), { recursive: true }).catch(() => undefined);
  try {
    await writeFile(path, bytes, { mode: 0o600 });
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'error';
    throw usageError(`Cannot write --out ${path} (${code}).`);
  }
}

/** Reads a file to attach; anything but a readable regular file is a usage error. */
export async function readInFile(path: string): Promise<Uint8Array> {
  try {
    const s = await stat(path);
    if (!s.isFile()) throw usageError(`${path} is not a regular file.`);
    if (s.size > MAX_UPLOAD_BYTES)
      throw usageError(`${path} is larger than 25 MB and cannot be attached.`);
    return new Uint8Array(await readFile(path));
  } catch (e) {
    if (e instanceof CliError) throw e;
    const code = (e as { code?: string }).code ?? 'error';
    throw usageError(`Cannot read ${path} (${code}).`);
  }
}
