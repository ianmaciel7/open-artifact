/**
 * ChatGPT attachment input. The host supplies a temporary download URL through
 * openai/fileParams; the model never needs to encode file bytes.
 * Fetch only from approved file hosts and enforce a bounded response. A
 * purpose-specific caller still authorizes the destination and validates bytes.
 */
import { NATIVE_TAR_FILE_BYTES, NATIVE_TAR_FILES } from '@openartifactsai/protocol/tar';
import { httpError } from '../http.ts';
import { isPrivateAddress } from './config.ts';
import type { CimdDeps } from './cimd.ts';

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
/**
 * What an archive attachment may unpack to, whatever its format: the native TAR.GZ's bounds, so a ZIP of a few KiB
 * can no longer inflate to gigabytes because it is a ZIP.
 */
export const MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES = NATIVE_TAR_FILE_BYTES;
export const MAX_ARCHIVE_ATTACHMENT_FILES = NATIVE_TAR_FILES;
const TIMEOUT_MS = 20_000;
const fileInput = {
  type: 'object',
  properties: {
    download_url: { type: 'string' },
    file_id: { type: 'string' },
    mime_type: { type: 'string' },
    file_name: { type: 'string' },
  },
  required: ['download_url', 'file_id'],
  additionalProperties: false,
};

export const artifactUploadFileTool = {
  name: 'ArtifactUploadFile',
  title: 'Attach a ChatGPT file to Open Artifacts',
  description: 'Save an explicitly selected ChatGPT attachment (PDF, JPG or PNG, up to 8 MiB) under project/documents in a restricted design artifact you own. Pass the actual ChatGPT file via the file input, not a local path or an invented URL. Choose a normalized filename. Never replaces a different file with the same name. Returns path, byte count and SHA-256; does not place a file in the canvas UI.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Existing artifact URL.' },
      filename: { type: 'string', description: 'Destination name, e.g. dataprev-2026-cartao-de-respostas-tipo-1.pdf.' },
      // Optional in the schema so a client without a file input still reaches the tool, which answers that the file
      // was not forwarded (code unsupported) instead of the client refusing the call unseen.
      file: { ...fileInput, description: 'The selected attachment, as the app forwards it. Required to save anything; a call without it is answered as a client that cannot forward files.' },
    },
    required: ['url', 'filename'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  _meta: { 'openai/fileParams': ['file'] },
};

