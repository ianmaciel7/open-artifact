/**
 * The whole artifact folder as one .zip (`archive <dir> [--out file.zip]`),
 * to back it up, move it to another computer or send it to someone:
 * unzipped anywhere, it opens again with `open <folder>`. Node built-ins only.
 *
 * What goes in the zip and how it is written (`archiveKeeps`, `archiveEntries`, `writeZip`, `sendArchive`) is in
 * `@openartifactsai/server-sdk/zip`, shared with frame-host and the daemon, and re-exported here; the import of an
 * artifact archive, which knows the artifact types, stays here.
 */

import { existsSync, statSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  archiveFileName,
  archiveKeeps,
  checkZip,
  foldedName,
  isUnixRegularFile,
  unpackZipFile,
  writeArchive,
  writeNewFile,
  ZipError,
  zipEntries,
  ZipRefusal,
  type CheckedZipFile,
  type ZipEntry,
} from '@openartifactsai/server-sdk/zip';
import { NATIVE_TAR_FILES, NATIVE_TAR_FILE_BYTES, NATIVE_TAR_PACKED_BYTES, readGzipTar, TarRefusal } from '@openartifactsai/protocol/tar';
import { HttpError } from './http.ts';
import { MAX_FILE_BYTES } from './store.ts';

export {
  archiveEntries,
  archiveFileName,
  archiveKeeps,
  ArchiveNameClash,
  ArchiveTooLarge,
  attachmentHeader,
  checkArchiveNames,
  crc32,
  sendArchive,
  withoutDevNotes,
  writeArchive,
  writeZip,
  type ArchiveEntry,
} from '@openartifactsai/server-sdk/zip';

const MAX_ENTRIES = 0xffff;
const MAX_BYTES = 0xffffffff;

/**
 * `archive <dir> [--out file.zip | folder]`: by default the zip goes beside
 * the artifact folder (in its parent), named by {@link archiveFileName};
 * `--out` an existing folder puts it there under that name.
 */
