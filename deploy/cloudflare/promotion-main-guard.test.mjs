import { test } from 'node:test';
import { assertManualPromotionMain as run } from './promotion-main-guard.mjs';
import assert from 'node:assert/strict';
const sha='a'.repeat(40),repo='ianmaciel7/open-artifact',env={OA_MANUAL_PROMOTION:'1',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',REQUESTED_SHA:sha,GITHUB_SHA:sha};
const head={object:{sha,type:'commit'}};
const call=(changes={},answer=head)=>run({github:async()=>answer,repo,sha,env:{...env,...changes}});
test('manual guard valid exact main', async()=>call());
for(const changes of [{OA_MANUAL_PROMOTION:undefined},{GITHUB_REF:'refs/pull/1/merge'},{GITHUB_RUN_ATTEMPT:'2'}]) test('manual guard refuses '+Object.keys(changes)[0], async()=>assert.rejects(call(changes)));
test('manual guard refuses moved main',()=>assert.rejects(call({}, {object:{sha:'b'.repeat(40),type:'commit'}})));
test('manual guard refuses malformed response',()=>assert.rejects(call({},{})));
test('manual guard refuses API failure',()=>assert.rejects(run({github:async()=>{throw Error('503')},repo,sha,env})));