/** HostTools must only register this after an authorized, native import handler is wired. */
export const artifactImportFileTool = {
  name: 'ArtifactImportFile',
  title: 'Import a ChatGPT archive into Open Artifacts',
  description: 'Import an explicitly selected ChatGPT ZIP or TAR.GZ package (up to 8 MiB compressed) as a new native artifact in a private library folder you own. Pass the actual attachment in file, not a local path, Library ID, public release or invented URL. Reuse the same idempotency key for a retry, with expected_sha256 set to the sha256 a first call returned: a committed import then answers without downloading again, even after the attachment link expired. One key never makes a second artifact; a key still in progress answers a conflict with when to retry. Does not overwrite an existing artifact or publish a partial one.',
  inputSchema: {
    type: 'object',
    properties: {
      library_folder: { type: 'string', description: 'Existing destination folder ID.' },
      idempotency_key: { type: 'string', description: 'Stable per-import key; reuse on retries.' },
      // Optional in the schema: a retry with idempotency_key and expected_sha256 recovers a committed import without
      // it, and a client without a file input still reaches the tool, which answers code unsupported.
      file: { ...fileInput, description: 'The selected archive, as the app forwards it. Required for a first import; may be left out only on a retry with the same idempotency_key and expected_sha256 of a committed import. Without it otherwise, the call is answered as a client that cannot forward files (or, for a key already used, with how to retry using expected_sha256).' },
      type: { type: 'string', description: 'Require the detected type to match this installed native type.' },
      title: { type: 'string', description: 'Optional title for the new artifact.' },
      expected_sha256: { type: 'string', description: 'Optional expected SHA-256 of the compressed archive; on a retry, the sha256 the first call returned.' },
    },
    required: ['library_folder', 'idempotency_key'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  _meta: { 'openai/fileParams': ['file'] },
};

const reject = (message: string): Error => httpError('invalid_argument', message);

/**
 * The client did not hand a selected file to the tool: no `file`, or a value the model filled in itself (a URL, a
 * path, a Library ID), or an object with no host-supplied `download_url`. That is a missing client capability, not a
 * bad argument, so it is classified apart and offers the person's direct private upload. It names nothing it was given.
 */
function fileNotForwarded(file: unknown): boolean {
  return !file || typeof file !== 'object' || Array.isArray(file) || typeof (file as Record<string, unknown>).download_url !== 'string';
}
const notForwarded = (): Error => httpError('unsupported', 'This app did not forward a selected file to the tool, so nothing was read or imported.', {
  fix: 'Do not pass a URL, path or ID instead. Ask the person to use the private upload instead: Upload (or Upload here, in a folder) on the Open Artifacts library page, or the editor\u2019s own upload; or to retry from an app that forwards files to tools.',
});

export function attachmentPath(filename: unknown): string {
  if (typeof filename !== 'string' || filename.length > 180 || !/^[a-z0-9][a-z0-9_-]*\.(pdf|jpe?g|png)$/.test(filename)) {
    throw reject('Use a lowercase filename with letters, digits, hyphens or underscores and a PDF, JPG or PNG extension.');
  }
  return 'project/documents/' + filename;
}

function expectedMime(path: string): string {
  return path.endsWith('.pdf') ? 'application/pdf' : path.endsWith('.png') ? 'image/png' : 'image/jpeg';
}

function hasSignature(bytes: Uint8Array, mime: string): boolean {
  const signature = mime === 'application/pdf' ? [37, 80, 68, 70, 45] : mime === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  return bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte);
}

type AttachmentDeps = Pick<CimdDeps, 'fetch' | 'lookup'> & {
  /** The whole download's deadline (tests shorten it). */
  timeoutMs?: number;
};
const ZIP_MIMES = ['application/zip', 'application/x-zip-compressed'];
const GZIP_MIMES = ['application/gzip', 'application/x-gzip'];

export async function fetchAttachment(file: unknown, path: string, deps: AttachmentDeps): Promise<Uint8Array> {
  const mime = expectedMime(path);
  const { bytes } = await fetchAttachmentBytes(file, [mime], deps, 'Attachment');
  if (!hasSignature(bytes, mime)) throw reject('Attachment bytes do not match the requested file type.');
  return bytes;
}

/** Reads only the transport format. ZIP structure and TAR contents are validated by the importer. */
export async function fetchArchiveAttachment(file: unknown, deps: AttachmentDeps): Promise<{ bytes: Uint8Array; format: 'zip' | 'gzip' }> {
  const { bytes, declaredMime, contentType } = await fetchAttachmentBytes(file, [...ZIP_MIMES, ...GZIP_MIMES], deps, 'Archive attachment');
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 8;
  if (!zip && !gzip) throw reject('Attachment bytes are not a ZIP or gzip archive.');
  const accepted = zip ? ZIP_MIMES : GZIP_MIMES;
  if (!mimeMatches(declaredMime, accepted) || !mimeMatches(contentType, accepted)) throw reject('Archive attachment MIME type does not match the archive format.');
  if (zip) checkZipBounds(bytes);
  return { bytes, format: zip ? 'zip' : 'gzip' };
}

const tooLarge = (message: string): Error => httpError('too_large', message, {
  fix: 'Nothing was unpacked or imported. Ask the person to import it with the private upload on the Open Artifacts library page, which takes larger archives.',
});

/**
 * The ZIP's central directory, as the importer reads it (the end record nearest the end whose comment fits, then each
 * entry from the directory's offset), bounded before a byte is inflated: the entry count and the sum of the sizes the
 * entries declare. The importer inflates no entry past its declared size, so the declared sum bounds what it writes.
 * A directory this cannot find is left to the importer, which refuses it. ZIP64 is never read, so its markers are refused.
 */
function checkZipBounds(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number): number => view.getUint16(at, true);
  const u32 = (at: number): number => view.getUint32(at, true);
  let end = -1;
  for (let at = bytes.byteLength - 22, first = Math.max(0, bytes.byteLength - 22 - 0xffff); at >= first; at--) {
    if (u32(at) !== 0x06054b50) continue;
    const after = bytes.byteLength - at - 22;
    if (u16(at + 20) === after) { end = at; break; }
    if (u16(at + 20) < after && end < 0) end = at;
  }
  if (end < 0) return;
  const declared = u16(end + 10);
  const limit = `${MAX_ARCHIVE_ATTACHMENT_FILES} files and ${MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES / (1024 * 1024)} MiB unpacked`;
  if (declared === 0xffff || u32(end + 16) === 0xffffffff) throw tooLarge(`The ZIP attachment uses ZIP64, which this import does not read. A chat attachment may hold at most ${limit}.`);
  if (declared > MAX_ARCHIVE_ATTACHMENT_FILES) throw tooLarge(`The ZIP attachment holds ${declared} entries, more than ${MAX_ARCHIVE_ATTACHMENT_FILES} files. A chat attachment may hold at most ${limit}.`);
  let total = 0;
  for (let index = 0, at = u32(end + 16); index < declared && at + 46 <= bytes.byteLength && u32(at) === 0x02014b50; index++) {
    const size = u32(at + 24);
    if (size === 0xffffffff || u32(at + 20) === 0xffffffff) throw tooLarge(`The ZIP attachment uses ZIP64, which this import does not read. A chat attachment may hold at most ${limit}.`);
    total += size;
    if (total > MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES) throw tooLarge(`The ZIP attachment unpacks to more than ${MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES / (1024 * 1024)} MiB. A chat attachment may hold at most ${limit}.`);
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
  }
}

