#!/usr/bin/env node
/**
 * Publishes a built agent plugin (`dist/plugins/<app>/`) to the repository its app installs it from, so nobody has
 * to download the release ZIP and an upgrade is the app's own update command (or `git pull`):
 *
 *   antigravity  openartifactsai/open-artifacts-agy          agy plugin install https://github.com/openartifactsai/open-artifacts-agy
 *   grok         openartifactsai/open-artifacts-grok         grok plugin install openartifactsai/open-artifacts-grok --trust
 *   claude-code  openartifactsai/open-artifacts-claude-code  claude plugin marketplace add openartifactsai/open-artifacts-claude-code
 *   codex        openartifactsai/open-artifacts-codex        codex plugin marketplace add openartifactsai/open-artifacts-codex
 *   copilot      openartifactsai/open-artifacts-copilot      copilot plugin marketplace add openartifactsai/open-artifacts-copilot
 *   cursor       openartifactsai/open-artifacts-cursor       git clone … ~/.cursor/plugins/local/open-artifacts
 *   devin        openartifactsai/open-artifacts-devin        devin plugins install openartifactsai/open-artifacts-devin
 *   zcode        openartifactsai/open-artifacts-zcode        git clone …, added in ZCode as a plugin marketplace
 *   hermes       openartifactsai/open-artifacts-hermes       git clone … ~/.hermes/plugins/open-artifacts
 *   workbuddy    openartifactsai/open-artifacts-workbuddy    added in WorkBuddy as a plugin marketplace (owner/repo)
 *
 * The repository's root is the plugin folder, the skill and its vendored daemon included (in `skills/open-artifacts/`;
 * WorkBuddy's at the root, as `scripts/plugin-wrappers.mjs` `SKILL_AT` says). For an app that installs
 * from a marketplace (Claude Code, Codex, Copilot CLI, WorkBuddy) the root is also a marketplace of that one plugin: the
 * catalog from `plugins/_marketplace/` is written with the plugin's source set to the root (`./`). Relative links of
 * the READMEs are rewritten to this repository on GitHub. Each release commits the build and tags it `v<version>`.
 *
 *   node scripts/publish-plugin-repo.mjs <app> [--version x.y.z] [--build] [--dry-run] [--repo owner/name] [--branch main]
 *                                              [--from <plugins dir>] [--remote <git url>]
 *   node scripts/publish-plugin-repo.mjs --all [--version x.y.z] [--build] [--dry-run] [--skip-unauthenticated]
 *                                              [--branch main] [--from <plugins dir>] [--remote-base <url>]
 *
 * The version (`--version`, a leading `v` allowed; default the built daemon's) must be the one in the plugin's skill's
 * `vendor/runtime.json` and in the manifest: a tag that names another
 * version would install a plugin that says it is something else. Every file of the repository but `.git` is replaced.
 * A tag that is already there is left as it is. `--all` goes on after a repository fails and exits 1 at the end.
 *
 * Authentication, per repository (first match wins; `<APP>` is in the table below):
 *   1. `<APP>_DEPLOY_KEY`: an SSH private key installed as a write-enabled deploy key on that repository.
 *   2. `<APP>_REPO_TOKEN`: a GitHub token with Contents: Read and write on that repository.
 *   3. `PLUGIN_REPOS_TOKEN`: one such token for all of them.
 *   4. Local git or GitHub CLI credentials. `--skip-unauthenticated` (the release workflow) skips the repository instead.
 * `<APP>_REPO` names another repository. `--remote` (any git URL) and `--remote-base` (a URL the repository's name and
 * `.git` are added to) take the place of the GitHub address; the tests use them.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillPathOf } from './plugin-wrappers.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRepoBlob = 'https://github.com/openartifactsai/open-artifacts/blob/main';
/** The skill's runtime file and launcher in app `app`'s plugin (`skills/open-artifacts/…`, or WorkBuddy's at the root). */
const skillFile = (app, file) => posix.normalize(posix.join(skillPathOf(app), file));
const RUNTIME = 'vendor/runtime.json';
const ENTRY = 'scripts/open-artifacts.mjs';

/**
 * Per app: its repository, the prefix of its environment variables, its versioned manifest,
 * the other files a build must have, and the marketplace catalog written at the root, if the app wants one.
 */
