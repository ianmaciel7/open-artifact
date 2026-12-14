// Windows distribution: the packaged x64 app as a portable ZIP and as a Squirrel.Windows installer (Setup.exe), with
// their checksums and `release-win32-x64.json`, in dist/release. Neither is code signed yet (no certificate): Windows'
// SmartScreen warns before the first start, as it does for any unsigned download.
import { createWindowsInstaller } from 'electron-winstaller';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { sha256, WINDOWS_REPORT, windowsAssets } from './release.ts';
import { WINDOWS_FEED, windowsPackage } from '../src/app-update-feed.ts';

/** Squirrel's package id: the folder under %LOCALAPPDATA% the app installs to, and its entry in Installed apps. */
export const SQUIRREL_NAME = 'OpenArtifacts';
/** The icon Installed apps shows for it: Squirrel downloads it at install time (a package names its icon by URL). */
const ICON_URL = 'https://open-artifacts.ai/favicon.ico';

/** Windows' own tar (bsdtar), which writes ZIP files; Git's tar, which may come first on the PATH, does not. */
const windowsTar = () => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

/**
 * Makes the release files from the packaged app folder `appDir` (`dist/Open Artifacts-win32-x64`): the ZIP first, so it
 * holds the app as packaged (Squirrel then adds its own `Squirrel.exe` to the folder), then the installer.
 */
export async function distributeWindows(appDir: string, version: string, icon: string, dist: string, source: string, updates = false) {
  const out = join(dist, 'release');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const names = windowsAssets(version);

  // The ZIP's one top folder is "Open Artifacts", not the packager's "Open Artifacts-win32-x64": Windows' tar cannot
  // rename on the way in (no -s), so the folder is moved under that name while it is archived, and back.
  const zipRoot = join(dirname(appDir), 'zip-root');
  const named = join(zipRoot, 'Open Artifacts');
  rmSync(zipRoot, { recursive: true, force: true });
  mkdirSync(zipRoot);
  renameSync(appDir, named);
  try {
    execFileSync(windowsTar(), ['-a', '-c', '-f', join(out, names.zip), '-C', zipRoot, basename(named)], { stdio: 'inherit' });
  } finally {
    renameSync(named, appDir);
    rmSync(zipRoot, { recursive: true, force: true });
  }

  const work = mkdtempSync(join(tmpdir(), 'oa-squirrel-'));
  try {
    await createWindowsInstaller({
      appDirectory: appDir,
      outputDirectory: work,
      exe: 'Open Artifacts.exe',
      name: SQUIRREL_NAME,
      title: 'Open Artifacts',
      description: 'Open Artifacts Desktop',
      authors: 'Open Artifacts',
      version,
      setupIcon: icon,
      iconUrl: ICON_URL,
      setupExe: names.setup,
      noMsi: true,
      noDelta: true,
    });
    const setup = join(work, names.setup);
    if (!existsSync(setup)) throw new Error(`Squirrel made no ${names.setup} (${readdirSync(work).join(', ')})`);
    // Copied, not moved: the temporary folder may be on another drive than the checkout.
    copyFileSync(setup, join(out, names.setup));
    // With updates (a fork's own release): Squirrel's feed and the full package it names, which the installed app's
    // updater downloads (`app-update-electron.ts`). The package keeps Squirrel's name; RELEASES names only it.
    if (updates) for (const name of [WINDOWS_FEED, windowsPackage(version)]) {
      if (!existsSync(join(work, name))) throw new Error(`Squirrel made no ${name} (${readdirSync(work).join(', ')})`);
      copyFileSync(join(work, name), join(out, name));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const files = [];
  for (const name of [names.zip, names.setup, ...(updates ? [windowsPackage(version)] : [])]) {
    const digest = await sha256(join(out, name));
    writeFileSync(join(out, `${name}.sha256`), `${digest}  ${name}\n`);
    files.push({ name, sha256: digest });
  }
  const report = { schema: 1, version, platform: 'win32', arch: 'x64', sourceCommit: source, signed: false, files };
  writeFileSync(join(out, WINDOWS_REPORT), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`package: ${out}: ${files.map((file) => file.name).join(', ')}`);
  return out;
}
