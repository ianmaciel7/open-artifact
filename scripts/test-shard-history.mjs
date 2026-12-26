// Build a reviewed profile from successful jobs on the exact declared SHA.
// This command never fetches or executes data from the network.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverTests } from './test-shard-balance.mjs';
import { shardArguments } from './test-shard.mjs';

export function collectHistory(logs, expectedFiles, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected exact successful run SHA');
  const expected = new Set(expectedFiles), files = Object.create(null);
  for (const log of logs) {
    if (typeof log !== 'string' || log.length > 20_000_000) throw new Error('Unexpected log size');
    for (const line of log.split(/\r?\n/)) {
      const match = line.match(/^(?:\d{4}-\d\d-\d\dT\S+Z )?OA_TEST_TIMING (\{.*\})$/);
      if (!match) continue;
      const {path,ms}=JSON.parse(match[1]);
      if (!expected.has(path) || Object.hasOwn(files,path) || !Number.isSafeInteger(ms) || ms<1 || ms>1_800_000) throw new Error('Invalid/duplicate timing row: '+path);
      files[path]=ms;
    }
  }
  if (Object.keys(files).length !== expected.size) throw new Error('Timing inventory incomplete: '+Object.keys(files).length+'/'+expected.size);
  return {sha,files:Object.fromEntries(Object.keys(files).sort().map(path=>[path,files[path]]))};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [platform,sha,...paths]=process.argv.slice(2);
  if (!['linux','win32'].includes(platform) || paths.length!==4) throw new Error('Usage: node scripts/test-shard-history.mjs <linux|win32> <verified-sha> <four-successful-job-logs>');
  const {scripts}=JSON.parse(readFileSync('package.json','utf8'));
  const inventory=discoverTests(shardArguments(scripts.test,'1/4').slice(4));
  const profile=collectHistory(paths.map(path=>readFileSync(path,'utf8')),inventory,sha);
  const output='scripts/test-shard-history.json';
  let history={version:1};
  try { history=JSON.parse(readFileSync(output,'utf8')); } catch(error) { if (error.code!=='ENOENT') throw error; }
  if (history.version!==1) throw new Error('Unsupported profile format');
  history[platform]=profile;
  writeFileSync(output,JSON.stringify(history,null,2)+'\n');
  console.log('Collected '+Object.keys(profile.files).length+' test-file timings; review and commit manually.');
}