export const PLUGIN_REPOS = {
  antigravity: { repo: 'openartifactsai/open-artifacts-agy', env: 'ANTIGRAVITY', manifest: 'plugin.json', files: ['mcp_config.json', 'hooks.json'] },
  grok: { repo: 'openartifactsai/open-artifacts-grok', env: 'GROK_PLUGIN', manifest: '.grok-plugin/plugin.json', files: ['.mcp.json', 'hooks/hooks.json'] },
  'claude-code': {
    repo: 'openartifactsai/open-artifacts-claude-code',
    env: 'CLAUDE_CODE_PLUGIN',
    manifest: '.claude-plugin/plugin.json',
    files: ['.mcp.json', 'hooks/hooks.json'],
    marketplace: '.claude-plugin/marketplace.json',
  },
  codex: {
    repo: 'openartifactsai/open-artifacts-codex',
    env: 'CODEX_PLUGIN',
    manifest: 'plugin.json',
    files: ['mcp.json', 'hooks/hooks.json'],
    marketplace: '.agents/plugins/marketplace.json',
  },
  copilot: {
    repo: 'openartifactsai/open-artifacts-copilot',
    env: 'COPILOT_PLUGIN',
    manifest: 'plugin.json',
    files: ['.mcp.json', 'hooks.json'],
    marketplace: '.github/plugin/marketplace.json',
  },
  cursor: { repo: 'openartifactsai/open-artifacts-cursor', env: 'CURSOR_PLUGIN', manifest: '.cursor-plugin/plugin.json', files: ['mcp.json', 'hooks/hooks.json'] },
  devin: { repo: 'openartifactsai/open-artifacts-devin', env: 'DEVIN_PLUGIN', manifest: 'plugin.json', files: ['.mcp.json', 'hooks.json'] },
  // ZCode's folder is a marketplace of itself already (plugins/zcode/marketplace.json, source ".").
  zcode: { repo: 'openartifactsai/open-artifacts-zcode', env: 'ZCODE_PLUGIN', manifest: '.zcode-plugin/plugin.json', files: ['.mcp.json', 'marketplace.json', 'extension/index.mjs'] },
  hermes: { repo: 'openartifactsai/open-artifacts-hermes', env: 'HERMES_PLUGIN', manifest: 'plugin.yaml', files: ['__init__.py', 'bridge.py'] },
  workbuddy: {
    repo: 'openartifactsai/open-artifacts-workbuddy',
    env: 'WORKBUDDY_PLUGIN',
    manifest: '.codebuddy-plugin/plugin.json',
    files: ['.mcp.json', 'hooks/hooks.json'],
    marketplace: '.codebuddy-plugin/marketplace.json',
  },
};

/** A marketplace catalog of one plugin in a subfolder, as one whose plugin is the folder the catalog is in. */
export function rootMarketplace(catalog) {
  if (!Array.isArray(catalog.plugins) || catalog.plugins.length !== 1) throw new Error('a marketplace catalog here lists exactly one plugin');
  const [plugin] = catalog.plugins;
  const source = typeof plugin.source === 'string' ? './' : { ...plugin.source, path: './' };
  return { ...catalog, plugins: [{ ...plugin, source }] };
}

/** A plugin README's links to the rest of this repository (`../../docs/…`, `../README.md`), as links to it on GitHub. */
export function rewriteReadmeLinks(markdown) {
  return markdown
    .replace(/\]\(\.\.\/\.\.\/([^)]+)\)/g, `](${sourceRepoBlob}/$1)`)
    .replace(/\]\(\.\.\/([^)]+)\)/g, `](${sourceRepoBlob}/plugins/$1)`);
}

const skip = (source) => !['node_modules', '__pycache__', '.DS_Store'].includes(basename(source));

/** The version declared by a built plugin. Hermes currently uses a simple top-level YAML scalar; do not
 * guess at other YAML forms or accept a missing/ambiguous declaration. */
