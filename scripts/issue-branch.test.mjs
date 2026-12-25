import assert from 'node:assert/strict';
import { test } from 'node:test';

import { branchName, run, slugify } from './issue-branch.mjs';

test('a title becomes a short slug of a-z, 0-9 and hyphens', () => {
  assert.equal(slugify('Correção de ação não funciona'), 'correcao-de-acao-nao-funciona');
  assert.equal(slugify('🚀 Ship it "now" `rm -rf` $(whoami); echo'), 'ship-it-now-rm-rf-whoami-echo');
  assert.equal(slugify('--leading and trailing--'), 'leading-and-trailing');
  assert.equal(slugify(`${'a'.repeat(39)} bcd`), 'a'.repeat(39));
  assert.ok(slugify('word '.repeat(30)).length <= 40);
});

test('a slug never ends in a number', () => {
  assert.equal(slugify('Support Node 24'), 'support-node');
  assert.equal(slugify('404'), '');
});

test('a title with nothing to keep leaves only the issue number', () => {
  assert.equal(branchName(7, '🚀🚀'), 'issue/7');
  assert.equal(branchName(7, '日本語'), 'issue/7');
  assert.equal(branchName(7, 'Fix it'), 'issue/7-fix-it');
});

function fakeGh({ title = 'Fix it', linked = [], pulls = [], refs = [], comments = [] } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[1] === 'graphql') {
      const nodes = linked.map((name) => ({ ref: { name } }));
      const issue = { title, comments: { nodes: comments.map((body) => ({ body })) }, linkedBranches: { nodes }, closedByPullRequestsReferences: { nodes: pulls.map((number) => ({ number })) } };
      return JSON.stringify({ data: { repository: { issue } } });
    }
    return args[0] === 'api' ? JSON.stringify(refs.map((ref) => ({ ref }))) : '';
  };
  return { calls, gh };
}

const go = (number, fake) => run({ number, repository: 'o/r', gh: fake.gh, log: () => {} });
const issueCommands = (fake) => fake.calls.filter((args) => args[0] === 'issue');

test('creates the linked branch and comments', () => {
  const fake = fakeGh({ title: 'Fix `it`; $(now)' });
  go('12', fake);
  const [develop, comment] = issueCommands(fake);
  assert.deepEqual(develop, ['issue', 'develop', '12', '-R', 'o/r', '--name', 'issue/12-fix-it-now', '--base', 'main']);
  assert.equal(comment[1], 'comment');
  assert.match(comment.at(-1), /issue\/12-fix-it-now/);
});

test('does nothing when another branch is linked, or its own linked branch is already announced', () => {
  const announced = 'Branch `issue/12-old` was created from `main` and linked to this issue.';
  for (const fake of [fakeGh({ linked: ['someone/branch'] }), fakeGh({ linked: ['issue/12-old'], comments: [announced] })]) {
    go('12', fake);
    assert.deepEqual(issueCommands(fake), []);
  }
});

test('comments on a linked branch that an earlier run left without a comment', () => {
  const fake = fakeGh({ linked: ['issue/12-old'], comments: ['unrelated'] });
  go('12', fake);
  assert.deepEqual(issueCommands(fake).map((args) => args[1]), ['comment']);
  assert.match(issueCommands(fake)[0].at(-1), /issue\/12-old/);
});

test('fails when the branch exists but is not linked', () => {
  const fake = fakeGh({ refs: ['refs/heads/issue/12-old-title'] });
  assert.throws(() => go('12', fake), /not linked/);
  assert.deepEqual(issueCommands(fake), []);
});

test('a title cannot make the branch name read as another issue', () => {
  const taken = /(?:^|[/-])issue-(\d+)(?:$|[/-])/i;
  for (const title of ['x issue-55 y', 'Issue 55', 'issue issue 5 6 z', 'issue #55: issue 56 end']) {
    assert.doesNotMatch(branchName(7, title), taken);
  }
});

test('does nothing when a pull request already took over the link', () => {
  const fake = fakeGh({ pulls: [205] });
  go('12', fake);
  assert.equal(fake.calls.length, 1);
});

test("another issue's branch does not count", () => {
  const fake = fakeGh({ refs: ['refs/heads/issue/120-other'] });
  go('12', fake);
  assert.equal(issueCommands(fake).length, 2);
});

test('refuses what is not an issue number, and an issue that does not exist', () => {
  for (const number of ['', '0', '1; rm -rf /', '$(id)', undefined]) {
    assert.throws(() => go(number, fakeGh()), /Not an issue number/);
  }
  const missing = () => {
    throw new Error('Could not resolve to an Issue with the number of 999.');
  };
  assert.throws(() => run({ number: '999', repository: 'o/r', gh: missing }), /Could not resolve/);
});