/** Type and subtype are case-insensitive (RFC 9110 §8.3.1): a declared type is compared lower-cased and trimmed, nothing more. */
function mimeMatches(value: unknown, allowed: string[]): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'string') return false;
  const mime = value.trim().toLowerCase();
  return mime === 'application/octet-stream' || allowed.includes(mime);
}

async function fetchAttachmentBytes(file: unknown, allowedMimes: string[], deps: AttachmentDeps, label: string): Promise<{ bytes: Uint8Array; declaredMime: unknown; contentType?: string }> {
  if (fileNotForwarded(file)) throw notForwarded();
  const f = file as Record<string, unknown>;
  if (typeof f.file_id !== 'string' || !/^file[-_][a-zA-Z0-9_-]{1,250}$/.test(f.file_id) || typeof f.download_url !== 'string' || f.download_url.length > 16384) {
    throw reject('A ChatGPT-authorized file object with file_id and download_url is required.');
  }
  let target: URL;
  try { target = new URL(f.download_url); } catch { throw reject('Invalid attachment download URL.'); }
  // Never fetch arbitrary external URLs, Azure tenants, redirects, private IPs, or local files.
  if (target.protocol !== 'https:' || target.username || target.password || target.port || target.hash || !target.hostname.endsWith('.oaiusercontent.com')) {
    throw reject('Unsupported attachment download host. Select the file again or use the authenticated editor upload.');
  }
  if (!mimeMatches(f.mime_type, allowedMimes)) throw reject(label + ' MIME type does not match the destination extension.');
  if (deps.lookup) {
    let addresses: string[];
    try { addresses = await deps.lookup(target.hostname); } catch { throw reject('Attachment host could not be resolved.'); }
    if (!addresses.length || addresses.some(isPrivateAddress)) throw reject('Attachment host resolves to an unsafe address.');
  }
  const controller = new AbortController();
  // A fetch adapter or a body that ignores the signal must not hold the call past its deadline.
  const deadline = new Promise<never>((_, fail) => controller.signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true }));
  deadline.catch(() => undefined);
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? TIMEOUT_MS);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  try {
    try { response = await Promise.race([deps.fetch(target.href, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: controller.signal, headers: { accept: allowedMimes.join(', ') } }), deadline]); }
    catch { throw reject('Attachment download failed or expired. Select the original file again.'); }
    if (response.status !== 200 || !response.body) throw reject('Attachment download was refused or redirected. Select the original file again.');
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_ATTACHMENT_BYTES)) throw reject('Attachment exceeds the 8 MiB limit.');
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (contentType && !mimeMatches(contentType, allowedMimes)) throw reject(label + ' response MIME type does not match the filename.');
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try { step = await Promise.race([reader.read(), deadline]); } catch { throw reject('Attachment download was interrupted. Select the original file again.'); }
      if (step.done) break;
      size += step.value.byteLength;
      if (size > MAX_ATTACHMENT_BYTES) throw reject('Attachment exceeds the 8 MiB limit.');
      chunks.push(step.value);
    }
    if (declared !== null && Number(declared) !== size) throw reject('Attachment download was incomplete.');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    done = true;
    return { bytes, declaredMime: f.mime_type, contentType: contentType || undefined };
  } finally {
    clearTimeout(timer);
    if (!done) {
      // Stop the transfer, then release the body without waiting: a refusal never waits on a cancel that hangs.
      // A complete read has nothing left to cancel, and success never aborts.
      controller.abort();
      void (reader ? reader.cancel() : response?.body?.cancel())?.catch(() => undefined);
    }
  }
}
