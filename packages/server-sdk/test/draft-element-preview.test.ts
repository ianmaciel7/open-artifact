/** Browser coverage for the local selected-element preview UI. No live artifact or data. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { findChrome, snapshotPageAndRead } from '../src/snapshot.ts';
const chrome=findChrome();
const skip=chrome || (process.env.CI && !process.env.WORKERS_CI) ? false : 'no Chrome, Chromium or Edge on this computer';
const fixture='<!doctype html><html><body><p id="live">Live page stays unchanged</p><input id="live-input" value="initial"></body></html>';
const scenario=`(async()=>{
 const {openElementDraft,readDraftElement}=await import('/draft-element-preview.ts');
 const live=document.getElementById('live'), input=document.getElementById('live-input');input.value='unsaved';
 const result={};const check=(name,v)=>{if(!v)throw Error(name);result[name]=true};
 check('reject active tags',readDraftElement({id:'x',tag:'SCRIPT',text:'x',color:'#111111'})===null);
 check('reject unsafe colors',readDraftElement({id:'x',tag:'P',text:'x',color:'url(/exfil)'})===null);
 const raw={id:'title',tag:'P',text:'<img src=/exfil>',color:'#123456'};
 let current=true,done=0;const handle=openElementDraft(raw,'base1','s1',()=>current,()=>done++);
 const dialog=document.querySelector('dialog');
 const until=async(pred)=>{for(let i=0;i<100;i++){if(pred())return;await new Promise(r=>setTimeout(r,30))}throw Error('timed out')};
 const submit=dialog.querySelector('button[type=submit]');await until(()=>!submit.disabled);
 const frame=dialog.querySelector('iframe'),doc=frame.contentDocument,leaf=doc.querySelector('[data-oa-edit-id=title]');
 check('isolated script-disabled',frame.sandbox.contains('allow-same-origin')&&!frame.sandbox.contains('allow-scripts'));
 check('literal initial markup',leaf.textContent===raw.text&&!doc.querySelector('img'));
 const text=dialog.querySelector('textarea'),color=dialog.querySelector('input[type=color]');text.value='After';color.value='#2563eb';submit.click();
 check('actual apply in preview',leaf.textContent==='After'&&leaf.style.color==='rgb(37, 99, 235)');
 check('original identity and unsaved state',live===document.getElementById('live')&&live.textContent==='Live page stays unchanged'&&input.value==='unsaved');
 check('highlight',leaf.getAttribute('data-oa-draft-changed')==='true');
 dialog.querySelector('button[type=button]').click();check('discard removes isolated frame',!dialog.isConnected&&!frame.isConnected&&done===1);
 handle.dispose();check('idempotent discard',done===1);
 const second=openElementDraft(raw,'base1','s2',()=>current,()=>done++);
 const dialog2=document.querySelector('dialog'),submit2=dialog2.querySelector('button[type=submit]');await until(()=>!submit2.disabled);
 current=false;submit2.click();check('stale generation discards',!dialog2.isConnected&&done===2);second.dispose();
 return result;
})().catch(e=>({error:String(e)}))`;
test('local selection preview controls apply and discard without touching original', {skip,timeout:90000}, async()=>{
  assert.ok(chrome,'CI must have Chromium or Edge');
  let external=0;
  const server=createServer((req,res)=>{
    const path=new URL(req.url!,'http://localhost').pathname;
    if(path==='/'){res.writeHead(200,{'content-type':'text/html','content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src http://*.frame.localhost:"+ (server.address() as AddressInfo).port+"; base-uri 'none'; form-action 'none'"}).end(fixture);return}
    if(['/draft-element-preview.ts','/static-draft-preview.ts','/draft-patch.ts'].includes(path)){
      const source=readFileSync(join(import.meta.dirname,'../src/frame/client',path.slice(1)),'utf8');
      res.writeHead(200,{'content-type':'application/javascript'}).end(stripTypeScriptTypes(source));return;
    }
    if(path==='/exfil')external++;
    res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    for(const width of [1366,390]){
      const result=await snapshotPageAndRead(chrome,{url:'http://127.0.0.1:'+ (server.address() as AddressInfo).port+'/',width,height:900,settleMs:0,read:scenario});
      const checks=result.read as Record<string,unknown>;
      assert.equal(checks.error,undefined,JSON.stringify(checks));
      assert.equal(Object.keys(checks).length,10);
      assert.ok(Object.values(checks).every(v=>v===true));
    }
    assert.equal(external,0);
  }finally{server.closeAllConnections();server.close()}
});
