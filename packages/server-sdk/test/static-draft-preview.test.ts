/** Actual Chromium DOM and sandbox coverage on the ordinary GitHub runners.
 * Like frame-page-loading.test.ts, CI may not silently skip missing Chrome,
 * except Cloudflare Workers Builds, which has no browser. No network/real data.
 */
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
const source=(name:string)=>readFileSync(join(import.meta.dirname,'../src/frame/client',name),'utf8');
const fixture='<!doctype html><html><head><title>Draft test</title></head><body><p id="sentinel">Host untouched</p><div id="host" style="width:100%;height:700px"></div></body></html>';
const scenario=`(async()=>{
  const {openStaticDraftPreview}=await import('/static-draft-preview.ts');
  const host=document.getElementById('host'), result={};
  const check=(name,value)=>{if(!value)throw Error(name);result[name]=true;};
  const base={session:'draft1',base:'rev1'};
  const unsupported=[
    '<img src="/exfil"><p data-oa-edit-id="a">x</p>',
    '<script>parent.pwned=1</script><p data-oa-edit-id="a">x</p>',
    '<button onclick="parent.pwned=1" data-oa-edit-id="a">x</button>',
    '<style>@import "/exfil";</style><p data-oa-edit-id="a">x</p>',
    '<p style="background:url(/exfil)" data-oa-edit-id="a">x</p>',
    '<form action="/exfil"><p data-oa-edit-id="a">x</p></form>',
    '<p data-oa-edit-id="a">x</p><p data-oa-edit-id="a">y</p>'
  ];
  for(let i=0;i<unsupported.length;i++){
    let refused=false;try{await openStaticDraftPreview(host,{...base,source:unsupported[i]});}catch{refused=true}
    check('unsupported '+i,refused && !host.querySelector('iframe'));
  }
  const draft=await openStaticDraftPreview(host,{...base,source:
    '<style>body{font:16px system-ui} .gap{height:1000px}</style><section><p data-oa-edit-id="title">Before</p><button data-oa-edit-id="button">Save</button><input id="draft-input" value="start"><div class="gap"></div><span data-oa-edit-id="footer">Footer</span></section>'});
  const frame=draft.frame, doc=frame.contentDocument, win=frame.contentWindow;
  check('sandbox without scripts',frame.getAttribute('sandbox')==='allow-same-origin' && !frame.sandbox.contains('allow-scripts'));
  check('no artifact broker',!win.__OPEN_ARTIFACTS_FRAME && !win.openArtifacts);
  const title=doc.querySelector('[data-oa-edit-id=title]'), footer=doc.querySelector('[data-oa-edit-id=footer]'), input=doc.getElementById('draft-input');
  input.value='unsaved';input.focus();input.setSelectionRange(1,3);win.scrollTo(0,380);
  await new Promise(r=>setTimeout(r,60));
  const beforeScroll=win.scrollY, textNode=title.firstChild;
  const apply=(seq,opId,operation,baseRev='rev1')=>draft.apply({session:'draft1',base:baseRev,seq,opId,operation});
  check('text patch',apply(1,'a',{kind:'text',target:'title',value:'After'})==='applied' && title.textContent==='After' && title.firstChild===textNode);
  check('sibling identity',footer===doc.querySelector('[data-oa-edit-id=footer]') && footer.textContent==='Footer');
  check('focus selection scroll',doc.activeElement===input && input.value==='unsaved' && input.selectionStart===1 && input.selectionEnd===3 && win.scrollY===beforeScroll);
  check('highlight',title.getAttribute('data-oa-draft-changed')==='true');
  check('stale version',apply(2,'b',{kind:'text',target:'title',value:'Stale'},'rev0')==='conflict');
  check('duplicate',apply(1,'a',{kind:'text',target:'title',value:'After'})==='duplicate');
  check('literal text',apply(2,'b',{kind:'text',target:'title',value:'<img src=/exfil>'})==='applied' && !doc.querySelector('img'));
  check('color',apply(3,'c',{kind:'color',target:'button',property:'background-color',value:'#2563eb'})==='applied' && doc.querySelector('button').style.backgroundColor==='rgb(37, 99, 235)');
  check('cancel',draft.cancel()==='applied' && title.textContent==='Before' && input.value==='unsaved');
  check('closed',apply(4,'d',{kind:'text',target:'title',value:'later'})==='closed');
  draft.dispose();
  check('dispose',!frame.isConnected && document.getElementById('sentinel').textContent==='Host untouched' && !window.pwned);
  // The actual CSS cascade can refuse an inline color, and the indicator must not replace author motion.
  const guard=await openStaticDraftPreview(host,{...base,source:
    '<style>.force{color:#111111!important;background-color:#222222!important;border-color:#333333!important} @keyframes author-motion{from{opacity:.6}to{opacity:1}} .animated{animation:author-motion 2s infinite} .transitioning{transition:color 2s}</style>'+
    '<p class="force" data-oa-edit-id="force-color">Color</p><p class="force" style="  font-weight:600; " data-oa-edit-id="force-bg">Background</p><p class="force" style="border-style:solid" data-oa-edit-id="force-border">Border</p>'+
    '<p class="animated" data-oa-edit-id="animated">Animated</p><p class="transitioning" data-oa-edit-id="transition">Transition</p><p data-oa-edit-id="normal">Normal</p>'});
  const gd=guard.frame.contentDocument, gw=guard.frame.contentWindow, gr=gd.querySelector('[data-oa-draft-root]');
  const find=id=>gd.querySelector('[data-oa-edit-id="'+id+'"]');
  const attempt=(seq,opId,operation)=>guard.apply({session:'draft1',base:'rev1',seq,opId,operation});
  const initial=gr.innerHTML;
  const colorCases=[['force-color','color'],['force-bg','background-color'],['force-border','border-color']];
  for(const [id,property] of colorCases){
    const n=find(id), before=n.getAttribute('style'), rendered=gw.getComputedStyle(n).getPropertyValue(property);
    check('important refused '+property,attempt(1,id,{kind:'color',target:id,property,value:'#abcdef'})==='conflict');
    check('important intact '+property,n.getAttribute('style')===before && gw.getComputedStyle(n).getPropertyValue(property)===rendered && !n.hasAttribute('data-oa-draft-changed'));
  }
  const animated=find('animated'), transition=find('transition');
  const motionChanges=new gw.MutationObserver(()=>{});
  motionChanges.observe(animated,{attributes:true,childList:true,characterData:true,subtree:true});
  motionChanges.observe(transition,{attributes:true,childList:true,characterData:true,subtree:true});
  check('author animation present',gw.getComputedStyle(animated).animationName==='author-motion');
  check('author animation text refused',attempt(1,'animated-text',{kind:'text',target:'animated',value:'Changed'})==='conflict');
  check('author animation color refused',attempt(1,'animated-color',{kind:'color',target:'animated',property:'color',value:'#abcdef'})==='conflict');
  check('author animation preserved',animated.textContent==='Animated' && gw.getComputedStyle(animated).animationName==='author-motion' && !animated.hasAttribute('data-oa-draft-changed'));
  check('author transition present',parseFloat(gw.getComputedStyle(transition).transitionDuration)>0);
  check('author transition color refused',attempt(1,'transition-color',{kind:'color',target:'transition',property:'color',value:'#abcdef'})==='conflict');
  check('motion targets refused before mutation',motionChanges.takeRecords().length===0);
  motionChanges.disconnect();
  check('refused source intact',gr.innerHTML===initial && !transition.hasAttribute('data-oa-draft-changed'));

  const normal=find('normal');
  // Reuse the same seq and opId as a refused attempt: refusals must not commit controller state.
  check('refusal leaves seq and opId available',attempt(1,'force-color',{kind:'text',target:'normal',value:'Changed'})==='applied' && normal.textContent==='Changed');
  check('own indicator does not block a color',attempt(2,'normal-color1',{kind:'color',target:'normal',property:'color',value:'#123456'})==='applied' && gw.getComputedStyle(normal).color==='rgb(18, 52, 86)');
  check('second color on the marked target',attempt(3,'normal-color2',{kind:'color',target:'normal',property:'color',value:'#abcdef'})==='applied' && gw.getComputedStyle(normal).color==='rgb(171, 205, 239)');
  check('own indicator remains active',normal.getAttribute('data-oa-draft-changed')==='true');
  check('guarded cancel restores normal text and color',guard.cancel()==='applied' && normal.textContent==='Normal' && normal.style.color==='' && !normal.hasAttribute('data-oa-draft-changed'));
  guard.dispose();
  check('guarded dispose',!host.querySelector('iframe') && document.getElementById('sentinel').textContent==='Host untouched');
  return result;
})().catch(e=>({error:String(e)}))`;

