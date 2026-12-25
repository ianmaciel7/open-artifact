#!/usr/bin/env node
/**
 * Builds the `open-artifacts` skill (skills/open-artifacts/) for harnesses without an Open Artifacts plugin: Claude Code,
 * Codex and any agent that reads skills and runs shell commands. The skill folder holds everything it runs, so it
 * can be copied anywhere (~/.claude/skills/, ~/.agents/skills/, a project's .claude/skills/):
 *
 *   skills/open-artifacts/SKILL.md                  what the agent reads on `/open-artifacts <type> …` (tracked): the
 *                                                  skill template (packages/protocol/src/skill.ts) rendered with its
 *                                                  defaults, written here when it changed
 *   plugins/omp/skills/open-artifacts/SKILL.md      the same skill rendered for OMP (tracked), which reads the `skills/`
 *                                                  folder of an installed extension package; an installed copy's
 *                                                  extension rewrites it with the installed types (never in this repo)
 *   skills/open-artifacts/scripts/open-artifacts.mjs the command the agent runs: points the daemon at vendor/ (tracked)
 *   skills/open-artifacts/scripts/open-artifact.mjs  the entry's name before the rename, a shim that runs the one above,
 *                                                  for the harness-kit and daemon of 0.22 (tracked; scripts/legacy-runtime.mjs)
 *   skills/open-artifacts/vendor/                   built here, git ignores it:
 *     open-artifacts.mjs                            the daemon and its CLI, one Node ESM file
 *     open-artifact.mjs                             the bundle's name before the rename: a shim, for the 0.22 daemon
 *     shell/, home/                                the Shell every artifact page opens in, and the home page
 *     frame-host/                                  the type server of original hosted types (found next to open-artifacts.mjs)
 *     harnesses/                                   the harness profiles
 *     type-server/                                 the built type server every built-in type runs (dist/server/)
 *     artifact-types/<id>/                         the built-in types, each scripts/cli.mjs running type-server/
 *                                                  (scripts/vendor-types.mjs)
 *     agent-plugins/<name>/                        the agent apps' plugins without the skill (their wrappers), which the
 *                                                  `agents` command assembles with this folder into a whole plugin
 *                                                  (agent-plugins/doubao/ and minimax/ are whole: they carry a light
 *                                                  skill of their own; the build fails when minimax/ is not a plugin
 *                                                  MiniMax Code loads, packages/daemon/src/minimax-package.ts),
 *     agent-plugins/marketplace/                   and the marketplace files (scripts/plugin-wrappers.mjs)
 *
 * Run `node scripts/build.mjs` first (the Shell, frame-host and the type server come from it); missing or incomplete
 * build outputs fail the build so skills and plugins never ship with missing editors.
 *
 *   node scripts/build-skill.mjs [--out <dir>]     --out also copies the finished skill folder there
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { localSkill } from '../packages/harness-kit/src/skill.ts';
import { miniMaxPluginProblems } from '../packages/daemon/src/minimax-package.ts';
import { renderSkill, renderedSkillFile } from '../packages/protocol/src/skill.ts';
import { PROTOCOL_MAX, PROTOCOL_MIN } from '../packages/protocol/src/harness.ts';
import { writeLegacyBundle } from './legacy-runtime.mjs';
import { assertBundledRuntimeVersion } from './runtime-version.mjs';
import { writeAgentPlugins } from './plugin-wrappers.mjs';
import { assertSkillVendorComplete, readBuiltinTypeIds, vendorTypes } from './vendor-types.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skill = join(repo, 'skills', 'open-artifacts');
const vendor = join(skill, 'vendor');
// The built-in types: the protocol's list (BUILTIN_TYPE_IDS), as the daemon lists no other type from the built-in root.
const TYPES = readBuiltinTypeIds(repo);

const warn = (message) => console.warn(`open-artifacts skill build: ${message}`);
const log = (message) => console.log(`open-artifacts skill build: ${message}`);
const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

/** Copies a folder into vendor/, leaving out node_modules; fails when a required build output is missing. */
function vendorCopy(from, to, what) {
  if (!isDir(from)) throw new Error(`open-artifacts skill build: ${what} (${relative(repo, from)}) is missing; run npm run build first.`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, filter: (path) => basename(path) !== 'node_modules' });
}

