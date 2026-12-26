import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, link, stat, utimes, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAGE_SOURCE_MAX_BYTES } from '../src/core/link/services.ts';
import { readBoundedPageSource } from '../src/node/page-source.ts';
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t:import('node:test').TestContext){
 const root=await mkdtemp(join(tmpdir(),'oa-source-'));t.after(()=>rm(root,{recursive:true,force:true}));
 return {root,file:join(root,'index.html')};
}
for(const size of [0,1,4096,PAGE_SOURCE_MAX_BYTES]){
 test('native exact bounded read '+size,async t=>{
  const {root,file}=await fixture(t),bytes=Buffer.alloc(size,123);
  await writeFile(file,bytes);
  const read=await readBoundedPageSource(root);
  assert.deepEqual(read?.bytes,bytes);assert.equal(read?.etag,sha(bytes));assert.deepEqual(await readFile(file),bytes);
 });
}
test('native oversized sparse file refused',async t=>{
 const {root,file}=await fixture(t);await writeFile(file,'x');await truncate(file,PAGE_SOURCE_MAX_BYTES+8*1024*1024);
 await assert.rejects(()=>readBoundedPageSource(root),{code:'too_large'});
});
test('native fresh byte SHA after equal-size write and restored mtime',async t=>{
 const {root,file}=await fixture(t);await writeFile(file,'aaa');const first=await readBoundedPageSource(root);
 const info=await stat(file);await writeFile(file,'bbb');await utimes(file,info.atime,info.mtime);
 const second=await readBoundedPageSource(root);assert.equal(first?.etag,sha(Buffer.from('aaa')));assert.equal(second?.etag,sha(Buffer.from('bbb')));
});
test('native missing and directory returns no source',async t=>{
 const {root,file}=await fixture(t);assert.equal(await readBoundedPageSource(root),null);await mkdir(file);assert.equal(await readBoundedPageSource(root),null);
});
test('native leaf symlink and hardlink refuse', {skip:process.platform==='win32'?'symlink creation can require privilege':false},async t=>{
 const {root,file}=await fixture(t);const outside=join(root,'other');await writeFile(outside,'unrelated');
 await symlink(outside,file);assert.equal(await readBoundedPageSource(root),null);await rm(file);
 await link(outside,file);assert.equal(await readBoundedPageSource(root),null);
});
test('native root symlink refused',{skip:process.platform==='win32'?'symlink creation can require privilege':false},async t=>{
 const {root}=await fixture(t);const dir=join(root,'real'),alias=join(root,'alias');await mkdir(dir);await writeFile(join(dir,'index.html'),'data');await symlink(dir,alias);
 assert.equal(await readBoundedPageSource(alias),null);
});
