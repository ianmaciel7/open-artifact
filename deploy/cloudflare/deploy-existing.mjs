// Release a validated build to an already provisioned Worker. No new resources, secrets, routes or triggers.
// Runs from Workers Builds on each push to the production branch. It activates the commit only after the
// repository's required GitHub Actions push checks for the exact commit have passed.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseCheckState, releaseDeadline, waitForReleaseChecks } from './release-checks.mjs';
import { assertManualPromotionMain, manualPromotionReader } from './promotion-main-guard.mjs';

import { assertProductionRouting, ensureProductionRouting } from './route-policy.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
// The fifth argument is optional and no longer a gate: older build settings still pass a version ID there.
const [accountId, databaseId, appOrigin, contentOrigin, legacyPin] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!/^[0-9a-f]{32}$/i.test(accountId ?? '') || !uuid.test(databaseId ?? '') || !(legacyPin === undefined || legacyPin === 'auto' || uuid.test(legacyPin)) || !appOrigin?.startsWith('https://') || !contentOrigin?.startsWith('https://{id}')) {
  throw new Error('Usage: node deploy-existing.mjs ACCOUNT_ID D1_ID APP_ORIGIN CONTENT_ORIGIN [auto|PREVIOUS_VERSION_ID]');
}
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error('Workers Builds deploy token missing.');
const manualGithub = process.env.OA_MANUAL_PROMOTION === '1' ? manualPromotionReader({ token: process.env.GH_TOKEN }) : null;
const config = JSON.parse(readFileSync(join(here, 'wrangler.jsonc'), 'utf8').split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n'));
if (config.name !== 'open-artifacts' || config.d1_databases.length !== 1 || config.d1_databases[0].binding !== 'DB' || config.migrations.at(-1)?.tag !== 'v1') throw new Error('Unexpected deployment template.');
const account = 'https://api.cloudflare.com/client/v4/accounts/' + accountId;
const api = async (path, init = {}) => {
  const headers = { Authorization: 'Bearer ' + token, ...init.headers };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(account + path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json();
  if (!response.ok || !body.success) throw new Error('Cloudflare preflight failed: ' + response.status + ' ' + path);
  return body.result;
};
const script = '/workers/scripts/' + config.name;
async function activeVersion() {
  const deployments = await api(script + '/deployments');
  const current = deployments.deployments?.[0]?.versions;
  if (current?.length !== 1 || !uuid.test(current[0].version_id ?? '') || current[0].percentage !== 100) throw new Error('A gradual or split deployment is running; refusing to overwrite.');
  return current[0].version_id;
}
// The version live when this run started. Activation refuses if anything else was deployed meanwhile,
// This comparison reduces races but is not an atomic activation lock.
const baseline = await activeVersion();
if (uuid.test(legacyPin ?? '') && legacyPin !== baseline) console.log('Note: the version ID passed in the build settings (' + legacyPin + ') is not the live one (' + baseline + '); it is no longer required.');
async function assertActiveVersion() {
  if (await activeVersion() !== baseline) throw new Error('Production changed during this release; refusing to overwrite.');
}

// GitHub Actions gate. The repository is public, so the release markers and the check runs are read without a token.
function repository() {
  if (/^[\w.-]+\/[\w.-]+$/.test(process.env.OA_GITHUB_REPOSITORY ?? '')) return process.env.OA_GITHUB_REPOSITORY;
  const remote = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: here, encoding: 'utf8' }).trim();
  const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new Error('Cannot tell the GitHub repository from the clone; nothing will be activated.');
  return match[1];
}
async function assertTestsPassed(sha) {
  if (manualGithub) {
    if (!(await releaseCheckState(manualGithub, repository(), sha))) throw new Error('Exact push gates are no longer complete; nothing will be activated.');
    console.log('Required Linux and Windows push checks passed for ' + sha + ' (read from: GitHub API).');
  } else {
    // Git gives a file the time it was checked out, which is when this build began.
    const checkedOutAt = statSync(fileURLToPath(import.meta.url)).mtimeMs;
    const source = await waitForReleaseChecks({ repo: repository(), sha, deadline: releaseDeadline(checkedOutAt, Date.now()) });
    console.log('Required Linux and Windows push checks passed for ' + sha + ' (read from: ' + source + ').');
  }
}
const current = await api(script + '/settings');
const bindings = current.bindings ?? [];
const find = name => bindings.find(b => b.name === name);
if (find('DB')?.id !== databaseId || find('HUB')?.class_name !== 'SiteHubObject' || find('ROOMS')?.class_name !== 'ArtifactObject' || find('OA_OWNER_KEY')?.type !== 'secret_text' || find('OA_SIGNING_KEYS')?.type !== 'secret_text' || find('OA_APP_ORIGIN')?.text !== appOrigin || find('OA_CONTENT_ORIGIN')?.text !== contentOrigin) throw new Error('Existing Worker resources differ; refusing deployment.');
config.account_id = accountId;
config.d1_databases[0].database_id = databaseId;
config.vars = { OA_APP_ORIGIN: appOrigin, OA_CONTENT_ORIGIN: contentOrigin };
config.keep_vars = true;
config.workers_dev = true;
config.preview_urls = false;
// Versions upload/deploy do not change route or cron settings. Do not deploy triggers.
delete config.triggers;
delete config.routes;
delete config.route;
const local = join(here, 'wrangler.local.jsonc');
writeFileSync(local, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
const temp = mkdtempSync(join(tmpdir(), 'oa-release-'));
const outputFile = join(temp, 'wrangler-output.jsonl');
const env = { ...process.env, CI: 'true', WRANGLER_OUTPUT_FILE_PATH: outputFile };
if (manualGithub) delete env.GH_TOKEN;
const wrangler = join(here, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const run = (...args) => {
  const result = spawnSync(process.execPath, [wrangler, ...args, '--config', local], { cwd: here, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Wrangler failed: ' + args.slice(0, 2).join(' '));
};
try {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: here, encoding: 'utf8' }).trim();
  await assertTestsPassed(sha);
  await ensureProductionRouting({ api, script });
  run('versions', 'upload', '--dry-run', '--keep-vars');
  // Capture the structured version ID, never infer it from other deployments.
  writeFileSync(outputFile, '');
  run('versions', 'upload', '--keep-vars', '--message', 'Tested release ' + sha);
  const records = readFileSync(outputFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const version = records.findLast(record => record.type === 'version-upload' && record.worker_name === config.name)?.version_id;
  if (!uuid.test(version ?? '')) throw new Error('Wrangler did not report a version ID; nothing will be activated.');
  const uploaded = await api(script + '/versions/' + version);
  const next = uploaded.resources?.bindings ?? [];
  for (const original of bindings) {
    const actual = next.find(b => b.name === original.name && b.type === original.type);
    if (!actual) throw new Error('Uploaded version lost binding: ' + original.name);
    if (original.type === 'd1' && actual.id !== original.id) throw new Error('D1 binding changed.');
    if (original.type === 'durable_object_namespace' && actual.namespace_id !== original.namespace_id) throw new Error('Durable Object namespace changed: ' + original.name);
    if (original.type === 'plain_text' && actual.text !== original.text) throw new Error('Runtime variable changed: ' + original.name);
  }
  // Guarded direct promotion only: legacy builds keep their existing gate.
  if (manualGithub) {
    await assertTestsPassed(sha);
    await assertManualPromotionMain({ github: manualGithub, repo: repository(), sha, env: process.env });
  }
  assertProductionRouting(await api(script + '/subdomain'));
  await assertActiveVersion();
  run('versions', 'deploy', version + '@100%', '--yes');
  assertProductionRouting(await api(script + '/subdomain'));
  console.log('Activated version ' + version + ' for commit ' + sha + ' (was ' + baseline + ')');
} finally {
  rmSync(temp, { recursive: true, force: true });
  rmSync(local, { force: true });
}
