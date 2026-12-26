import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { releaseManifest, verifyManifest } from './release-manifest.mjs';

const sha = 'a'.repeat(40);
const filePaths = ['package-lock.json', 'deploy/cloudflare/package-lock.json', 'deploy/cloudflare/wrangler.jsonc',
  'deploy/cloudflare/dist/site/worker.js', 'deploy/cloudflare/dist/site/sheets.wasm',
  'deploy/cloudflare/dist/assets/_headers', 'deploy/cloudflare/dist/assets/_open-artifacts/home.js'];
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'oa-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of filePaths) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), file);
  }
  return root;
}
test('deterministic manifest binds actual deploy files and exact SHA', t => {
  const root = fixture(t);
  const a = releaseManifest(root, sha);
  assert.equal(a.entries.length, filePaths.length);
  assert.deepEqual(a, releaseManifest(root, sha));
  assert.deepEqual(verifyManifest(root, sha, a), a);
  assert.throws(() => verifyManifest(root, 'b'.repeat(40), a), /mismatch/);
  assert.throws(() => releaseManifest(root, 'main'), /SHA/);
});
test('rejects mutated, added and removed files', t => {
  const root = fixture(t);
  const a = releaseManifest(root, sha);
  const worker = join(root, filePaths[3]);
  writeFileSync(worker, 'changed');
  assert.throws(() => verifyManifest(root, sha, a), /mismatch/);
  writeFileSync(worker, filePaths[3]);
  const extra = join(root, 'deploy/cloudflare/dist/assets/extra.html');
  writeFileSync(extra, 'new');
  assert.throws(() => verifyManifest(root, sha, a), /mismatch/);
  rmSync(extra);
  rmSync(join(root, filePaths[6]));
  assert.throws(() => verifyManifest(root, sha, a), /Missing application assets/);
});
test('requires all release inputs and excludes secrets outside allowed paths', t => {
  const root = fixture(t);
  const a = releaseManifest(root, sha);
  writeFileSync(join(root, 'deploy/cloudflare/.dev.vars'), 'synthetic-only');
  assert.deepEqual(releaseManifest(root, sha), a);
  rmSync(join(root, filePaths[4]));
  assert.throws(() => releaseManifest(root, sha));
});
test('rejects symlink in bundle', t => {
  const root = fixture(t);
  try { symlinkSync(join(root, filePaths[0]), join(root, 'deploy/cloudflare/dist/assets/link')); }
  catch(e) { if (e.code === 'EPERM' || e.code === 'EACCES') return t.skip('symlinks unavailable on this runner'); throw e; }
  assert.throws(() => releaseManifest(root, sha), /symbolic link/);
});
test('rejects a symlink in a parent directory before reading the bundle', t => {
  const root = fixture(t);
  const site = join(root, 'deploy/cloudflare/dist/site');
  const outside = join(root, 'other-site');
  mkdirSync(outside);
  writeFileSync(join(outside, 'worker.js'), 'other');
  writeFileSync(join(outside, 'sheets.wasm'), 'other');
  rmSync(site, { recursive: true });
  try { symlinkSync(outside, site, 'dir'); }
  catch(e) { if (e.code === 'EPERM' || e.code === 'EACCES') return t.skip('symlinks unavailable on this runner'); throw e; }
  assert.throws(() => releaseManifest(root, sha), /symbolic link/);
});