function bundleDaemon() {
  const entry = join(repo, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
  buildSync({
    entryPoints: [entry],
    outfile: join(vendor, 'open-artifacts.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'warning',
    // Bundled ESM still meets CommonJS dependencies that call require().
    banner: { js: "import { createRequire as __openArtifactsCreateRequire } from 'node:module'; const require = __openArtifactsCreateRequire(import.meta.url);" },
  });
}

/** SKILL.md: the template's default rendering (the same text `open-artifacts skill render` prints). */
function writeSkillFile() {
  const file = join(skill, 'SKILL.md');
  const text = renderSkill();
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
  writeFileSync(file, text);
  log('SKILL.md rendered from packages/protocol/src/skill.ts');
}

/**
 * plugins/omp/skills/open-artifacts/SKILL.md: the skill for OMP, the way `localSkill` renders it when no daemon answers.
 * OMP reads the `skills/` folder of an installed extension package, so the file has to be in the package at install.
 */
function writeOmpSkillFile() {
  const folder = join(repo, 'plugins', 'omp', 'skills', 'open-artifacts');
  const file = join(folder, 'SKILL.md');
  const text = renderedSkillFile(localSkill({ command: 'open-artifacts', agentName: 'OMP', tools: 'native', opens: 'system' }));
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, text);
  log('plugins/omp/skills/open-artifacts/SKILL.md rendered for OMP');
}

function main() {
  writeSkillFile();
  writeOmpSkillFile();
  rmSync(vendor, { recursive: true, force: true });
  mkdirSync(vendor, { recursive: true });
  bundleDaemon();
  log('vendor/open-artifacts.mjs');
  writeLegacyBundle(vendor);
  // What this runtime is, for choosing among the runtimes on a computer (packages/harness-kit/src/runtimes.ts).
  const daemonVersion = JSON.parse(readFileSync(join(repo, 'packages', 'daemon', 'package.json'), 'utf8')).version;
  assertBundledRuntimeVersion(join(vendor, 'open-artifacts.mjs'), daemonVersion);
  writeFileSync(join(vendor, 'runtime.json'), `${JSON.stringify({ version: daemonVersion, protocols: { min: PROTOCOL_MIN, max: PROTOCOL_MAX } }, null, 2)}\n`);
  cpSync(join(repo, 'CHANGELOG.md'), join(vendor, 'CHANGELOG.md'));
  vendorCopy(join(repo, 'dist', 'daemon', 'shell'), join(vendor, 'shell'), 'the Shell');
  vendorCopy(join(repo, 'dist', 'daemon', 'home'), join(vendor, 'home'), 'the home page');
  vendorCopy(join(repo, 'dist', 'daemon', 'frame-host'), join(vendor, 'frame-host'), 'frame-host');
  vendorCopy(join(repo, 'packages', 'daemon', 'harnesses'), join(vendor, 'harnesses'), 'the harness profiles');
  // One type server for every type, not a copy in each (scripts/vendor-types.mjs).
  vendorTypes({ repo, vendor, types: TYPES, warn, log });
  // The plugins' own files, the same as dist/plugins/ has them, for the `agents` command to assemble plugins from.
  writeAgentPlugins({ repo, vendor });
  // The plugin `agents install minimax` copies as it is: MiniMax Code loads it only within its limits.
  const problems = miniMaxPluginProblems(join(vendor, 'agent-plugins', 'minimax'));
  if (problems.length) throw new Error(`open-artifacts skill build: vendor/agent-plugins/minimax is not a plugin MiniMax Code loads:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  log('vendor/agent-plugins/');
  assertSkillVendorComplete(skill, { repo, types: TYPES, label: 'open-artifacts skill build' });
  log('vendor/');
  const i = process.argv.indexOf('--out');
  if (i > 0) {
    const out = resolve(process.argv[i + 1] ?? '');
    if (!process.argv[i + 1]) throw new Error('--out <dir>');
    rmSync(out, { recursive: true, force: true });
    cpSync(skill, out, { recursive: true });
    log(`copied to ${out}`);
  }
}

main();
