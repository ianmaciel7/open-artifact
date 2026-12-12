#!/usr/bin/env node
/**
 * Packages the built app: on macOS as `dist/Open Artifacts-darwin-arm64/Open Artifacts.app` (arm64), on Windows as
 * `dist/Open Artifacts-win32-x64/Open Artifacts.exe` and the folder around it (x64).
 * Local macOS builds are signed ad hoc. --release on macOS requires Developer ID + notarization credentials and also
 * creates signed, notarized ZIP / DMG assets in dist/release; on Windows it creates the portable ZIP and the Squirrel
 * installer (Setup.exe) there, unsigned (`scripts/windows-distribution.ts`). Run `npm run build` first (`npm run
 * package` does both).
 *
 * - The app's code is the build's `out/main.mjs`, `out/preload.cjs`, `out/notice-preload.cjs`,
 *   `out/artifact-preload.cjs`, `out/renderer/`, on Windows `out/icon.png` (the window's icon) and `out/CHANGELOG.md`
 *   (the library page's release notes) with a package.json naming the app, staged in `dist/stage/` and packed into
 *   `app.asar` (`Contents/Resources/` on macOS, `resources/` on Windows). Nothing from node_modules goes in: the
 *   main process is one bundle (only `electron` is left out of it, which Electron provides).
 * - The runtime it carries (`resources/runtime`) is copied to the app's resources folder (`Contents/Resources/runtime`,
 *   `resources\runtime`), where `main.ts` looks for it when packaged (`process.resourcesPath`).
 * - The icon is drawn by `scripts/placeholder-icon.ts` (`.icns` on macOS, `.ico` on Windows); the icons of artifacts
 *   installed as apps are still placeholders (one per type, `Contents/Resources/app-icons/<type>.icns`, copied into
 *   each app; macOS only, as installing an artifact as an app is). The stable bundle id is `dev.openartifact.desktop`.
 * - Electron's fuses are left as they are: `RunAsNode` stays on, the daemon and the type servers run on the app's own
 *   executable as Node.
 * - No URL scheme is declared unless `OA_DESKTOP_URL_SCHEME=1` is set (`scripts/info-plist.ts`: then `Info.plist`
 *   declares `open-artifacts://`); either way nothing is installed or registered (no `lsregister`). macOS only.
 * - Electron's zip comes from the cache `@electron/get` keeps (`~/Library/Caches/electron`,
 *   `%LOCALAPPDATA%\electron\Cache`) when it is there, so a package needs no network then; otherwise `@electron/get`
 *   downloads it.
 * - Signing (macOS): ad hoc locally; --release signs nested code inside out with hardened runtime and a secure
 *   timestamp. Windows builds are not signed.
 *
 *   node scripts/package.ts        (from apps/desktop)
 */
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { infoPlistAdditions, urlSchemeFromEnv } from './info-plist.ts';
import { writeIcns, writeIco, writeTypeIcons } from './placeholder-icon.ts';
import { distributeMac, signingConfig, signingPreflight } from './macos-distribution.ts';
import { distributeWindows } from './windows-distribution.ts';

const here = join(import.meta.dirname, '..');
const dist = join(here, 'dist');
const stage = join(dist, 'stage');
const NAME = 'Open Artifacts';
export const BUNDLE_ID = 'dev.openartifact.desktop';

const fail = (line: string) => {
  console.error(`package: ${line}`);
  process.exit(1);
};
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'));

const windows = process.platform === 'win32';
if (process.platform !== 'darwin' && !windows) fail('the app is packaged on macOS and Windows only.');
const platform = windows ? 'win32' : 'darwin';
const arch = windows ? 'x64' : 'arm64';
if (process.argv.slice(2).some(arg => arg !== '--release')) fail('expected no arguments or --release');
const release = process.argv.includes('--release');
if (release && execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: here, encoding: 'utf8' }).trim())
  fail('release packaging requires committed, clean sources.');
const signing = release && !windows ? signingConfig() : null;
if (signing) signingPreflight(signing);
for (const path of ['out/main.mjs', 'out/preload.cjs', 'out/renderer/index.html', 'out/icon.png', 'out/CHANGELOG.md', 'resources/runtime/scripts/open-artifacts.mjs']) {
  if (!existsSync(join(here, path))) fail(`${path} is missing: run npm run build in apps/desktop first.`);
}
const pkg = readJson<{ name: string; version: string; description: string; license: string }>(join(here, 'package.json'));
if (release) {
  const runtime = readJson<{ version: string }>(join(here, 'resources/runtime/package.json'));
  if (runtime.version !== pkg.version) fail(`desktop ${pkg.version} differs from bundled runtime ${runtime.version}`);
}
const electronVersion = readJson<{ version: string }>(join(here, 'node_modules', 'electron', 'package.json')).version;