export function pluginVersion(file, text) {
  if (file.endsWith('.json')) return JSON.parse(text).version;
  if (file.endsWith('.yaml')) {
    const lines = text.split(/\r?\n/);
    // The generated manifest is a single block mapping, not a general YAML document.
    if (lines.some((line) => /^(?:---|\.\.\.)(?:[ \t]|$)|^[%?:]/.test(line))) return undefined;
    const declarations = lines.filter((line) => /^(?:version|"version"|'version')[ \t]*:/.test(line));
    if (declarations.length !== 1) return undefined;
    const match = /^version[ \t]*:[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#]+))(?:[ \t]+#.*)?[ \t]*$/.exec(declarations[0]);
    return match?.[1] ?? match?.[2] ?? match?.[3];
  }
  return undefined;
}

/** Stage the copy, and verify the bytes that can be committed. The working tree might have changed while Git's
 * cached stat information still says a file is unchanged. Never push a branch or tag after an inconsistent stage. */
export function publishStagedPlugin(git, work, { app, runtime, manifest, version, tag, branch, dryRun, log }) {
  // A cloned index may still report the old stat information after a same-size replacement. Stage the additions
  // and removals, then force a fresh content pass for its tracked files. New repositories have no tracked files.
  const hadTracked = git(['ls-files', '-z'], work).stdout.length > 0;
  git(['add', '-A'], work);
  if (hadTracked) {
    // Stage removals first: renormalizing a deleted path would fail with an unable-to-stat error.
    git(['add', '--renormalize', '.'], work);
    git(['add', '-A'], work);
  }
  const assertVersionAt = (ref, kind) => {
    for (const file of [runtime, manifest]) {
      const declared = pluginVersion(file, git(['show', ref + ':' + file], work).stdout);
      if (declared !== version) throw new Error(`${app}'s ${kind} ${file} does not declare ${version}: refusing to publish ${tag}`);
    }
  };
  assertVersionAt('', 'staged');
  const status = git(['status', '--porcelain'], work).stdout.trim();
  const changed = status ? status.split(/\r?\n/).length : 0;
  if (dryRun) {
    log(`${app}: dry run: ${changed} changed path(s) for ${tag}, nothing pushed`);
    return;
  }
  if (!git(['config', 'user.name'], work, { allowFailure: true }).stdout.trim()) {
    git(['config', 'user.name', 'github-actions[bot]'], work);
    git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], work);
  }
  if (changed > 0) git(['commit', '-q', '-m', `Release ${tag}`], work);
  const head = git(['rev-parse', '--verify', 'HEAD'], work).stdout.trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw new Error(`${app}: cannot identify the release commit`);
  assertVersionAt(head, 'committed');
  if (changed > 0) {
    git(['push', 'origin', `${head}:refs/heads/${branch}`], work);
    log(`${app}: pushed Release ${tag} (${changed} path(s)) to ${branch}`);
  } else {
    log(`${app}: no file changes for ${tag}`);
  }
  if (git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], work, { allowFailure: true }).stdout.trim()) {
    log(`${app}: tag ${tag} is already there`);
  } else {
    git(['tag', '-a', tag, head, '-m', `Release ${tag}`], work);
    git(['push', 'origin', tag], work);
    log(`${app}: pushed tag ${tag}`);
  }
}

