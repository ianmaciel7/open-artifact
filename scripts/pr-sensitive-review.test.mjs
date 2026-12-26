// Runs the inline script of .github/workflows/pr-sensitive-review.yml against a stand-in for the GitHub API, and
// holds the workflow to what makes `pull_request_target` safe there.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/pr-sensitive-review.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const source = workflow.split('script: |\n')[1].replace(/^ {12}/gm, '');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const script = new AsyncFunction('github', 'context', 'core', source);
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

/** `files` are paths or `{ filename, previous_filename }`; `reviews` are `{ body, commit_id?, state? }`. */
async function check({ files = [], reviews = [], changed } = {}) {
  const result = { failed: '', notice: '', info: [] };
  const listFiles = Symbol('files');
  const listReviews = Symbol('reviews');
  const github = {
    rest: { pulls: { listFiles, listReviews } },
    async paginate(method) {
      if (method === listFiles) return files.map((file) => (typeof file === 'string' ? { filename: file } : file));
      if (method === listReviews) return reviews.map((review) => ({ commit_id: HEAD, state: 'COMMENTED', ...review }));
      throw new Error('unexpected call');
    },
  };
  const pull_request = { number: 9, head: { sha: HEAD }, changed_files: changed ?? files.length };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request } };
  const core = {
    info: (message) => result.info.push(message),
    notice: (message) => (result.notice = message),
    setFailed: (message) => (result.failed = message),
  };
  await script(github, context, core);
  return result;
}

const reviewed = { body: 'Looked at it.\n\nSensitive review by Dot: read the workflow, it stays read-only.' };

test('passes a pull request that changes no sensitive path, without reading reviews', async () => {
  const plain = ['packages/shell/src/app.tsx', 'docs/agent-guide.md', 'README.md', 'packages/host/src/core/app/chat.ts',
    'e2e/package.json.snap', 'docs/scripts/note.md', 'packages/x/my-package.json', 'packages/host/src/core/auth.test-notes.md'];
  const result = await check({ files: plain, reviews: undefined });
  assert.equal(result.failed, '');
  assert.match(result.info[0], /no sensitive path/);
});

test('fails each kind of sensitive path until it is reviewed', async () => {
  const sensitive = ['.github/workflows/ci.yml', '.github/dependabot.yml', 'deploy/cloudflare/deploy-existing.mjs',
    'scripts/build.mjs', 'Dockerfile', '.npmrc', 'apps/desktop/.npmrc', 'package.json', 'apps/desktop/package-lock.json',
    'packages/shell/package.json', 'Cargo.lock', 'crates/open-artifacts-sheets/Cargo.toml',
    'packages/host/src/core/auth/session.ts', 'packages/host/src/core/authz/access.ts', 'packages/host/src/core/crypto.ts',
    'packages/host/src/core/page-token.ts', 'packages/host/src/core/app/security.ts',
    'packages/host/src/core/catalog/schema.ts', 'packages/host-cloudflare/src/d1.ts', 'AGENTS.md', 'CLAUDE.md',
    'packages/wasm-sheets/generated/sheets_bg.wasm'];
  for (const file of sensitive) {
    const result = await check({ files: ['README.md', file] });
    assert.match(result.failed, /Sensitive review by <who>[\s\S]*AGENTS\.md/, file);
    assert.ok(result.failed.includes(`- ${file} (`), file);
    assert.ok(!result.failed.includes('README.md'), file);
    assert.equal((await check({ files: [file], reviews: [reviewed] })).failed, '', file);
  }
});

test('a rename out of a sensitive path is a sensitive change', async () => {
  const result = await check({ files: [{ filename: 'docs/old.yml', previous_filename: '.github/workflows/ci.yml' }] });
  assert.match(result.failed, /- \.github\/workflows\/ci\.yml \(checks/);
});

test('names the reviewer and the commit when it passes', async () => {
  const result = await check({ files: ['package.json'], reviews: [reviewed] });
  assert.equal(result.notice, 'Sensitive change reviewed by Dot at aaaaaaa.');
});

test('a review of an older commit does not count', async () => {
  const result = await check({ files: ['package.json'], reviews: [{ ...reviewed, commit_id: OLD }] });
  assert.match(result.failed, /its sensitive review is of an older commit/);
  const both = await check({ files: ['package.json'], reviews: [{ ...reviewed, commit_id: OLD }, reviewed] });
  assert.equal(both.failed, '');
});

test('a review without the line, with an empty one, or dismissed does not count', async () => {
  const bodies = ['Looks good to me.', 'Sensitive review by : nothing', 'Sensitive review by Dot:', 'Sensitive review by Dot',
    'I did a sensitive review by hand: fine', '', null];
  for (const body of bodies) {
    const result = await check({ files: ['package.json'], reviews: [{ body }] });
    assert.match(result.failed, /changes sensitive paths:/, String(body));
  }
  assert.notEqual((await check({ files: ['package.json'], reviews: [{ ...reviewed, state: 'DISMISSED' }] })).failed, '');
  assert.equal((await check({ files: ['package.json'], reviews: [{ ...reviewed, state: 'APPROVED' }] })).failed, '');
});

test('a pull request too large to read in full is sensitive', async () => {
  const result = await check({ files: ['README.md'], changed: 3500 });
  assert.match(result.failed, /3499 files GitHub does not list/);
});

test('shortens a long list of paths', async () => {
  const files = Array.from({ length: 60 }, (_, i) => `scripts/s${i}.mjs`);
  const result = await check({ files });
  assert.match(result.failed, /- and 10 more/);
  assert.ok(!result.failed.includes('scripts/s55.mjs'));
});

test('the workflow reads the base branch and runs nothing from the pull request', () => {
  const code = workflow.replace(/^\s*#.*$/gm, '');
  assert.match(code, /^on:\n {2}pull_request_target:\n {4}types: \[opened, reopened, synchronize, labeled, unlabeled\]\n/m);
  assert.match(code, /^permissions:\n {2}contents: read\n {2}pull-requests: read\n\n/m);
  assert.doesNotMatch(code, /:\s*write\b|write-all|secrets\.|actions\/checkout|^\s*(- +)?run:/m);
  assert.doesNotMatch(code, /^\s+if:/m, 'a skipped job counts as a passed check');
  const actions = [...code.matchAll(/^ *(?:- +)?uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(actions, ['actions/github-script@f28e40c7f34bde8b3046d885e986cb6290c5673b']);
  assert.doesNotMatch(source, /\beval\b|Function\(|child_process|require\(|\bexec\b|pr\.(title|body)|head\.ref/);
});
