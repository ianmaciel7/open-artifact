import { test } from 'node:test';
import assert from 'node:assert/strict';

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const fixture=fileURLToPath(new URL('./release-transfer-fixture.py',import.meta.url));
test('release transfer standard library fixtures and real temp package round-trip',t=>{
  const launchers=process.platform==='win32'?[['py','-3'],['python'],['python3']]:[['python3'],['python']];
  const launcher=launchers.find(([cmd,...args])=>spawnSync(cmd,[...args,'-c','import sys;sys.exit(0 if sys.version_info >= (3,8) else 1)'],{encoding:'utf8',timeout:5000}).status===0);
  if (!launcher) {
    if (process.env.CI) assert.fail('Python 3.8+ is required in CI for release transfer tests');
    t.skip('Python 3.8+ is unavailable locally; run CI to verify release transfer'); return;
  }
  const [cmd,...args]=launcher;
  const run=spawnSync(cmd,[...args,'-B',fixture],{encoding:'utf8',timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(run.status,0,run.stderr||run.error?.message);
  const cases=JSON.parse(run.stdout.trim());
  assert.equal(cases.length,14);
  for(const [name,ok] of cases) assert.equal(ok,true,name);
});
const workflow=readFileSync(new URL('../../.github/workflows/promote-hosted.yml',import.meta.url),'utf8');
const [prepare,promote]=workflow.split(/\n  promote:\n/);
const checks=[
 ['manual only', /^on:\n  workflow_dispatch:/m.test(workflow) && !/^  (push|pull_request|schedule):/m.test(workflow)],
 ['public artifact approval prior to upload',/OA_RELEASE_PUBLIC_ARTIFACT_APPROVED == 'true'/.test(prepare)],
 ['prepare no token',!prepare.includes('secrets.')],
 ['one final token', (promote.match(/CLOUDFLARE_API_TOKEN:/g)||[]).length===1&&promote.indexOf('CLOUDFLARE_API_TOKEN:')>promote.indexOf('Final exact-main check')],
 ['protected environment',promote.includes('environment: open-artifacts-production')],
 ['no build in promote',!promote.includes('npm run build')&&!promote.includes('npm run check')],
 ['artifact identity', ['artifact_id','ARTIFACT_DIGEST','workflow_run.head_sha','sha256:'].every(x=>promote.includes(x))],
 ['retention one day',/retention-days: 1\b/.test(prepare)],
 ['first attempt both', [prepare,promote].every(x=>x.includes('run_attempt == 1'))],
 ['pause approval flag',promote.includes('OA_LEGACY_TRIGGER_PAUSE_VERIFIED')],
 ['manual guard opt-in',promote.includes("OA_MANUAL_PROMOTION: '1'")]
]; for(const [name,ok] of checks)test('workflow static contract: '+name,()=>assert.equal(ok,true));
