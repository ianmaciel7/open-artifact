const workflows = ['ci.yml', 'ci-windows.yml'];

/** Check the latest push run of each required workflow for the exact commit being deployed. */
export async function releaseCheckState(github, repo, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Cannot identify the exact deployment commit.');
  const query = new URLSearchParams({ head_sha: sha, event: 'push', branch: 'main', per_page: '1' });
  const states = await Promise.all(workflows.map(async file => {
    const body = await github('/repos/' + repo + '/actions/workflows/' + file + '/runs?' + query);
    if (!Array.isArray(body.workflow_runs)) throw new Error('No workflow result from ' + file + '.');
    const [run] = body.workflow_runs;
    if (!run) return { file, state: 'pending' };
    if (run.head_sha !== sha || run.head_branch !== 'main' || run.event !== 'push') {
      throw new Error('Workflow ' + file + ' did not identify the exact main commit.');
    }
    if (run.status !== 'completed') return { file, state: 'pending' };
    if (run.conclusion !== 'success') throw new Error('Required workflow ' + file + ' ended with ' + run.conclusion + '.');
    return { file, state: 'success' };
  }));
  return states.every(({ state }) => state === 'success');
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
// GitHub allows 60 requests an hour from an address without a token, and build machines share addresses. A poll makes
// two, so even a wait of 17.5 minutes stays under 50.
const POLL_INTERVAL = 45_000;
const REQUEST_TIMEOUT = 30_000;
// The look taken at the deadline itself still gets this long to be answered.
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

/**
 * Reads the public GitHub API without a token. A network error, 403, 429 or 5xx is tried again until `deadline`; any
 * other refusal throws at once. It returns what GitHub answered or throws: a check that cannot be read is never a pass.
 */
export function githubReader({ deadline, fetch = globalThis.fetch, sleep = pause, now = Date.now, log = console.log }) {
  return async path => {
    for (let attempt = 0; ; attempt++) {
      let problem;
      let asked = null;
      try {
        const response = await fetch('https://api.github.com' + path, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'open-artifacts-release' },
          signal: AbortSignal.timeout(Math.max(LAST_REQUEST_TIMEOUT, Math.min(REQUEST_TIMEOUT, deadline - now()))),
        });
        if (response.ok) return await response.json();
        problem = String(response.status);
        if (response.status !== 403 && response.status !== 429 && response.status < 500) {
          throw Object.assign(new Error('GitHub check lookup failed: ' + problem + ' ' + path + '; nothing will be activated.'), { permanent: true });
        }
        asked = requestedWait(response.headers, now());
      } catch (error) {
        if (error.permanent) throw error;
        problem = error.message;
      }
      const wait = asked ?? Math.min(5000 * 2 ** attempt, MINUTE);
      if (now() + wait >= deadline) throw new Error('GitHub checks could not be read before the deadline (last answer: ' + problem + '); nothing will be activated.');
      log('GitHub check lookup failed (' + problem + '); trying again in ' + Math.ceil(wait / 1000) + ' s.');
      await sleep(wait);
    }
  };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Returns once both required push checks of `sha` succeeded, and throws in every other case. */
export async function waitForReleaseChecks({ repo, sha, deadline, fetch, sleep = pause, now = Date.now, log = console.log }) {
  // A build that reaches the gate late still looks once.
  const until = Math.max(deadline, now() + REQUEST_TIMEOUT);
  const github = githubReader({ deadline: until, fetch, sleep, now, log });
  log('Waiting at most ' + Math.round((until - now()) / 1000) + ' s for the push checks of ' + sha + '.');
  for (;;) {
    if (await releaseCheckState(github, repo, sha)) return;
    const left = deadline - now();
    if (left <= 0) throw new Error('Required checks for ' + sha + ' did not finish in time; nothing will be activated.');
    await sleep(Math.min(POLL_INTERVAL, left));
  }
}
