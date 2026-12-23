import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureFontPreview, ensureFontStylesheet, detectInstalledFonts } from '../src/fonts.ts';

class Link extends EventTarget {
  dataset: Record<string,string> = {};
  isConnected = false;
  remove() { this.isConnected = false; }
}
function setup() {
  const links: Link[] = [];
  const fonts = new Set<{ family: string; status: string }>();
  const d = { links, fonts, createElement: () => new Link(),
    head: { appendChild(link: Link) { link.isConnected = true; links.push(link); } } };
  return d;
}
const use = (d: ReturnType<typeof setup>) => Object.defineProperty(globalThis, 'document', { configurable: true, value: d });
const live = (d: ReturnType<typeof setup>) => d.links.filter(l => l.isConnected);
const add = (d: ReturnType<typeof setup>, family: string) => {
  const face = {family, status: 'loaded'}; d.fonts.add(face); return face;
};
const asDoc = (d: ReturnType<typeof setup>) => d as unknown as Document;
function fixture(fn: () => void) {
 const old = Object.getOwnPropertyDescriptor(globalThis,'document');
 try { fn(); } finally { if (old) Object.defineProperty(globalThis,'document',old); else Reflect.deleteProperty(globalThis,'document'); }
}
test('preview subset in A cannot hide loaded full font in B', () => fixture(() => {
 const a=setup(), b=setup();
 use(a); ensureFontPreview('Example'); add(a,'Example'); assert.deepEqual(detectInstalledFonts([]),[]);
 use(b); add(b,'Example'); assert.deepEqual(detectInstalledFonts([]),['Example']);
}));
test('already loaded face survives a subsequent preview, but not removal', () => fixture(() => {
 const a=setup(); use(a); const full=add(a,'Already');
 ensureFontPreview('Already'); add(a,'Already'); assert.deepEqual(detectInstalledFonts([]),['Already']);
 a.fonts.delete(full); assert.deepEqual(detectInstalledFonts([]),[]); assert.equal(live(a).length,1);
}));
test('stylesheet load alone does not remove preview or claim full glyph coverage', () => fixture(() => {
 const a=setup(); use(a); ensureFontPreview('Later'); add(a,'Later');
 ensureFontStylesheet(asDoc(a),'/full.css'); a.links[1].dispatchEvent(new Event('load'));
 add(a,'Later'); assert.equal(live(a).length,2); assert.deepEqual(detectInstalledFonts([]),[]);
}));
test('failure, retry, duplicate and disconnected predecessor are distinct', () => fixture(() => {
 const a=setup(); use(a); ensureFontPreview('Retry'); const first=a.links[0];
 first.dispatchEvent(new Event('error')); assert.equal(live(a).length,0);
 ensureFontPreview('Retry'); ensureFontPreview('Retry'); assert.equal(live(a).length,1);
 const second=live(a)[0]; second.remove(); ensureFontPreview('Retry'); assert.equal(live(a).length,1);
 second.dispatchEvent(new Event('error')); ensureFontPreview('Retry'); assert.equal(live(a).length,1);
}));
test('multiple preview links and different families remain independent', () => fixture(() => {
 const a=setup(); use(a); ensureFontStylesheet(asDoc(a),'/one.css','Multi');
 ensureFontStylesheet(asDoc(a),'/two.css','Multi'); ensureFontStylesheet(asDoc(a),'/other.css','Other');
 add(a,'Multi'); add(a,'Other'); assert.deepEqual(detectInstalledFonts([]),[]);
 a.links[0].dispatchEvent(new Event('error')); assert.deepEqual(detectInstalledFonts([]),[]);
 a.fonts.clear(); a.links[1].dispatchEvent(new Event('error')); add(a,'Multi'); add(a,'Other');
 assert.deepEqual(detectInstalledFonts([]),['Multi']);
}));
