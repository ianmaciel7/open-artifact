// Release a validated build to an already provisioned Worker. No new resources, secrets, routes or triggers.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const [accountId, databaseId, appOrigin, contentOrigin, expectedVersion] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!/^[0-9a-f]{32}$/i.test(accountId ?? '') || !uuid.test(databaseId ?? '') || !uuid.test(expectedVersion ?? '') || !appOrigin?.startsWith('https://') || !contentOrigin?.startsWith('https://{id}')) {
  throw new Error('Usage: node deploy-existing.mjs ACCOUNT_ID D1_ID APP_ORIGIN CONTENT_ORIGIN EXPECTED_ACTIVE_VERSION');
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
async function assertActiveVersion() {
  const deployments = await api(script + '/deployments');
  const current = deployments.deployments?.[0]?.versions;
  if (current?.length !== 1 || current[0].version_id !== expectedVersion || current[0].percentage !== 100) throw new Error('Production changed since approval; refusing to overwrite.');
}
await assertActiveVersion();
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
  run('versions', 'upload', '--dry-run', '--keep-vars');
  // Capture the structured version ID, never infer it from other deployments.
  writeFileSync(outputFile, '');
  run('versions', 'upload', '--keep-vars', '--message', 'Validated hosted MCP release ' + sha);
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
  console.log('Activated validated version ' + version + ' for commit ' + sha);
} finally {
  rmSync(temp, { recursive: true, force: true });
  rmSync(local, { force: true });
}
