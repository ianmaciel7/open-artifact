import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { balancedPlan, discoverTests } from './test-shard-balance.mjs';
import { fileTiming } from './test-shard-timing-reporter.mjs';

const sha = 'a'.repeat(40);
const names = Array.from({length:12},(_,i)=>'scripts/'+String(i).padStart(2,'0')+'.test.mjs');
const weights = Object.fromEntries(names.map((name,i)=>[name,i%4===0?1000:10]));

test('duration scheduling balances heavy files, preserving exactly the current inventory',()=>{
  const plan=balancedPlan(names,4,{sha,files:weights});
  assert.deepEqual(plan.flatMap(x=>x.files).sort(),names);
  assert.deepEqual(plan,balancedPlan([...names].reverse(),4,{sha,files:weights}));
  assert.ok(Math.max(...plan.map(x=>x.estimatedMs)) < 3030);
  const newName='scripts/new.test.mjs';
  const next=balancedPlan([...names,newName],4,{sha,files:weights});
  assert.ok(next.flatMap(x=>x.files).includes(newName));
  assert.ok(balancedPlan(names,4,{sha,files:weights},[100,0,0,0]));
});

test('missing, invalid, stale and oversize history deterministically fall back',()=>{
  for (const h of [null,{sha:'bad',files:weights},{sha,files:{}},{sha,files:{...weights,[names[0]]:-1}}]) assert.equal(balancedPlan(names,4,h),null);
  const long=Array.from({length:4},(_,i)=>'scripts/'+String(i)+'x'.repeat(24001)+'.test.mjs');
  assert.equal(balancedPlan(long,4,{sha,files:Object.fromEntries(long.map(x=>[x,1]))}),null);
  assert.throws(()=>balancedPlan([...names,names[0]],4,{sha,files:weights}));
});

test('root completion reporter excludes nested tests, failure and paths outside repo',()=>{
  const file=resolve(names[0]);
  const event={type:'test:complete',data:{file,nesting:0,details:{passed:true,duration_ms:12.5}}};
  assert.deepEqual(fileTiming(event),{path:names[0],ms:13});
  assert.equal(fileTiming({...event,data:{...event.data,entryFile:file}}),null);
  assert.equal(fileTiming({...event,data:{...event.data,details:{passed:false,duration_ms:1}}}),null);
  assert.equal(fileTiming({...event,data:{...event.data,file:resolve('..','scripts','secret.test.mjs')}}),null);
});

test('real Node reporter measures each filename once, without hiding normal test output',()=>{
  const root=mkdtempSync(join(tmpdir(),'oa-timing-'));
  try {
    mkdirSync(join(root,'scripts'));
    for (const name of ['a','b']) writeFileSync(join(root,'scripts',name+'.test.mjs'),"import {test} from 'node:test';test('same name',()=>{});");
    const reporter=pathToFileURL(resolve('scripts/test-shard-timing-reporter.mjs')).href;
    const env={...process.env}; delete env.NODE_TEST_CONTEXT;
    const r=spawnSync(process.execPath,['--test','--test-reporter=spec','--test-reporter='+reporter,'--test-reporter-destination=stdout','--test-reporter-destination=stdout','scripts/*.test.mjs'],{cwd:root,env,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    const rows=[...r.stdout.matchAll(/^OA_TEST_TIMING (.+)$/gm)].map(m=>JSON.parse(m[1]));
    assert.deepEqual(rows.map(x=>x.path).sort(),['scripts/a.test.mjs','scripts/b.test.mjs']);
    assert.ok(rows.every(x=>x.ms>0));
    assert.match(r.stdout,/same name/);
    assert.deepEqual(discoverTests(['scripts/*.test.mjs'],root),['scripts/a.test.mjs','scripts/b.test.mjs']);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('profile collection requires all expected paths exactly once and exact revision',async()=>{
  const {collectHistory}=await import('./test-shard-history.mjs');
  const lines=names.map(path=>'2026-12-24T00:00:00.000Z OA_TEST_TIMING '+JSON.stringify({path,ms:10}));
  assert.equal(Object.keys(collectHistory([lines.join('\n')],names,sha).files).length,names.length);
  assert.throws(()=>collectHistory([lines.slice(1).join('\n')],names,sha),/incomplete/);
  assert.throws(()=>collectHistory([lines.join('\n'),lines[0]],names,sha),/duplicate/);
  assert.throws(()=>collectHistory([lines.join('\n')],names,'wrong'));
});

test('actual weighted CLI runs each file once, with telemetry and native fallback',()=>{
  const root=mkdtempSync(join(tmpdir(),'oa-weighted-cli-'));
  try {
    mkdirSync(join(root,'scripts'));
    for (const name of ['test-shard.mjs','test-shard-balance.mjs','test-shard-timing-reporter.mjs']) {
      writeFileSync(join(root,'scripts',name),readFileSync(resolve('scripts',name)));
    }
    writeFileSync(join(root,'scripts','test-env.mjs'),'// fixture\n');
    writeFileSync(join(root,'package.json'),JSON.stringify({scripts:{test:'node --import ./scripts/test-env.mjs --test "scripts/*.test.mjs"'}}));
    for (const name of names) writeFileSync(join(root,name),"import {test} from 'node:test';test('fixture',()=>{});");
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    const run=(weighted)=>{
      const rows=[];
      for(let i=1;i<=4;i++) {
        const r=spawnSync(process.execPath,['scripts/test-shard.mjs',i+'/4'],{cwd:root,env,encoding:'utf8'});
        assert.equal(r.status,0,r.stdout+r.stderr);
        assert.equal(r.stdout.includes('OA_TEST_SHARD_PLAN '),weighted);
        rows.push(...[...r.stdout.matchAll(/^OA_TEST_TIMING (.+)$/gm)].map(m=>JSON.parse(m[1]).path));
      }
      assert.deepEqual(rows.sort(),names);
    };
    run(false);
    writeFileSync(join(root,'scripts','test-shard-history.json'),JSON.stringify({version:1,[process.platform]:{sha,files:weights}}));
    run(true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
