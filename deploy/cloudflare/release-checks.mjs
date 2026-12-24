// The release gate: did both required workflows pass for the exact commit being deployed?
//
// Two sources answer. A workflow that passed on a push to main leaves a marker, a ref named after the commit
// (the "Release marker" job of ci.yml and ci-windows.yml), and the gate reads the markers with `git ls-remote`. The public
// GitHub API is the second source. It cannot be the only one: without a token GitHub allows 60 requests an hour from an
// address, and build machines share addresses, so it often answers nothing but 403.
// Git reads are not API requests. GitHub limits anonymous ones too, without saying at what number.
//
// The rules: a "no" from either source ends the release at once; a "yes" for both workflows from either source passes;
// a missing marker or a source that cannot be read is not an answer, and the gate asks again until its deadline.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const workflows = ['ci.yml', 'ci-windows.yml'];
const systems = ['linux', 'windows'];

/** The ref a workflow creates once it passed for `sha`. The workflow files spell the same name. */
export const markerRef = (system, sha) => 'refs/release-checks/' + system + '/' + sha;

/** A source gave no answer. Every other error is a refusal. */
class Unreadable extends Error {
  constructor(message, wait = null) {
    super(message);
    this.wait = wait;
  }
}

function requireSha(sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Cannot identify the exact deployment commit.');
}

/** The markers of `sha` that are missing from what `git ls-remote` printed. Throws when one names another commit. */
export function missingMarkers(listing, sha) {
  requireSha(sha);
  // Compare whole names: ls-remote also lists a ref whose name only ends with the one asked for.
  const refs = new Map(listing.split('\n').map(line => line.trimEnd().split('\t').reverse()));
  return systems.map(system => markerRef(system, sha)).filter(ref => {
    if (!refs.has(ref)) return true;
    if (refs.get(ref) !== sha) throw new Error('The marker ' + ref + ' points at another commit; nothing will be activated.');
    return false;
  });
}

const run = promisify(execFile);

