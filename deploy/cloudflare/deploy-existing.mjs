// Release a validated build to an already provisioned Worker. No new resources, secrets, routes or triggers.
// Runs from Workers Builds on each push to the production branch. It activates the commit only after the
// repository's GitHub Actions checks for it (or for the pull request it was merged from) have passed.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
// The fifth argument is optional and no longer a gate: older build settings still pass a version ID there.
const [accountId, databaseId, appOrigin, contentOrigin, legacyPin] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!/^[0-9a-f]{32}$/i.test(accountId ?? '') || !uuid.test(databaseId ?? '') || !(legacyPin === undefined || legacyPin === 'auto' || uuid.test(legacyPin)) || !appOrigin?.startsWith('https://') || !contentOrigin?.startsWith('https://{id}')) {
  throw new Error('Usage: node deploy-existing.mjs ACCOUNT_ID D1_ID APP_ORIGIN CONTENT_ORIGIN [auto|PREVIOUS_VERSION_ID]');
}
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error('Workers Builds deploy token missing.');
const config = JSON.parse(readFileSync(join(here, 'wrangler.jsonc'), 'utf8').split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n'));
if (config.name !== 'open-artifacts' || config.d1_databases.length !== 1 || config.d1_databases[0].binding !== 'DB' || config.migrations.at(-1)?.tag !== 'v1') throw new Error('Unexpected deployment template.');
const account = 'https://api.cloudflare.com/client/v4/accounts/' + accountId;
const api = async (path) => {
  const response = await fetch(account + path, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30000) });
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
// so two runs (or a manual deployment) cannot silently overwrite each other.
const baseline = await activeVersion();
if (uuid.test(legacyPin ?? '') && legacyPin !== baseline) console.log('Note: the version ID passed in the build settings (' + legacyPin + ') is not the live one (' + baseline + '); it is no longer required.');
async function assertActiveVersion() {
  if (await activeVersion() !== baseline) throw new Error('Production changed during this release; refusing to overwrite.');
}

// GitHub Actions gate. The repository is public, so the check runs are read without a token.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function github(path) {
  const response = await fetch('https://api.github.com' + path, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'open-artifacts-release' }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('GitHub check lookup failed: ' + response.status + ' ' + path + '; nothing will be activated.');
  return response.json();
}
function repository() {
  if (/^[\w.-]+\/[\w.-]+$/.test(process.env.OA_GITHUB_REPOSITORY ?? '')) return process.env.OA_GITHUB_REPOSITORY;
  const remote = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: here, encoding: 'utf8' }).trim();
  const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new Error('Cannot tell the GitHub repository from the clone; nothing will be activated.');
  return match[1];
}
async function assertTestsPassed(sha) {
  const repo = repository();
  // A squash or merge commit's own checks start with the push; the pull request's head already finished them.
  const pulls = await github('/repos/' + repo + '/commits/' + sha + '/pulls');
  const merged = pulls.find(pull => pull.merged_at && pull.merge_commit_sha === sha);
  const target = merged?.head?.sha ?? sha;
  const deadline = Date.now() + 12 * 60 * 1000;
  for (;;) {
    const runs = (await github('/repos/' + repo + '/commits/' + target + '/check-runs?per_page=100')).check_runs.filter(run => run.app?.slug === 'github-actions');
    const failed = runs.filter(run => run.status === 'completed' && !['success', 'skipped', 'neutral'].includes(run.conclusion));
    if (failed.length) throw new Error('Tests did not pass for ' + target + ': ' + failed.map(run => run.name + ' ' + run.conclusion).join(', ') + '; nothing will be activated.');
    if (runs.length && runs.every(run => run.status === 'completed')) {
      console.log('Tests passed for ' + target + (merged ? ' (pull request #' + merged.number + ')' : '') + ': ' + runs.map(run => run.name).join(', '));
      return;
    }
    if (Date.now() > deadline) throw new Error('Tests for ' + target + ' did not finish in time; nothing will be activated.');
    await sleep(30000);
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
config.preview_urls = true;
// Versions upload/deploy do not change route or cron settings. Do not deploy triggers.
delete config.triggers;
delete config.routes;
delete config.route;
const local = join(here, 'wrangler.local.jsonc');
writeFileSync(local, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
const temp = mkdtempSync(join(tmpdir(), 'oa-release-'));
const outputFile = join(temp, 'wrangler-output.jsonl');
const env = { ...process.env, CI: 'true', WRANGLER_OUTPUT_FILE_PATH: outputFile };
const wrangler = join(here, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const run = (...args) => {
  const result = spawnSync(process.execPath, [wrangler, ...args, '--config', local], { cwd: here, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Wrangler failed: ' + args.slice(0, 2).join(' '));
};
try {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: here, encoding: 'utf8' }).trim();
  await assertTestsPassed(sha);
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
  await assertActiveVersion();
  run('versions', 'deploy', version + '@100%', '--yes');
  console.log('Activated version ' + version + ' for commit ' + sha + ' (was ' + baseline + ')');
} finally {
  rmSync(temp, { recursive: true, force: true });
  rmSync(local, { force: true });
}
