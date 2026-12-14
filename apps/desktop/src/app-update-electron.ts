import { app, autoUpdater, net } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TARGET, githubReleases, githubWindowsReleases, validateFeed, validateWindowsFeed, validRepository, windowsReleaseBase, type UpdateTarget } from './app-update-feed.ts';
import { AppUpdates, updateAvailability, type AppUpdateDeps } from './app-update.ts';
import { downloadUpdateZip, nativeUpdateServer } from './app-update-download.ts';

/** Chromium networking follows the system proxy, as in BaoCut. All remote endpoints are derived in the main process. */
async function fetchJson(url: string, signal: AbortSignal) {
  return JSON.parse(await fetchText(url, signal)) as unknown;
}

async function fetchText(url: string, signal: AbortSignal, accept = 'application/json') {
  const response = await net.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), cache: 'no-store', headers: {
    Accept: accept, 'User-Agent': `Open-Artifacts-Desktop/${app.getVersion()}`,
  } });
  // GitHub's anonymous limit is per address, shared with every program on this network: it answers 403 or 429 once spent.
  if (response.status === 403 || response.status === 429) throw new Error(`GitHub HTTP ${response.status} (too many requests from this network for now; the next check tries again)`);
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  if (!response.body) throw new Error('Empty GitHub response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) throw new Error('GitHub response is too large');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function electronAppUpdates(options: Pick<AppUpdateDeps, 'preferences' | 'save' | 'confirmInstall' | 'openNotes' | 'changed' | 'log'> & { testMode: boolean }) {
  let release = false;
  let repository: unknown;
  try {
    const meta = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'));
    release = meta.desktopUpdates === true;
    repository = meta.desktopUpdateRepository;
  } catch { /* development */ }
  const windows = process.platform === 'win32';
  const target: UpdateTarget = { repository: validRepository(repository) ? repository : DEFAULT_TARGET.repository, platform: windows ? 'win32' : 'darwin' };
  // A Windows package checks only when its release named the repository its updates come from (a fork's own build).
  const unavailable = windows && !(release && validRepository(repository)) && !options.testMode
    ? 'platform' : updateAvailability(app.isPackaged, release, options.testMode, process.platform, process.arch);
  const updates = new AppUpdates({
    ...options, current: app.getVersion(), unavailable, target,
    releases: signal => windows ? githubWindowsReleases((url, s) => fetchText(url, s, '*/*'), signal, target.repository, app.getVersion()) : githubReleases(fetchJson, signal, target.repository),
    feed: fetchJson,
    async download(release, signal, progress) {
      const feed = validateFeed(await fetchJson(release.feed, signal), release);
      const info = feed.releases[0]!.updateTo;
      const archive = await downloadUpdateZip(info, {
        cache: join(app.getPath('userData'), 'updates'), signal, progress,
        fetch: (url, init) => net.fetch(url, { ...init, headers: { 'User-Agent': `Open-Artifacts-Desktop/${app.getVersion()}` } }),
      });
      const server = await nativeUpdateServer(archive, info, signal);
      autoUpdater.setFeedURL({ url: server.url, serverType: 'json' });
      autoUpdater.checkForUpdates();
    },
    install: () => autoUpdater.quitAndInstall(),
    ...(windows ? ({
      async verify(found, signal) { validateWindowsFeed(await fetchText(found.feed, signal, '*/*'), found); },
      // Squirrel.Windows downloads the package `RELEASES` names, checks its SHA-1 and stages it; the next start runs it.
      download(found) {
        autoUpdater.setFeedURL({ url: windowsReleaseBase(found.version, target.repository) });
        autoUpdater.checkForUpdates();
      },
    } satisfies Pick<AppUpdateDeps, 'verify' | 'download'>) : {}),
  });
  // Never initialize Squirrel on development, ad hoc, unsupported or test builds.
  if (!unavailable) {
    autoUpdater.on('error', error => updates.failed(error));
    autoUpdater.on('update-downloaded', () => updates.downloaded());
    autoUpdater.on('update-not-available', () => updates.noUpdate());
  }
  return updates;
}
