import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIssuePrompt,
  buildPrPrompt,
  extractLinkedIssueNumbers,
  hasConflictMarkers,
  isIssueCoolingDown,
  isPrCoolingDown,
  parseArgs,
  prNeedsAttention,
  selectWorkQueue,
  trustedHistory,
  trustedInputs,
} from './auto-resolve.mjs';

test('parseArgs parses defaults and flags', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.mode, 'auto');
  assert.equal(defaults.target, null);
  assert.equal(defaults.maxItems, 1);
  assert.equal(defaults.dryRun, false);

  const custom = parseArgs([
    '--mode',
    'issues',
    '--target',
    '42',
    '--max-items',
    '3',
    '--model',
    'gemini-2.5-flash',
    '--cooldown-hours',
    '12',
    '--dry-run',
  ]);
  assert.equal(custom.mode, 'issues');
  assert.equal(custom.target, 42);
  assert.equal(custom.maxItems, 3);
  assert.equal(custom.model, 'gemini-2.5-flash');
  assert.equal(custom.cooldownHours, 12);
  assert.equal(custom.dryRun, true);
});

test('extractLinkedIssueNumbers finds issues from PR body, title, and branch name', () => {
  const linked = extractLinkedIssueNumbers([
    { title: 'Fix thing', body: 'Closes #10 and fixes #11', headRefName: 'feat/foo' },
    { title: 'Pages model', body: '', headRefName: 'feat/whiteboard-pages-model-30' },
    { title: 'Auto PR', body: '', headRefName: 'auto-resolve/issue-48' },
    { title: 'Partial', body: 'Partial progress toward #33 and #34. First slice for #23.', headRefName: 'fix/fonts' },
  ]);
  assert.deepEqual([...linked].sort((a, b) => a - b), [10, 11, 23, 30, 33, 34, 48]);
});

test('prNeedsAttention detects conflicts, failing checks, and requested changes', () => {
  const clean = prNeedsAttention({
    mergeable: 'MERGEABLE',
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ name: 'Node 24', conclusion: 'SUCCESS' }],
  });
  assert.equal(clean.needed, false);

  const broken = prNeedsAttention({
    mergeable: 'CONFLICTING',
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: [
      { name: 'Node 24', conclusion: 'FAILURE', detailsUrl: 'https://example.com/run/1' },
      { name: 'Windows', conclusion: 'SUCCESS' },
    ],
  });
  assert.equal(broken.needed, true);
  assert.equal(broken.failingChecks.length, 1);
  assert.equal(broken.reasons.length, 3);
});

test('isPrCoolingDown skips already-attempted SHA unless a human comments after', () => {
  const basePr = {
    headRefOid: 'abc123',
    comments: [{ body: '<!-- auto-resolve:pr-failed:abc123 -->\nFailed build' }],
  };
  assert.equal(isPrCoolingDown(basePr), true);

  const withHumanFollowUp = {
    headRefOid: 'abc123',
    comments: [
      { body: '<!-- auto-resolve:pr-failed:abc123 -->\nFailed build' },
      { body: 'Please retry, I fixed the test fixture description.' },
    ],
  };
  assert.equal(isPrCoolingDown(withHumanFollowUp), false);
});

test('isIssueCoolingDown respects cooldown window and human comments', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const recentFailure = {
    comments: [
      {
        body: '<!-- auto-resolve:issue-failed:2026-12-17T10:00:00Z -->\nFailed',
        createdAt: '2026-12-17T10:00:00Z',
      },
    ],
  };
  assert.equal(isIssueCoolingDown(recentFailure, now, 6), true);
  assert.equal(isIssueCoolingDown(recentFailure, now, 1), false);

  const withHumanReply = {
    comments: [
      ...recentFailure.comments,
      { body: 'Added more details', createdAt: '2026-12-17T10:30:00Z' },
    ],
  };
  assert.equal(isIssueCoolingDown(withHumanReply, now, 6), false);
});

test('selectWorkQueue prioritizes failing PRs, skips linked/opted-out issues, and respects maxItems', () => {
  const prs = [
    {
      number: 20,
      title: 'Failing PR',
      body: 'Closes #2',
      headRefName: 'fix/something',
      headRefOid: 'sha20',
      isCrossRepository: false,
      mergeable: 'MERGEABLE',
      reviewDecision: '',
      labels: [],
      statusCheckRollup: [{ name: 'Check', conclusion: 'FAILURE' }],
      comments: [],
    },
    {
      number: 21,
      title: 'Fork PR',
      body: '',
      headRefName: 'fork-branch',
      headRefOid: 'sha21',
      isCrossRepository: true,
      mergeable: 'CONFLICTING',
      labels: [],
      statusCheckRollup: [],
      comments: [],
    },
  ];

  const issues = [
    { number: 1, title: 'Opted out', labels: [{ name: 'no-auto-resolve' }], comments: [], createdAt: '2026-12-01T00:00:00Z' },
    { number: 2, title: 'Already has PR', labels: [], comments: [], createdAt: '2026-12-02T00:00:00Z' },
    { number: 3, title: 'Older regular issue', labels: [], comments: [], createdAt: '2026-12-03T00:00:00Z' },
    { number: 4, title: 'Explicit auto-resolve issue', labels: [{ name: 'auto-resolve' }], comments: [], createdAt: '2026-12-10T00:00:00Z' },
  ];

  const queue = selectWorkQueue({ prs, issues, mode: 'auto', target: null, maxItems: 3 });
  assert.equal(queue.length, 3);
  assert.equal(queue[0].kind, 'pr');
  assert.equal(queue[0].item.number, 20);
  assert.equal(queue[1].kind, 'issue');
  assert.equal(queue[1].item.number, 4);
  assert.equal(queue[2].kind, 'issue');
  assert.equal(queue[2].item.number, 3);
});

