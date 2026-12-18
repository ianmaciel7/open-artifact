import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIssuePrompt,
  buildPrPrompt,
  extractLinkedIssueNumbers,
  isIssueCoolingDown,
  isPrCoolingDown,
  parseArgs,
  prNeedsAttention,
  selectWorkQueue,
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

  const issuePrompt = buildIssuePrompt({
    number: 50,
    title: 'Copy and paste artifacts',
    body: 'Support copy/paste',
    comments: [],
  });
  assert.match(issuePrompt, /Issue #50/);
  assert.match(issuePrompt, /AGENTS\.md/);
});
