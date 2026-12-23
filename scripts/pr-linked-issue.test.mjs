// Runs the inline script of .github/workflows/pr-linked-issue.yml against a stand-in for the GitHub API.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/pr-linked-issue.yml', import.meta.url), 'utf8');
const source = workflow.replace(/\r\n/g, '\n').split('script: |\n')[1].replace(/^ {12}/gm, '');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const script = new AsyncFunction('github', 'context', 'core', 'setTimeout', source);

/** `issues` maps an issue number to its linked branch names; any other number does not exist. */
async function check({ ref = 'topic', closing = 0, issues = {}, fork = false, user = 'someone', association = 'OWNER', created = '2027-01-01T00:00:00Z', error } = {}) {
  const result = { failed: '', notice: '', asked: [] };
  const github = {
    async graphql(query, { number }) {
      if (query.includes('closingIssuesReferences')) {
        return { repository: { pullRequest: { closingIssuesReferences: { totalCount: closing } } } };
      }
      result.asked.push(number);
      if (error) throw error;
      if (!(number in issues)) throw Object.assign(new Error('not found'), { errors: [{ type: 'NOT_FOUND' }] });
      const nodes = issues[number].map((name) => ({ ref: name && { name } }));
      return { repository: { issue: { linkedBranches: { nodes } } } };
    },
  };
  const head = { ref, repo: { full_name: fork ? 'other/r' : 'o/r' } };
  const pull_request = { number: 9, head, user: { login: user }, author_association: association, created_at: created };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request } };
  const core = {
    info: () => {},
    notice: (message) => (result.notice = message),
    setFailed: (message) => (result.failed = message),
  };
  await script(github, context, core, (done) => done());
  return result;
}

test('passes a pull request that closes an issue', async () => {
  assert.equal((await check({ closing: 1 })).failed, '');
});

test('passes a head branch linked to the issue its name numbers', async () => {
  const result = await check({ ref: 'agent/v2/12-fix', issues: { 12: ['agent/v2/12-fix'] } });
  assert.equal(result.failed, '');
  assert.deepEqual(result.asked, [2, 12]);
});

test('fails without a link', async () => {
  const cases = [
    { ref: 'no-number' },
    { ref: 'fix-999999' },
    { ref: 'fix-99999999999999999999' },
    { ref: 'issue/12-a', issues: { 12: ['issue/12-b', null] } },
    { ref: 'issue/12-a', issues: { 12: [] } },
  ];
  for (const options of cases) assert.match((await check(options)).failed, /Closes #N[\s\S]*gh issue develop/);
});

test('reports an API error instead of a missing link', async () => {
  const error = Object.assign(new Error('rate limited'), { errors: [{ type: 'RATE_LIMITED' }] });
  await assert.rejects(check({ ref: 'issue/12-a', error }), /rate limited/);
});

test('passes forks and Dependabot with a notice', async () => {
  for (const options of [{ fork: true }, { user: 'dependabot[bot]' }]) {
    const result = await check(options);
    assert.equal(result.failed, '');
    assert.match(result.notice, /no linked issue is required/);
  }
});

test('passes an unlinked pull request opened before the rule, with a notice', async () => {
  const old = { ref: 'no-number', created: '2026-12-23T16:25:25Z' };
  const result = await check(old);
  assert.equal(result.failed, '');
  assert.match(result.notice, /before the linked-issue rule/);
  assert.equal((await check({ ...old, closing: 1 })).notice, '');
});

test('passes a pull request from outside the project with a notice', async () => {
  for (const association of ['CONTRIBUTOR', 'NONE']) {
    const result = await check({ ref: 'no-number', association });
    assert.equal(result.failed, '');
    assert.match(result.notice, /outside the project/);
  }
  for (const association of ['MEMBER', 'COLLABORATOR']) {
    assert.match((await check({ ref: 'no-number', association })).failed, /Closes #N/);
  }
});
