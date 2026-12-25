// scripts/publish-plugin-repo.mjs against local bare repositories: the root layout, the root marketplace, tags,
// a second run, a version mismatch, --all and --skip-unauthenticated, and WorkBuddy's skill at the plugin's root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { skillPathOf } from './plugin-wrappers.mjs';
import { PLUGIN_REPOS, rewriteReadmeLinks, rootMarketplace, pluginVersion, publishStagedPlugin } from './publish-plugin-repo.mjs';

const SCRIPT = fileURLToPath(new URL('./publish-plugin-repo.mjs', import.meta.url));
const MARKETPLACES = fileURLToPath(new URL('../plugins/_marketplace/', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'publish-plugin-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (args, cwd) => {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const noCredentials = Object.fromEntries(
  [...Object.values(PLUGIN_REPOS).flatMap(({ env }) => [`${env}_DEPLOY_KEY`, `${env}_REPO_TOKEN`, `${env}_REPO`]), 'PLUGIN_REPOS_TOKEN', 'GITHUB_ACTIONS'].map(
    (name) => [name, ''],
  ),
);
const publish = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...identity, ...noCredentials } });
const files = (bare, ref) => git(['ls-tree', '-r', '--name-only', ref], bare).split(/\r?\n/).sort();

function bareRepo(name) {
  const bare = join(root, name);
  mkdirSync(dirname(bare), { recursive: true });
  git(['init', '-q', '--bare', '-b', 'main', bare], root);
  return { bare, remote: pathToFileURL(bare).href };
}

/** A built plugin folder for `app` under `<plugins>/<app>`, with the files its table entry asks for, the skill where it carries it. */
function plugin(plugins, app, version, { manifestVersion = version } = {}) {
  const dir = join(root, plugins, app);
  const { manifest, files: needed } = PLUGIN_REPOS[app];
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const skill = (file) => posix.join(skillPathOf(app), file);
  for (const file of needed) write(file, '{}\n');
  write(manifest, manifest.endsWith('.json') ? JSON.stringify({ name: 'open-artifacts', version: manifestVersion }) : `name: open-artifacts\nversion: ${manifestVersion}\n`);
  write('README.md', 'See [Settings](../../docs/settings.md) and [the plugins README](../README.md#install-and-upgrade).\n');
  write(skill('SKILL.md'), '---\nname: open-artifacts\ndescription: test\n---\n');
  write(skill('scripts/open-artifacts.mjs'), '// shim\n');
  write(skill('vendor/runtime.json'), JSON.stringify({ version }));
  write(skill('vendor/node_modules/x/index.js'), '// left out\n');
  return join(root, plugins);
}

test('every table entry names its own repository and environment prefix', () => {
  const entries = Object.values(PLUGIN_REPOS);
  assert.equal(new Set(entries.map(({ repo }) => repo)).size, entries.length);
  assert.equal(new Set(entries.map(({ env }) => env)).size, entries.length);
  for (const { repo, marketplace } of entries) {
    assert.match(repo, /^openartifactsai\/open-artifacts-[a-z-]+$/);
    if (marketplace) assert.doesNotThrow(() => rootMarketplace(JSON.parse(readFileSync(join(MARKETPLACES, marketplace), 'utf8'))));
  }
});

test('rootMarketplace points the one plugin at the folder the catalog is in', () => {
  assert.deepEqual(rootMarketplace({ name: 'm', plugins: [{ name: 'p', source: './claude-code' }] }), { name: 'm', plugins: [{ name: 'p', source: './' }] });
  assert.deepEqual(rootMarketplace({ name: 'm', plugins: [{ name: 'p', source: { source: 'local', path: './codex' } }] }).plugins[0].source, {
    source: 'local',
    path: './',
  });
  assert.throws(() => rootMarketplace({ plugins: [{ source: './a' }, { source: './b' }] }), /exactly one plugin/);
});

test('rewriteReadmeLinks turns links into the source repository into GitHub links', () => {
  assert.equal(
    rewriteReadmeLinks('[a](../../docs/settings.md) [b](../README.md#x) [c](#install) [d](https://example.com)'),
    '[a](https://github.com/openartifactsai/open-artifacts/blob/main/docs/settings.md) [b](https://github.com/openartifactsai/open-artifacts/blob/main/plugins/README.md#x) [c](#install) [d](https://example.com)',
  );
});

