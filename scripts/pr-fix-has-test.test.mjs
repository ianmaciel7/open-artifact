// Runs the inline script of .github/workflows/pr-fix-has-test.yml against a stand-in for the GitHub API.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/pr-fix-has-test.yml', import.meta.url), 'utf8');
const source = workflow.replace(/\r\n/g, '\n').split('script: |\n')[1].replace(/^ {12}/gm, '');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const script = new AsyncFunction('github', 'context', 'core', 'setTimeout', source);

/**
 * `files` are paths, or `{ filename, status, changes }`; `closes` are the label lists of the issues the pull request
 * closes, and `later` what GitHub answers when asked again. `more` says a list was cut short.
 */
async function check({ title = 'Chat: fix the unread count', labels = [], closes = [], files = [], body = '', fork = false, user = 'someone', created = '2027-01-01T00:00:00Z', action = 'synchronize', more = {}, later } = {}) {
  const result = { failed: '', notice: '', info: '', graphql: 0, pages: 0, waited: 0 };
  const all = files.map((file) => (typeof file === 'string' ? { filename: file, status: 'modified', changes: 3 } : { changes: 3, ...file }));
  const answers = later ? [closes, later] : [closes];
  const github = {
    async graphql() {
      const lists = answers[Math.min(result.graphql, answers.length - 1)];
      result.graphql++;
      const nodes = lists.map((names, index) => ({
        number: index + 1,
        labels: { pageInfo: { hasNextPage: Boolean(more.labels) }, nodes: names.map((name) => ({ name })) },
      }));
      return { repository: { pullRequest: { closingIssuesReferences: { pageInfo: { hasNextPage: Boolean(more.issues) }, nodes } } } };
    },
    rest: {
      pulls: {
        async listFiles({ page, per_page }) {
          result.pages++;
          return { data: all.slice((page - 1) * per_page, page * per_page) };
        },
      },
    },
  };
  const head = { repo: { full_name: fork ? 'other/r' : 'o/r' } };
  const pull_request = { number: 9, title, body, head, labels: labels.map((name) => ({ name })), user: { login: user }, created_at: created };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { action, pull_request } };
  const core = {
    info: (message) => (result.info = message),
    notice: (message) => (result.notice = message),
    setFailed: (message) => (result.failed = message),
  };
  await script(github, context, core, (done) => (result.waited++, done()));
  return result;
}

test('a pull request that is not a bug fix needs no test', async () => {
  for (const title of ['Chat: one conversation', 'Add a prefix to the file name', 'Design: fixture loader', 'Suffix fixed-width columns? no: affix']) {
    const result = await check({ title, files: ['packages/host/src/a.ts'] });
    assert.equal(result.failed, '', title);
    assert.equal(result.pages, 0, title);
  }
});

