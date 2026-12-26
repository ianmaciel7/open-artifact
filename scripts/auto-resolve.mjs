#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_LABELS = new Set([
  'no-auto-resolve',
  'wontfix',
  'blocked',
  'duplicate',
  'invalid',
]);

const FAILING_CONCLUSIONS = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);

const DEFAULT_MODEL = 'gemini-2.5-pro';
const DEFAULT_COOLDOWN_HOURS = 6;
const GEMINI_TIMEOUT_MS = 20 * 60 * 1000;

export function parseArgs(argv) {
  const options = {
    mode: 'auto',
    target: null,
    maxItems: 1,
    model: process.env.AUTO_RESOLVE_MODEL || DEFAULT_MODEL,
    dryRun: false,
    cooldownHours: DEFAULT_COOLDOWN_HOURS,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      options.mode = argv[++i];
    } else if (arg === '--target' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isNaN(parsed) || parsed <= 0) {
        throw new Error(`Invalid --target value: ${argv[i]}`);
      }
      options.target = parsed;
    } else if (arg === '--max-items' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isNaN(parsed) || parsed <= 0) {
        throw new Error(`Invalid --max-items value: ${argv[i]}`);
      }
      options.maxItems = parsed;
    } else if (arg === '--model' && argv[i + 1]) {
      options.model = argv[++i];
    } else if (arg === '--cooldown-hours' && argv[i + 1]) {
      const parsed = Number.parseFloat(argv[++i]);
      if (Number.isNaN(parsed) || parsed < 0) {
        throw new Error(`Invalid --cooldown-hours value: ${argv[i]}`);
      }
      options.cooldownHours = parsed;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!['auto', 'prs', 'issues'].includes(options.mode)) {
    throw new Error(`Invalid --mode "${options.mode}". Expected auto, prs, or issues.`);
  }

  return options;
}

export function hasSkipLabel(item) {
  const labels = Array.isArray(item?.labels) ? item.labels : [];
  return labels.some((label) => {
    const name = typeof label === 'string' ? label : label?.name;
    return typeof name === 'string' && SKIP_LABELS.has(name.toLowerCase());
  });
}

export function extractLinkedIssueNumbers(prs) {
  const linked = new Set();
  const keywordRegex =
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part\s+of|refs?|progress\s+toward|toward|implementation\s+of|slice\s+for|addresses?|related\s+to)\s+#(\d+)(?:\s*(?:,|and)\s*#(\d+))*/gi;
  const issueNumRegex = /#(\d+)\b/g;
  const branchIssueRegex = /(?:^|[/-])issue-(\d+)(?:$|[/-])/i;
  const trailingNumberRegex = /-(\d+)$/;

  for (const pr of prs) {
    const text = `${pr.title || ''}\n${pr.body || ''}`;
    for (const match of text.matchAll(keywordRegex)) {
      for (const numMatch of match[0].matchAll(issueNumRegex)) {
        linked.add(Number.parseInt(numMatch[1], 10));
      }
    }
    const branch = pr.headRefName || '';
    const branchMatch = branch.match(branchIssueRegex) || branch.match(trailingNumberRegex);
    if (branchMatch) {
      linked.add(Number.parseInt(branchMatch[1], 10));
    }
  }

  return linked;
}

export function prNeedsAttention(pr) {
  const reasons = [];
  const failingChecks = [];

  if (pr.mergeable === 'CONFLICTING') {
    reasons.push('merge conflicts with base branch');
  }

  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    reasons.push('review changes requested');
  }

  const rollup = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  for (const check of rollup) {
    const conclusion = (check.conclusion || check.state || '').toUpperCase();
    if (FAILING_CONCLUSIONS.has(conclusion)) {
      failingChecks.push({
        name: check.name || check.context || 'unnamed check',
        conclusion,
        url: check.detailsUrl || check.targetUrl || '',
      });
    }
  }

  if (failingChecks.length > 0) {
    reasons.push(`${failingChecks.length} failing CI check(s)`);
  }

  return {
    needed: reasons.length > 0,
    reasons,
    failingChecks,
  };
}

