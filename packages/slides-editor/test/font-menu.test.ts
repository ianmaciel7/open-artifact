import assert from 'node:assert/strict';
import { it } from 'node:test';
import { GOOGLE_FONTS, googleFontHref, loadMenuFonts, matchesFontMenuQuery } from '../src/lib/fonts.ts';

it('uses normalized family matching without changing the curated Slides choices', () => {
  assert.equal(GOOGLE_FONTS.length, 17);
  assert.equal(matchesFontMenuQuery('Open Sans', 'ópen sans'), true);
  assert.equal(matchesFontMenuQuery('Open Sans', 'sans'), true);
  assert.equal(matchesFontMenuQuery('Open Sans', 'inter'), false);
});

it('preserves authored font links and retries a failed menu preview without duplicating other links', () => {
  class Link extends EventTarget {
    rel = '';
    href = '';
    private readonly active: Set<Link>;
    constructor(active: Set<Link>) { super(); this.active = active; }
    remove() { this.active.delete(this); }
  }
  const active = new Set<Link>();
  const authored = new Link(active);
  authored.rel = 'stylesheet';
  authored.href = googleFontHref(GOOGLE_FONTS[0]!);
  active.add(authored);
  const doc = {
    createElement: () => new Link(active),
    head: { querySelectorAll: () => [...active], appendChild: (link: Link) => active.add(link) },
  } as unknown as Document;
  loadMenuFonts(doc);
  loadMenuFonts(doc);
  assert.equal(active.size, 17);
  const failing = [...active][1]!;
  failing.dispatchEvent(new Event('error'));
  assert.equal(active.size, 16);
  loadMenuFonts(doc);
  assert.equal(active.size, 17);
  assert.ok(active.has(authored));
  assert.ok(!active.has(failing));
});