function main(args) {
  const arg = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const has = (name) => args.includes(`--${name}`);
  const log = (line) => console.log(`publish-plugin-repo: ${line}`);

  const all = has('all');
  const named = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
  if (all === Boolean(named)) throw new Error(`name one app (${Object.keys(PLUGIN_REPOS).join(', ')}) or pass --all`);
  if (named && !Object.hasOwn(PLUGIN_REPOS, named)) throw new Error(`no plugin repository for "${named}": ${Object.keys(PLUGIN_REPOS).join(', ')}`);
  if (all && (arg('repo') || arg('remote'))) throw new Error('--repo and --remote name one repository: not with --all');
  const apps = all ? Object.keys(PLUGIN_REPOS) : [named];

  const branch = arg('branch') || 'main';
  const dryRun = has('dry-run');
  const defaultRoot = join(repoRoot, 'dist', 'plugins');
  const pluginsRoot = resolve(arg('from') || defaultRoot);
  const missing = (app) => !existsSync(join(pluginsRoot, app, PLUGIN_REPOS[app].manifest));

  if (has('build') || apps.some(missing)) {
    if (arg('from')) throw new Error(`no built plugin in ${join(pluginsRoot, apps.find(missing) ?? apps[0])}`);
    log(`building ${all ? 'dist/plugins' : `dist/plugins/${named}`}...`);
    const build = [join(repoRoot, 'scripts', 'build-plugins.mjs'), ...(all ? [] : ['--only', named])];
    if (existsSync(join(repoRoot, 'skills', 'open-artifacts', 'vendor', 'open-artifacts.mjs'))) build.push('--no-skill');
    if (spawnSync(process.execPath, build, { stdio: 'inherit' }).status !== 0) throw new Error('build-plugins.mjs failed');
  }

  function publish(app) {
    const { repo, env: prefix, manifest, files, marketplace } = PLUGIN_REPOS[app];
    const pluginDir = join(pluginsRoot, app);
    const targetRepo = arg('repo') || process.env[`${prefix}_REPO`] || repo;
    const deployKey = process.env[`${prefix}_DEPLOY_KEY`] || '';
    const token = process.env[`${prefix}_REPO_TOKEN`] || process.env.PLUGIN_REPOS_TOKEN || '';
    const given = arg('remote') || (arg('remote-base') ? `${arg('remote-base')}${basename(targetRepo)}.git` : undefined);
    if (has('skip-unauthenticated') && !given && !deployKey && !token) {
      const note = `no ${prefix}_DEPLOY_KEY, ${prefix}_REPO_TOKEN or PLUGIN_REPOS_TOKEN: skipping the sync to ${targetRepo}`;
      console.log(process.env.GITHUB_ACTIONS ? `::notice::${note}` : `publish-plugin-repo: ${note}`);
      return;
    }
    const remoteUrl =
      given ||
      (deployKey
        ? `git@github.com:${targetRepo}.git`
        : token
          ? `https://x-access-token:${token}@github.com/${targetRepo}.git`
          : `https://github.com/${targetRepo}.git`);

    const runtime = skillFile(app, RUNTIME);
    for (const file of [manifest, ...files, skillFile(app, ENTRY), runtime]) {
      if (!existsSync(join(pluginDir, file))) throw new Error(`missing plugin file: ${join(pluginDir, file)}`);
    }
    const built = pluginVersion(runtime, readFileSync(join(pluginDir, runtime), 'utf8'));
    const version = (arg('version') || built || '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`not a version: ${version || '(none)'}`);
    if (built !== version) throw new Error(`${app}'s ${runtime} says ${built}, the release is ${version}: rebuild the plugins first`);
    const declared = pluginVersion(manifest, readFileSync(join(pluginDir, manifest), 'utf8'));
    if (declared !== version) throw new Error(`${app}'s ${manifest} says ${declared}, the release is ${version}: raise the version there first`);
    const tag = `v${version}`;

    const scratch = mkdtempSync(join(tmpdir(), `open-artifacts-${app}-`));
    const work = join(scratch, 'repo');
    const env = { ...process.env };
    const hide = (text) => (token ? String(text).replaceAll(token, '***') : String(text));
    const git = (gitArgs, cwd, { allowFailure = false } = {}) => {
      const run = spawnSync('git', gitArgs, { cwd, env, encoding: 'utf8' });
      if (run.status !== 0 && !allowFailure) {
        throw new Error(`git ${hide(gitArgs.join(' '))} failed (exit ${run.status}): ${hide((run.stderr || run.stdout || '').trim())}`);
      }
      return run;
    };

    try {
      if (deployKey && !given) {
        const key = join(scratch, 'deploy_key');
        writeFileSync(key, deployKey.endsWith('\n') ? deployKey : `${deployKey}\n`, { mode: 0o600 });
        env.GIT_SSH_COMMAND = `ssh -i "${key}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="${join(scratch, 'known_hosts')}"`;
      }

      log(`${app}: preparing ${given ? remoteUrl : targetRepo} (${branch}) for ${tag}...`);
      const heads = git(['ls-remote', '--heads', remoteUrl, branch], scratch, { allowFailure: true });
      if (heads.status === 0 && heads.stdout.trim()) {
        git(['clone', '--depth', '1', '--branch', branch, remoteUrl, work], scratch);
      } else {
        git(['init', '-b', branch, work], scratch);
        git(['remote', 'add', 'origin', remoteUrl], work);
      }

      for (const entry of readdirSync(work)) if (entry !== '.git') rmSync(join(work, entry), { recursive: true, force: true });
      cpSync(pluginDir, work, { recursive: true, filter: skip });
      for (const entry of readdirSync(work)) {
        if (!/^README(\.[\w-]+)?\.md$/.test(entry)) continue;
        writeFileSync(join(work, entry), rewriteReadmeLinks(readFileSync(join(work, entry), 'utf8')));
      }
      if (marketplace) {
        const catalog = JSON.parse(readFileSync(join(repoRoot, 'plugins', '_marketplace', marketplace), 'utf8'));
        mkdirSync(dirname(join(work, marketplace)), { recursive: true });
        writeFileSync(join(work, marketplace), `${JSON.stringify(rootMarketplace(catalog), null, 2)}\n`);
      }

      publishStagedPlugin(git, work, { app, runtime, manifest, version, tag, branch, dryRun, log });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  if (!all) return publish(named);
  const failed = [];
  for (const app of apps) {
    try {
      publish(app);
    } catch (error) {
      failed.push(app);
      console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}publish-plugin-repo: ${app}: ${error.message}`);
    }
  }
  if (failed.length) throw new Error(`not published: ${failed.join(', ')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`publish-plugin-repo: ${error.message}`);
    process.exit(1);
  }
}
