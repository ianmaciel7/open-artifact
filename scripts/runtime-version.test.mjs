/** Exercises the release guard with tiny local executable fixtures, not an installed or running daemon. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertBundledRuntimeVersion, assertRuntimePackageVersion } from './runtime-version.mjs';

const expected = '0.26.4';
function fixture(t, body) {
  const dir = mkdtempSync(join(tmpdir(), 'oa-runtime-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = join(dir, 'bundle.mjs');
  writeFileSync(bundle, `if (process.argv[2] !== '--version') process.exit(99);\n${body}\n`);
  return { dir, bundle };
}

test('accepts the version reported by a local bundle', (t) => {
  const { bundle } = fixture(t, "console.log('0.26.4')");
  assert.doesNotThrow(() => assertRuntimePackageVersion(bundle, expected, expected));
});

test('refuses a bundle whose actual version differs even though metadata matches', (t) => {
  const { bundle } = fixture(t, "console.log('0.26.2')");
  assert.throws(() => assertRuntimePackageVersion(bundle, expected, expected), /bundled daemon reports 0\.26\.2, the package is 0\.26\.4/);
});

test('refuses missing and differing metadata before probing the bundle', (t) => {
  const { bundle, dir } = fixture(t, "import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; writeFileSync(join(import.meta.dirname, 'ran'), 'yes'); console.log('0.26.4')");
  for (const declared of [undefined, '0.26.2']) {
    assert.throws(() => assertRuntimePackageVersion(bundle, expected, declared), /daemon sources are 0\.26\.4/);
  }
  assert.equal(existsSync(join(dir, 'ran')), false);
});

test('refuses additional output instead of accepting a version substring', (t) => {
  const { bundle } = fixture(t, "console.log('0.26.4 extra')");
  assert.throws(() => assertBundledRuntimeVersion(bundle, expected), /bundled daemon reports 0\.26\.4 extra/);
});

test('refuses a failed probe and a hung probe', (t) => {
  const bad = fixture(t, 'process.exit(7)');
  const hung = fixture(t, 'setInterval(() => {}, 1000)');
  assert.throws(() => assertBundledRuntimeVersion(bad.bundle, expected), /could not verify bundled daemon version/);
  assert.throws(() => assertBundledRuntimeVersion(hung.bundle, expected, 100), /could not verify bundled daemon version/);
});
