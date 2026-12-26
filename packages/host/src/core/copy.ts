/**
 * Shared pure artifact copy and sanitization logic for hosted backends (Cloudflare Durable Objects and Node host).
 *
 * Platform-neutral (no Node built-ins): streams verified files from a {@link CopySource} to a {@link CopyTarget},
 * rewriting `.artifact.json`, `doc/doc.json`, `sheet/sheet.json` and asset records (`_blobs/<id>.json`) while stripping
 * comments, history, the Dev panel's notes with the pictures only they use, sharing grants, asset uploader claims, runtime permissions, and ephemeral/per-user state.
 */

import { archiveIncludes, devNotePhotoIds, isDevNotesPath, isHostedFileCopyType, isTasksPath, uploadIdOfPath, type LinkFile } from '@openartifactsai/protocol';
import { sha256Hex } from './crypto.ts';
import { httpError } from './http.ts';

export const HOSTED_COPY_MAX_FILES = 500;
export const HOSTED_COPY_MAX_BYTES = 128 * 1024 * 1024;
export const HOSTED_COPY_MAX_FILE_BYTES = 16 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface CopySource {
  manifest(): Promise<Record<string, LinkFile>>;
  readFile(path: string): Promise<{ bytes: Uint8Array; etag: string } | null>;
}

export interface CopyTarget {
  seed(files: AsyncIterable<[string, Uint8Array | string]>): Promise<void>;
  manifest(): Promise<Record<string, LinkFile>>;
  rollback(): Promise<void>;
}

export interface CopyArtifactInput {
  id: string;
  title: string;
  type: string;
  source: CopySource;
  target: CopyTarget;
  now?: () => Date;
  maxFiles?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const folded = (path: string): string => path.normalize('NFC').toLowerCase();

/** Returns why a path is structurally unsafe for artifact copy, or null when syntactically safe. */
export function copyPathSafetyError(path: string): string | null {
  if (!path || path.length > 1024) return 'is empty or too long';
  if (path.includes('\\') || path.includes('\0') || path.startsWith('/')) return 'is not a relative path with forward slashes';
  const steps = path.split('/');
  if (steps.some((step) => step === '' || step === '.' || step === '..')) return 'climbs out of the folder or has empty steps';
  return null;
}

/**
 * Whether a syntactically safe path is runtime/metadata/ephemeral state excluded from copies.
 * Comments, tasks, history, the owner's Dev panel notes, local agent channels, sharing grants, and ephemeral/per-user db/doc files are never copied.
 */
export function isSkippedCopyPath(path: string): boolean {
  const lower = folded(path);
  if (lower === '.artifact.json' || lower === 'comments.json' || lower === '.sharing.json') return true;
  if (lower === 'history' || lower.startsWith('history/')) return true;
  if (lower === '_agent' || lower.startsWith('_agent/')) return true;
  if (lower === 'db/board/timer.json' || lower.startsWith('db/board/claim-')) return true;
  if (isTasksPath(lower)) return true;
  if (isDevNotesPath(lower)) return true;
  if (lower === 'db/data' || lower.startsWith('db/data/')) return true;
  if (lower === 'doc/history' || lower.startsWith('doc/history/')) return true;
  if (lower === 'doc/tabs/.deleted' || lower.startsWith('doc/tabs/.deleted/')) return true;
  if (lower === 'doc/.people.json' || lower === 'doc/.write.lock') return true;
  return false;
}

/**
 * Validates a non-skipped path against traversal and archive path rules (explicitly allowing `db/**`, `_blobs/**`,
 * `doc/**`, `sheet/**`, `project/**`, and static root files without rejecting `serverWrittenPath`).
 */
export function copyPathRefusal(path: string): string | null {
  const syntax = copyPathSafetyError(path);
  if (syntax) return syntax;
  if (!archiveIncludes(path) || !archiveIncludes(folded(path))) return 'is not a path an artifact archive carries';
  return null;
}

/**
 * Rebuilds `.artifact.json` cleanly, preserving `typeUid` and `typeSource` and resetting `page` capabilities to `{}` (but
 * for `comments: false`, which grants nothing: comments its owner turned off stay off in the copy).
 */
export function rewriteCopyArtifactMarker(input: {
  id: string;
  title: string;
  type: string;
  sourceMarker: Record<string, unknown>;
}): Record<string, unknown> {
  const typeUid = typeof input.sourceMarker.typeUid === 'string' && input.sourceMarker.typeUid.trim() ? input.sourceMarker.typeUid.trim() : undefined;
  const typeSource = typeof input.sourceMarker.typeSource === 'string' && input.sourceMarker.typeSource.trim() ? input.sourceMarker.typeSource.trim() : undefined;
  const declared = input.sourceMarker.capabilities;
  return {
    type: input.type,
    id: input.id,
    title: input.title,
    release: null,
    ...(input.type === 'page' ? { capabilities: isRecord(declared) && declared.comments === false ? { comments: false } : {} } : {}),
    ...(typeUid ? { typeUid } : {}),
    ...(typeSource ? { typeSource } : {}),
  };
}

/** Rewrites `doc/doc.json` with a fresh UUID, `name: title`, fresh timestamps, and stripped `deleted`/`locked` flags. */
export function rewriteDocManifestBytes(bytes: Uint8Array, title: string, now: Date): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    throw httpError('invalid_argument', 'Source doc/doc.json is not valid JSON.', { status: 400 });
  }
  if (!isRecord(parsed)) throw httpError('invalid_argument', 'Source doc/doc.json must be an object.', { status: 400 });
  const { deleted: _deleted, locked: _locked, ...rest } = parsed;
  const timestamp = now.toISOString();
  const rewritten = {
    ...rest,
    id: crypto.randomUUID(),
    name: title,
    created: timestamp,
    updated: timestamp,
  };
  return encoder.encode(`${JSON.stringify(rewritten)}\n`);
}