export async function archiveCommand(root: string, out: string | undefined): Promise<{ file: string; folder: string; files: number; bytes: number }> {
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not a folder.`);
  const where = out ? resolve(out) : dirname(resolve(root));
  const target = existsSync(where) && statSync(where).isDirectory() ? join(where, archiveFileName(root)) : where;
  const { file, files, bytes } = await writeArchive(root, target);
  return { file, folder: basename(resolve(root)), files, bytes };
}

/* -------------------------------------------------------------------------- */
/* Import                                                                     */
/* -------------------------------------------------------------------------- */

/** Caps on what an imported archive may unpack to. */
export interface ImportLimits {
  /** Files, at most. Default 65 535 (what a plain zip holds). */
  maxFiles?: number;
  /** Unpacked bytes of all files together, at most. Default 4 GiB. */
  maxBytes?: number;
  /** Unpacked bytes of any one file, at most; when given it replaces the per-folder defaults ({@link importFileLimit}). */
  maxFileBytes?: number;
}

/** An archive unpacked into an artifact folder. */
export interface ImportedArchive {
  /** The artifact folder (`dest`, resolved). */
  root: string;
  /** Its type, detected from the unpacked folder. */
  type: string;
  files: number;
  bytes: number;
  /** The native TAR's validated top folder; ZIP gives its existing fallback directly to callers. */
  top?: string;
}

/** Largest upload under `_blobs/`, as the type server takes one (the most any type takes: a design's on this computer). */
const IMPORT_MAX_BLOB_BYTES = 200 * 1024 * 1024;
/** Largest other file outside `project/` (history, comments, a sheet's imported workbook of up to 50 MB, a db document). */
const IMPORT_MAX_OTHER_BYTES = 64 * 1024 * 1024;

/**
 * The most one imported file may unpack to: a `project/` file what a page may write ({@link MAX_FILE_BYTES},
 * 16 MB), an upload under `_blobs/` what the server takes (up to 200 MB), anything else 64 MB.
 */
export function importFileLimit(path: string): number {
  if (path.startsWith('project/')) return MAX_FILE_BYTES;
  if (path.startsWith('_blobs/')) return IMPORT_MAX_BLOB_BYTES;
  return IMPORT_MAX_OTHER_BYTES;
}

/** What {@link checkZip} calls the zip in its messages. */
const ARCHIVE_NOUN = 'an artifact archive';

const refuse = (message: string): HttpError => new HttpError(400, 'invalid_archive', message);
const tooLarge = (message: string): HttpError => new HttpError(413, 'too_large', message);

/** A {@link ZipRefusal} as the {@link HttpError} an import throws: 400 `invalid_archive` or 413 `too_large`; anything else as it is. */
function httpRefusal(error: unknown): unknown {
  if (!(error instanceof ZipRefusal)) return error;
  // A message that opens with the noun opens a sentence here.
  const message = error.message.startsWith(ARCHIVE_NOUN) ? `A${error.message.slice(1)}` : error.message;
  return error.code === 'too_large' ? tooLarge(message) : refuse(message);
}

/**
 * What only an artifact archive demands of a file, beyond {@link checkZip}: made on a Unix host with a regular-file
 * mode (as {@link writeZip} writes every entry), and a path the export would carry, as written and folded.
 */
function artifactFile(entry: ZipEntry, path: string): string | null {
  const shown = JSON.stringify(entry.name);
  if (!isUnixRegularFile(entry)) return `${shown} is not a regular file (a folder, a symbolic link or another kind of entry); an artifact archive holds files only.`;
  if (!archiveKeeps(path) || !archiveKeeps(foldedName(path))) return `${shown} is not part of an artifact archive (the agent channel, a dot file, a temp file or junk).`;
  return null;
}

/**
 * Every entry checked, before a byte is unpacked: the count the directory declares against `maxFiles` first, then
 * {@link checkZip} (names, kinds, duplicates, one top folder, local headers and the declared sizes) with
 * {@link artifactFile} as its `accept`.
 */
function checkArchive(bytes: Uint8Array, limits: Required<Omit<ImportLimits, 'maxFileBytes'>> & { maxFileBytes?: number }): CheckedZipFile[] {
  let declared = 0;
  try {
    declared = zipEntries(bytes).declared;
  } catch (error) {
    if (!(error instanceof ZipError)) throw error;
  }
  if (declared > limits.maxFiles) throw tooLarge(`The archive holds ${declared} files, more than ${limits.maxFiles}.`);
  try {
    return checkZip(bytes, {
      noun: ARCHIVE_NOUN,
      maxFiles: limits.maxFiles,
      maxBytes: limits.maxBytes,
      maxFileBytes: limits.maxFileBytes ?? IMPORT_MAX_OTHER_BYTES,
      ...(limits.maxFileBytes === undefined ? { fileLimit: importFileLimit } : {}),
      folders: false,
      accept: artifactFile,
    }).files;
  } catch (error) {
    throw httpRefusal(error);
  }
}

type CheckedNativeTarFile = { path: string; mode: number; data: Uint8Array };

async function checkNativeTar(bytes: Uint8Array, limits: Required<Omit<ImportLimits, 'maxFileBytes'>> & { maxFileBytes?: number }): Promise<{ top: string; files: CheckedNativeTarFile[] }> {
  if (bytes.byteLength > NATIVE_TAR_PACKED_BYTES) throw tooLarge('A native TAR.GZ can be at most 8 MiB packed.');
  const maxFiles = Math.min(limits.maxFiles, NATIVE_TAR_FILES);
  const maxBytes = Math.min(limits.maxBytes, NATIVE_TAR_FILE_BYTES);
  const entries = await readGzipTar(bytes, {
    maxEntries: maxFiles * 2 + 1000,
    maxFiles, maxBytes, maxExpandedBytes: maxBytes + 2 * 1024 * 1024,
  }).catch((error: unknown) => {
    if (error instanceof TarRefusal) throw error.code === 'too_large' ? tooLarge(error.message) : refuse(error.message);
    throw error;
  });
  const paths = new Map<string, { spelling: string; file: boolean }>();
  const explicit = new Set<string>();
  const files: CheckedNativeTarFile[] = [];
  let top: string | undefined;
  for (const { name, directory, mode, bytes: data } of entries) {
    const relative = name.replace(/^(\.\/)+/, '');
    const steps = (directory ? relative.replace(/\/$/, '') : relative).split('/');
    if (steps.some((step) => !step || step === '.' || step === '..' || /[\\:<>"|?*\0-\x1f\x7f]/.test(step) || /[. ]$/.test(step) || /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:[.]|$)/i.test(step))) {
      throw refuse(`${JSON.stringify(name)} is not a portable path inside the TAR.GZ.`);
    }
    if (!directory && steps.length < 2) throw refuse('The TAR.GZ must hold one top-level artifact folder.');
    if (top === undefined) top = steps[0]!;
    else if (top !== steps[0]) throw refuse('The TAR.GZ must hold only one top-level artifact folder.');
    const path = steps.slice(1).join('/');
    if (!path) continue;
    if (!archiveKeeps(path) || !archiveKeeps(foldedName(path))) throw refuse(`${JSON.stringify(name)} is not part of a portable artifact (local data, metadata or temp files).`);
    if (explicit.has(foldedName(path))) throw refuse(`${JSON.stringify(name)} is listed twice in the TAR.GZ.`);
    explicit.add(foldedName(path));
    for (let i = 2; i <= steps.length; i++) {
      const spelling = steps.slice(1, i).join('/');
      const key = foldedName(spelling);
      const file = i === steps.length && !directory;
      const prior = paths.get(key);
      if (prior && (prior.spelling !== spelling || prior.file || file)) throw refuse(`${JSON.stringify(name)} collides with another entry in the TAR.GZ.`);
      paths.set(key, { spelling, file });
    }
    if (directory) continue;
    const cap = limits.maxFileBytes ?? importFileLimit(path);
    if (data.byteLength > cap) throw tooLarge(`${path} unpacks to ${data.byteLength} bytes, more than ${cap}.`);
    files.push({ path, mode: (mode & 0o755) | 0o600, data });
  }
  if (!top || !files.length) throw refuse('The TAR.GZ holds no artifact files.');
  return { top, files };
}

/** `.artifact.json` with `id` in place of the archive's: the shape the daemon writes (`{type, id, release}`), other fields kept. */
/** The `.artifact.json` type of an unpacked folder when it is one of `accepted`, else null. */
async function markerTypeOf(root: string, accepted: readonly string[] | undefined, inspect?: (marker: Record<string, unknown> | null) => void | Promise<void>): Promise<string | null> {
  if (!accepted?.length && !inspect) return null;
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(await readFile(join(root, '.artifact.json'), 'utf8')) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    /* none, or not JSON */
  }
  await inspect?.(parsed);
  return typeof parsed?.type === 'string' && accepted?.includes(parsed.type) ? parsed.type : null;
}

async function stampId(root: string, type: string, id: string): Promise<void> {
  const file = join(root, '.artifact.json');
  let marker: Record<string, unknown> = { type, id, release: null };
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) marker = { ...(parsed as Record<string, unknown>), id };
  } catch {
    /* none, or not JSON: a fresh marker */
  }
  await rm(file, { force: true });
  await writeNewFile(file, Buffer.from(`${JSON.stringify(marker, null, 2)}\n`), 0o644);
}

/**
 * Unpacks an artifact archive (what `sendArchive` writes) into `dest`, which must not exist yet.
 * `id`, when given, is written into the folder's `.artifact.json` in place of the archive's. `markerTypes` names types
 * this server does not run that the caller takes (a hosted site's `page`): a folder whose `.artifact.json` says one is
 * that type; anything else unknown is still refused. `inspectMarker` sees the unpacked `.artifact.json` (or null) first
 * and may refuse it by throwing (a site checks a published type's `typeUid`); what it throws is thrown as it is.
 *
 * The zip may come from anyone, so it must be exactly the shape {@link archiveEntries} and {@link writeZip} make:
 * regular files only (Unix host, regular-file mode), all under one top folder whose name is dropped, every path one
 * the export would carry ({@link archiveKeeps}, so no `_agent/`, `.sharing.json` or other dot file), no `..`,
 * absolute path, backslash or NUL, no name given twice (case and Unicode normalization ignored), not encrypted, and
 * within `limits`: declared sizes are checked first, and each file is inflated no further than it declared, so a
 * size that lies fails. It unpacks into a temp folder beside `dest` that becomes `dest` only once every file is
 * written and the folder is a known artifact type; on any failure the temp folder is removed. Refusals are
 * {@link HttpError}s: 400 `invalid_archive` or `not_artifact`, 409 `exists`, 413 `too_large`.
 */
export async function importArchive(
  bytes: Uint8Array,
  dest: string,
  options: { id?: string; limits?: ImportLimits; markerTypes?: readonly string[]; inspectMarker?: (marker: Record<string, unknown> | null) => void | Promise<void>; tarGzip?: boolean } = {},
): Promise<ImportedArchive> {
  const root = resolve(dest);
  const limits = { maxFiles: options.limits?.maxFiles ?? MAX_ENTRIES, maxBytes: options.limits?.maxBytes ?? MAX_BYTES, ...(options.limits?.maxFileBytes !== undefined ? { maxFileBytes: options.limits.maxFileBytes } : {}) };
  const exists = async (): Promise<boolean> => lstat(root).then(() => true, () => false);
  if (await exists()) throw new HttpError(409, 'exists', `${root} exists already.`);
  if (options.id !== undefined && (typeof options.id !== 'string' || !options.id)) throw new HttpError(400, 'invalid', 'id must be a non-empty string.');
  const tar = options.tarGzip ? await checkNativeTar(bytes, limits) : undefined;
  const entries = tar ? tar.files : checkArchive(bytes, limits);

  await mkdir(dirname(root), { recursive: true });
  const temp = join(dirname(root), `.${basename(root)}.${randomBytes(6).toString('hex')}.import.tmp`);
  await mkdir(temp);
  try {
    let total = 0;
    for (const item of entries) {
      const data = 'data' in item ? item.data : await unpackZipFile(bytes, item);
      total += data.length;
      if (total > limits.maxBytes) throw tooLarge(`The archive unpacks to more than ${limits.maxBytes} bytes.`);
      const file = resolve(temp, ...item.path.split('/'));
      if (!file.startsWith(temp + sep)) throw refuse(`${item.path} would land outside the artifact folder.`);
      await mkdir(dirname(file), { recursive: true });
      await writeNewFile(file, data, item.mode);
    }
    // Loaded here: server.ts imports this module, and modules the sheets and docs types load import it too.
    const { detectType } = await import('./server.ts');
    // A type this server does not run, that the caller does (a page): named by the archive's `.artifact.json` alone,
    // and looked at first, so a page whose db/ holds a built-in type's collection is still the page it says it is.
    const type = (await markerTypeOf(temp, options.markerTypes, options.inspectMarker)) ?? (await detectType(temp));
    if (!type) throw new HttpError(400, 'not_artifact', 'The archive is not an artifact: it holds no known type\'s marker file.');
    if (options.id !== undefined) await stampId(temp, type, options.id);
    if (await exists()) throw new HttpError(409, 'exists', `${root} exists already.`);
    await rename(temp, root);
    return { root, type, files: entries.length, bytes: total, ...(tar ? { top: tar.top } : {}) };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    if (error instanceof HttpError) throw error;
    if (error instanceof ZipRefusal) throw httpRefusal(error);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTDIR') throw refuse('The archive\'s paths collide with one another.');
    throw error;
  }
}
