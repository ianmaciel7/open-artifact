import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FilmEngine} from '../src/engine/film-engine.ts';
import {useFilm} from '../src/stores/film.ts';
import {startSession} from '../src/host/session.ts';
import {filmSource,startLiveFilm} from '../src/host/live-film.ts';
const initial='window.CUT = kit.scenes();';
const edited='window.CUT = kit.scenes(); // updated';
const win:any=new EventTarget(); const doc:any=new EventTarget(); const loc=new URL('https://example.invalid/fixture');
const storage={getItem:()=>null, setItem:()=>{}, removeItem:()=>{}, length:0, key:()=>null};
Object.assign(win,{parent:win,top:win,location:loc,document:doc,localStorage:storage,sessionStorage:storage});
Object.assign(doc,{visibilityState:'visible'});
Object.assign(globalThis,{window:win,document:doc,location:loc,localStorage:storage,sessionStorage:storage,cancelAnimationFrame:()=>{},requestAnimationFrame:()=>{throw new Error('no playback in fixture');},fetch:()=>{throw new Error('no network in fixture');}});
const later=()=>{let resolve:any;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
async function settle(){for(let i=0;i<100;i++)await Promise.resolve();}
function clock(){
 let now=0,next=0;const q=new Map<number,{at:number,f:()=>void}>(); const old={setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout,now:Date.now};
 globalThis.setTimeout=((f:()=>void,ms=0)=>{let id=++next;q.set(id,{at:now+ms,f});return id}) as any;
 globalThis.clearTimeout=((id:number)=>q.delete(id)) as any;
 Date.now=()=>now;
 return {now:()=>now,async to(t:number){for(;;){const d=[...q].filter(([,x])=>x.at<=t).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];if(!d)break;now=d[1].at;q.delete(d[0]);d[1].f();await settle();}now=t;await settle();},restore(){Object.assign(globalThis,{setTimeout:old.setTimeout,clearTimeout:old.clearTimeout});Date.now=old.now;},q};
}
async function fixture(){
 const clk=clock(), gate=later(), listeners=new Set<(event:any)=>void>();
 let writes=0,reads=0;const db={
  get:async()=>{reads++;await gate.promise;return null},
  list:async(collection:string)=>{reads++;await gate.promise;return collection==='film'?[{path:'film/script',data:{code:initial}},{path:'film/meta',data:{v:1,title:'Fixture'}}]:[]},
  write:async()=>{writes++;throw new Error('fixture must not publish')},
  onChange:(fn:(event:any)=>void)=>{listeners.add(fn);return()=>listeners.delete(fn)}
 };
 win.openartifacts={version:'fixture',use:async(name:string)=>name==='user'?{me:async()=>({id:'fictional',name:'Fixture',role:'viewer'})}:name==='db'?db:null};
 const s=await startSession(); assert.equal(s.canEdit,false);
 const stop=startLiveFilm();
 const engine=new FilmEngine({runtime:'',source:filmSource,assets:{bytes:async()=>{throw new Error('unexpected asset read')},url:()=>null}});
 const loads:{at:number,script:string}[]=[];engine.onFilmLoad(({stageFilm})=>loads.push({at:clk.now(),script:stageFilm.script}));
 engine.start();assert.equal(filmSource.loaded(),false);
 return {clk,loads,engine,reads:()=>reads,writes:()=>writes,async open(){await clk.to(100);gate.resolve();await settle();assert.equal(filmSource.loaded(),true);},async change(t:number,script:string){await clk.to(t);for(const fn of listeners)fn({changes:{'film/script':{code:script}}});await settle();},async close(){engine.dispose();stop();await settle();clk.restore();assert.equal(listeners.size,0);assert.equal(writes,0);}};
}
test('first asynchronous live-store snapshot uses actual decode/StageFilm and unchanged later edit debounce',async()=>{
 const f=await fixture();try{
   assert.equal(f.loads.length,0);
   await f.open();
   assert.equal(f.loads.length,0,'timer remains asynchronous');
   await f.clk.to(100);
   assert.deepEqual(f.loads,[{at:100,script:initial}]);
   assert.equal(useFilm.getState().hasScript,true);
   await f.clk.to(350);
   assert.deepEqual(f.loads,[{at:100,script:initial}]);
   assert.equal(f.engine.stageFilm?.script,initial);assert.equal(f.engine.stage.live,false,'no browser frame attached');
   await f.change(400,edited);
   await f.change(450,edited+' // last');
   await f.clk.to(699);assert.equal(f.loads.length,1);
   await f.clk.to(700);assert.deepEqual(f.loads.at(-1),{at:700,script:edited+' // last'});
   assert.equal(f.engine.stageFilm?.script,edited+' // last');
   assert.equal(f.writes(),0);
 }finally{await f.close();}
});
