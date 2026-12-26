/**
 * An agent's page in Orca (`orca-open.ts`): Orca's command line, run in the agent's folder with the terminal's own
 * variables left out, brings a tab of the same artifact to the front or opens one; an Orca older than `--focus` is
 * asked again without it; nothing runs when the person turned automatic opening off or there is no command line.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HostRun, HostRunResult } from '../src/host-starters.ts';
import { ORCA_CONTEXT_ENV, automaticOpening, openPageInOrca, samePage } from '../src/orca-open.ts';
import { browseCommand, systemBrowse } from '../src/harness.ts';

const workspace = tempDir('open-artifacts-orca-ws-');
const VIEW = 'http://127.0.0.1:4801/a/art_board?lang=en';
const ok = (result: unknown): HostRunResult => ({ ok: true, stdout: JSON.stringify({ ok: true, result }) });
const refused = (code: string, message: string): HostRunResult => ({ ok: false, stdout: JSON.stringify({ ok: false, error: { code, message } }), stderr: '', message: 'Command failed' });

/** A fake command line: answers each run with what `answer` gives, and keeps what it was run with. */
function fake(answer: (args: string[]) => HostRunResult) {
  const runs: Array<{ command: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }> = [];
  const run: HostRun = async (command, args, options) => {
    runs.push({ command, args, ...options });
    return answer(args);
  };
  return { run, runs };
}

const BASE_ENV: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', ORCA_USER_DATA_PATH: '/srv/orca-data' };

test('orca: a tab that shows the same artifact comes to the front; nothing new is opened', async () => {
  const { run, runs } = fake((args) =>
    args[1] === 'list'
      ? ok({
          tabs: [
            { url: 'http://127.0.0.1:4801/a/art_other', browserPageId: 'page-other' },
            { url: 'http://127.0.0.1:9999/a/art_board', browserPageId: 'page-elsewhere' },
            { url: 'http://127.0.0.1:4801/a/art_board?panel=share', browserPageId: 'page-7' },
          ],
        })
      : ok({ tab: { browserPageId: 'page-7' } }),
  );
  const lines: string[] = [];
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run, env: BASE_ENV, log: (l) => lines.push(l) }), true);
  assert.deepEqual(
    runs.map((r) => r.args),
    [
      ['tab', 'list', '--worktree', 'active', '--json'],
      ['tab', 'switch', '--page', 'page-7', '--worktree', 'active', '--json', '--focus'],
    ],
  );
  assert.ok(runs.every((r) => r.command === '/opt/orca'));
  assert.equal(runs[0]!.timeoutMs, 8_000);
  assert.equal(runs[1]!.timeoutMs, 15_000);
  assert.deepEqual(lines, []);
});

test('orca: with no tab of the artifact, a new one is opened in front, in the agent\'s folder, without the terminal\'s variables', async () => {
  const { run, runs } = fake((args) => (args[1] === 'list' ? ok({ tabs: [] }) : ok({ tab: { browserPageId: 'page-1' } })));
  const env: NodeJS.ProcessEnv = { ...BASE_ENV, OPEN_ARTIFACTS_BROWSER: 'orca', HOME: '/home/person' };
  for (const name of ORCA_CONTEXT_ENV) env[name] = `stale-${name}`;
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run, env }), true);
  assert.deepEqual(
    runs.map((r) => r.args),
    [
      ['tab', 'list', '--worktree', 'active', '--json'],
      ['tab', 'create', '--url', VIEW, '--worktree', 'active', '--json', '--focus'],
    ],
  );
  for (const r of runs) {
    assert.equal(r.cwd, workspace);
    for (const name of ORCA_CONTEXT_ENV) assert.equal(r.env?.[name], undefined, `${name} is left out`);
    assert.equal(r.env?.ORCA_USER_DATA_PATH, '/srv/orca-data', 'which Orca is kept');
    assert.equal(r.env?.HOME, '/home/person');
    assert.equal(r.env?.PATH, '/usr/bin:/bin');
  }
  assert.equal(env.ORCA_WORKTREE_ID, 'stale-ORCA_WORKTREE_ID', 'the daemon\'s own environment is not changed');
});