/** Rewrites `sheet/sheet.json` with a fresh UUID, updated `createdAt`, and `title`. */
export function rewriteSheetManifestBytes(bytes: Uint8Array, title: string, now: Date): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    throw httpError('invalid_argument', 'Source sheet/sheet.json is not valid JSON.', { status: 400 });
  }
  if (!isRecord(parsed)) throw httpError('invalid_argument', 'Source sheet/sheet.json must be an object.', { status: 400 });
  const rewritten = {
    ...parsed,
    id: crypto.randomUUID(),
    createdAt: now.toISOString(),
    title,
  };
  return encoder.encode(`${JSON.stringify(rewritten, null, 2)}\n`);
}

/** An asset record beside its content-addressed bytes (`_blobs/<32 hex>.json`, the assets capability's sidecar). */
const BLOB_RECORD = /^_blobs\/[0-9a-f]{32}\.json$/;

/**
 * Rewrites an asset record without its uploader claims (`uploaders`, and the older single `uploader`): a claim names a
 * person of the source artifact and lets them list and delete that asset as their own, an authorization identity a copy
 * never carries. A record with no claim is the owner's, so the copy's owner holds every asset. Everything else (media
 * type, size, creation time) is kept, and so are the asset's id and bytes, which its content addresses. A record with no
 * claim, or one that is not a JSON object (the assets capability reads it as no asset), is copied byte for byte.
 */
export function rewriteBlobRecordBytes(bytes: Uint8Array): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return bytes;
  }
  if (!isRecord(parsed) || (!('uploaders' in parsed) && !('uploader' in parsed))) return bytes;
  const { uploaders: _uploaders, uploader: _uploader, ...rest } = parsed;
  return encoder.encode(`${JSON.stringify(rest)}\n`);
}

/** What a copy carries of `manifest`, without the uploads in `left` ({@link noteOnlyUploads}). */
function portableEntries(manifest: Record<string, LinkFile>, left: ReadonlySet<string> = new Set()): Array<[string, LinkFile]> {
  const entries: Array<[string, LinkFile]> = [];
  for (const [path, file] of Object.entries(manifest)) {
    const syntax = copyPathSafetyError(path);
    if (syntax) throw httpError('invalid_argument', `${path} ${syntax}.`, { status: 400 });
    if (isSkippedCopyPath(path) || left.has(uploadIdOfPath(path) ?? '')) continue;
    const problem = copyPathRefusal(path);
    if (problem) throw httpError('invalid_argument', `${path} ${problem}.`, { status: 400 });
    entries.push([path, file]);
  }
  return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The uploads that only the Dev panel's notes use: those the notes of `manifest` name, minus any whose id a file that
 * is copied holds too (the page shows that picture itself). Reads the copied files only when a note has a picture.
 */
async function noteOnlyUploads(source: CopySource, manifest: Record<string, LinkFile>, maxFileBytes: number): Promise<Set<string>> {
  const ids = new Set<string>();
  const textOf = async (path: string): Promise<string> => {
    const file = manifest[path]!.size > maxFileBytes ? null : await source.readFile(path);
    return file ? decoder.decode(file.bytes) : '';
  };
  for (const path of Object.keys(manifest)) if (isDevNotesPath(path)) for (const id of devNotePhotoIds(await textOf(path))) ids.add(id);
  for (const [path] of ids.size ? portableEntries(manifest) : []) {
    if (!ids.size) break;
    if (uploadIdOfPath(path)) continue;
    const text = await textOf(path);
    for (const id of ids) if (text.includes(id)) ids.delete(id);
  }
  return ids;
}

function manifestSignature(entries: ReadonlyArray<readonly [string, { etag: string; size: number }]>): string {
  return JSON.stringify([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, file]) => [path, file.etag, file.size]));
}

/**
 * Copies a file-backed artifact from `source` to `target` with full sanitization, SHA-256 verification,
 * concurrent-write conflict detection (`409`), and rollback cleanup if destination verification fails.
 */
