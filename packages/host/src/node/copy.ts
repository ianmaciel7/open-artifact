/**
 * Node host artifact copy over {@link copyArtifactFiles}, keeping parity with Cloudflare's `ArtifactRoom.copyPageFrom`.
 */

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isHostedFileCopyType, isHostedNonPageNativeCopyType } from '@openartifactsai/protocol';
import { copyArtifactFiles } from '../core/copy.ts';
import { httpError } from '../core/http.ts';
import type { ArtifactFiles } from '../core/link/services.ts';
import type { HostRooms } from './rooms.ts';

/** Copies a file-backed artifact into an unpublished destination folder on the Node host. */
export async function copyArtifactFolder(input: {
  rooms: Pick<HostRooms, 'rootOf'>;
  files: ArtifactFiles;
  source: string;
  id: string;
  title: string;
  type: string;
  pages?: boolean;
}): Promise<{ files: number; bytes: number }> {
  const { rooms, files, source, id, title, type } = input;
  if (!isHostedFileCopyType(type) || (!isHostedNonPageNativeCopyType(type) && !input.pages)) {
    throw httpError('unsupported', 'This host does not offer file-backed copying for this type.');
  }
  const destRoot = rooms.rootOf(id);
  if (await lstat(destRoot).then(() => true, () => false)) {
    throw httpError('conflict', `Artifact ${id} has a folder already.`, { status: 409 });
  }
  return copyArtifactFiles({
    id,
    title,
    type,
    source: {
      manifest: () => files.manifest(source),
      readFile: (path) => files.read(source, path),
    },
    target: {
      async seed(entries) {
        if (await lstat(destRoot).then(() => true, () => false)) {
          throw httpError('conflict', `Artifact ${id} has a folder already.`, { status: 409 });
        }
        await mkdir(dirname(destRoot), { recursive: true });
        const temp = join(dirname(destRoot), `.copy.${id}.${randomBytes(6).toString('hex')}.tmp`);
        await mkdir(temp, { recursive: true, mode: 0o700 });
        try {
          for await (const [relPath, content] of entries) {
            const file = resolve(temp, ...relPath.split('/'));
            const rel = relative(temp, file);
            if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
              throw httpError('invalid_argument', `Not a path in an artifact: ${relPath}`);
            }
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, content);
          }
          if (await lstat(destRoot).then(() => true, () => false)) {
            throw httpError('conflict', `Artifact ${id} has a folder already.`, { status: 409 });
          }
          await rename(temp, destRoot);
        } catch (error) {
          await rm(temp, { recursive: true, force: true });
          throw error;
        }
      },
      manifest: () => files.manifest(id),
      async rollback() {
        await rm(destRoot, { recursive: true, force: true });
      },
    },
  });
}
