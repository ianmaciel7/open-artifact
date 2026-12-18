/**
 * the hosted `Artifact` publish with `url` and `package: {url, sha256}`: the files of a gzip tar that the agent
 * put on a GitHub release, written in the same single batch as inline `files`. An agent cannot send megabytes of a
 * generated artifact through its own output, and the Link stays refused in agent sessions; this lets the site fetch
 * the bytes itself, once, while the agent pins exactly which bytes with their SHA-256.
 *
 * Kept narrow on purpose: GitHub release downloads only (and GitHub's own asset hosts after its redirects), never a
 * private address, bounded download, unpacked size and file count, plain files and folders only.
 */
import { readGzipTar, readTarBounded, TarRefusal } from '@openartifactsai/server-sdk/tar';
import { httpError } from '../http.ts';
import { isPrivateAddress } from './config.ts';
import type { CimdDeps } from './cimd.ts';

/** The gzip as downloaded. */
export const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
/** All files once unpacked. */
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
/** Files in one package (the Link's own limit on writes per request). */
export const MAX_PACKAGE_FILES = 1000;
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;

const RELEASE_PATH = /^\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}\/releases\/download\/[^/?#]{1,200}\/[^/?#]{1,200}\.(?:tar\.gz|tgz)$/;
/** Where github.com sends a release download. */
const ASSET_HOSTS = new Set(['objects.githubusercontent.com', 'release-assets.githubusercontent.com']);

const reject = (message: string, fix?: string): Error => httpError('invalid_argument', message, fix ? { fix } : {});
const tooLarge = (message: string): Error => httpError('too_large', message);

export interface PackageArg {
  url: string;
  sha256: string;
}

/**
 * Checks the `package` argument's shape; nothing is fetched. A client whose cached tool schema predates `package`
 * sends the object as JSON text, so a string that parses to the object is taken the same way.
 */
export function packageArg(value: unknown): PackageArg {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { throw reject('package: {url, sha256}.'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw reject('package: {url, sha256}.');
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) if (key !== 'url' && key !== 'sha256') throw reject(`package.${key} is not supported; give url and sha256.`);
  if (typeof v.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(v.sha256)) throw reject('package.sha256: the SHA-256 of the .tar.gz, 64 hex characters.');
  if (typeof v.url !== 'string' || v.url.length > 2048) throw reject('package.url: a GitHub release download link.');
  const url = releaseUrl(v.url);
  return { url: url.href, sha256: v.sha256.toLowerCase() };
}

function releaseUrl(text: string): URL {
  let url: URL;
  try { url = new URL(text); } catch { throw reject('package.url is not a URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search || url.hostname !== 'github.com' || !RELEASE_PATH.test(url.pathname)) {
    throw reject(
      'package.url must be a GitHub release download: https://github.com/<owner>/<repo>/releases/download/<tag>/<name>.tar.gz.',
      'Attach the .tar.gz to a release of a public repository and pass its download link with the SHA-256 of the file.',
    );
  }
  return url;
}

function allowedHop(url: URL): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  if (url.hostname === 'github.com') return !url.search && RELEASE_PATH.test(url.pathname);
  return ASSET_HOSTS.has(url.hostname);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Downloads the package (following GitHub's redirects to its asset hosts only) and checks its SHA-256. */
export async function fetchPackage(arg: PackageArg, deps: Pick<CimdDeps, 'fetch' | 'lookup'>): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let target = new URL(arg.url);
    for (let hop = 0; ; hop++) {
      if (!allowedHop(target)) throw reject('The package download was redirected somewhere other than GitHub.');
      if (deps.lookup) {
        let addresses: string[];
        try { addresses = await deps.lookup(target.hostname); } catch { throw reject('The package host could not be resolved.'); }
        if (!addresses.length || addresses.some(isPrivateAddress)) throw reject('The package host resolves to an unsafe address.');
      }
      let response: Response;
      try { response = await deps.fetch(target.href, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: controller.signal, headers: { accept: 'application/octet-stream' } }); }
      catch { throw reject('The package could not be downloaded. Check that the release is public and try again.'); }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get('location');
        if (!location || hop >= MAX_REDIRECTS) throw reject('The package download was redirected too often.');
        try { target = new URL(location, target); } catch { throw reject('The package download was redirected to an invalid address.'); }
        continue;
      }
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw reject(`The package download answered HTTP ${response.status}. Check that the release and its asset are public.`);
      }
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_PACKAGE_BYTES)) {
        await response.body.cancel().catch(() => undefined);
        throw tooLarge(`The package exceeds ${MAX_PACKAGE_BYTES / (1024 * 1024)} MiB.`);
      }
      let bytes: Uint8Array;
      try { bytes = await readTarBounded(response.body, MAX_PACKAGE_BYTES, 'The package'); }
      catch (error) { if (error instanceof TarRefusal && error.code === 'too_large') throw tooLarge(error.message); throw reject('The package download was interrupted.'); }
      if (declared !== null && Number(declared) !== bytes.byteLength) throw reject('The package download was incomplete.');
      if ((await sha256Hex(bytes)) !== arg.sha256) throw reject('The package does not have the SHA-256 given: nothing was written.', 'Pass the SHA-256 of the exact .tar.gz on the release.');
      return bytes;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The files of a downloaded gzip'd ustar archive: `[path, bytes]`. Names are checked as artifact write
 * paths by the caller. The public GitHub fetch policy is not used by hosted private uploads.
 */
export async function unpackPackage(gzipped: Uint8Array): Promise<Array<[string, Uint8Array]>> {
  try {
    const tar = await readGzipTar(gzipped, {
      maxExpandedBytes: MAX_UNPACKED_BYTES + 1024 * 1024,
      maxBytes: MAX_UNPACKED_BYTES,
      maxEntries: MAX_PACKAGE_FILES * 2 + 1000,
      maxFiles: MAX_PACKAGE_FILES,
    });
    const files: Array<[string, Uint8Array]> = [];
    const seen = new Set<string>();
    for (const item of tar) {
      if (item.directory) continue;
      const path = item.name.replace(/^(\.\/)+/, '');
      if (seen.has(path)) throw reject(`The package lists ${JSON.stringify(path)} twice.`);
      seen.add(path);
      files.push([path, item.bytes]);
    }
    return files;
  } catch (error) {
    if (error instanceof TarRefusal) throw error.code === 'too_large' ? tooLarge(error.message) : reject(error.message);
    throw error;
  }
}
