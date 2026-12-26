import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDraftPatch } from '../src/frame/client/draft-patch.ts';

// Deliberate DOM doubles: verify controller contracts without implying a browser or host test.
function node(id: string, text: string) {
  const attrs = new Map([['data-oa-edit-id', id]]);
  const values = new Map<string, string>();
  const t = { nodeType: 3, data: text, parentNode: null as unknown };
  const n = {
    tagName: 'P', dataset: { oaEditId: id }, childNodes: [t], firstChild: t,
    closest: () => null,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ animationName: 'none', transitionDuration: '0s', getPropertyValue: (p: string) => values.get(p) ?? '' }) } },
    style: { getPropertyPriority: () => '', getPropertyValue: (p: string) => values.get(p) ?? '',
      setProperty: (p: string, v: string) => { values.set(p,v); }, removeProperty: (p: string) => { values.delete(p); } },
    getAttribute: (p: string) => attrs.get(p) ?? null, setAttribute: (p: string, v: string) => { attrs.set(p,v); },
    removeAttribute: (p: string) => { attrs.delete(p); },
  };
  t.parentNode = n;
  return n;
}
const fixture = () => {
  const a = node('a','old'), b = node('b','untouched'), d1 = node('dupe','1'), d2 = node('dupe','2');
  const nodes = [a,b,d1,d2];
  const root = { isConnected:true, hasAttribute:(p:string)=>p==='data-oa-draft-root', querySelectorAll:()=>nodes };
  const events: string[] = [];
  const controller=createDraftPatch(root as unknown as HTMLElement,'s1','base1',(id,phase)=>events.push(id+':'+phase));
  const apply=(seq:number,opId:string,operation:unknown,base='base1',session='s1')=>controller.apply({session,base,seq,opId,operation});
  return {a,b,d1,d2,nodes,root,controller,apply,events};
};
test('local draft patch preserves other nodes, deduplicates and cancels',()=>{
  const f=fixture();
  assert.equal(f.apply(1,'op1',{kind:'text',target:'a',value:'<img src=x onerror=alert(1)>'}),'applied');
  assert.equal(f.a.firstChild.data,'<img src=x onerror=alert(1)>');
  assert.equal(f.b.firstChild.data,'untouched');
  assert.equal(f.a.getAttribute('data-oa-draft-changed'),'true');
  assert.equal(f.apply(1,'op1',{kind:'text',target:'a',value:'<img src=x onerror=alert(1)>'}),'duplicate');
  assert.equal(f.apply(1,'op1',{kind:'text',target:'a',value:'other'}),'conflict');
  assert.equal(f.apply(2,'op2',{kind:'color',target:'a',property:'color',value:'#abcdef'}),'applied');
  assert.equal(f.a.style.getPropertyValue('color'),'#abcdef');
  assert.equal(f.apply(3,'op3',{kind:'text',target:'a',value:'new'}),'applied');
  assert.equal(f.controller.cancel(),'applied');
  assert.equal(f.a.firstChild.data,'old');
  assert.equal(f.a.style.getPropertyValue('color'),'');
  assert.equal(f.a.getAttribute('data-oa-draft-changed'),null);
  assert.equal(f.apply(4,'op4',{kind:'text',target:'a',value:'late'}),'closed');
  assert.equal(f.b.firstChild.data,'untouched');
  assert.ok(f.events.includes('a:applied'));
});
test('rejects wrong identity, order, duplicate targets and unsafe values without advancing',()=>{
  const f=fixture(), op={kind:'text',target:'a',value:'new'};
  assert.equal(f.apply(1,'op1',op,'old'),'conflict');
  assert.equal(f.apply(1,'op1',op,'base1','s2'),'conflict');
  assert.equal(f.apply(2,'op2',op),'conflict');
  assert.equal(f.apply(1,'op1',{...op,target:'dupe'}),'conflict');
  assert.equal(f.apply(1,'op1',{kind:'color',target:'a',property:'color',value:'url(https://invalid)'}),'invalid');
  assert.equal(f.apply(1,'op1',{kind:'color',target:'a',property:'onclick',value:'#ffffff'}),'invalid');
  assert.equal(f.apply(1,'op1',{kind:'innerHTML',target:'a',value:'<script>'}),'invalid');
  assert.equal(f.apply(1,'op1',{...op,value:'x'.repeat(4097)}),'invalid');
  assert.equal(f.controller.sequence,0);
  f.controller.dispose();
});
test('cancel refuses externally changed or replaced text and never undoes unrelated content',()=>{
  const f=fixture();const op={kind:'text',target:'a',value:'new'};
  assert.equal(f.apply(1,'op1',op),'applied');
  f.a.firstChild.data='external';
  assert.equal(f.controller.cancel(),'conflict');
  assert.equal(f.a.firstChild.data,'external');f.controller.dispose();
  const g=fixture();assert.equal(g.apply(1,'op1',op),'applied');
  const replaced={nodeType:3,data:'new',parentNode:g.a};
  g.a.firstChild=replaced;g.a.childNodes=[replaced];
  assert.equal(g.controller.cancel(),'conflict');
  assert.equal(g.a.firstChild.data,'new');g.controller.dispose();
});
test('detached root blocks further changes and standalone root is refused',()=>{
  const f=fixture();f.root.isConnected=false;
  assert.equal(f.apply(1,'p',{kind:'text',target:'a',value:'new'}),'conflict');
  assert.throws(()=>createDraftPatch({isConnected:true,hasAttribute:()=>false} as unknown as HTMLElement,'s1','base1'));
  f.controller.dispose();
});
