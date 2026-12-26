import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFidelityContract, parseFidelityContract } from '@openartifactsai/design-core';
import { fidelityPreflight } from '../src/fidelity.ts';
const stages = ['Blockframe','LoFi','MidFi','HiFi'];
const LIMIT = 1024 * 1024;
const BOARD_BASE = '<main>Title</main><script data-props=\'{"$preview":{"width":800,"height":600}}\'></script>';
const config = { id:'FID-003',version:3,stages,enforceOnWrite:true,screens:{Demo:{requirements:[{id:'title',scope:'main',anchors:Object.fromEntries(stages.map(s=>[s,['Title']]))}]}} };
const enc = (s:string): Uint8Array => new TextEncoder().encode(s);
const utf8Len = (s:string): number => enc(s).byteLength;
function paddedBoard(targetUtf8Bytes: number): string {
  const prefix = BOARD_BASE + '<!--';
  const suffix = '-->';
  const rem = targetUtf8Bytes - utf8Len(prefix + suffix);
  assert.ok(rem >= 0);
  return prefix + '中'.repeat(Math.floor(rem / 3)) + 'a'.repeat(rem % 3) + suffix;
}
function fixture() {
  const files = new Map<string,string>([['project/fidelity-contract.json',JSON.stringify(config)]]);
  const boards: Record<string,object> = {};
  for(const stage of stages){const name='Demo-'+stage+'.dc.html';boards[name]={w:800,h:600};files.set('project/'+name,BOARD_BASE);}
  files.set('project/canvas.json',JSON.stringify({boards}));
  return files;
}
function toCheckFiles(files: Map<string, string>): Map<string, string> {
  return new Map([...files].map(([path, text]) => [path.slice('project/'.length), text]));
}
test('preflight evaluates overlay without writing; accepts valid changes', async()=>{
  const files=fixture(), read=async(p:string)=>files.get(p);
  const path='project/Demo-MidFi.dc.html';
  assert.deepEqual(await fidelityPreflight(read,new Map([[path,enc(files.get(path)!)] ])),[]);
  const bad=await fidelityPreflight(read,new Map([[path,enc(files.get(path)!.replace('Title','Missing'))]]));
  assert.ok(bad?.some(f=>f.file==='Demo-MidFi.dc.html'));
  assert.ok(files.get(path)!.includes('Title'));
});
test('enforcement is opt-in; cannot disable in a mixed edit',async()=>{
  const files=fixture(),read=async(p:string)=>files.get(p);
  const c='project/fidelity-contract.json';
  assert.ok((await fidelityPreflight(read,new Map<string,Uint8Array|null>([[c,null],['project/Demo-LoFi.dc.html',null]])))?.length);
  assert.equal(await fidelityPreflight(read,new Map([[c,null]])),null);
  assert.equal(await fidelityPreflight(read,new Map([[c,enc(JSON.stringify({...config,enforceOnWrite:false}))]])),null);
  files.set(c,JSON.stringify({...config,enforceOnWrite:false}));
  assert.equal(await fidelityPreflight(read,new Map([['project/Demo-LoFi.dc.html',null]])),null);
});
test('accepts artboard of exact 1 MiB UTF-8 bytes with multibyte characters', async()=>{
  const files=fixture(), read=async(p:string)=>files.get(p);
  const path='project/Demo-MidFi.dc.html';
  const exact=paddedBoard(LIMIT);
  assert.equal(utf8Len(exact),LIMIT);
  assert.ok(exact.length<LIMIT);
  assert.deepEqual(await fidelityPreflight(read,new Map([[path,enc(exact)]])),[]);
  files.set(path,exact);
  assert.deepEqual(checkFidelityContract(toCheckFiles(files)),[]);
});
test('rejects multibyte artboard over 1 MiB UTF-8 bytes despite UTF-16 length under 1 MiB', async()=>{
  const files=fixture(), read=async(p:string)=>files.get(p);
  const path='project/Demo-MidFi.dc.html';
  const oversized=paddedBoard(LIMIT+1);
  assert.ok(oversized.length<LIMIT);
  assert.equal(utf8Len(oversized),LIMIT+1);
  const overlay=await fidelityPreflight(read,new Map([[path,enc(oversized)]]));
  assert.deepEqual(overlay,[{file:'Demo-MidFi.dc.html',level:'error',message:'FID-003: input exceeds bounded size limits.'}]);
  files.set(path,oversized);
  const fromRead=await fidelityPreflight(read,new Map([['project/Demo-LoFi.dc.html',enc(BOARD_BASE)]]));
  assert.deepEqual(fromRead,[{file:'Demo-MidFi.dc.html',level:'error',message:'FID-003: input exceeds bounded size limits.'}]);
  const direct=checkFidelityContract(toCheckFiles(files));
  assert.deepEqual(direct,[{file:'Demo-MidFi.dc.html',level:'error',message:'FID-003: Fidelity input exceeds bounded size limits.'}]);
});
test('rejects multibyte contract over 1 MiB UTF-8 bytes despite UTF-16 length under 1 MiB', async()=>{
  const c='project/fidelity-contract.json';
  const oversized=JSON.stringify({...config,note:'é'.repeat(600_000)});
  assert.ok(oversized.length<LIMIT);
  assert.ok(utf8Len(oversized)>LIMIT);
  assert.throws(()=>parseFidelityContract(oversized),/1 MiB/);
  const expected=[{file:'fidelity-contract.json',level:'error',message:'FID-003: input exceeds bounded size limits.'}];
  assert.deepEqual(await fidelityPreflight(async()=>undefined,new Map([[c,enc(oversized)]])),expected);
  const files=fixture();
  assert.deepEqual(await fidelityPreflight(async p=>files.get(p),new Map([[c,enc(oversized)]])),expected);
  const oversizedDisabled=JSON.stringify({...config,enforceOnWrite:false,note:'é'.repeat(600_000)});
  assert.ok(oversizedDisabled.length<LIMIT);
  assert.ok(utf8Len(oversizedDisabled)>LIMIT);
  assert.deepEqual(await fidelityPreflight(async p=>files.get(p),new Map([[c,enc(oversizedDisabled)]])),expected);
});
test('rejects aggregate multibyte artboards exceeding 16 MiB UTF-8 bytes', async()=>{
  const names=['S1','S2','S3','S4','S5'];
  const screens=Object.fromEntries(names.map(name=>[name,{requirements:[{id:'title',scope:'main',anchors:Object.fromEntries(stages.map(s=>[s,['Title']]))}]}]));
  const bigConfig={id:'FID-003',version:3,stages,enforceOnWrite:true,screens};
  const files=new Map<string,string>([['project/fidelity-contract.json',JSON.stringify(bigConfig)]]);
  const boards: Record<string,object>={};
  const board=paddedBoard(1_000_000);
  assert.equal(utf8Len(board),1_000_000);
  for(const name of names){
    for(const stage of stages){
      const file=name+'-'+stage+'.dc.html';
      boards[file]={w:800,h:600};
      files.set('project/'+file,board);
    }
  }
  files.set('project/canvas.json',JSON.stringify({boards}));
  const totalUtf16=[...files.values()].reduce((sum,s)=>sum+s.length,0);
  const totalUtf8=[...files.values()].reduce((sum,s)=>sum+utf8Len(s),0);
  assert.ok(totalUtf16<16*LIMIT);
  assert.ok(totalUtf8>16*LIMIT);
  const preflight=await fidelityPreflight(async p=>files.get(p),new Map([['project/S1-Blockframe.dc.html',enc(board)]]));
  assert.deepEqual(preflight,[{file:'S5-Blockframe.dc.html',level:'error',message:'FID-003: input exceeds bounded size limits.'}]);
  const direct=checkFidelityContract(toCheckFiles(files));
  assert.deepEqual(direct,[{file:'S5-Blockframe.dc.html',level:'error',message:'FID-003: Fidelity input exceeds bounded size limits.'}]);
});