test('orca: an Orca older than --focus is asked again without it, for a new tab and for a switch', async () => {
  const unknown = refused('invalid_argument', 'Unknown flag: --focus');
  const created = fake((args) => (args[1] === 'list' ? ok({ tabs: [] }) : args.includes('--focus') ? unknown : ok({})));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: created.run, env: BASE_ENV }), true);
  assert.deepEqual(created.runs.slice(1).map((r) => r.args), [
    ['tab', 'create', '--url', VIEW, '--worktree', 'active', '--json', '--focus'],
    ['tab', 'create', '--url', VIEW, '--worktree', 'active', '--json'],
  ]);

  // Not as an envelope: what it printed on stderr says it.
  const plain: HostRunResult = { ok: false, stdout: '', stderr: "error: unexpected argument '--focus' found", message: 'Command failed' };
  const switched = fake((args) => (args[1] === 'list' ? ok({ tabs: [{ url: VIEW, browserPageId: 'page-3' }] }) : args.includes('--focus') ? plain : ok({})));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: switched.run, env: BASE_ENV }), true);
  assert.deepEqual(switched.runs.slice(1).map((r) => r.args), [
    ['tab', 'switch', '--page', 'page-3', '--worktree', 'active', '--json', '--focus'],
    ['tab', 'switch', '--page', 'page-3', '--worktree', 'active', '--json'],
  ]);

  // Any other refusal is not asked again.
  const other = fake((args) => (args[1] === 'list' ? ok({ tabs: [] }) : refused('runtime_unavailable', 'No paired Orca desktop is hosting browser pages')));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: other.run, env: BASE_ENV }), false);
  assert.equal(other.runs.length, 2);
});

test('orca: when Orca cannot list the tabs or open one, the answer is false and the log says what Orca said', async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  // Orca not running, or no workspace has the folder: the listing ends it.
  const notRunning = fake(() => refused('runtime_unavailable', 'Orca is not running'));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: notRunning.run, env: BASE_ENV, log }), false);
  assert.equal(notRunning.runs.length, 1);
  assert.match(lines.at(-1)!, /orca: no tabs listed for .*: Orca is not running/);

  // No paired desktop shows pages.
  const noDesktop = fake((args) => (args[1] === 'list' ? ok({ tabs: [] }) : refused('runtime_unavailable', 'No paired Orca desktop is hosting browser pages.')));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: noDesktop.run, env: BASE_ENV, log }), false);
  assert.match(lines.at(-1)!, /orca: no tab opened for http:\/\/127\.0\.0\.1:4801\/a\/art_board\?lang=en in .*: No paired Orca desktop is hosting browser pages\./);

  // A tab that does not come to the front: a new one instead.
  const gone = fake((args) => (args[1] === 'list' ? ok({ tabs: [{ url: VIEW, browserPageId: 'page-9' }] }) : args[1] === 'switch' ? refused('selector_not_found', 'No tab page-9') : ok({})));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: gone.run, env: BASE_ENV, log }), true);
  assert.deepEqual(gone.runs.map((r) => r.args[1]), ['list', 'switch', 'create']);
  assert.match(lines.at(-1)!, /did not come to the front \(No tab page-9\); a new tab instead/);

  // It printed nothing to read (crashed, timed out).
  const crashed = fake(() => ({ ok: false, stdout: '', stderr: '', message: 'spawn /opt/orca ENOENT' }));
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run: crashed.run, env: BASE_ENV, log }), false);
  assert.match(lines.at(-1)!, /ENOENT/);
});

test('orca: nothing runs when automatic opening is off, with no command line, for another address or folder', async () => {
  const { run, runs } = fake(() => ok({ tabs: [] }));
  for (const value of ['none', 'OFF', '0', 'false', ' none ']) {
    assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: '/opt/orca', run, env: { ...BASE_ENV, OPEN_ARTIFACTS_BROWSER: value } }), false, value);
  }
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { program: null, run, env: BASE_ENV }), false);
  // The command line looked for: `OPEN_ARTIFACTS_ORCA=off` says not to use Orca.
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { run, env: { ...BASE_ENV, OPEN_ARTIFACTS_ORCA: 'off' } }), false);
  assert.equal(await openPageInOrca({ workspace, viewUrl: 'open-artifacts://artifact/art_board' }, { program: '/opt/orca', run, env: BASE_ENV }), false);
  assert.equal(await openPageInOrca({ workspace, viewUrl: 'file:///etc/passwd' }, { program: '/opt/orca', run, env: BASE_ENV }), false);
  assert.equal(await openPageInOrca({ workspace: 'relative/folder', viewUrl: VIEW }, { program: '/opt/orca', run, env: BASE_ENV }), false);
  assert.equal(await openPageInOrca({ workspace: join(workspace, 'not-there'), viewUrl: VIEW }, { program: '/opt/orca', run, env: BASE_ENV }), false);
  assert.equal(runs.length, 0);
  // `OPEN_ARTIFACTS_ORCA` names the command line.
  assert.equal(await openPageInOrca({ workspace, viewUrl: VIEW }, { run, env: { ...BASE_ENV, OPEN_ARTIFACTS_ORCA: '/srv/bin/orca-ide' } }), true);
  assert.equal(runs[0]?.command, '/srv/bin/orca-ide');
});

