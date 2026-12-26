import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertProductionRouting } from '../deploy/cloudflare/route-policy.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('production requires the primary hostname and no public version routes', () => {
  assertProductionRouting({ enabled: true, previews_enabled: false });
  for (const settings of [null, {}, { enabled: false, previews_enabled: false },
    { enabled: true }, { enabled: true, previews_enabled: true }, { enabled: true, previews_enabled: 'false' }]) {
    assert.throws(() => assertProductionRouting(settings), /workers.dev/);
  }
  const template = JSON.parse(read('deploy/cloudflare/wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(template.preview_urls, false);
  const deploy = read('deploy/cloudflare/deploy-existing.mjs');
  assert.match(deploy, /^config\.preview_urls = false;$/m);
  const parts = deploy.split("run('versions', 'deploy',");
  assert.equal(parts.length, 2);
  for (const part of parts) assert.ok(part.includes("assertProductionRouting(await api(script + '/subdomain'))"));
});

test('local settings stay ignored and sanitized samples can be committed', () => {
  const names = ['.env', 'nested/.env.production', 'deploy/cloudflare/.dev.vars', '.dev.vars.local',
    'deploy/cloudflare/wrangler.local.jsonc', '.wrangler/state/db', '.env.example', '.dev.vars.sample'];
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
    cwd: fileURLToPath(root), input: names.join('\0') + '\0', encoding: 'utf8',
  });
  assert.deepEqual(ignored.split('\0').filter(Boolean), names.slice(0, 6));
});

test('build and automation actions use immutable revisions and ephemeral checkouts', () => {
  for (const name of ['ci', 'ci-windows', 'auto-resolve', 'publish-npm', 'issue-branch']) {
    const source = read('.github/workflows/' + name + '.yml');
    const actions = [...source.matchAll(/^ *(?:- +)?uses:\s*(\S+)/gm)].map(m => m[1]);
    assert.ok(actions.some(action => action.startsWith('actions/checkout@')), name);
    for (const action of actions) assert.match(action, /^[\w./-]+@[a-f0-9]{40}$/, name);
    assert.match(source, /persist-credentials: false/, name);
    assert.doesNotMatch(source, /persist-credentials: true|pull_request_target:/, name);
    if (name.startsWith('ci')) assert.doesNotMatch(source, /:\s*write\b|write-all/);
  }
  const resolver = read('scripts/auto-resolve.mjs');
  assert.doesNotMatch(resolver, /--yolo/);
  assert.match(resolver, /'--approval-mode', 'auto_edit'/);
  assert.match(read('.github/workflows/publish-npm.yml'), /git merge-base --is-ancestor HEAD refs\/remotes\/origin\/main/);
});