export function isPrCoolingDown(pr) {
  const comments = Array.isArray(pr.comments) ? pr.comments : [];
  const markerOk = `<!-- auto-resolve:pr:${pr.headRefOid} -->`;
  const markerFail = `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`;

  let lastMarkerIndex = -1;
  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const body = comments[i]?.body || '';
    if (body.includes(markerOk) || body.includes(markerFail)) {
      lastMarkerIndex = i;
      break;
    }
  }

  if (lastMarkerIndex === -1) {
    return false;
  }

  // If a human posted a follow-up comment after our last marker, allow re-running.
  for (let i = lastMarkerIndex + 1; i < comments.length; i += 1) {
    const body = comments[i]?.body || '';
    if (!body.includes('<!-- auto-resolve:')) {
      return false;
    }
  }

  return true;
}

export function isIssueCoolingDown(issue, nowMs = Date.now(), cooldownHours = DEFAULT_COOLDOWN_HOURS) {
  const comments = Array.isArray(issue.comments) ? issue.comments : [];
  const cooldownMs = cooldownHours * 60 * 60 * 1000;

  let lastMarkerIndex = -1;
  let lastMarkerTime = 0;

  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const body = comments[i]?.body || '';
    if (body.includes('<!-- auto-resolve:issue-failed:')) {
      lastMarkerIndex = i;
      lastMarkerTime = Date.parse(comments[i]?.createdAt || '') || 0;
      break;
    }
  }

  if (lastMarkerIndex === -1) {
    return false;
  }

  // If someone commented after our failure marker, retry immediately.
  for (let i = lastMarkerIndex + 1; i < comments.length; i += 1) {
    const body = comments[i]?.body || '';
    if (!body.includes('<!-- auto-resolve:')) {
      return false;
    }
  }

  return nowMs - lastMarkerTime < cooldownMs;
}

function issuePriorityScore(issue) {
  const labels = (Array.isArray(issue.labels) ? issue.labels : []).map((l) =>
    (typeof l === 'string' ? l : l?.name || '').toLowerCase(),
  );
  if (labels.includes('auto-resolve')) return 0;
  if (labels.includes('priority:high') || labels.includes('urgent')) return 1;
  if (labels.includes('bug')) return 2;
  return 3;
}

export function selectWorkQueue({ prs, linkedPrs = prs, issues, mode, target, maxItems, nowMs = Date.now(), cooldownHours = DEFAULT_COOLDOWN_HOURS }) {
  const queue = [];

  if (target !== null) {
    const matchedPr = prs.find((pr) => pr.number === target);
    if (matchedPr && (mode === 'auto' || mode === 'prs')) {
      const attention = prNeedsAttention(matchedPr);
      queue.push({ kind: 'pr', item: matchedPr, attention });
      return queue;
    }

    const matchedIssue = issues.find((issue) => issue.number === target);
    if (matchedIssue && (mode === 'auto' || mode === 'issues')) {
      queue.push({ kind: 'issue', item: matchedIssue });
      return queue;
    }

    return queue;
  }

  if (mode === 'auto' || mode === 'prs') {
    for (const pr of prs) {
      if (pr.isCrossRepository) continue;
      if (hasSkipLabel(pr)) continue;
      const attention = prNeedsAttention(pr);
      if (!attention.needed) continue;
      if (isPrCoolingDown(pr)) continue;
      queue.push({ kind: 'pr', item: pr, attention });
    }
  }

  if (mode === 'auto' || mode === 'issues') {
    const linkedIssues = extractLinkedIssueNumbers(linkedPrs);
    const eligibleIssues = issues
      .filter((issue) => !linkedIssues.has(issue.number))
      .filter((issue) => !hasSkipLabel(issue))
      .filter((issue) => !isIssueCoolingDown(issue, nowMs, cooldownHours))
      .sort((a, b) => {
        const scoreDiff = issuePriorityScore(a) - issuePriorityScore(b);
        if (scoreDiff !== 0) return scoreDiff;
        return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
      });

    for (const issue of eligibleIssues) {
      queue.push({ kind: 'issue', item: issue });
    }
  }

  return queue.slice(0, maxItems);
}

