/** Same fs module hook as room-node.test; real RoomClient/Room/SQLite, not workerd. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testStorage } from './sqlite.ts';
const repo=join(fileURLToPath(new URL('.',import.meta.url)),'../../..');
const fsDir=join(repo,'packages/host-cloudflare/src/fs/');
const repoUrl=pathToFileURL(repo).href,fsUrl=pathToFileURL(fsDir).href;
const shim=pathToFileURL(join(fsDir,'index.ts')).href,shimP=pathToFileURL(join(fsDir,'promises.ts')).href;
registerHooks({resolve(specifier,context,next){
 const parent=context.parentURL??'';
 const alias=parent.startsWith(repoUrl)&&!parent.startsWith(fsUrl)&&!parent.includes('/node_modules/')&&!parent.includes('/packages/wasm-sheets/')&&!parent.includes('/host-cloudflare/test/');
 if(alias&&(specifier==='node:fs'||specifier==='fs'))return {url:shim,shortCircuit:true};
 if(alias&&(specifier==='node:fs/promises'||specifier==='fs/promises'))return {url:shimP,shortCircuit:true};
 return next(specifier,context);
}});
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
test('RoomClient -> internal call -> real SQLite bounded read; oversize no chunk query',{skip:process.platform==='win32'?'Worker fs POSIX paths':false},async t=>{
 const {ArtifactRoom}=await import('../src/room.ts');
 const {RoomClient,handleRoomCall}=await import('../src/room-calls.ts');
 const storage=testStorage(),id='art_boundedsource123456';
 const room=new ArtifactRoom({storage,id:{toString:()=>id,name:id}},{ASSETS:{fetch:async()=>new Response(null,{status:404})}},{host:{
  async resolve(){return null},pageBase:()=> 'http://content.test/',shellUrl:()=> 'http://app.test/a/'+id,appOrigin:()=> 'http://app.test',
  ownerName:async()=> 'Owner',typeApi:{wake:async()=>({status:'inbox',via:'link'}),presence:async()=>({presence:'offline',canSend:true,canSendSession:false,busy:false,agentName:'Agent'}),touch:async()=>({})}
 },log:()=>undefined});
 t.after(async()=>{await room.destroy();storage.close()});
 const route={refresh:async()=>({dropped:0})};
 const client=new RoomClient({fetch:req=>handleRoomCall(room,route,req)},id);
 const boundary=Buffer.alloc(256*1024,111);
 await room.seed(id,{'index.html':boundary});
 const rowsBefore=(storage.db.prepare('SELECT total_changes() n').get() as {n:number}).n;
 const first=await client.readPageSource();
 assert.equal(first?.bytes.length,boundary.length);assert.equal(first?.etag,sha(boundary));assert.deepEqual(Buffer.from(first!.bytes),boundary);
 assert.equal((storage.db.prepare('SELECT total_changes() n').get() as {n:number}).n,rowsBefore);
 // The existing writer is only used to set fixture state; its code is unchanged.
 await room.writeFiles([{path:'index.html',content:Buffer.alloc(256*1024+1,222).toString('base64')}],'fixture');
 // This sentinel throws if oversized data is fetched from SQLite. A correct 413 proves no chunk payload read.
 storage.failOn('SELECT id, data FROM oa_fs_chunks');
 await assert.rejects(()=>client.readPageSource(),{code:'too_large',status:413});
 storage.failOn(null);
});
test('transport refuses oversized/forged/short response before proposal',async()=>{
 const {RoomClient}=await import('../src/room-calls.ts');
 const id='art_boundedsource123456',body=Buffer.from('sample');
 const tryRead=(response:Response)=>new RoomClient({fetch:async()=>response},id).readPageSource();
 await assert.rejects(()=>tryRead(new Response(body,{headers:{'content-length':String(256*1024+1),etag:sha(body)}})),{code:'server_failed'});
 await assert.rejects(()=>tryRead(new Response(body,{headers:{'content-length':String(body.length-1),etag:sha(body)}})),{code:'server_failed'});
 await assert.rejects(()=>tryRead(new Response(body,{headers:{'content-length':String(body.length+1),etag:sha(body)}})),{code:'server_failed'});
 await assert.rejects(()=>tryRead(new Response(body,{headers:{'content-length':String(body.length),etag:'0'.repeat(64)}})),{code:'server_failed'});
});