// ---- the staged app: package.json and the build's output, nothing else ----
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'out'), { recursive: true });
for (const entry of ['main.mjs', 'preload.cjs', 'notice-preload.cjs', 'artifact-preload.cjs', 'renderer', ...(windows ? ['icon.png'] : []), 'CHANGELOG.md'])
  cpSync(join(here, 'out', entry), join(stage, 'out', entry), { recursive: true });
// The desktop updater (`app-update.ts`): a macOS release checks this app's repository; a Windows package checks only
// when its release names the repository its updates come from (OA_DESKTOP_UPDATE_REPOSITORY, a fork's own build, which
// also publishes Squirrel's `RELEASES` and package; `.github/workflows/desktop-windows.yml`).
const updateRepository = windows && release ? process.env.OA_DESKTOP_UPDATE_REPOSITORY?.trim() || '' : '';
if (updateRepository && !/^[\w.-]+\/[\w.-]+$/.test(updateRepository)) fail(`OA_DESKTOP_UPDATE_REPOSITORY is not owner/name: ${updateRepository}`);
writeFileSync(
  join(stage, 'package.json'),
  `${JSON.stringify({
    name: pkg.name, productName: NAME, version: pkg.version, description: pkg.description, type: 'module', main: 'out/main.mjs', license: pkg.license,
    desktopUpdates: release && (!windows || !!updateRepository), ...(updateRepository ? { desktopUpdateRepository: updateRepository } : {}),
  }, null, 2)}\n`,
);
const icon = windows ? writeIco(join(dist, 'icon.ico')) : writeIcns(join(dist, 'icon.icns'));
// The icons of artifacts installed as apps, one per type (`Contents/Resources/app-icons/<type>.icns`): macOS only.
const appIcons = join(dist, 'app-icons');
rmSync(appIcons, { recursive: true, force: true });
if (!windows) writeTypeIcons(appIcons);

/** The folder in @electron/get's cache that holds this version's zip, or undefined. */
function cachedZipDir() {
  const cache = windows
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'electron', 'Cache')
    : join(homedir(), 'Library', 'Caches', 'electron');
  const zip = `electron-v${electronVersion}-${platform}-${arch}.zip`;
  if (!existsSync(cache)) return undefined;
  for (const dir of readdirSync(cache)) if (existsSync(join(cache, dir, zip))) return join(cache, dir);
  return undefined;
}
const zipDir = cachedZipDir();
const urlScheme = windows ? false : urlSchemeFromEnv();
const extendInfo = infoPlistAdditions({ urlScheme, bundleId: BUNDLE_ID });
if (urlScheme) console.log('package: OA_DESKTOP_URL_SCHEME=1: Info.plist declares open-artifacts://');
console.log(`package: Electron ${electronVersion} ${platform}-${arch} ${zipDir ? `from the cache (${zipDir})` : 'downloaded by @electron/get'}`);

const [appDir] = await packager({
  dir: stage,
  out: dist,
  name: NAME,
  executableName: NAME,
  platform,
  arch,
  electronVersion,
  ...(zipDir ? { electronZipDir: zipDir } : {}),
  appVersion: pkg.version,
  buildVersion: pkg.version,
  ...(windows
    ? {
        win32metadata: {
          CompanyName: NAME,
          FileDescription: NAME,
          ProductName: NAME,
          InternalName: NAME,
          OriginalFilename: `${NAME}.exe`,
        },
      }
    : {
        appBundleId: BUNDLE_ID,
        helperBundleId: `${BUNDLE_ID}.helper`,
        appCategoryType: 'public.app-category.productivity',
        darwinDarkModeSupport: true,
        extendInfo,
      }),
  icon,
  asar: true,
  extraResource: [join(here, 'resources', 'runtime'), ...(windows ? [] : [appIcons])],
  overwrite: true,
  prune: false,
  junk: true,
  quiet: true,
});
rmSync(stage, { recursive: true, force: true });
if (windows) {
  if (release) {
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: here, encoding: 'utf8' }).trim();
    await distributeWindows(appDir, pkg.version, icon, dist, source, !!updateRepository);
  }
  console.log(`package: ${join(appDir, `${NAME}.exe`)}`);
} else {
  const app = join(appDir, `${NAME}.app`);
  if (signing) await distributeMac(app, pkg.version, signing, dist);
  else execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  console.log(`package: ${app}`);
}