export function buildPrPrompt(pr, attention, { conflictedFiles = [] } = {}) {
  const failingList = attention.failingChecks.length
    ? attention.failingChecks.map((c) => `- ${c.name}: ${c.conclusion}${c.url ? ` ${c.url}` : ''}`).join('\n')
    : '(none)';

  const recentComments = (pr.comments || [])
    .filter(c => c.author?.login !== 'github-actions')
    .slice(-5)
    .map((c) => `Author: ${c.author?.login || 'unknown'}\n${c.body || ''}`)
    .join('\n---\n');

  const conflictInstruction = conflictedFiles.length > 0
    ? `1. The runner has already started merging \`origin/${pr.baseRefName}\`. Resolve all merge conflict markers (\`<<<<<<<\`, \`=======\`, \`>>>>>>>\`) in these conflicted files, preserving intent from both sides:\n${conflictedFiles.map((file) => `   - \`${file}\``).join('\n')}`
    : `1. If merge conflicts are present in working-tree files, resolve their conflict markers (\`<<<<<<<\`, \`=======\`, \`>>>>>>>\`) preserving intent. Do NOT run git commands; the runner handles merge, commit, and push.`;

  return [
    `You are an autonomous maintenance engineer working on the repository in the current working directory.`,
    `First, read AGENTS.md and follow every repository convention (including documentation sync rules when applicable).`,
    ``,
    `Task: Resolve the issues blocking Pull Request #${pr.number} ("${pr.title}") on branch "${pr.headRefName}" (base: "${pr.baseRefName}").`,
    `Detected reasons: ${attention.reasons.join('; ') || 'manual target'}.`,
    ``,
    `PR Description:`,
    pr.body || '(empty)',
    ``,
    `Failing Checks:`,
    failingList,
    ``,
    `Recent PR Comments:`,
    recentComments || '(none)',
    ``,
    `Instructions:`,
    conflictInstruction,
    `2. Fix any failing build, typecheck, or unit tests.`,
    `3. Address any requested review changes if clearly specified in comments.`,
    `4. Edit files only. The runner executes \`npm run build && npm run check\` after your edits.`,
    `5. Do NOT push to git and do NOT merge the PR; leave changes uncommitted in the working tree.`,
  ].join('\n');
}

export function buildIssuePrompt(issue) {
  const recentComments = (issue.comments || [])
    .filter(c => c.author?.login !== 'github-actions')
    .slice(-8)
    .map((c) => `Author: ${c.author?.login || 'unknown'}\n${c.body || ''}`)
    .join('\n---\n');

  return [
    `You are an autonomous software engineer working on the repository in the current working directory.`,
    `First, read AGENTS.md and follow every repository convention (including the mandatory Documentation sync rule for EN and zh-CN docs when user/agent-facing behavior changes).`,
    ``,
    `Task: Implement GitHub Issue #${issue.number}: "${issue.title}"`,
    ``,
    `Issue Description:`,
    issue.body || '(empty)',
    ``,
    `Recent Comments:`,
    recentComments || '(none)',
    ``,
    `Instructions:`,
    `1. Explore the relevant packages and files thoroughly before editing.`,
    `2. Implement a clean, complete, minimal-risk solution that satisfies the issue requirements.`,
    `3. Add or update unit tests covering your changes.`,
    `4. Update EN and zh-CN documentation if required by AGENTS.md.`,
    `5. Edit files only. The runner executes \`npm run build && npm run check\` after your edits.`,
    `6. Do NOT push to git and do NOT open a PR yourself; leave your clean, tested changes in the working tree.`,
  ].join('\n');
}