test('a plugin goes to the root of its repository and is tagged; a second run changes nothing', () => {
  const { bare, remote } = bareRepo('devin.git');
  const from = plugin('one', 'devin', '1.2.3');

  const first = publish('devin', '--from', from, '--remote', remote, '--version', 'v1.2.3');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /devin: pushed tag v1\.2\.3/);
  assert.deepEqual(files(bare, 'v1.2.3'), [
    '.mcp.json',
    'README.md',
    'hooks.json',
    'plugin.json',
    'skills/open-artifacts/SKILL.md',
    'skills/open-artifacts/scripts/open-artifacts.mjs',
    'skills/open-artifacts/vendor/runtime.json',
  ]);
  assert.match(git(['show', 'v1.2.3:README.md'], bare), /\]\(https:\/\/github\.com\/openartifactsai\/open-artifacts\/blob\/main\/docs\/settings\.md\)/);

  const again = publish('devin', '--from', from, '--remote', remote);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /no file changes/);
  assert.match(again.stdout, /already there/);
  assert.equal(git(['rev-list', '--count', 'main'], bare), '1');

  const next = publish('devin', '--from', plugin('two', 'devin', '1.3.0'), '--remote', remote);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(git(['show', 'v1.3.0:plugin.json'], bare)).version, '1.3.0', `${next.stdout}\n${next.stderr}`);
  assert.equal(JSON.parse(git(['show', 'v1.3.0:skills/open-artifacts/vendor/runtime.json'], bare)).version, '1.3.0', `${next.stdout}\n${next.stderr}`);
  assert.equal(git(['rev-list', '--count', 'main'], bare), '2');
});

test('the whole staged publication refuses a stale runtime or manifest before any commit, push or tag', () => {
  const runtime = 'skills/open-artifacts/vendor/runtime.json';
  const cfg = { app: 'devin', runtime, manifest: 'plugin.json', version: '1.3.0', tag: 'v1.3.0', branch: 'main', dryRun: false, log() {} };
  const simulate = (versions, overrides = {}) => {
    const calls = [];
    const opts = { ...cfg, ...overrides };
    const fakeGit = (args) => {
      calls.push(args);
      const [command, path] = args;
      if (command === 'show') {
        const file = path.slice(path.indexOf(':') + 1);
        if (!Object.hasOwn(versions, file)) throw new Error('missing staged file');
        return { stdout: versions[file] };
      }
      if (command === 'rev-parse') return { stdout: 'a'.repeat(40) };
      if (command === 'ls-files') return { stdout: 'plugin.json\0' };
      if (command === 'status') return { stdout: 'M  plugin.json' };
      return { stdout: '' };
    };
    return { calls, execute: () => publishStagedPlugin(fakeGit, 'fixture', opts) };
  };
  const good = JSON.stringify({ version: '1.3.0' });
  const old = JSON.stringify({ version: '1.2.3' });
  for (const bad of [
    { [runtime]: old, 'plugin.json': good },
    { [runtime]: good, 'plugin.json': old },
    { [runtime]: good, 'plugin.json': '{' },
    { [runtime]: good },
  ]) {
    const attempt = simulate(bad);
    assert.throws(attempt.execute);
    assert.ok(attempt.calls.some(([verb]) => verb === 'add'));
    assert.ok(!attempt.calls.some(([verb]) => ['commit', 'push', 'tag'].includes(verb)), JSON.stringify(attempt.calls));
  }
  const yaml = simulate({ [runtime]: good, 'plugin.yaml': 'version: 1.2.3\n' }, { manifest: 'plugin.yaml', app: 'hermes' });
  assert.throws(yaml.execute, /staged plugin.yaml/);
  assert.ok(!yaml.calls.some(([verb]) => ['commit', 'push', 'tag'].includes(verb)));
  const current = simulate({ [runtime]: good, 'plugin.json': good });
  current.execute();
  assert.deepEqual(current.calls.slice(0, 4), [['ls-files', '-z'], ['add', '-A'], ['add', '--renormalize', '.'], ['add', '-A']]);
  assert.deepEqual(current.calls.filter(([verb]) => verb === 'push'), [['push', 'origin', `${'a'.repeat(40)}:refs/heads/main`], ['push', 'origin', 'v1.3.0']]);
  const dry = simulate({ [runtime]: good, 'plugin.json': good }, { dryRun: true });
  dry.execute();
  assert.ok(!dry.calls.some(([verb]) => ['commit', 'push', 'tag'].includes(verb)));
});

