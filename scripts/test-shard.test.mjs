import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { shardArguments } from './test-shard.mjs';

test('CI shard takes every test glob from the unchanged npm test command', () => {
  const { scripts } = JSON.parse(readFileSync('package.json','utf8'));
  const expected = [...scripts.test.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  const args = shardArguments(scripts.test, '2/3');
  assert.deepEqual(args.slice(0,4), ['--import','./scripts/test-env.mjs','--test','--test-shard=2/3']);
  assert.deepEqual(args.slice(4), expected);
});

test('CI shard fails closed on invalid inputs and a changed test command', () => {
  const s = 'node --import ./scripts/test-env.mjs --test "test/*.test.mjs"';
  for (const shard of [undefined,'', '0/2','2/1','1/0','1/2; echo bad','1/9007199254740992']) {
    assert.throws(() => shardArguments(s,shard));
  }
  for (const script of ['node --test "test/*.test.mjs"',s+' --test-only',s+' && echo skipped',s.replace('"test','test').replace('mjs"','mjs')]) {
    assert.throws(() => shardArguments(script,'1/2'));
  }
});

test('actual Node shards are disjoint and exhaustive, nested test runners stay unsharded', () => {
  // All filesystem effects are confined to a fixture in this test-owned directory.
  const root = mkdtempSync(join(tmpdir(), 'oa-ci-shard-test-'));
  try {
    for (const dir of ['scripts','test','nested']) mkdirSync(join(root,dir));
    writeFileSync(join(root,'scripts','test-env.mjs'),'// fixture preload\n');
    const base = 'node --import ./scripts/test-env.mjs --test "test/*.test.mjs"';
    for (let i=1;i<=8;i++) {
      const nested = i===1 ? 'const env={...process.env};delete env.NODE_TEST_CONTEXT;const r=spawnSync(process.execPath,["--test","--test-reporter=spec","nested/*.test.mjs"],{encoding:"utf8",env});assert.equal(r.status,0);assert.match(r.stdout,/nested-1/);assert.match(r.stdout,/nested-2/);' : '';
      writeFileSync(join(root,'test',`${i}.test.mjs`), `import{test}from"node:test";import assert from"node:assert/strict";import{spawnSync}from"node:child_process";test("fixture-${i}",()=>{${nested}});\n`);
    }
    for (let i=1;i<=2;i++) writeFileSync(join(root,'nested',`${i}.test.mjs`), `import{test}from"node:test";test("nested-${i}",()=>{});\n`);
    const run = args => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const r=spawnSync(process.execPath,['--test-reporter=spec', ...args],{cwd:root,encoding:'utf8',env});
      assert.equal(r.status,0,r.stdout+r.stderr);
      return [...r.stdout.matchAll(/fixture-(\d+)/g)].map(m=>m[1]).sort();
    };
    const all = run(['--import','./scripts/test-env.mjs','--test','test/*.test.mjs']);
    const a=run(shardArguments(base,'1/2')), b=run(shardArguments(base,'2/2'));
    assert.equal(all.length,8);
    assert.equal(a.length,4);
    assert.equal(b.length,4);
    assert.equal(a.filter(x=>b.includes(x)).length,0);
    assert.deepEqual([...a,...b].sort(),all);
    const four = [1,2,3,4].map(i => run(shardArguments(base,i+'/4')));
    assert.deepEqual(four.map(s=>s.length), [2,2,2,2]);
    assert.equal(new Set(four.flat()).size, all.length);
    assert.deepEqual(four.flat().sort(),all);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
