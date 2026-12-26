/**
 * The first asynchronously loaded Motion snapshot should not wait for a normal edit debounce (#94).
 * The engine imports the shared UI kit (TSX); bundle this one read-only fixture with the repository's
 * already pinned esbuild, then run it in a child to keep its synthetic window/clock off other tests.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('first loaded Motion snapshot is prepared immediately, later edits remain debounced', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motion-first-snapshot-'));
  try {
    const bundle = join(dir, 'fixture.mjs');
    await build({
      entryPoints: [fileURLToPath(new URL('./first-snapshot.fixture.ts', import.meta.url))],
      bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
    });
    // Do not inherit the outer node:test IPC reporter context in the independent child.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ['--test', bundle], {
      env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stdout + '\n' + child.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