test('staging the temporary clone re-reads same-size tracked files with old timestamps and handles add/delete', () => {
  const work = join(root, 'same-stat');
  mkdirSync(work);
  git(['init', '-q', '-b', 'main'], work);
  git(['config', 'core.trustctime', 'false'], work);
  git(['config', 'core.checkStat', 'minimal'], work);
  const runtime = 'skills/open-artifacts/vendor/runtime.json';
  const manifest = 'plugin.json';
  const stamp = new Date('2000-01-01T00:00:00Z');
  const write = (file, text) => {
    const path = join(work, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    utimesSync(path, stamp, stamp);
  };
  const old = JSON.stringify({ version: '1.2.3' });
  const next = JSON.stringify({ version: '1.3.0' });
  for (const file of [runtime, manifest]) write(file, old);
  write('removed.txt', 'old');
  git(['add', '-A'], work);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'old'], work);
  for (const file of [runtime, manifest]) write(file, next);
  rmSync(join(work, 'removed.txt'));
  write('added.txt', 'new');
  const calls = [];
  const actualGit = (args, cwd) => {
    calls.push(args);
    return { stdout: git(args, cwd) };
  };
  publishStagedPlugin(actualGit, work, { app: 'devin', runtime, manifest, version: '1.3.0', tag: 'v1.3.0', branch: 'main', dryRun: true, log() {} });
  assert.equal(JSON.parse(git(['show', ':' + runtime], work)).version, '1.3.0');
  assert.equal(JSON.parse(git(['show', ':' + manifest], work)).version, '1.3.0');
  assert.deepEqual(git(['ls-files'], work).split(/\r?\n/).sort(), ['added.txt', manifest, runtime].sort());
  assert.equal(git(['rev-list', '--count', 'HEAD'], work), '1');
  assert.equal(git(['tag'], work), '');
  assert.ok(!calls.some(([verb]) => ['commit', 'push', 'tag'].includes(verb)));
});

test('the staged version reader handles the current Hermes YAML scalar and rejects ambiguity', () => {
  assert.equal(pluginVersion('plugin.yaml', 'name: fixture\nversion: 1.3.0\n'), '1.3.0');
  assert.equal(pluginVersion('plugin.yaml', 'name: fixture\r\nversion: "1.3.0" # current\r\n'), '1.3.0');
  assert.equal(pluginVersion('plugin.yaml', 'version: 1.2.3\nversion: 1.3.0\n'), undefined);
  assert.equal(pluginVersion('plugin.yaml', 'nested:\n  version: 1.3.0\n'), undefined);
  assert.equal(pluginVersion('plugin.yaml', 'version: 1.3.0#not-comment\n'), undefined);
  assert.equal(pluginVersion('plugin.yaml', 'version: 1.3.0\n"version": 1.2.3\n'), undefined);
  assert.equal(pluginVersion('plugin.yaml', 'version: 1.3.0\n---\nname: another\n'), undefined);
  assert.equal(pluginVersion('plugin.toml', 'version = "1.3.0"'), undefined);
});

test('an app that installs from a marketplace gets a catalog whose plugin is the root', () => {
  for (const [app, source] of [
    ['claude-code', './'],
    ['copilot', './'],
    ['codex', { source: 'local', path: './' }],
    ['workbuddy', './'],
  ]) {
    const { bare, remote } = bareRepo(`market-${app}.git`);
    const run = publish(app, '--from', plugin('market', app, '2.0.0'), '--remote', remote);
    assert.equal(run.status, 0, run.stderr);
    const catalog = JSON.parse(git(['show', `v2.0.0:${PLUGIN_REPOS[app].marketplace}`], bare));
    assert.equal(catalog.name, 'open-artifacts');
    assert.deepEqual(catalog.plugins.map((entry) => [entry.name, entry.source]), [['open-artifacts', source]]);
    assert.ok(files(bare, 'v2.0.0').includes(PLUGIN_REPOS[app].manifest));
  }
});

