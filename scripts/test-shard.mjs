// Run the same file globs as npm test, with Node's shard option BEFORE the files.
// NODE_OPTIONS would also shard nested test runners spawned by integration tests.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { balancedPlan, discoverTests } from './test-shard-balance.mjs';

export function shardArguments(testScript, shard) {
  const prefix = 'node --import ./scripts/test-env.mjs --test ';
  if (typeof testScript !== 'string' || !testScript.startsWith(prefix)) {
    throw new Error('npm test command changed; update the CI shard runner');
  }
  const globs = [...testScript.slice(prefix.length).matchAll(/"([^"]+)"/g)].map(match => match[1]);
  if (!globs.length || prefix + globs.map(glob => JSON.stringify(glob)).join(' ') !== testScript) {
    throw new Error('npm test must consist of the known prefix and quoted file globs');
  }
  if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard ?? '')) {
    throw new Error('expected shard <index>/<total>');
  }
  const [index, total] = shard.split('/').map(Number);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index > total) {
    throw new Error('invalid shard index/total');
  }
  return ['--import', './scripts/test-env.mjs', '--test', `--test-shard=${shard}`, ...globs];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const nativeArgs = shardArguments(scripts.test, process.argv[2]);
  let args = nativeArgs;
  // No historical profile is required to run CI. A committed, reviewed profile
  // is optional; incomplete/invalid data cannot suppress current tests.
  try {
    const history = JSON.parse(readFileSync('scripts/test-shard-history.json', 'utf8'));
    if (history.version === 1) {
      const [index,total] = process.argv[2].split('/').map(Number);
      const files = discoverTests(nativeArgs.slice(4));
      const profile = history[process.platform];
      const plan = balancedPlan(files,total,profile,profile?.fixedCosts);
      if (plan) {
        args = [...nativeArgs.slice(0,3),...plan[index-1].files];
        console.log('OA_TEST_SHARD_PLAN ' + JSON.stringify(plan.map(group=>({files:group.files.length,estimatedMs:group.estimatedMs}))));
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Timing profile unavailable; using native shard partition');
  }
  const reporters = ['--test-reporter=spec','--test-reporter=./scripts/test-shard-timing-reporter.mjs','--test-reporter-destination=stdout','--test-reporter-destination=stdout'];
  const result = spawnSync(process.execPath, [...reporters,...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