test('orca: OPEN_ARTIFACTS_BROWSER says off, Orca only or the browser; off keeps the browser closed', () => {
  assert.equal(automaticOpening({}), 'browser');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: '' }), 'browser');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: 'none' }), 'off');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: 'False' }), 'off');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: 'orca' }), 'orca');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: 'Orca' }), 'orca');
  assert.equal(automaticOpening({ OPEN_ARTIFACTS_BROWSER: 'firefox' }), 'browser');
  const was = process.env.OPEN_ARTIFACTS_BROWSER;
  process.env.OPEN_ARTIFACTS_BROWSER = ' none ';
  try {
    // Refused before anything is spawned. (`orca` leaves the browser to other callers, a sign-in link say; agents'
    // pages skip it in `HarnessHub.show`, which `orca-open-daemon.test.ts` covers.)
    assert.equal(systemBrowse(VIEW), false);
  } finally {
    if (was === undefined) delete process.env.OPEN_ARTIFACTS_BROWSER;
    else process.env.OPEN_ARTIFACTS_BROWSER = was;
  }
});

test('orca: the same page is the same artifact on the same daemon, whatever the panel or query', () => {
  assert.equal(samePage('http://127.0.0.1:4801/a/art_x', 'http://127.0.0.1:4801/a/art_x?panel=export'), true);
  assert.equal(samePage('http://127.0.0.1:4801/a/art_x/', 'http://127.0.0.1:4801/a/art_x'), true);
  assert.equal(samePage('http://127.0.0.1:4801/a/art_x', 'http://127.0.0.1:4802/a/art_x'), false);
  assert.equal(samePage('http://127.0.0.1:4801/a/art_x', 'http://127.0.0.1:4801/a/art_y'), false);
  assert.equal(samePage('http://127.0.0.1:4801/', 'http://127.0.0.1:4801/'), false);
  assert.equal(samePage('not a url', 'http://127.0.0.1:4801/a/art_x'), false);
});

test('browser: a link is one argument of a program started directly, on every platform', () => {
  const link = 'https://site.example/link/device?code=AB-12&next=a%20b';
  assert.deepEqual(browseCommand('darwin', link), { command: 'open', args: [link] });
  assert.deepEqual(browseCommand('linux', link), { command: 'xdg-open', args: [link] });
  const windows = browseCommand('win32', link, 'C:\\Windows');
  assert.deepEqual(windows, { command: 'C:\\Windows\\System32\\rundll32.exe', args: ['url.dll,FileProtocolHandler', link] });
  // No command interpreter on any platform, whatever the link holds.
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const launch = browseCommand(platform, 'https://site.example/a?x=1&y=2|z');
    assert.ok(launch);
    assert.doesNotMatch(launch.command, /(^|[\\/])(cmd|powershell|pwsh|sh|bash)(\.exe)?$/i);
    assert.equal(launch.args.at(-1), new URL('https://site.example/a?x=1&y=2|z').href);
  }
  // Spaces, quotes and control characters never arrive raw.
  const odd = browseCommand('win32', 'https://site.example/a b"c\td');
  assert.ok(odd);
  assert.doesNotMatch(odd.args.at(-1)!, /[\s"]/);
  // Only http(s) links, and only what parses as one.
  for (const refused of ['file:///c:/windows/system32/calc.exe', 'javascript:alert(1)', 'ms-settings:', 'not a link', '']) {
    assert.equal(browseCommand('win32', refused), null, refused);
  }
  // Windows: the program is named by its full path, so a same-named file in the working folder is never started.
  assert.match(browseCommand('win32', link, undefined)!.command, /^[A-Za-z]:\\.+\\System32\\rundll32\.exe$/);
});
