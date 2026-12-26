import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertProductionRouting, ensureProductionRouting } from '../deploy/cloudflare/route-policy.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('production requires the primary hostname and no public version routes', async () => {
  assertProductionRouting({ enabled: true, previews_enabled: false });
  for (const settings of [null, {}, { enabled: false, previews_enabled: false },
    { enabled: true }, { enabled: true, previews_enabled: true }, { enabled: true, previews_enabled: 'false' }]) {
    assert.throws(() => assertProductionRouting(settings), /workers.dev/);
  }
  const template = JSON.parse(read('deploy/cloudflare/wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(template.preview_urls, false);
  const deploy = read('deploy/cloudflare/deploy-existing.mjs');
  assert.match(deploy, /^config\.preview_urls = false;$/m);
  assert.ok(deploy.indexOf('await assertTestsPassed(sha);') < deploy.indexOf('await ensureProductionRouting({ api, script });'));
  assert.ok(deploy.indexOf('await ensureProductionRouting({ api, script });') < deploy.indexOf("run('versions', 'upload', '--dry-run'"));
  const parts = deploy.split("run('versions', 'deploy',");
  assert.equal(parts.length, 2);
  for (const part of parts) assert.ok(part.includes("assertProductionRouting(await api(script + '/subdomain'))"));

  // Already compliant: GET only, no mutation.
  const cleanCalls = [];
  const clean = await ensureProductionRouting({
    script: '/workers/scripts/open-artifacts',
    api: async (path, init) => { cleanCalls.push({ path, init }); return { enabled: true, previews_enabled: false }; },
    log: () => {},
  });
  assert.equal(clean.updated, false);
  assert.equal(cleanCalls.length, 1);

  // Legacy previews_enabled=true: updates via POST and verifies result.
  const migrateCalls = [];
  const logs = [];
  const migrated = await ensureProductionRouting({
    script: '/workers/scripts/open-artifacts',
    api: async (path, init) => {
      migrateCalls.push({ path, init });
      return init?.method === 'POST' ? { enabled: true, previews_enabled: false } : { enabled: true, previews_enabled: true };
    },
    log: message => logs.push(message),
  });
  assert.equal(migrated.updated, true);
  assert.equal(migrateCalls.length, 2);
  assert.equal(migrateCalls[1].init.method, 'POST');
  assert.deepEqual(migrateCalls[1].init.body, { enabled: true, previews_enabled: false });
  assert.match(logs[0], /Disabled Worker version URLs/);

  // workers.dev disabled: refuses without mutating.
  const disabledCalls = [];
  await assert.rejects(
    ensureProductionRouting({
      script: '/workers/scripts/open-artifacts',
      api: async (path, init) => { disabledCalls.push({ path, init }); return { enabled: false, previews_enabled: true }; },
      log: () => {},
    }),
    /workers\.dev/,
  );
  assert.equal(disabledCalls.length, 1);

  // POST failure: surfaces actionable manual remediation instructions.
  await assert.rejects(
    ensureProductionRouting({
      script: '/workers/scripts/open-artifacts',
      api: async (_path, init) => {
        if (init?.method === 'POST') throw new Error('Cloudflare preflight failed: 403');
        return { enabled: true, previews_enabled: true };
      },
      log: () => {},
    }),
    /Domains & Routes/,
  );

  // POST returns unexpected state: still rejected.
  await assert.rejects(
    ensureProductionRouting({
      script: '/workers/scripts/open-artifacts',
      api: async () => ({ enabled: true, previews_enabled: true }),
      log: () => {},
    }),
    /workers\.dev/,
  );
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
    if (name.startsWith('ci')) {
      const normalized = source.replaceAll('\r\n', '\n');
      const parts = normalized.split('\n  release-marker:\n');
      assert.ok(parts.length <= 2, name);
      assert.doesNotMatch(parts[0], /:\s*write\b|write-all/, name);
      if (parts.length === 2) {
        const marker = parts[1];
        const expectedNeeds = name === 'ci-windows' ? 'check-windows' : 'check';
        assert.ok(marker.startsWith('    needs: ' + expectedNeeds + '\n'), name);
        assert.ok(marker.includes('\n    permissions:\n      contents: write\n'), name);
        assert.equal((marker.match(/:\s*write\b|write-all/g) ?? []).length, 1, name);
        assert.doesNotMatch(marker, /uses:|npm|^ {2}[a-z0-9_-]+:/m, name);
        assert.ok(marker.includes("\n    if: github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository == 'ianmaciel7/open-artifact'\n"), name);
      }
    }
  }
  const resolver = read('scripts/auto-resolve.mjs');
  assert.doesNotMatch(resolver, /--yolo/);
  assert.match(resolver, /'--approval-mode', 'auto_edit'/);
  assert.match(read('.github/workflows/publish-npm.yml'), /git merge-base --is-ancestor HEAD refs\/remotes\/origin\/main/);
});
