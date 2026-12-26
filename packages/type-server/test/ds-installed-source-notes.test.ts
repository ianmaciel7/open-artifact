import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tokensToCss} from '@openartifactsai/design-system-core';
import {installedTokenFindings} from '../src/ds-token-check.ts';
const valid={color:{tokens:[{name:'brand',value:'#123456'}]}};
const source=(raw: unknown): string =>JSON.stringify(raw);
function fixture(raw: unknown,css=tokensToCss(source(raw)).css,record=true){
 return new Map([['canvas.json',JSON.stringify({designSystems:record?[{namespace:'acme',title:'Acme',artifact:'synthetic'}]:[]})],['ds/acme/tokens.json',source(raw)],['ds/acme/tokens.css',css]]);
}
const warnings=(files: ReadonlyMap<string, string>)=>installedTokenFindings(files).filter(r=>r.file==='ds/acme/tokens.json'&&r.level==='warning'&&r.message.startsWith('Installed token source:'));
test('valid matching generated source',()=>assert.deepEqual(installedTokenFindings(fixture(valid)),[]));
test('info-only metadata retained without false warning',()=>assert.deepEqual(installedTokenFindings(fixture({...valid,custom:{purpose:'documentation'}})),[]));
test('invalid explicit color reported even with matching generated fallback',()=>assert.ok(warnings(fixture({color:{tokens:[{name:'brand',value:'not-a-color'}]}})).some(x=>x.message.includes('brand') && x.message.includes('dropped'))));
test('duplicate color reported while first remains valid',()=>assert.ok(warnings(fixture({color:{tokens:[...valid.color.tokens,{name:'brand',value:'#445566'}]}})).some(x=>/duplicate/.test(x.message))));
test('invalid spacing reported even if compiler dropped it',()=>assert.ok(warnings(fixture({...valid,spacing:{tokens:[{name:'space',value:'nope'}]}})).some(x=>/spacing/.test(x.message))));
test('source invalid and generated CSS drift both reported',()=>{const files=fixture({color:{tokens:[{name:'brand',value:'nope'}]}},tokensToCss(source(valid)).css);const a=installedTokenFindings(files);assert.ok(a.some(x=>x.message.startsWith('Installed token source:')));assert.ok(a.some(x=>x.message.startsWith('Installed token drift:')));});
test('ordinary CSS drift remains',()=>assert.equal(installedTokenFindings(fixture({...valid,color:{tokens:[{name:'brand',value:'#654321'}]}},tokensToCss(source(valid)).css)).filter(x=>x.message.startsWith('Installed token drift:')).length,1));
test('handwritten CSS not claimed as generated',()=>assert.deepEqual(installedTokenFindings(fixture({color:{tokens:[{name:'brand',value:'nope'}]}},':root{--brand:red}')),[]));
test('unrecorded copy not inspected by this check',()=>assert.deepEqual(installedTokenFindings(fixture({color:{tokens:[{name:'brand',value:'nope'}]}},undefined,false)),[]));
test('malformed JSON retains existing diagnostic',()=>{const files=fixture(valid);files.set('ds/acme/tokens.json','{');assert.equal(installedTokenFindings(files).filter(x=>x.message.startsWith('Installed token source could not')).length,1);});
test('checker never changes source or CSS',()=>{const files=fixture({color:{tokens:[{name:'brand',value:'nope'}]}});const before=[...files];installedTokenFindings(files);assert.deepEqual([...files],before);});
