// Manual direct promotion guard; legacy Workers Builds does not set this opt-in.
export async function assertManualPromotionMain({ github, repo, sha, env }) {
  if (env.OA_MANUAL_PROMOTION !== '1') throw new Error('Manual promotion guard was not opted in.');
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main'
    || env.GITHUB_RUN_ATTEMPT !== '1' || env.REQUESTED_SHA !== sha || env.GITHUB_SHA !== sha
    || repo !== 'ianmaciel7/open-artifact' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('Manual promotion identity is not the exact reviewed main commit.');
  }
  const head = await github('/repos/' + repo + '/git/ref/heads/main');
  if (head.object?.sha !== sha || head.object?.type !== 'commit') {
    throw new Error('main moved after upload; the uploaded version was not activated.');
  }
}

// Direct workflow's read token avoids the anonymous address quota. Never fall back to anonymous,
// retry beyond the short job budget, or include the token or response body in a diagnostic.
export function manualPromotionReader({ token, fetch = globalThis.fetch }) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('Read-only GitHub token missing for direct promotion.');
  return async path => {
    const response = await fetch('https://api.github.com' + path, {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'User-Agent': 'oa-promotion' },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error('Direct promotion GitHub read was not confirmed: ' + response.status + '; nothing will be activated.');
    return await response.json();
  };
}