test('WorkBuddy\'s plugin carries the skill at its root: checked there, published there, no skills/ folder', () => {
  assert.equal(skillPathOf('workbuddy'), '.');
  assert.equal(skillPathOf('devin'), 'skills/open-artifacts');
  const { bare, remote } = bareRepo('workbuddy-root.git');
  const run = publish('workbuddy', '--from', plugin('root', 'workbuddy', '2.1.0'), '--remote', remote);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(files(bare, 'v2.1.0'), [
    '.codebuddy-plugin/marketplace.json',
    '.codebuddy-plugin/plugin.json',
    '.mcp.json',
    'README.md',
    'SKILL.md',
    'hooks/hooks.json',
    'scripts/open-artifacts.mjs',
    'vendor/runtime.json',
  ]);

  // Built the other way (the skill in skills/), it is refused: its runtime is not where WorkBuddy's plugin has it.
  const dir = join(root, 'nested', 'workbuddy');
  for (const [file, text] of [
    ['.codebuddy-plugin/plugin.json', JSON.stringify({ name: 'open-artifacts', version: '2.1.0' })],
    ['.mcp.json', '{}'],
    ['hooks/hooks.json', '{}'],
    ['skills/open-artifacts/scripts/open-artifacts.mjs', '// shim\n'],
    ['skills/open-artifacts/vendor/runtime.json', JSON.stringify({ version: '2.1.0' })],
  ]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const nested = publish('workbuddy', '--from', join(root, 'nested'), '--remote', bareRepo('workbuddy-nested.git').remote);
  assert.notEqual(nested.status, 0);
  assert.match(nested.stderr, /missing plugin file: .*workbuddy[\\/]scripts[\\/]open-artifacts\.mjs/);
});

test("a release whose version is not the build's is refused before anything is pushed", () => {
  const { bare, remote } = bareRepo('mismatch.git');
  const stale = publish('devin', '--from', plugin('three', 'devin', '0.9.0'), '--remote', remote, '--version', 'v1.0.0');
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /runtime\.json says 0\.9\.0, the release is 1\.0\.0/);

  const manifest = publish('devin', '--from', plugin('four', 'devin', '1.0.0', { manifestVersion: '0.9.0' }), '--remote', remote);
  assert.notEqual(manifest.status, 0);
  assert.match(manifest.stderr, /plugin\.json says 0\.9\.0, the release is 1\.0\.0/);
  assert.equal(git(['tag'], bare), '');

  const yamlRepo = bareRepo('mismatch-yaml.git');
  const yaml = publish('hermes', '--from', plugin('four-yaml', 'hermes', '1.0.0', { manifestVersion: '0.9.0' }), '--remote', yamlRepo.remote);
  assert.notEqual(yaml.status, 0);
  assert.match(yaml.stderr, /plugin\.yaml says 0\.9\.0/);
  assert.equal(git(['tag'], yamlRepo.bare), '');
});

test('--dry-run says what would change and pushes nothing', () => {
  const { bare, remote } = bareRepo('dry.git');
  const run = publish('devin', '--from', plugin('five', 'devin', '2.0.0'), '--remote', remote, '--dry-run');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /dry run: 7 changed path\(s\) for v2\.0\.0/);
  assert.equal(git(['tag'], bare), '');
});

test('--all publishes every plugin to its own repository, goes on after one fails and reports it', () => {
  const apps = Object.keys(PLUGIN_REPOS);
  for (const app of apps) plugin('all', app, '3.0.0', { manifestVersion: app === 'grok' ? '2.9.0' : '3.0.0' });
  const bares = Object.fromEntries(apps.map((app) => [app, bareRepo(join('remotes', `${basename(PLUGIN_REPOS[app].repo)}.git`)).bare]));

  const run = publish('--all', '--from', join(root, 'all'), '--remote-base', `${pathToFileURL(join(root, 'remotes')).href}/`, '--skip-unauthenticated');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /grok: grok's \.grok-plugin\/plugin\.json says 2\.9\.0/);
  assert.match(run.stderr, /not published: grok$/m);
  for (const app of apps) assert.equal(git(['tag'], bares[app]), app === 'grok' ? '' : 'v3.0.0', app);
  assert.ok(files(bares.hermes, 'v3.0.0').includes('plugin.yaml'));
  assert.ok(files(bares.zcode, 'v3.0.0').includes('marketplace.json'));
});

