import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fidelityPreflight } from '../src/fidelity.ts';
const stages = ['Blockframe','LoFi','MidFi','HiFi'];
const config = { id:'FID-003',version:3,stages,enforceOnWrite:true,screens:{Demo:{requirements:[{id:'title',scope:'main',anchors:Object.fromEntries(stages.map(s=>[s,['Title']]))}]}} };
const enc = (s:string): Uint8Array => new TextEncoder().encode(s);
function fixture() {
  const files = new Map<string,string>([['project/fidelity-contract.json',JSON.stringify(config)]]);
  const boards: Record<string,object> = {};
  for(const stage of stages){const name='Demo-'+stage+'.dc.html';boards[name]={w:800,h:600};files.set('project/'+name,'<main>Title</main><script data-props=\'{"$preview":{"width":800,"height":600}}\'></script>');}
  files.set('project/canvas.json',JSON.stringify({boards}));
  return files;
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
  files.set(c,JSON.stringify({...config,enforceOnWrite:false}));
  assert.equal(await fidelityPreflight(read,new Map([['project/Demo-LoFi.dc.html',null]])),null);
});