test('prompt builders include key context', () => {
  const prPrompt = buildPrPrompt(
    { number: 47, title: 'Perf fix', headRefName: 'perf/test', baseRefName: 'main', body: 'Details', comments: [] },
    { needed: true, reasons: ['1 failing CI check(s)'], failingChecks: [{ name: 'Node 24', conclusion: 'FAILURE', url: '' }] },
  );
  assert.match(prPrompt, /Pull Request #47/);
  assert.match(prPrompt, /npm run build && npm run check/);
  assert.match(prPrompt, /- Node 24: FAILURE(?:\n|$)/);
  assert.doesNotMatch(prPrompt, /- Node 24: FAILURE /);
  assert.doesNotMatch(prPrompt, /merge origin\/main/);

  const conflictPrompt = buildPrPrompt(
    { number: 48, title: 'Conflict fix', headRefName: 'fix/conflict', baseRefName: 'main', body: '', comments: [] },
    { needed: true, reasons: ['merge conflicts with base branch'], failingChecks: [] },
    { conflictedFiles: ['src/a.ts', 'src/b.ts'] },
  );
  assert.match(conflictPrompt, /already started merging `origin\/main`/);
  assert.match(conflictPrompt, /`src\/a\.ts`/);
  assert.match(conflictPrompt, /`src\/b\.ts`/);

  const issuePrompt = buildIssuePrompt({
    number: 50,
    title: 'Copy and paste artifacts',
    body: 'Support copy/paste',
    comments: [],
  });
  assert.match(issuePrompt, /Issue #50/);
  assert.match(issuePrompt, /AGENTS\.md/);
});
test('write inputs require owner and trusted branches even when explicitly targeted', () => {
  const owner = 'owner';
  const author = { login: owner };
  const outsider = { login: 'outside' };
  const pr = {
    number: 42, author, baseRefName: 'main', headRefName: 'issue/42-task', isCrossRepository: false,
    headRefOid: 'a'.repeat(40), comments: [{ author: outsider, body: 'ignored' }, { author, body: 'accepted' }],
    statusCheckRollup: [{ name: 'ignored', detailsUrl: 'ignored', conclusion: 'FAILURE' }],
  };
  for (const changed of [{ author: outsider }, { isCrossRepository: true }, { baseRefName: 'dev' },
    { headRefName: 'main' }, { headRefName: '-bad' }, { headRefOid: '' }, { labels: ['no-auto-resolve'] }]) {
    const prs = trustedInputs([{ ...pr, ...changed }], owner, true);
    assert.equal(selectWorkQueue({ prs, issues: [], target: 42, mode: 'auto' }).length, 0);
  }
  assert.equal(trustedInputs([{ author: outsider }], owner).length, 0);
  assert.equal(trustedInputs([{ author }], '').length, 0);
  const [trusted] = trustedInputs([pr], owner, true);
  const prompt = buildPrPrompt(trusted, prNeedsAttention(trusted));
  assert.match(prompt, /accepted/);
  assert.doesNotMatch(prompt, /ignored/);
  assert.match(prompt, /- check \(name omitted\): FAILURE(?:\n|$)/);
  assert.doesNotMatch(prompt, /unnamed check/);
  assert.doesNotMatch(buildIssuePrompt(trustedInputs([pr], owner)[0]), /ignored/);
});

test('selectWorkQueue excludes issues linked by bot or non-owner PRs via linkedPrs', () => {
  const botPr = {
    number: 99,
    author: { login: 'github-actions[bot]' },
    title: 'Auto PR (#7)',
    body: 'Closes #7',
    headRefName: 'auto-resolve/issue-7',
    headRefOid: 'c'.repeat(40),
    baseRefName: 'main',
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    labels: [],
    statusCheckRollup: [],
    comments: [],
  };
  const issues = [
    { number: 7, title: 'Already drafted by bot', labels: [], comments: [], createdAt: '2026-12-01T00:00:00Z' },
    { number: 8, title: 'Untaken issue', labels: [], comments: [], createdAt: '2026-12-02T00:00:00Z' },
  ];
  const queue = selectWorkQueue({ prs: [], linkedPrs: [botPr], issues, mode: 'issues', target: null, maxItems: 5 });
  assert.deepEqual(queue.map((entry) => entry.item.number), [8]);
});

test('hasConflictMarkers detects git conflict markers accurately', () => {
  assert.equal(hasConflictMarkers('clean file\nconst x = 1;\n'), false);
  assert.equal(hasConflictMarkers('<<<<<<< HEAD\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> origin/main\n'), true);
});

test('owner history requires complete signed commit range and exact head', () => {
  const owner = 'owner';
  const sha = 'a'.repeat(40);
  const commit = { sha, author: { login: owner }, committer: { login: 'web-flow' },
    commit: { verification: { verified: true } } };
  const comparison = { total_commits: 1, commits: [commit] };
  assert.equal(trustedHistory(comparison, owner, sha), true);
  assert.equal(trustedHistory({ ...comparison, total_commits: 2 }, owner, sha), false);
  assert.equal(trustedHistory(comparison, owner, 'b'.repeat(40)), false);
  for (const changed of [
    { author: null },
    { author: { login: 'github-actions[bot]' }, committer: { login: 'github-actions[bot]' }, commit: { verification: { verified: false } } },
    { committer: { login: 'other' } },
    { commit: {} },
  ]) {
    assert.equal(trustedHistory({ total_commits: 2, commits: [{ ...commit, ...changed }, commit] }, owner, sha), false);
  }
});
