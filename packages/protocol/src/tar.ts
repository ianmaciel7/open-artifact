/** A bounded gzip/tar intake for plain-file packages, using Web APIs on Node and Workers. */
export const NATIVE_TAR_PACKED_BYTES = 8 * 1024 * 1024;
export const NATIVE_TAR_FILE_BYTES = 16 * 1024 * 1024;
export const NATIVE_TAR_FILES = 1000;
export class TarRefusal extends Error {
  readonly code: 'invalid' | 'too_large';
  constructor(code: 'invalid' | 'too_large', message: string) {
    super(message);
    this.code = code;
  }
}
const reject = (message: string): TarRefusal => new TarRefusal('invalid', message);
const tooLarge = (message: string): TarRefusal => new TarRefusal('too_large', message);

export async function readTarBounded(body: ReadableStream<Uint8Array>, max: number, what: string): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      size += step.value.byteLength;
      if (size > max) throw tooLarge(`${what} exceeds ${max / (1024 * 1024)} MiB.`);
      chunks.push(step.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}


const decoder = new TextDecoder('utf-8', { fatal: true });

function field(block: Uint8Array, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
}

function octal(block: Uint8Array, start: number, length: number): number {
  const text = field(block, start, length).trim();
  if (!/^[0-7]{1,11}$/.test(text)) throw reject('The package is not a valid tar (a size field is malformed).');
  return parseInt(text, 8);
}


export interface TarFile {
  name: string;
  mode: number;
  directory: boolean;
  bytes: Uint8Array;
}

/**
 * Checks a gzip-compressed regular tar: bounded expanded stream, file bytes, entry count and header checksums.
 * Links, devices, sparse/pax/GNU extensions are refused. The caller decides which relative paths it accepts.
 */
export async function readGzipTar(gzipped: Uint8Array, limits: {
  maxExpandedBytes: number;
  maxBytes: number;
  maxEntries: number;
  maxFiles: number;
}): Promise<TarFile[]> {
  let tar: Uint8Array;
  try {
    const stream = new Blob([gzipped as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    tar = await readTarBounded(stream, limits.maxExpandedBytes, 'The unpacked TAR.GZ');
  } catch (error) {
    if (error instanceof TarRefusal) throw error;
    throw reject('The archive is not a valid gzip file.');
  }
  const entries: TarFile[] = [];
  let total = 0;
  let files = 0;
  let offset = 0;
  let ended = false;
  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) {
      if (tar.byteLength - offset < 1024 || (tar.byteLength - offset) % 512 !== 0 || tar.subarray(offset).some((b) => b !== 0)) {
        throw reject('The TAR has an invalid end marker.');
      }
      ended = true;
      break;
    }
    if (entries.length >= limits.maxEntries) throw tooLarge(`A TAR.GZ holds at most ${limits.maxEntries} entries.`);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i]!;
    if (sum !== octal(header, 148, 8)) throw reject('The archive is not a valid tar (a header checksum does not match).');
    let name: string;
    try {
      name = field(header, 0, 100);
      if (field(header, 257, 6) === 'ustar') {
        const prefix = field(header, 345, 155);
        if (prefix) name = prefix + '/' + name;
      }
    } catch { throw reject('The archive has a file name that is not UTF-8.'); }
    const size = octal(header, 124, 12);
    const mode = octal(header, 100, 8);
    const type = String.fromCharCode(header[156]!);
    const start = offset + 512;
    offset = start + Math.ceil(size / 512) * 512;
    if (offset > tar.byteLength) throw reject('The TAR is truncated.');
    const directory = type === '5';
    if (directory && size !== 0) throw reject('A TAR folder entry must not contain data.');
    if (!directory && type !== '0' && type !== '\0') {
      throw reject(`The archive may hold only plain files and folders; ${JSON.stringify(name)} is not one.`);
    }
    if (!directory) {
      if (++files > limits.maxFiles) throw tooLarge(`A TAR.GZ holds at most ${limits.maxFiles} files.`);
      total += size;
      if (total > limits.maxBytes) throw tooLarge(`The unpacked files exceed ${limits.maxBytes / (1024 * 1024)} MiB.`);
    }
    entries.push({ name, mode, directory, bytes: tar.subarray(start, start + size) });
  }
  if (!ended) throw reject('The TAR end marker is missing.');
  if (files === 0) throw reject('The archive holds no files.');
  return entries;
}