test('a bug fix without a test fails, whichever way it is known to be one', async () => {
  const files = ['packages/host/src/a.ts', 'docs/latest.md', 'packages/host/src/contest/a.ts'];
  const cases = [
    { title: 'Fix the unread count' },
    { title: 'Chat: fixes two races' },
    { title: 'Sheets: bugfix for pasted dates' },
    { title: 'Hotfix: login loop' },
    { title: 'Fixing the paste order' },
    { title: 'Chat: unread count', labels: ['bug'] },
    { title: 'Chat: unread count', closes: [['enhancement'], ['urgent', 'bug']] },
  ];
  for (const options of cases) {
    const result = await check({ ...options, files });
    assert.match(result.failed, /fails without the fix[\s\S]*No regression test:/, options.title);
  }
  assert.match((await check({ title: 'Chat: unread count', closes: [[], ['bug']], files })).failed, /closes #2, a bug/);
});

test('the title and the label settle it without asking for the closed issues', async () => {
  assert.equal((await check({ title: 'Fix it' })).graphql, 0);
  assert.equal((await check({ title: 'Chat', labels: ['bug'] })).graphql, 0);
  assert.equal((await check({ title: 'Chat' })).graphql, 1);
});

test('a bug fix that adds or changes a test passes', async () => {
  const tests = [
    'packages/host/test/chat.test.ts',
    'scripts/a.test.mjs',
    'apps/desktop/src/a.spec.tsx',
    'e2e/suites/chat.mjs',
    'crates/sheets/tests/paste.rs',
    'packages/shell/src/__tests__/a.ts',
    'plugins/zcode/test/run.mjs',
  ];
  for (const path of tests) {
    const result = await check({ files: ['packages/host/src/a.ts', path] });
    assert.equal(result.failed, '', path);
    assert.match(result.info, /with a test/);
  }
});

test('a deleted test does not count', async () => {
  const result = await check({ files: [{ filename: 'packages/host/test/chat.test.ts', status: 'removed' }] });
  assert.match(result.failed, /changes no test/);
});

test('finds a test on a later page of files', async () => {
  const files = [...Array.from({ length: 230 }, (_, index) => `packages/host/src/${index}.ts`), 'packages/host/test/a.test.ts'];
  const result = await check({ files });
  assert.equal(result.failed, '');
  assert.equal(result.pages, 3);
});

test('a stated reason passes with a notice the reviewer can read', async () => {
  const body = 'What changes\r\n\r\n  no regression test: only the release workflow changes, nothing here can run it\r\n';
  const result = await check({ body, files: ['.github/workflows/ci.yml'] });
  assert.equal(result.failed, '');
  assert.match(result.notice, /only the release workflow changes, nothing here can run it$/);
});

test('an empty reason is no reason', async () => {
  for (const body of ['No regression test:', 'No regression test:   \nnext line', 'See: No regression test: x']) {
    assert.match((await check({ body })).failed, /changes no test/, body);
  }
});

test('forks, Dependabot and pull requests opened before the rule pass with a notice', async () => {
  assert.match((await check({ fork: true })).notice, /fork/);
  assert.match((await check({ user: 'dependabot[bot]' })).notice, /Dependabot/);
  const old = await check({ created: '2026-12-26T23:59:59Z' });
  assert.equal(old.failed, '');
  assert.match(old.notice, /before the rule/);
  assert.match((await check({ created: '2026-12-27T00:00:00Z' })).failed, /changes no test/);
});

test('notes, fixtures and images in a test folder are not tests', async () => {
  for (const path of ['packages/host/test/README.md', 'e2e/notes.md', 'packages/host/test/fixtures/a.json', 'e2e/shots/a.png', 'docs/test/a']) {
    assert.match((await check({ files: [path] })).failed, /changes no test/, path);
  }
});

test('a test that is only renamed, with no changed line, does not count', async () => {
  const renamed = { filename: 'packages/host/test/b.test.ts', status: 'renamed', changes: 0 };
  assert.match((await check({ files: [renamed] })).failed, /changes no test/);
  assert.equal((await check({ files: [{ ...renamed, changes: 4 }] })).failed, '');
});

test('issues or labels that could not all be read ask for the test', async () => {
  const title = 'Chat: unread count';
  for (const more of [{ issues: true }, { labels: true }]) {
    assert.match((await check({ title, closes: [['enhancement']], more })).failed, /more issues or labels than this check reads/);
    assert.equal((await check({ title, closes: [['enhancement']], more, files: ['a/test/a.test.ts'] })).failed, '');
  }
  const many = Array.from({ length: 50 }, (_, index) => (index === 49 ? ['bug'] : []));
  assert.match((await check({ title, closes: many })).failed, /closes #50, a bug/);
});

test('asks once more for the closed issues right after the description is edited', async () => {
  const title = 'Chat: unread count';
  const late = await check({ title, action: 'edited', later: [['bug']] });
  assert.match(late.failed, /closes #1, a bug/);
  assert.deepEqual([late.graphql, late.waited], [2, 1]);
  const none = await check({ title, action: 'edited' });
  assert.deepEqual([none.failed, none.graphql, none.waited], ['', 2, 1]);
  const push = await check({ title, action: 'synchronize' });
  assert.deepEqual([push.graphql, push.waited], [1, 0]);
});
