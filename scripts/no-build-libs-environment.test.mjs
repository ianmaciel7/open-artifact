// #114: the real library-lab runner with minimal synthetic DOM and deterministic demo callbacks.
// This tests result provenance only, not library behavior, actual CSS media, or hosted Page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../test-artifacts/page/no-build-libs/libs.js', import.meta.url), 'utf8');
const runner = source.slice(source.indexOf('// Runner ---')).replace(/\nrunAll\(\);\s*$/, '');
assert.ok(runner.includes('async function runOne') && runner.includes('async function runAll'));
function fixture() {
  function elem() {
    const o = { textContent: '', value: '', dataset: {}, children: [], attrs: new Map(), isConnected: true,
      append(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(k,v) { this.attrs.set(k,v); },
      removeAttribute(k) { this.attrs.delete(k); if (k === 'data-lab-done') delete this.dataset.labDone; },
      addEventListener() {}, focus() {} };
    return o;
  }
  const sections = ['a', 'b'].map(id => {
    const section = elem();
    section.dataset = { demo: id, library: id };
    const fields = new Map(['h2','[data-run]','[data-status]','[data-detail]'].map(k=>[k,elem()]));
    fields.get('h2').textContent = id;
    section.querySelector = k => fields.get(k);
    return section;
  });
  const matrix = elem(), env = elem(), body = elem(), all = elem();
  const document = { body,
    querySelector: k => ({'[data-matrix]':matrix,'[data-environment]':env,'[data-run-all]':all}[k]),
    querySelectorAll: k => k === '[data-demo]' ? sections : k === '[data-run], [data-run-all]' ? [...sections.map(s=>s.querySelector('[data-run]')),all] : [],
    createElement: () => elem() };
  const media = { dark:false, reduce:false };
  const signals = new Map();
  const on = (key, listener) => {
    const group = signals.get(key) ?? [];
    group.push(listener);
    signals.set(key, group);
  };
  const emit = key => { for (const listener of signals.get(key) ?? []) listener(); };
  const window = { addEventListener(type, listener) { on(type, listener); } };
  const matchMedia = q => ({
    get matches() { return q.includes('dark') ? media.dark : media.reduce; },
    addEventListener(type, listener) { if (type === 'change') on(q.includes('dark') ? 'dark' : 'reduce', listener); }
  });
  const runs = {a:0,b:0};
  const callbacks = new Map(sections.map(({dataset})=>[dataset.demo, async ()=>{
    const id = dataset.demo;
    runs[id]++;
    return {status:'PASS', detail:id + ' count ' + runs[id]};
  }]));
  const ctx = vm.createContext({ document, window, matchMedia,
    innerWidth:960, innerHeight:900, navigator:{userAgent:'fixture'}, runners:callbacks, fail:detail=>({status:'FAIL',detail}), Error });
  vm.runInContext("const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');\n"+ runner +
    "\nglobalThis.fixtureRunAll=runAll; globalThis.fixtureRunOne=runOne;",ctx);
  const keys=()=>Object.keys(ctx.noBuildLibs||{}).sort();
  const done=()=>body.dataset.labDone;
  const status=id=>sections.find(s=>s.dataset.demo===id).querySelector('[data-status]').value;
  return {ctx,media,runs,callbacks,keys,done,status,matrix,env,emit, all:()=>ctx.fixtureRunAll(), one:id=>ctx.fixtureRunOne(sections.find(s=>s.dataset.demo===id))};
}
test('run all reports two results and the exact observed environment',async()=>{
  const f=fixture(); await f.all(); assert.deepEqual(f.keys(),['a','b']); assert.equal(f.done(),'true');
  assert.match(f.env.textContent,/960×900, light, reduced motion off, fixture/);
});
test('same environment single rerun retains the other compatible observation',async()=>{
  const f=fixture(); await f.all(); await f.one('a'); assert.deepEqual(f.keys(),['a','b']);
  assert.equal(f.done(),'true'); assert.deepEqual(f.runs,{a:2,b:1});
});
for(const [name,change] of [['viewport',f=>{f.ctx.innerWidth=390;}],['height',f=>{f.ctx.innerHeight=800;}],['theme',f=>{f.media.dark=true;}],['reduced motion',f=>{f.media.reduce=true;}]]) {
  test(name+': one rerun cannot republish the other old observation',async()=>{
    const f=fixture(); await f.all(); change(f); await f.one('a');
    assert.deepEqual(f.keys(),['a']); assert.equal(f.done(),undefined); assert.equal(f.status('b'),'NOT RUN');
    assert.equal(f.matrix.children[1].children[2].textContent,'NOT RUN');
    await f.one('b'); assert.deepEqual(f.keys(),['a','b']); assert.equal(f.done(),'true');
  });
}
test('conditions changing during the demo prevent evidence publication; full rerun repairs',async()=>{
  const f=fixture(); await f.all();
  f.callbacks.set('a',async()=>{f.media.dark=true; return {status:'PASS',detail:'mixed environment'};});
  await f.one('a'); assert.deepEqual(f.keys(),[]); assert.equal(f.done(),undefined);
  assert.equal(f.status('a'),'NOT RUN'); assert.equal(f.status('b'),'NOT RUN');
  f.callbacks.set('a',async()=>({status:'PASS',detail:'new coherent observation'})); await f.all();
  assert.deepEqual(f.keys(),['a','b']); assert.equal(f.done(),'true');
});
test('failed and blocked results are still evidence when made under the same condition',async()=>{
  const f=fixture();
  f.callbacks.set('a',async()=>({status:'FAIL',detail:'fixture fail'}));
  f.callbacks.set('b',async()=>({status:'BLOCKED',detail:'fixture unavailable'})); await f.all();
  assert.equal(f.ctx.noBuildLibs.a.status,'FAIL'); assert.equal(f.ctx.noBuildLibs.b.status,'BLOCKED');
  assert.equal(f.done(),'true');
});
test('no second run is accepted and no result is advertised during an active run',async()=>{
 const f=fixture(); await f.all();
 let resume; f.callbacks.set('a',()=>new Promise(r=>{resume=r;}));
 const pending=f.one('a'); assert.deepEqual(f.keys(),[]); assert.equal(f.done(),undefined);
 assert.equal(await f.one('b'),null);
 resume({status:'PASS',detail:'completed'}); await pending;
 assert.deepEqual(f.keys(),['a','b']); assert.equal(f.done(),'true');
});

for (const [name, change, signal, expected] of [
  ['width', f => { f.ctx.innerWidth = 390; }, 'resize', /390×900/],
  ['height', f => { f.ctx.innerHeight = 800; }, 'resize', /960×800/],
  ['theme', f => { f.media.dark = true; }, 'dark', /dark/],
  ['reduced motion', f => { f.media.reduce = true; }, 'reduce', /reduced motion on/],
]) {
  test(name + ': an idle change invalidates the last matrix without rerunning a demo', async () => {
    const f = fixture();
    await f.all();
    change(f);
    f.emit(signal);
    assert.deepEqual(f.keys(), []);
    assert.equal(f.done(), undefined);
    assert.equal(f.status('a'), 'NOT RUN');
    assert.equal(f.status('b'), 'NOT RUN');
    assert.equal(f.matrix.children[0].children[2].textContent, 'NOT RUN');
    assert.equal(f.matrix.children[1].children[2].textContent, 'NOT RUN');
    assert.match(f.env.textContent, expected);
    assert.deepEqual(f.runs, {a:1,b:1});
    await f.one('a');
    assert.deepEqual(f.keys(), ['a']);
    assert.equal(f.done(), undefined);
    await f.one('b');
    assert.deepEqual(f.keys(), ['a','b']);
    assert.equal(f.done(), 'true');
  });
}
test('idle resize event without a condition change retains both observations', async () => {
  const f = fixture();
  await f.all();
  f.emit('resize');
  assert.deepEqual(f.keys(), ['a','b']);
  assert.equal(f.done(), 'true');
  assert.deepEqual(f.runs, {a:1,b:1});
});
test('an environment change signal during a running demo does not publish early', async () => {
  const f = fixture();
  await f.all();
  let resume;
  f.callbacks.set('a', () => new Promise(r => { resume = r; }));
  const pending = f.one('a');
  f.media.dark = true;
  f.emit('dark');
  assert.deepEqual(f.keys(), []);
  assert.equal(f.done(), undefined);
  assert.equal(await f.one('b'), null);
  resume({status:'PASS',detail:'mixed environment'});
  await pending;
  assert.deepEqual(f.keys(), []);
  assert.equal(f.done(), undefined);
});