/** Asks the repository at `url` for the markers of `sha`, without credentials. Throws when git gives no answer. */
export async function listMarkers({ url, sha, timeout }) {
  try {
    const { stdout } = await run('git', ['ls-remote', url, ...systems.map(system => markerRef(system, sha))], {
      timeout,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout;
  } catch (error) {
    // Not git's own message: it can repeat a URL from the machine's git settings.
    const http = /returned error: (\d{3})/.exec(error.stderr ?? '')?.[1];
    throw new Unreadable(error.killed ? 'git timed out' : 'git failed with ' + (http ? 'HTTP ' + http : error.code));
  }
}

/** Check the latest push run of each required workflow for the exact commit being deployed. */
export async function releaseCheckState(github, repo, sha) {
  requireSha(sha);
  const query = new URLSearchParams({ head_sha: sha, event: 'push', branch: 'main', per_page: '1' });
  const answers = await Promise.allSettled(workflows.map(async file => {
    const body = await github('/repos/' + repo + '/actions/workflows/' + file + '/runs?' + query);
    if (!Array.isArray(body?.workflow_runs)) throw new Unreadable('no workflow result from ' + file);
    const [run] = body.workflow_runs;
    if (!run) return false;
    if (run.head_sha !== sha || run.head_branch !== 'main' || run.event !== 'push') {
      throw new Error('Workflow ' + file + ' did not identify the exact main commit.');
    }
    if (run.status !== 'completed') return false;
    if (run.conclusion !== 'success') throw new Error('Required workflow ' + file + ' ended with ' + run.conclusion + '.');
    return true;
  }));
  // A refusal counts even when the other lookup could not be read.
  const errors = answers.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
  const error = errors.find(reason => !(reason instanceof Unreadable)) ?? errors[0];
  if (error) throw error;
  return answers.every(({ value }) => value);
}

const MINUTE = 60_000;
// Cloudflare ends a build 20 minutes after it starts. Measured from 22 to 24 December 2026: a production build takes 8 to
// 12 minutes to reach this gate, and up to 1.4 minutes from the last check's end to the activation. So the time left for
// waiting depends on how long this build has already run, and the wait is counted from the build's start: 17.5 minutes,
// plus 1.4 to publish, leaves about a minute for what happens before the checkout.
const BUILD_LIMIT = 20 * MINUTE;
const WAIT_UNTIL = 17.5 * MINUTE;
// When the build's start is not known: 20 minutes, less the median 10 before the gate, less the publishing and a margin.
const WAIT_UNKNOWN_START = 8 * MINUTE;
const POLL_INTERVAL = 20_000;
// A look at the API makes two requests, so even a wait of 17.5 minutes stays under the 60 an hour.
const API_INTERVAL = 45_000;
const REQUEST_TIMEOUT = 30_000;
// The look taken at the deadline itself still gets this long to be answered. So does every look at the API, which must
// not hold up markers that already say yes.
const LAST_REQUEST_TIMEOUT = 10_000;

/** When to stop waiting, from the time the repository was checked out (the build's start, near enough). */
export function releaseDeadline(checkedOutAt, now) {
  const age = now - checkedOutAt;
  return age >= 0 && age < BUILD_LIMIT ? checkedOutAt + WAIT_UNTIL : now + WAIT_UNKNOWN_START;
}

/** How long GitHub asks to wait before the next request, or null when it does not say. */
function requestedWait(headers, now) {
  const after = headers.get('retry-after');
  if (after !== null && /^\d+$/.test(after.trim())) return Number(after) * 1000;
  const reset = headers.get('x-ratelimit-reset');
  if (headers.get('x-ratelimit-remaining') === '0' && /^\d+$/.test(reset ?? '')) return Math.max(0, Number(reset) * 1000 - now) + 1000;
  return null;
}

/** Asks the public GitHub API once, without a token. Returns its answer, or throws `Unreadable`. */
function githubReader({ fetch, now }) {
  return async path => {
    let response;
    try {
      response = await fetch('https://api.github.com' + path, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'open-artifacts-release' },
        signal: AbortSignal.timeout(LAST_REQUEST_TIMEOUT),
      });
      if (response.ok) return await response.json();
    } catch (error) {
      throw new Unreadable(error.message);
    }
    const spent = response.headers.get('x-ratelimit-remaining') === '0' ? ', this address used up its hourly requests' : '';
    throw new Unreadable('HTTP ' + response.status + spent, requestedWait(response.headers, now()));
  };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Returns which source said that both required push checks of `sha` succeeded, and throws in every other case.
 * `list` reads the markers and is `listMarkers` outside the tests.
 */
export async function waitForReleaseChecks({ repo, sha, deadline, list = listMarkers, fetch = globalThis.fetch, sleep = pause, now = Date.now, log = console.log }) {
  requireSha(sha);
  // A build that reaches the gate late still looks once.
  const until = Math.max(deadline, now() + REQUEST_TIMEOUT);
  const github = githubReader({ fetch, now });
  let askApiAt = now();
  let api = 'not asked';
  let said;

  // Both return true for a yes, and throw only to refuse. Otherwise the text says what is known so far.
  let markers;
  const markersPass = async () => {
    try {
      const timeout = Math.max(LAST_REQUEST_TIMEOUT, Math.min(REQUEST_TIMEOUT, until - now()));
      const missing = missingMarkers(await list({ url: 'https://github.com/' + repo, sha, timeout }), sha);
      markers = 'missing ' + missing.join(' and ');
      return missing.length === 0;
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      markers = 'could not be read (' + error.message + ')';
      return false;
    }
  };
  const apiPasses = async () => {
    if (now() < askApiAt) return false;
    askApiAt = now() + API_INTERVAL;
    try {
      if (await releaseCheckState(github, repo, sha)) return true;
      api = 'not finished';
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      api = 'could not be read (' + error.message + ')';
      askApiAt = now() + Math.max(API_INTERVAL, error.wait ?? 0);
    }
    return false;
  };

  log('Waiting at most ' + Math.round((until - now()) / 1000) + ' s for the push checks of ' + sha + '.');
  for (;;) {
    const [byMarkers, byApi] = await Promise.all([markersPass(), apiPasses()]);
    if (byMarkers) return 'release markers';
    if (byApi) return 'GitHub API';
    const known = 'release markers: ' + markers + '; GitHub API: ' + api;
    if (known !== said) log('Not yet. ' + (said = known) + '.');
    const left = deadline - now();
    if (left <= 0) throw new Error('No proof in time that the required checks for ' + sha + ' passed (' + known + '); nothing will be activated.');
    await sleep(Math.min(POLL_INTERVAL, left));
  }
}
