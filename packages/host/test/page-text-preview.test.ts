import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareOwnerPageTextPreview } from '../src/node/page-text-preview.ts';
import { makeApp } from './app-fixture.ts';
import { parseCookies, sessionCookie } from '../src/core/http.ts';
const source=Buffer.from('<!doctype html><html><head></head><body><p data-oa-edit-id="alvo">antigo</p></body></html>');
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
async function scenario(t: import('node:test').TestContext){
 const app=await makeApp();t.after(()=>app.close());
 const owner=await app.person('Owner'),other=await app.person('Other'),admin=await app.person('Admin',undefined,{siteRole:'admin'});
 const row=await app.artifact(owner.user,{type:'page'});
 let reads=0;
 const reader={async readPageSource(id:string){reads++;assert.equal(id,row.id);return {bytes:source,etag:sha(source)}}};
 const req=(cookie=owner.cookie,extra:Record<string,string>={},method='POST')=>new Request(app.config.appOrigin+'/prototype-only',{method,headers:{origin:app.config.appOrigin,cookie,...extra}});
 const input={artifactId:row.id,target:'alvo',replacement:'novo <x>',expectedBase:sha(source)};
 return {app,owner,other,admin,row,reader,req,input,readCount:()=>reads};
}
test('actual catalog owner session returns minimal preview, not source bytes',async t=>{
 const s=await scenario(t);
 const result=await prepareOwnerPageTextPreview(s.req(),s.app.ctx,s.reader,s.input);
 assert.equal(result.mode,'preview-only');assert.equal(result.base,sha(source));assert.equal(result.before,'antigo');assert.equal(result.after,'novo <x>');
 assert.match(result.candidateSha,/^[a-f0-9]{64}$/);
 assert.deepEqual(Object.keys(result).sort(),['after','artifactId','base','before','candidateSha','mode','target']);
 assert.equal(s.readCount(),1);assert.ok(source.includes('antigo'));assert.ok(!source.includes('novo'));
});
for(const mode of ['other','admin','bearer','duplicate','missing','cross-site','get','invalid-base'] as const){
 test('deny before file read: '+mode,async t=>{
 const s=await scenario(t);
 let request=s.req(),input=s.input;
 if(mode==='other')request=s.req(s.other.cookie);
 if(mode==='admin')request=s.req(s.admin.cookie);
 if(mode==='bearer')request=s.req(s.owner.cookie,{authorization:'Bearer fake'});
 if(mode==='duplicate')request=s.req(s.owner.cookie+'; '+s.owner.cookie);
 if(mode==='missing')request=s.req('');
 if(mode==='cross-site')request=s.req(s.owner.cookie,{'sec-fetch-site':'same-site'});
 if(mode==='get')request=s.req(s.owner.cookie,{},'GET');
 if(mode==='invalid-base')input={...input,expectedBase:'*'};
 await assert.rejects(()=>prepareOwnerPageTextPreview(request,s.app.ctx,s.reader,input));
 assert.equal(s.readCount(),0);
 });
}
test('wrong type refuses before read',async t=>{
 const s=await scenario(t);const board=await s.app.artifact(s.owner.user,{type:'whiteboard'});
 await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,s.reader,{...s.input,artifactId:board.id}));assert.equal(s.readCount(),0);
});
test('stale exact base rejects',async t=>{
 const s=await scenario(t);await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,s.reader,{...s.input,expectedBase:'0'.repeat(64)}),/changed/);
});
test('mismatched returned ETag rejects',async t=>{
 const s=await scenario(t);await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>({bytes:source,etag:'0'.repeat(64)})},s.input),/changed/);
});
test('revoked session during read rejects even if owner remains',async t=>{
 const s=await scenario(t);const token=parseCookies(s.owner.cookie)[sessionCookie(s.app.config).name];
 const session=(await s.app.catalog.findSession(token!))!;
 await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>{await s.app.catalog.revokeSession(session.idHash);return {bytes:source,etag:sha(source)}}},s.input));
});
test('trash during read rejects',async t=>{
 const s=await scenario(t);
 await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>{await s.app.catalog.trashArtifact(s.row.id);return {bytes:source,etag:sha(source)}}},s.input));
});
test('grant changes during read reject',async t=>{
 const s=await scenario(t);
 await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>{await s.app.catalog.upsertGrant({artifactId:s.row.id,subjectKind:'user',subject:s.other.user.id,role:'viewer',createdBy:s.owner.user.id});return {bytes:source,etag:sha(source)}}},s.input),/changed/);
});
test('empty or oversized read rejects',async t=>{
 const s=await scenario(t);
 for(const bytes of [new Uint8Array(0),new Uint8Array(262145)])await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>({bytes,etag:sha(bytes)})},s.input));
});
test('read transport failure rejects without a proposal',async t=>{
 const s=await scenario(t);await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{readPageSource:async()=>{throw Error('transport')}},s.input),/transport/);
});

test('missing bounded capability refuses without falling back',async t=>{const s=await scenario(t);await assert.rejects(()=>prepareOwnerPageTextPreview(s.req(),s.app.ctx,{},s.input));assert.equal(s.readCount(),0);});