test('--skip-unauthenticated leaves a repository it has no key or token for', () => {
  const run = publish('--all', '--from', join(root, 'all'), '--skip-unauthenticated');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.match(/skipping the sync to openartifactsai\/open-artifacts-/g)?.length, Object.keys(PLUGIN_REPOS).length);
});

test('an unknown app, or neither an app nor --all, is refused', () => {
  assert.match(publish('nope').stderr, /no plugin repository for "nope"/);
  assert.match(publish().stderr, /name one app/);
  assert.match(publish('--all', '--remote', 'x').stderr, /not with --all/);
});

test('a local commit hook that changes the checked version cannot publish it; an unchanged checked commit can still be tagged', () => {
  const isolation = join(root, 'post-commit-guard');
  mkdirSync(isolation);
  const home = join(isolation, 'home');
  mkdirSync(home);
  const env = { ...process.env, ...identity, ...noCredentials, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'empty.gitconfig'), GIT_ALLOW_PROTOCOL: 'file' };
  const localGit = (args, cwd, { allowFailure = false } = {}) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    if (!allowFailure) assert.equal(r.status, 0, r.stderr);
    return r;
  };
  const make = (name) => {
    const bare = join(isolation, name + '.git'), work = join(isolation, name);
    mkdirSync(work);
    localGit(['init', '-q', '--bare', '-b', 'main', bare], isolation);
    localGit(['init', '-q', '-b', 'main'], work);
    localGit(['remote', 'add', 'origin', pathToFileURL(bare).href], work);
    const runtime = 'vendor/runtime.json';
    mkdirSync(join(work, 'vendor'));
    writeFileSync(join(work, runtime), '{"version":"1.3.0"}\n');
    writeFileSync(join(work, 'plugin.json'), '{"version":"1.3.0"}\n');
    return { bare, work, cfg: { app: 'fixture', runtime, manifest: 'plugin.json', version: '1.3.0', tag: 'v1.3.0', branch: 'main', dryRun: false, log() {} } };
  };
  const bad = make('bad');
  const hooks = join(bad.work, 'fixture-hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nprintf "%s\\n" \'{"version":"1.2.3"}\' > vendor/runtime.json\ngit add vendor/runtime.json\n', { mode: 0o755 });
  localGit(['config', 'core.hooksPath', hooks], bad.work);
  writeFileSync(join(bad.work, '.git', 'info', 'exclude'), 'fixture-hooks/\n');
  assert.throws(() => publishStagedPlugin(localGit, bad.work, bad.cfg), /committed vendor\/runtime.json/);
  assert.equal(JSON.parse(localGit(['show', 'HEAD:vendor/runtime.json'], bad.work).stdout).version, '1.2.3');
  assert.equal(localGit(['show-ref'], bad.bare, { allowFailure: true }).stdout.trim(), '');
  const good = make('good');
  publishStagedPlugin(localGit, good.work, good.cfg);
  const head = localGit(['rev-parse', 'HEAD'], good.work).stdout.trim();
  assert.equal(localGit(['rev-parse', 'main'], good.bare).stdout.trim(), head);
  assert.equal(localGit(['rev-parse', 'v1.3.0^{}'], good.bare).stdout.trim(), head);
  for (const file of ['vendor/runtime.json', 'plugin.json']) assert.equal(JSON.parse(localGit(['show', 'v1.3.0:' + file], good.bare).stdout).version, '1.3.0');
  publishStagedPlugin(localGit, good.work, good.cfg);
  assert.equal(localGit(['rev-parse', 'main'], good.bare).stdout.trim(), head);
  assert.equal(localGit(['rev-parse', 'v1.3.0^{}'], good.bare).stdout.trim(), head);
});
