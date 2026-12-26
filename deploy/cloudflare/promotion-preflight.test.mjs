import { test } from 'node:test';
import assert from 'node:assert/strict';
// Execute from candidate root with existing base's release-checks and wrangler config adjacent.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const gateFull=readFileSync(new URL('./release-checks.mjs',import.meta.url),'utf8');
const gate=gateFull.slice(0,gateFull.indexOf('const MINUTE')).replace(/^import .*;\n/gm,'').replaceAll('export ','');
const pre=readFileSync(new URL('./promotion-preflight.mjs',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace("new URL('./wrangler.jsonc', import.meta.url)","'config'");
const config=readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8');
const run=new AsyncFunction("process","execFileSync","readFileSync","fetch","console","execFile","promisify",gate+"\n"+pre);
const sha='a'.repeat(40);
const base={GITHUB_SHA:sha,GITHUB_REPOSITORY:'ianmaciel7/open-artifact',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',REQUESTED_SHA:sha,GH_TOKEN:'fixture-only'};
const current={object:{type:'commit',sha}};
const success={workflow_runs:[{head_sha:sha,head_branch:'main',event:'push',status:'completed',conclusion:'success'}]};
async function result({env={}, checkout=sha, head=current, linux=success, windows=success, cf=config, fail=false}={}) {
 try { await run({env:{...base,...env}},()=>checkout,()=>cf, async url=> ({ok:!fail,status:fail?403:200,json:async()=>url.includes('/git/ref/')?head:url.includes('ci-windows')?windows:linux}),{log(){}},execFile,promisify);return true } catch {return false}
}
const cases=[
 ["success exact both gates",await result()],
 ["PR ref refused",!await result({env:{GITHUB_REF:'refs/pull/1/merge'}})],
 ["rerun refused",!await result({env:{GITHUB_RUN_ATTEMPT:'2'}})],
 ["requested mismatch",!await result({env:{REQUESTED_SHA:'b'.repeat(40)}})],
 ["checkout mismatch",!await result({checkout:'b'.repeat(40)})],
 ["main moved",!await result({head:{object:{type:'commit',sha:'b'.repeat(40)}}})],
 ["pending Linux refused",!await result({linux:{workflow_runs:[]}})],
 ["failed Windows refused",!await result({windows:{workflow_runs:[{...success.workflow_runs[0],conclusion:'cancelled'}]}})],
 ["wrong workflow sha refused",!await result({windows:{workflow_runs:[{...success.workflow_runs[0],head_sha:'b'.repeat(40)}]}})],
 ["API denied",!await result({fail:true})],
 ["no-bundle changed refused",!await result({cf:config.replace('"no_bundle": true','"no_bundle": false')})]
];
for (const [name, ok] of cases) test('promotion preflight: '+name, () => assert.equal(ok,true));