test('the static draft preview patches its own DOM without reloading or granting capabilities', {skip,timeout:90000}, async()=>{
  assert.ok(chrome,'CI must have Chromium or Edge');
  let externalRequests=0;
  const server=createServer((req,res)=>{
    const path=new URL(req.url!, 'http://localhost').pathname;
    if(path==='/'){res.writeHead(200,{'content-type':'text/html'}).end(fixture);return;}
    if(path==='/static-draft-preview.ts'||path==='/draft-patch.ts'){
      res.writeHead(200,{'content-type':'application/javascript'}).end(stripTypeScriptTypes(source(path.slice(1))));return;
    }
    if(path==='/exfil')externalRequests++;
    res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    for(const width of [1366,390]){
      const result=await snapshotPageAndRead(chrome,{url:'http://127.0.0.1:'+ (server.address() as AddressInfo).port+'/',width,height:900,settleMs:0,read:scenario});
      const checks=result.read as Record<string,unknown>;
      assert.equal(checks.error,undefined,JSON.stringify(checks));
      assert.equal(Object.keys(checks).length,40);
      assert.ok(Object.values(checks).every(v=>v===true));
    }
    assert.equal(externalRequests,0,'unsupported content must not cause an outbound request');
  } finally {server.closeAllConnections();server.close();}
});
