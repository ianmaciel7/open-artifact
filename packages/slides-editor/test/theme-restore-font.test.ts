/**
 * The deck's own typeface through a look and back (#71): its file is known only to `faces` in `deck.json`, so a look
 * that drops the entry leaves "Original look" with nothing to load, and the deck in the look's typeface.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, beforeEach, describe, it } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import { LIMITS, type DeckFace } from '@openartifactsai/slides-core';

// The commands' toasts come from the ui package, whose components the test runner can't load.
const stub = `data:text/javascript,${encodeURIComponent('export const toast = { add() {} }; export const cn = () => "";')}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let theme: typeof import('../src/services/theme/theme.ts');
let systems: typeof import('../src/services/design-systems.ts');
let deck: typeof import('../src/state/deck.ts');

before(async () => {
  systems = await import('../src/services/design-systems.ts');
  theme = await import('../src/services/theme/theme.ts');
  deck = await import('../src/state/deck.ts');
});

const OWN: DeckFace = { family: 'Harbor Serif', src: '/_blob/0123456789abcdef0123456789abcdef' };
const STACK = '"Harbor Serif", serif';

const brand = (family: string) => ({
  name: family,
  color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'background', value: '#fff8ec' }, { name: 'text', value: '#3a1d00' }, { name: 'accent', value: '#c2410c' }] },
  type: {
    fonts: [],
    families: { main: `${family}, sans-serif` },
    groups: [{ name: 'All', family: 'main', styles: [{ name: 'h1', fontSize: '64px' }, { name: 'body', fontSize: '24px' }] }],
  },
});

function load(faces: Record<string, DeckFace>, html: string): void {
  deck.useDeck.getState().load({
    title: 'Deck',
    readOnly: false,
    index: { text: JSON.stringify({ v: 5, lists: 'css', title: 'Deck', order: ['s1'], faces }), hash: 'h' },
    slides: { s1: { text: html, hash: 's' } },
  });
}

const html = (title: string, body: string): string =>
  `<section id="s1" style="background:#ffffff;color:#111111;font-family:${body.replaceAll('"', "'")}"><h1 style="font-family:${title.replaceAll('"', "'")}">Title</h1><p style="color:#2563eb">Body</p></section>`;
const slide = () => deck.useDeck.getState().slides.s1!.slide;
const faces = () => deck.useDeck.getState().index.faces;

describe('theme: the deck’s own typeface through a look and back', () => {
  beforeEach(() => {
    systems.useDesignSystems.setState({
      loaded: true,
      systems: [['one', 'Manrope'], ['two', 'Inter']].map(([namespace, family]) => systems.systemFromTokens({ namespace: namespace!, title: namespace! }, normalizeTokens(brand(family!)).tokens)),
    });
    load({ 'harbor-serif': OWN }, html(STACK, STACK));
  });

  it('comes back with Original look, after one look or several', () => {
    const before = slide();
    assert.equal(theme.applyLook('one/light'), true);
    assert.match(slide().style['font-family']!, /Manrope/);
    assert.equal(theme.applyLook('two/light'), true);
    assert.equal(theme.applyLook(''), true);
    assert.deepEqual(slide(), before);
    assert.deepEqual(faces(), { 'harbor-serif': OWN });
  });

  it('comes back also when the body font was changed while the deck wore the look', () => {
    theme.applyLook('one/light');
    theme.setDeckFamily('body', 'Arial');
    theme.applyLook('');
    assert.match(slide().style['font-family']!, /Harbor Serif/);
  });

  it('gives up its place when the typefaces in use need all of them', () => {
    const used = Object.fromEntries(Array.from({ length: LIMITS.faces - 1 }, (_, i) => [`used-${i}`, { family: `Used ${'ABCDEF'[i]}`, src: `/_blob/${String(i).repeat(32)}` }]));
    const extra = Object.values(used).map((f) => `<h2 style="font-family:'${f.family}', serif">x</h2><p style="font-family:'${f.family}', serif">x</p>`).join('');
    load({ 'harbor-serif': OWN, ...used }, html(STACK, STACK).replace('</section>', `${extra}${'<p>More</p>'.repeat(8)}</section>`));
    assert.equal(theme.applyLook('one/light'), true);
    assert.match(slide().style['font-family']!, /Manrope/);
    assert.deepEqual(Object.keys(faces()).sort(), [...Object.keys(used), 'manrope'].sort());
  });

  it('is not kept when neither the slides nor the original look name it', () => {
    load({ 'harbor-serif': OWN, lora: { family: 'Lora', src: '/_blob/ffffffffffffffffffffffffffffffff' } }, html(STACK, STACK));
    theme.applyLook('one/light');
    assert.deepEqual(Object.keys(faces()).sort(), ['harbor-serif', 'manrope']);
  });
});
