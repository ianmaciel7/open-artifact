// Gives one issue its linked branch, `issue/<number>-<slug>` from `main`, and comments on the issue with its name.
// Run by .github/workflows/issue-branch.yml with ISSUE_NUMBER, GITHUB_REPOSITORY and GH_TOKEN set, inside a checkout
// (`gh issue develop` needs a git directory). Creates nothing when the issue already has a linked branch or an open
// pull request; a linked `issue/<number>` branch with no comment about it gets the comment. Fails when an
// `issue/<number>` branch exists without being linked, so that someone looks.
//
// The issue title is untrusted text: it is read here from the API, never passed through a shell, and only its slug
// (a-z, 0-9 and hyphens) reaches a command. Node built-ins only, so the job needs no `npm ci`.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG_LENGTH = 40;

export function slugify(title) {
  return String(title ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    // `issue-<number>` inside a branch name reads as that issue to scripts/auto-resolve.mjs.
    .replace(/(^|-)issue-(?=\d)/g, '$1issue')
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/, '')
    // A trailing number would read as an issue number to scripts/auto-resolve.mjs.
    .replace(/(^|-)\d+(-\d+)*$/, '');
}

export function branchName(number, title) {
  const slug = slugify(title);
  return slug ? `issue/${number}-${slug}` : `issue/${number}`;
}

const QUERY = `query ($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      title
      linkedBranches(first: 10) { nodes { ref { name } } }
      comments(first: 100) { nodes { body } }
      closedByPullRequestsReferences(first: 10) { nodes { number } }
    }
  }
}`;

/** `gh` runs the GitHub CLI with an argument list and returns what it printed. */
export function run({ number, repository, gh, log = console.log }) {
  if (!/^[1-9][0-9]{0,8}$/.test(number ?? '')) throw new Error(`Not an issue number: ${JSON.stringify(number)}`);
  const [owner, repo] = repository.split('/');
  // Fails, and so does the job, when the number is not an issue of this repository.
  const answer = gh(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`]);
  const { issue } = JSON.parse(answer).data.repository;

  // The branch name this script gives: `issue/<number>`, with or without a slug.
  const own = new RegExp(`^issue/${number}(-|$)`);
  const start = (name) => `Branch \`${name}\` was created from \`main\``;
  const comment = (name) => {
    const body = [
      `${start(name)} and linked to this issue. To work on it:`,
      '',
      '```sh',
      `git fetch origin ${name}`,
      `git switch ${name}`,
      '```',
      '',
      'Assign yourself, and say in a comment who took the issue.',
    ].join('\n');
    gh(['issue', 'comment', number, '-R', repository, '--body', body]);
  };

  const linked = issue.linkedBranches.nodes.flatMap((node) => (node.ref ? [node.ref.name] : []));
  if (linked.length) {
    // An earlier run may have linked the branch and then failed to comment.
    const silent = linked.find((name) => own.test(name) && !issue.comments.nodes.some((node) => node.body.startsWith(start(name))));
    if (silent) {
      comment(silent);
      return log(`Commented on issue #${number} about its linked branch ${silent}`);
    }
    return log(`Issue #${number} already has a linked branch: ${linked.join(', ')}`);
  }

  // Opening a pull request from a linked branch moves the link from the branch to the pull request.
  const pulls = issue.closedByPullRequestsReferences.nodes.map((node) => `#${node.number}`);
  if (pulls.length) return log(`Issue #${number} already has an open pull request: ${pulls.join(', ')}`);

  // By prefix, so a title edited since the first run does not make a second branch.
  const refs = JSON.parse(gh(['api', `repos/${repository}/git/matching-refs/heads/issue/${number}`]));
  const existing = refs.map((ref) => ref.ref.replace('refs/heads/', '')).find((name) => own.test(name));
  if (existing) {
    throw new Error(`Branch ${existing} exists but is not linked to issue #${number}. Link it by hand, or delete it and run again.`);
  }

  const name = branchName(number, issue.title);
  gh(['issue', 'develop', number, '-R', repository, '--name', name, '--base', 'main']);
  comment(name);
  log(`Created ${name} for issue #${number}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run({
    number: process.env.ISSUE_NUMBER,
    repository: process.env.GITHUB_REPOSITORY,
    gh: (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }),
  });
}
