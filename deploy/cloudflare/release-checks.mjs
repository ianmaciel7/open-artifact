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
