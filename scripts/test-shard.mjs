// Run the same file globs as npm test, with Node's shard option BEFORE the files.
// NODE_OPTIONS would also shard nested test runners spawned by integration tests.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const result = spawnSync(process.execPath, shardArguments(scripts.test, process.argv[2]), { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