// Treat public submissions as read-only. Apply before selection, including --target.
export function trustedInputs(items, owner, isPr = false) {
  if (!owner) return [];
  return items.filter(item => {
    if (item.author?.login !== owner || hasSkipLabel(item)) return false;
    if (!isPr) return true;
    return item.isCrossRepository === false && item.baseRefName === 'main' &&
      item.headRefName !== 'main' && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(item.headRefName || '') &&
      /^[a-f0-9]{40}$/.test(item.headRefOid || '');
  }).map(item => ({
    ...item,
    comments: (item.comments || []).filter(c => c.author?.login === owner || (
      c.author?.login === 'github-actions' && c.body?.startsWith('<!-- auto-resolve:')
    )),
    // Keep the conclusion for triage, never put third-party text/links in the agent prompt.
    statusCheckRollup: (item.statusCheckRollup || []).map(({ conclusion, state }) => ({
      name: 'check (name omitted)',
      conclusion,
      state,
    })),
  }));
}

// Intentionally require verified owner-authored history on every commit since main.
// Unsigned commits pushed by github-actions[bot] (including Draft PRs on auto-resolve/issue-N
// and follow-up automated fixes) are excluded so the workflow cannot recursively rewrite
// unverified or spoofed bot history.
export function trustedHistory(comparison, owner, sha) {
  const commits = comparison.commits;
  return Boolean(owner && Array.isArray(commits) && commits.length > 0 &&
    commits.length === comparison.total_commits && commits.at(-1).sha === sha &&
    commits.every(c => c.author?.login === owner && c.commit?.verification?.verified === true &&
      [owner, 'web-flow'].includes(c.committer?.login)));
}

