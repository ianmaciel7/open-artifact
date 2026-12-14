// Shared by the desktop updater and the release publisher. Desktop tags are independent of npm's v* tags/Latest.
export const UPDATE_REPOSITORY = 'openartifactsai/open-artifacts';
// Not the feed name of before the rename (`desktop-updates-darwin-arm64.json`): a release carries that one too, for the
// apps of before, and it names their ZIP in their repository (`legacy.ts`), which this app's check would refuse.
export const UPDATE_FEED = 'open-artifacts-updates-darwin-arm64.json';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function stableVersion(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && stable.test(value) && value.split('.').every(part => Number.isSafeInteger(Number(part)));
}

export function compareVersions(a: string, b: string) {
  if (!stableVersion(a) || !stableVersion(b)) throw new Error('Expected stable desktop versions');
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i]! > right[i]! ? 1 : -1;
  return 0;
}

export function releaseBase(version: string, repository = UPDATE_REPOSITORY) {
  if (!stableVersion(version) || repository !== repository.trim() || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid desktop release');
  return `https://github.com/${repository}/releases/download/desktop-v${version}`;
}

export function updateFeed(version: string, size: number, sha256: string, repository = UPDATE_REPOSITORY) {
  const base = releaseBase(version, repository);
  if (!Number.isSafeInteger(size) || size <= 0 || sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid update ZIP integrity');
  return {
    currentRelease: version,
    releases: [{ version, updateTo: {
      version, name: `Open Artifacts Desktop ${version}`,
      url: `${base}/Open-Artifacts-${version}-darwin-arm64.zip`, size, sha256,
    } }],
  };
}

/**
 * Where an app looks for its updates. macOS: `desktop-v<version>` releases of `repository` with the JSON feed and the
 * signed ZIP (above). Windows: `desktop-win-v<version>` releases with Squirrel.Windows' `RELEASES` file and the full
 * package it names; Squirrel itself downloads and checks the package (by its SHA-1 in `RELEASES`), and the update takes
 * effect at the next start. A fork names its own repository at packaging (`desktopUpdateRepository`).
 */
export interface UpdateTarget { repository: string; platform: 'darwin' | 'win32' }
export const DEFAULT_TARGET: UpdateTarget = Object.freeze({ repository: UPDATE_REPOSITORY, platform: 'darwin' });
export const WINDOWS_TAG = 'desktop-win-v';
/** Squirrel's package id (`scripts/windows-distribution.ts`, `SQUIRREL_NAME`) names the package. */
export const windowsPackage = (version: string) => `OpenArtifacts-${version}-full.nupkg`;
export const WINDOWS_FEED = 'RELEASES';

export function validRepository(repository: unknown): repository is string {
  return typeof repository === 'string' && repository === repository.trim() && /^[\w.-]+\/[\w.-]+$/.test(repository) &&
    repository.split('/').every(part => !/^\.+$/.test(part));
}

export function windowsReleaseBase(version: string, repository: string) {
  if (!stableVersion(version) || !validRepository(repository)) throw new Error('Invalid desktop release');
  return `https://github.com/${repository}/releases/download/${WINDOWS_TAG}${version}`;
}

/** Fail closed: `RELEASES` names exactly the full package of `release`, at its size, with a SHA-1. */
export function validateWindowsFeed(text: unknown, release: Pick<DesktopRelease, 'version' | 'size'>) {
  if (typeof text !== 'string') throw new Error('Invalid update feed');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length !== 1) throw new Error('Update feed lists other packages');
  const [sha1, name, size, ...rest] = lines[0]!.split(/\s+/);
  if (rest.length || !/^[A-Fa-f0-9]{40}$/.test(sha1 ?? '') || name !== windowsPackage(release.version) || Number(size) !== release.size)
    throw new Error('Update feed package differs');
  return { sha1: sha1!.toLowerCase(), name, size: release.size };
}

export interface DesktopRelease {
  version: string;
  feed: string;
  page: string;
  notes: string;
  size: number;
}

export async function githubReleases(fetchJson: (url: string, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal, repository = UPDATE_REPOSITORY) {
  if (!validRepository(repository)) throw new Error('Invalid desktop release');
  const all: unknown[] = [];
  for (let page = 1; page <= 10; page++) {
    const rows = await fetchJson(`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`, signal);
    if (!Array.isArray(rows)) throw new Error('Invalid GitHub releases response');
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw new Error('GitHub release history exceeds the update search limit');
}

/**
 * A fork's Windows releases without GitHub's API, whose anonymous limit (60 requests an hour for the whole address,
 * shared with every other program there) answers 403 once spent: the repository's release feed
 * (`github.com/<repo>/releases.atom`, published releases only, newest first) names the tags, and each candidate's
 * `RELEASES` (`sha1 name size`) gives its package's size. Returns release rows in the API's shape for
 * {@link selectRelease}: the newest `desktop-win-v` version above `current` whose `RELEASES` is there, or none.
 */
export async function githubWindowsReleases(fetchText: (url: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal, repository: string, current: string) {
  if (!validRepository(repository)) throw new Error('Invalid desktop release');
  const atom = await fetchText(`https://github.com/${repository}/releases.atom`, signal);
  const versions = new Set<string>();
  const escaped = repository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tag = new RegExp(`https://github\\.com/${escaped}/releases/tag/${WINDOWS_TAG}([0-9A-Za-z.+-]+)`, 'g');
  for (const match of atom.matchAll(tag)) if (stableVersion(match[1]!) && compareVersions(match[1]!, current) > 0) versions.add(match[1]!);
  for (const version of [...versions].sort((a, b) => compareVersions(b, a))) {
    let text: string;
    try {
      text = await fetchText(`${windowsReleaseBase(version, repository)}/${WINDOWS_FEED}`, signal);
    } catch {
      continue; // A release still uploading, or one without the Windows files.
    }
    const line = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(row => row.trim()).find(Boolean) ?? '';
    const [, name, size] = line.split(/\s+/);
    if (name !== windowsPackage(version) || !Number.isSafeInteger(Number(size)) || Number(size) <= 0) continue;
    return [{
      tag_name: `${WINDOWS_TAG}${version}`, draft: false, prerelease: false, body: '',
      assets: [{ name: WINDOWS_FEED, state: 'uploaded', size: text.length }, { name, state: 'uploaded', size: Number(size) }],
    }];
  }
  return [];
}

/** Ignore drafts, prereleases, npm releases, older versions and older desktop releases without an update feed. */
export function selectRelease(releases: unknown[], current: string, target: UpdateTarget = DEFAULT_TARGET): DesktopRelease | null {
  let newest: DesktopRelease | null = null;
  const prefix = target.platform === 'win32' ? WINDOWS_TAG : 'desktop-v';
  for (const input of releases) {
    const release = record(input);
    if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string') continue;
    const version = release.tag_name.startsWith(prefix) ? release.tag_name.slice(prefix.length) : '';
    if (!stableVersion(version) || compareVersions(version, current) <= 0 || (newest && compareVersions(version, newest.version) <= 0)) continue;
    const assets = Array.isArray(release.assets) ? release.assets.map(record) : [];
    if (target.platform === 'win32') {
      const feed = assets.find(asset => asset.name === WINDOWS_FEED && asset.state === 'uploaded');
      const nupkg = assets.find(asset => asset.name === windowsPackage(version) && asset.state === 'uploaded');
      if (!feed || !nupkg || !Number.isSafeInteger(nupkg.size) || Number(nupkg.size) <= 0) continue;
      newest = {
        version, feed: `${windowsReleaseBase(version, target.repository)}/${WINDOWS_FEED}`,
        page: `https://github.com/${target.repository}/releases/tag/${WINDOWS_TAG}${version}`,
        notes: typeof release.body === 'string' ? release.body.slice(0, 100_000) : '', size: Number(nupkg.size),
      };
      continue;
    }
    const feed = assets.find(asset => asset.name === UPDATE_FEED && asset.state === 'uploaded');
    const zip = assets.find(asset => asset.name === `Open-Artifacts-${version}-darwin-arm64.zip` && asset.state === 'uploaded');
    if (!feed || !zip || !Number.isSafeInteger(zip.size) || Number(zip.size) <= 0) continue;
    newest = {
      version, feed: `${releaseBase(version, target.repository)}/${UPDATE_FEED}`,
      page: `https://github.com/${target.repository}/releases/tag/desktop-v${version}`,
      notes: typeof release.body === 'string' ? release.body.slice(0, 100_000) : '', size: Number(zip.size),
    };
  }
  return newest;
}

/** Fail closed before giving the immutable feed to Squirrel (which verifies the ZIP and code signature). */
export function validateFeed(value: unknown, release: Pick<DesktopRelease, 'version' | 'size'>, repository = UPDATE_REPOSITORY) {
  const feed = record(value);
  if (feed.currentRelease !== release.version || !Array.isArray(feed.releases) || feed.releases.length !== 1) throw new Error('Update feed version differs');
  const entry = record(feed.releases[0]);
  const update = record(entry.updateTo);
  if (typeof update.sha256 !== 'string') throw new Error('Invalid update ZIP integrity');
  const expected = updateFeed(release.version, release.size, update.sha256, repository);
  if (entry.version !== release.version || update.version !== release.version || update.url !== expected.releases[0]!.updateTo.url ||
      update.size !== release.size || update.delta !== undefined) throw new Error('Update feed ZIP differs');
  return expected;
}