export async function copyArtifactFiles(input: CopyArtifactInput): Promise<{ files: number; bytes: number }> {
  const { id, title, type, source, target } = input;
  if (!isHostedFileCopyType(type)) throw httpError('unsupported', 'This host does not offer file-backed copying for this type.');
  const now = input.now ?? (() => new Date());
  const maxFiles = input.maxFiles ?? HOSTED_COPY_MAX_FILES;
  const maxTotalBytes = input.maxTotalBytes ?? HOSTED_COPY_MAX_BYTES;
  const maxFileBytes = input.maxFileBytes ?? HOSTED_COPY_MAX_FILE_BYTES;

  const before = await source.manifest();
  const left = await noteOnlyUploads(source, before, maxFileBytes);
  const entries = portableEntries(before, left);
  const marker = await source.readFile('.artifact.json');
  let parsedMarker: unknown = null;
  if (marker) {
    try {
      parsedMarker = JSON.parse(decoder.decode(marker.bytes));
    } catch {
      parsedMarker = null;
    }
  }
  if (
    !marker ||
    marker.etag !== before['.artifact.json']?.etag ||
    (await sha256Hex(marker.bytes)) !== marker.etag ||
    !isRecord(parsedMarker) ||
    parsedMarker.type !== type
  ) {
    throw httpError('conflict', 'The source is no longer a stable artifact of the expected type.', { status: 409 });
  }
  if (type === 'page' && !entries.some(([path]) => path === 'index.html')) {
    throw httpError('invalid_argument', 'The Page has no index.html.', { status: 400 });
  }

  const totalSourceBytes = entries.reduce((sum, [, file]) => sum + file.size, 0);
  if (entries.length > maxFiles || totalSourceBytes > maxTotalBytes || entries.some(([, file]) => file.size > maxFileBytes)) {
    throw httpError('too_large', 'Artifact copy supports at most 500 files, 128 MiB total and 16 MiB per file.', { status: 413 });
  }

  const rewrittenMarker = encoder.encode(`${JSON.stringify(rewriteCopyArtifactMarker({ id, title, type, sourceMarker: parsedMarker }), null, 2)}\n`);
  const expectedMarker = { etag: await sha256Hex(rewrittenMarker), size: rewrittenMarker.byteLength };
  const expectedDest: Array<[string, { etag: string; size: number }]> = [];
  let copiedBytes = 0;

  let seeded = false;
  try {
    const files = async function* (): AsyncGenerator<[string, Uint8Array | string]> {
      yield ['.artifact.json', rewrittenMarker];
      for (const [path, expected] of entries) {
        const file = await source.readFile(path);
        if (!file || file.etag !== expected.etag || file.bytes.byteLength !== expected.size || (await sha256Hex(file.bytes)) !== expected.etag) {
          throw httpError('conflict', `The source changed while copying ${path}.`, { status: 409 });
        }
        const lower = folded(path);
        if (lower === 'doc/doc.json') {
          const out = rewriteDocManifestBytes(file.bytes, title, now());
          expectedDest.push([path, { etag: await sha256Hex(out), size: out.byteLength }]);
          copiedBytes += out.byteLength;
          yield [path, out];
        } else if (lower === 'sheet/sheet.json') {
          const out = rewriteSheetManifestBytes(file.bytes, title, now());
          expectedDest.push([path, { etag: await sha256Hex(out), size: out.byteLength }]);
          copiedBytes += out.byteLength;
          yield [path, out];
        } else if (BLOB_RECORD.test(path)) {
          const out = rewriteBlobRecordBytes(file.bytes);
          expectedDest.push([path, { etag: out === file.bytes ? expected.etag : await sha256Hex(out), size: out.byteLength }]);
          copiedBytes += out.byteLength;
          yield [path, out];
        } else {
          expectedDest.push([path, { etag: expected.etag, size: expected.size }]);
          copiedBytes += file.bytes.byteLength;
          yield [path, file.bytes];
        }
      }
      const after = await source.manifest();
      if (manifestSignature(portableEntries(after, left)) !== manifestSignature(entries) || after['.artifact.json']?.etag !== before['.artifact.json']?.etag) {
        throw httpError('conflict', 'The source changed during copy. No copy was published.', { status: 409 });
      }
    };

    await target.seed(files());
    seeded = true;
    const copied = await target.manifest();
    const copiedMarker = copied['.artifact.json'];
    if (
      !copiedMarker ||
      copiedMarker.etag !== expectedMarker.etag ||
      copiedMarker.size !== expectedMarker.size ||
      manifestSignature(portableEntries(copied)) !== manifestSignature(expectedDest)
    ) {
      throw httpError('conflict', 'The copied content did not verify.', { status: 409 });
    }
    return { files: entries.length, bytes: copiedBytes };
  } catch (error) {
    if (seeded) await target.rollback().catch(() => undefined);
    throw error;
  }
}
