/**
 * Narrow CI bridge for the real Page shell draft interaction, not the full E2E suite.
 * GitHub Linux/Windows runners have Chrome; a missing binary/build or skipped target
 * is a failure there. Workers Builds has no browser. Local opt-in: OA_DRAFT_SHELL_E2E=1.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { findChrome } from '../src/snapshot.ts';

const names = [
  'a local owner can pick a real Page element and edit only its isolated draft preview',
  ...['hosted', 'hosted-origin', 'snapshot', 'viewer', 'restricted'].map(state => `does not expose a draft action for ${state}`),
];
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Node matches the test name (including ancestors); only the six exact leaves end with these names.
const pattern = `(?:^|\\s)(?:${names.map(escape).join('|')})$`;
function exactPasses(tap: string, wanted = names): boolean {
  const lines = tap.split(/\r?\n/);
  if (!wanted.every(name => lines.filter(line => new RegExp(`^\\s*ok \\d+ - ${escape(name)}$`).test(line.trimEnd())).length === 1)) return false;
  // A filtered-out suite is not a success; no extra leaves, skips, todos or failures.
  const count = (key: string) => Number(lines.find(line => line.startsWith('# ' + key + ' '))?.slice(key.length + 3));
  return count('tests') === wanted.length && count('pass') === wanted.length &&
    count('fail') === 0 && count('skipped') === 0 && count('cancelled') === 0 && count('todo') === 0;
}
test('draft shell CI bridge refuses missing, skipped, duplicate or extra test results', () => {
  const lines = names.map((name, i) => `    ok ${i + 1} - ${name}`);
  const summary = '# tests 6\n# pass 6\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0';
  const tap = lines.join('\n') + '\n' + summary;
  assert.ok(exactPasses(tap));
  assert.ok(!exactPasses(tap.replace(lines[0]!, lines[0] + ' # SKIP no Chrome')));
  assert.ok(!exactPasses(tap.replace(lines[0]!, '')));
  assert.ok(!exactPasses(tap + '\n' + lines[0]));
  assert.ok(!exactPasses(tap.replace('# tests 6', '# tests 7')));
  assert.ok(!exactPasses('1..0\n# tests 0\n# pass 0\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0'));
  assert.ok(names.every(name => new RegExp(pattern).test('parent ' + name)));
  assert.ok(!new RegExp(pattern).test(names[0] + ' extra'));
});

function isolatedHomeEnv(home: string, make: (name: string) => string, platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'win32') return { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home };
  // Windows Known Folders need a coherent, existing temporary profile; never fall back to the runner's profile.
  const root = win32.parse(home).root;
  return { HOME: home, USERPROFILE: home,
    ...(/^[a-z]:\\$/i.test(root) ? { HOMEDRIVE: root.slice(0, 2), HOMEPATH: home.slice(2) } : {}),
    APPDATA: make('home/AppData/Roaming'), LOCALAPPDATA: make('home/AppData/Local') };
}
test('draft shell fixture gives Windows a coherent empty profile and preserves the Linux home', () => {
  const home = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\oa-fixture\\home';
  const made: string[] = [];
  const make = (name: string) => { made.push(name); return win32.join(home, '..', name); };
  const windows = isolatedHomeEnv(home, make, 'win32');
  assert.equal(windows.APPDATA, win32.join(home, 'AppData', 'Roaming'));
  assert.equal(windows.LOCALAPPDATA, win32.join(home, 'AppData', 'Local'));
  assert.equal(windows.USERPROFILE, home);
  assert.equal(windows.HOME, home);
  assert.equal(windows.HOMEDRIVE! + windows.HOMEPATH!, home);
  assert.deepEqual(made, ['home/AppData/Roaming', 'home/AppData/Local']);
  assert.deepEqual(isolatedHomeEnv('/tmp/home', make, 'linux'), {
    HOME: '/tmp/home', USERPROFILE: '/tmp/home', APPDATA: '/tmp/home', LOCALAPPDATA: '/tmp/home',
  });
  assert.equal(made.length, 2);
});

const github = process.env.GITHUB_ACTIONS === 'true' && !process.env.WORKERS_CI;
const requested = process.env.OA_DRAFT_SHELL_E2E === '1';
const run = !process.env.WORKERS_CI && (github || requested);
test('real draft shell selection and denied contexts (six named E2E tests)', {
  skip: run ? false : 'requires GitHub Chrome runner or OA_DRAFT_SHELL_E2E=1; not on Workers Builds',
  timeout: 300_000,
}, () => {
  const root = resolve(import.meta.dirname, '../../..');
  const chrome = findChrome();
  assert.ok(chrome, 'Chrome/Chromium/Edge is required for the draft shell E2E');
  for (const file of ['comments.js', 'comments.css'])
    assert.ok(existsSync(join(root, 'dist/daemon/frame-host/client', file)), `Build the frame client before draft shell E2E: missing ${file}`);

  const temp = mkdtempSync(join(tmpdir(), 'oa-draft-shell-ci-'));
  try {
    // Do not let the daemon discover existing personal apps, credentials, remotes, sessions or projects.
    const make = (name: string) => { const p = join(temp, name); mkdirSync(p, { recursive: true, mode: 0o700 }); return p; };
    const home = make('home'), tmp = make('tmp'), appHome = make('app-home'), workspace = make('workspace');
    const keep = new Set(['PATH','PATHEXT','SYSTEMROOT','SYSTEMDRIVE','WINDIR','COMSPEC','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432','LANG','LC_ALL','CI','GITHUB_ACTIONS','RUNNER_OS']);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.has(key.toUpperCase()))) as NodeJS.ProcessEnv;
    Object.assign(env, {
      ...isolatedHomeEnv(home, make),
      XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_RUNTIME_DIR: make('runtime'),
      TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      OPEN_ARTIFACTS_HOME: make('oa-home'), OPEN_ARTIFACTS_APP_HOME: appHome,
      OPEN_ARTIFACTS_HOME_WORKSPACE: workspace, OPEN_ARTIFACTS_USER_TYPES: make('types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: make('servers'),
      OPEN_ARTIFACTS_PASEO: 'off', OPEN_ARTIFACTS_ORCA: 'off', OPEN_ARTIFACTS_RELEASE_NOTES: 'off',
      OPEN_ARTIFACTS_DOWNLOADS: 'folder',
      E2E_CHROME: chrome, E2E_BROWSER: '1', E2E_KEEP: '0',
    });
    const child = spawnSync(process.execPath, [
      '--import', pathToFileURL(join(root, 'scripts/test-env.mjs')).href, '--test', '--test-concurrency=1',
      '--test-reporter=tap', '--test-name-pattern=' + pattern,
      join(root, 'e2e/page-dev-panel.test.mjs'), join(root, 'e2e/beside-dev-panel.test.mjs'),
    ], { cwd: root, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    const log = child.stdout ?? '';
    assert.ifError(child.error);
    assert.equal(child.status, 0, `draft shell child failed: ${child.signal ?? ''}\n${log}\n${child.stderr ?? ''}`);
    assert.ok(exactPasses(log), `Expected exactly six named, unskipped E2E leaves.\n${log}\n${child.stderr ?? ''}`);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});