function runCmd(cmd, args, { allowFailure = false, timeout = 15 * 60 * 1000, stdio = 'pipe' } = {}) {
  // Checkout does not persist credentials. Only gh and authenticated git operations need the token.
  const { GH_TOKEN, GEMINI_API_KEY, GITHUB_TOKEN, ...env } = process.env;
  if (cmd === 'gemini' && GEMINI_API_KEY) env.GEMINI_API_KEY = GEMINI_API_KEY;
  const authenticatedGit = cmd === 'git' && ['push', 'fetch'].includes(args[0]);
  if (cmd === 'gh' || authenticatedGit) env.GH_TOKEN = GH_TOKEN || GITHUB_TOKEN;
  if (authenticatedGit && env.GH_TOKEN) {
    args = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', ...args];
  }
  const res = spawnSync(cmd, args, {
    env,
    encoding: 'utf8',
    timeout,
    stdio,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (res.error) {
    if (allowFailure) return { ok: false, status: -1, stdout: '', stderr: res.error.message };
    throw res.error;
  }

  const ok = res.status === 0;
  if (!ok && !allowFailure) {
    const detail = (res.stderr || res.stdout || '').trim().slice(-2000);
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}\n${detail}`);
  }

  return {
    ok,
    status: res.status ?? -1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function ghJson(args) {
  const res = runCmd('gh', args);
  return JSON.parse(res.stdout || '[]');
}

function fetchOpenPrs() {
  return ghJson([
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    '50',
    '--json',
    'number,author,title,body,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,mergeable,reviewDecision,labels,statusCheckRollup,comments,updatedAt',
  ]);
}

function fetchOpenIssues() {
  return ghJson([
    'issue',
    'list',
    '--state',
    'open',
    '--limit',
    '50',
    '--json',
    'number,author,title,body,labels,comments,createdAt,updatedAt',
  ]);
}

function runGemini(prompt, model) {
  console.log(`[auto-resolve] Running Gemini CLI with model=${model}...`);
  return runCmd('gemini', ['--approval-mode', 'auto_edit', '--model', model, '-p', prompt], {
    allowFailure: true,
    timeout: GEMINI_TIMEOUT_MS,
    stdio: 'inherit',
  });
}

function runQualityGate() {
  console.log('[auto-resolve] Running quality gate: npm run build && npm run check');
  const build = runCmd('npm', ['run', 'build'], { allowFailure: true, timeout: 15 * 60 * 1000 });
  if (!build.ok) {
    return {
      ok: false,
      step: 'npm run build',
      tail: `${build.stdout}\n${build.stderr}`.trim().slice(-1500),
    };
  }

  const check = runCmd('npm', ['run', 'check'], { allowFailure: true, timeout: 15 * 60 * 1000 });
  if (!check.ok) {
    return {
      ok: false,
      step: 'npm run check',
      tail: `${check.stdout}\n${check.stderr}`.trim().slice(-1500),
    };
  }

  return { ok: true };
}

function hasWorkingTreeChanges() {
  const res = runCmd('git', ['status', '--porcelain']);
  return res.stdout.trim().length > 0;
}

function commitCountAhead(baseRef) {
  const res = runCmd('git', ['rev-list', '--count', `${baseRef}..HEAD`]);
  return Number.parseInt(res.stdout.trim(), 10) || 0;
}

export function hasConflictMarkers(content) {
  return /^(<{7}|={7}|>{7})(?: |$)/m.test(content);
}

function listConflictedFiles() {
  const res = runCmd('git', ['diff', '--name-only', '--diff-filter=U'], { allowFailure: true });
  return res.ok ? res.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
}

function resetToMain() {
  runCmd('git', ['merge', '--abort'], { allowFailure: true });
  runCmd('git', ['reset', '--hard'], { allowFailure: true });
  runCmd('git', ['clean', '-fd'], { allowFailure: true });
  runCmd('git', ['checkout', 'main'], { allowFailure: true });
  runCmd('git', ['reset', '--hard', 'origin/main'], { allowFailure: true });
}

function commentOnGithub(kind, number, body) {
  const sub = kind === 'pr' ? 'pr' : 'issue';
  runCmd('gh', [sub, 'comment', String(number), '--body', body], { allowFailure: true });
}

function processPr(pr, attention, model) {
  console.log(`[auto-resolve] Processing PR #${pr.number}: ${pr.title} (${attention.reasons.join(', ')})`);

  runCmd('git', ['fetch', 'origin', pr.baseRefName, pr.headRefName]);
  runCmd('git', ['checkout', '-B', pr.headRefName, `origin/${pr.headRefName}`]);

  const startSha = runCmd('git', ['rev-parse', 'HEAD']).stdout.trim();
  if (startSha !== pr.headRefOid) throw new Error('PR changed since triage. Retry on the next run.');

  let conflictedFiles = [];
  if (pr.mergeable === 'CONFLICTING') {
    const merge = runCmd('git', ['merge', '--no-edit', `origin/${pr.baseRefName}`], { allowFailure: true });
    if (!merge.ok) {
      conflictedFiles = listConflictedFiles();
      if (conflictedFiles.length === 0) {
        commentOnGithub(
          'pr',
          pr.number,
          [
            `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`,
            `Automated resolution could not start merging \`origin/${pr.baseRefName}\` (status ${merge.status}). No commits were pushed.`,
            'Review the workflow logs for details.',
          ].join('\n\n'),
        );
        resetToMain();
        return;
      }
    }
  }

  const prompt = buildPrPrompt(pr, attention, { conflictedFiles });
  const geminiResult = runGemini(prompt, model);

  if (!geminiResult.ok) {
    commentOnGithub(
      'pr',
      pr.number,
      [
        `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`,
        `Automated resolution attempt using \`${model}\` exited with status ${geminiResult.status}.`,
        `No commits were pushed. Push a new commit or leave a comment to trigger a retry on the next hourly run.`,
      ].join('\n\n'),
    );
    resetToMain();
    return;
  }

  const unresolvedFiles = conflictedFiles.filter((file) => existsSync(file) && hasConflictMarkers(readFileSync(file, 'utf8')));
  if (unresolvedFiles.length > 0) {
    commentOnGithub(
      'pr',
      pr.number,
      [
        `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`,
        `Automated resolution left unresolved merge conflict markers in ${unresolvedFiles.length} file(s), so nothing was pushed.`,
        'Review the workflow logs for details.',
      ].join('\n\n'),
    );
    resetToMain();
    return;
  }

  const gate = runQualityGate();
  if (!gate.ok) {
    commentOnGithub(
      'pr',
      pr.number,
      [
        `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`,
        `Automated resolution attempted to fix this PR (${attention.reasons.join(', ')}), but \`${gate.step}\` failed so nothing was pushed.`,
        'Review the workflow logs for details.',
      ].join('\n'),
    );
    resetToMain();
    return;
  }

  if (conflictedFiles.length > 0 || hasWorkingTreeChanges()) {
    runCmd('git', ['add', '-A']);
    runCmd('git', ['commit', '-m', `chore(auto-resolve): fix PR #${pr.number}`]);
  }

  const endSha = runCmd('git', ['rev-parse', 'HEAD']).stdout.trim();
  if (endSha === startSha) {
    console.log(`[auto-resolve] No changes produced for PR #${pr.number}.`);
    commentOnGithub(
      'pr',
      pr.number,
      [
        `<!-- auto-resolve:pr-failed:${pr.headRefOid} -->`,
        `Automated check ran for PR #${pr.number} (${attention.reasons.join(', ')}), but no code changes were produced.`,
      ].join('\n\n'),
    );
    resetToMain();
    return;
  }

  runCmd('git', ['push', 'origin', `HEAD:${pr.headRefName}`]);
  commentOnGithub(
    'pr',
    pr.number,
    [
      `<!-- auto-resolve:pr:${endSha} -->`,
      `Automated fix pushed (\`${endSha.slice(0, 7)}\`) using \`${model}\`.`,
      `- Addressed: ${attention.reasons.join(', ') || 'requested update'}`,
      `- Verified locally: \`npm run build && npm run check\` passed.`,
      `- Ready for human review (auto-merge is disabled).`,
    ].join('\n'),
  );
  resetToMain();
}

function processIssue(issue, model) {
  console.log(`[auto-resolve] Processing Issue #${issue.number}: ${issue.title}`);

  const branchName = `auto-resolve/issue-${issue.number}`;
  runCmd('git', ['fetch', 'origin', 'main']);
  runCmd('git', ['checkout', '-B', branchName, 'origin/main']);

  const prompt = buildIssuePrompt(issue);
  const geminiResult = runGemini(prompt, model);

  if (!geminiResult.ok) {
    commentOnGithub(
      'issue',
      issue.number,
      [
        `<!-- auto-resolve:issue-failed:${new Date().toISOString()} -->`,
        `Automated resolution attempt using \`${model}\` exited with status ${geminiResult.status}.`,
        `Will cool down before retrying unless a new comment is added.`,
      ].join('\n\n'),
    );
    resetToMain();
    return;
  }

  const hasChanges = hasWorkingTreeChanges() || commitCountAhead('origin/main') > 0;
  if (!hasChanges) {
    console.log(`[auto-resolve] No changes produced for Issue #${issue.number}.`);
    commentOnGithub(
      'issue',
      issue.number,
      [
        `<!-- auto-resolve:issue-failed:${new Date().toISOString()} -->`,
        `Automated resolution inspected Issue #${issue.number} but did not produce any file changes.`,
      ].join('\n\n'),
    );
    resetToMain();
    return;
  }

  const gate = runQualityGate();
  if (!gate.ok) {
    commentOnGithub(
      'issue',
      issue.number,
      [
        `<!-- auto-resolve:issue-failed:${new Date().toISOString()} -->`,
        `Automated resolution attempted Issue #${issue.number}, but \`${gate.step}\` failed so no PR was opened.`,
        'Review the workflow logs for details.',
      ].join('\n'),
    );
    resetToMain();
    return;
  }

  if (hasWorkingTreeChanges()) {
    runCmd('git', ['add', '-A']);
    runCmd('git', ['commit', '-m', `feat(auto-resolve): address issue #${issue.number}`]);
  }

  runCmd('git', ['push', '--force-with-lease', '-u', 'origin', branchName]);

  const prTitle = `${issue.title} (#${issue.number})`;
  const prBody = [
    `Closes #${issue.number}`,
    '',
    `## Summary`,
    `Draft PR automatically generated by the hourly \`Auto-Resolve Issues & PRs\` workflow using \`${model}\`.`,
    '',
    `## Verification`,
    `- \`npm run build\` passed`,
    `- \`npm run check\` passed`,
    '',
    `> Opened as a Draft PR for human review (auto-merge is disabled).`,
  ].join('\n');

  const existingPr = ghJson(['pr', 'list', '--head', branchName, '--state', 'open', '--json', 'number,url']);
  let prUrl = '';

  if (existingPr.length > 0) {
    prUrl = existingPr[0].url;
    console.log(`[auto-resolve] Updated existing PR ${prUrl}`);
  } else {
    const created = runCmd('gh', [
      'pr',
      'create',
      '--draft',
      '--base',
      'main',
      '--head',
      branchName,
      '--title',
      prTitle,
      '--body',
      prBody,
    ]);
    prUrl = created.stdout.trim();
    console.log(`[auto-resolve] Created Draft PR ${prUrl}`);
  }

  commentOnGithub(
    'issue',
    issue.number,
    `Automated Draft PR opened for review: ${prUrl}`,
  );
  resetToMain();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  console.log(`[auto-resolve] Options: ${JSON.stringify(options)}`);

  const owner = process.env.GITHUB_REPOSITORY_OWNER;
  const allPrs = fetchOpenPrs();
  const allIssues = fetchOpenIssues();
  if (!options.dryRun && !owner) throw new Error('GITHUB_REPOSITORY_OWNER is required for write mode.');
  const prs = options.dryRun ? allPrs : trustedInputs(allPrs, owner, true);
  const issues = options.dryRun ? allIssues : trustedInputs(allIssues, owner);

  let queue = selectWorkQueue({
    prs,
    linkedPrs: allPrs,
    issues,
    mode: options.mode,
    target: options.target,
    maxItems: options.dryRun ? options.maxItems : Infinity,
    cooldownHours: options.cooldownHours,
  });

  // A same-repository branch can have other contributors. Check all commits added since main.
  if (!options.dryRun) {
    const selected = [];
    for (const entry of queue) {
      if (entry.kind === 'pr') {
        const sha = entry.item.headRefOid;
        const comparison = ghJson(['api', `repos/{owner}/{repo}/compare/main...${sha}`]);
        if (!trustedHistory(comparison, owner, sha)) {
          console.log(`[auto-resolve] Skipping PR #${entry.item.number}: requires signed owner-only history (unsigned/bot commits are excluded).`);
          continue;
        }
      }
      selected.push(entry);
      if (selected.length >= options.maxItems) break;
    }
    queue = selected;
  }

  if (queue.length === 0) {
    console.log('[auto-resolve] Nothing actionable found in this run.');
    return;
  }

  console.log(`[auto-resolve] Selected ${queue.length} item(s):`);
  for (const entry of queue) {
    if (entry.kind === 'pr') {
      console.log(`  - PR #${entry.item.number}: ${entry.item.title} [${entry.attention.reasons.join(', ')}]`);
    } else {
      console.log(`  - Issue #${entry.item.number}: ${entry.item.title}`);
    }
  }

  if (options.dryRun) {
    console.log('[auto-resolve] Dry-run enabled; exiting without making changes.');
    return;
  }

  for (const entry of queue) {
    if (entry.kind === 'pr') {
      processPr(entry.item, entry.attention, options.model);
    } else {
      processIssue(entry.item, options.model);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
