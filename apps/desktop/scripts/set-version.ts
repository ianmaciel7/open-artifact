#!/usr/bin/env node
/**
 * Sets the version a desktop build carries: the app's package.json and lockfile, and the daemon's package.json (the
 * runtime the app carries takes its version from it, and release packaging requires the two to agree). Used by
 * `.github/workflows/desktop-windows.yml` before it builds a `desktop-win-v<version>` tag; the change is not pushed.
 *
 *   node apps/desktop/scripts/set-version.ts <MAJOR.MINOR.PATCH>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stableVersion } from '../src/app-update-feed.ts';

const app = resolve(import.meta.dirname, '..');
const repo = resolve(app, '../..');
const version = process.argv[2] ?? '';
if (!stableVersion(version)) {
  console.error('set-version: expected <MAJOR.MINOR.PATCH>');
  process.exit(1);
}
const edit = (file: string, change: (json: Record<string, any>) => void) => {
  const json = JSON.parse(readFileSync(file, 'utf8'));
  change(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
};
edit(join(app, 'package.json'), (json) => { json.version = version; });
edit(join(app, 'package-lock.json'), (json) => { json.version = version; json.packages[''].version = version; });
edit(join(repo, 'packages', 'daemon', 'package.json'), (json) => { json.version = version; });
console.log(`set-version: ${version}`);
