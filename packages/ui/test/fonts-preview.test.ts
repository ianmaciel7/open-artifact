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
  const fonts = Object.assign(new Set<{ family: string; status: string }>(), { addEventListener() {}, removeEventListener() {} });
  // Nothing renders unless a test says so.
  const canvas = { getContext: () => ({ font: '', measureText: () => ({ width: 1 }) }) };
  const d = { links, fonts, createElement: (tag?: string): unknown => (tag === 'canvas' ? canvas : new Link()),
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

/** A document whose canvas renders installed families, and previewed ones while their link is in. */
function rendering(installed: Set<string>, withFontSet = true) {
  const d = setup();
  const renders = (font: string) => {
    // CSS matches family names without regard to case.
    const family = /"(.+)"/.exec(font)?.[1]?.toLowerCase();
    return family !== undefined && [...installed, ...live(d).map((l) => l.dataset.fontPreview)].some((f) => f?.toLowerCase() === family);
  };
  d.createElement = (tag?: string) => (tag === 'canvas'
    ? { getContext: () => ({ font: '', measureText() { return { width: renders(this.font) ? 2 : 1 }; } }) }
    : new Link());
  if (!withFontSet) Object.defineProperty(d, 'fonts', { value: undefined });
  return d;
}
test('an installed family stays installed after its Google preview', () => fixture(() => {
 const a=rendering(new Set(['Ubuntu'])); use(a);
 ensureFontPreview('Ubuntu'); add(a,'Ubuntu');
 assert.deepEqual(detectInstalledFonts(['Ubuntu']),['Ubuntu']);
}));
test('without FontFaceSet, a local family survives an active preview', () => fixture(() => {
 const a=rendering(new Set(['Arial']),false); use(a);
 ensureFontPreview('Arial'); ensureFontStylesheet(asDoc(a),'/again.css','Arial');
 assert.deepEqual(detectInstalledFonts(['Arial']),['Arial']);
}));
test('a family that only renders because of its preview stays excluded', () => fixture(() => {
 const a=rendering(new Set()); use(a);
 ensureFontPreview('Ubuntu Mono'); add(a,'Ubuntu Mono');
 assert.deepEqual(detectInstalledFonts(['Ubuntu Mono']),[]);
}));
test('a full face loaded before the preview is not remembered as a local install', () => fixture(() => {
 const a=rendering(new Set(['Ubuntu'])); use(a); const full=add(a,'Ubuntu');
 ensureFontPreview('Ubuntu'); add(a,'Ubuntu');
 a.fonts.delete(full);
 assert.deepEqual(detectInstalledFonts(['Ubuntu']),[]);
}));
test('local availability is measured again once the preview ends', () => fixture(() => {
 const installed=new Set(['Ubuntu']); const a=rendering(installed); use(a);
 ensureFontPreview('Ubuntu');
 assert.deepEqual(detectInstalledFonts(['Ubuntu']),['Ubuntu']);
 installed.delete('Ubuntu'); live(a)[0].remove();
 assert.deepEqual(detectInstalledFonts(['Ubuntu']),[]);
 ensureFontPreview('Ubuntu');
 assert.deepEqual(detectInstalledFonts(['Ubuntu']),[]);
}));

/** What Chrome does when any sheet with @font-face is removed: CSS faces come back as new objects. */
function recreate(d: ReturnType<typeof setup>) {
  const faces = [...d.fonts].map((face) => ({ ...face }));
  d.fonts.clear();
  for (const face of faces) d.fonts.add(face);
}
const full = 'U+0-10FFFF';
const face = (d: ReturnType<typeof setup>, family: string, weight: string, unicodeRange = full) => {
  const added = { family, status: 'loaded', style: 'normal', weight, stretch: 'normal', unicodeRange };
  d.fonts.add(added);
  return added;
};
test('a face loaded before the preview is still listed after its object is recreated', () => fixture(() => {
 const a=setup(); use(a); face(a,'Brand','normal'); face(a,'Ranged','400','U+0-FF');
 ensureFontPreview('Brand'); ensureFontPreview('Ranged');
 face(a,'Brand','400'); face(a,'Ranged','400');
 recreate(a);
 assert.deepEqual(detectInstalledFonts([]),['Brand','Ranged']);
}));
test('a removed face is not replaced by the recreated preview face', () => fixture(() => {
 const a=setup(); use(a); const mine=face(a,'Brand','normal'); const same=face(a,'Exact','400');
 ensureFontPreview('Brand'); ensureFontPreview('Exact'); face(a,'Brand','400'); face(a,'Exact','400');
 a.fonts.delete(mine); a.fonts.delete(same); recreate(a);
 assert.deepEqual(detectInstalledFonts([]),[]);
}));
