// Manual promotion gate; no retries into another commit and no Cloudflare access.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { releaseCheckState } from './release-checks.mjs';

const sha = process.env.GITHUB_SHA ?? '';
const repo = process.env.GITHUB_REPOSITORY ?? '';
if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/heads/main'
  || process.env.GITHUB_RUN_ATTEMPT !== '1' || !/^[0-9a-f]{40}$/.test(sha)
  || process.env.REQUESTED_SHA !== sha || repo !== 'ianmaciel7/open-artifact'
  || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha) {
  throw new Error('Only the requested exact current main commit, first manual attempt, may proceed.');
}
const github = async path => {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('Read-only GitHub token missing.');
  const response = await fetch('https://api.github.com' + path, {
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'User-Agent': 'oa-promotion' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error('GitHub read was not confirmed: ' + response.status);
  return await response.json();
};
const head = await github('/repos/' + repo + '/git/ref/heads/main');
if (head.object?.sha !== sha || head.object?.type !== 'commit') throw new Error('main moved; re-review before any activation.');
if (!(await releaseCheckState(github, repo, sha))) throw new Error('Exact Linux and Windows push gates are not both successful.');
const config = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8').split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n'));
if (config.name !== 'open-artifacts' || config.no_bundle !== true || config.main !== 'dist/site/worker.js'
  || config.base_dir !== 'dist/site' || config.assets?.directory !== 'dist/assets' || Object.hasOwn(config, 'build')) {
  throw new Error('Upload template would not use the prebuilt release as intended.');
}
console.log('Exact main gates and no-build deployment configuration verified for ' + sha);
