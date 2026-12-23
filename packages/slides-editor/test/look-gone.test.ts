/**
 * The Theme panel's Looks list when the deck wears a look that no installed
 * design system offers any more (its system was removed, or its copy is
 * missing): the look is called out, and the list keeps a tab stop.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storeSystems, useDesignSystems } from '../src/services/design-systems.ts';
import { ORIGINAL_LOOK, lookGone, lookTabStop, recentLooks, type LookEntry } from '../src/services/theme/restyle.ts';

describe('theme: a look whose system is gone', () => {
  it('is called out only when the deck wears a system look the list does not show', () => {
    assert.equal(lookGone(['', 'brand/light', 'brand/dark'], 'brand/dark', true), false);
    assert.equal(lookGone(['', 'other/light'], 'brand/dark', true), true);
    assert.equal(lookGone([], 'brand/dark', true), true);
    // The deck's own look is never "gone", shown or not.
    assert.equal(lookGone(['brand/light'], ORIGINAL_LOOK, true), false);
  });

  it('is not called out while the installed systems are still being read', () => {
    // At page load the list is empty until every tokens.json is read: the
    // look is not gone yet, only not loaded.
    assert.equal(lookGone([''], 'brand/dark', false), false);
    assert.equal(lookGone([], 'brand/dark', false), false);
  });

  it('marks the installed systems loaded only once a read finished', () => {
    useDesignSystems.setState({ systems: [], loaded: false }, true);
    assert.equal(useDesignSystems.getState().loaded, false);
    storeSystems({ systems: [], missing: ['brand'] });
    assert.deepEqual(useDesignSystems.getState(), { systems: [], loaded: true });
  });

  it('keeps one tab stop in the list: the current look when shown, otherwise the first tile', () => {
    assert.equal(lookTabStop(['', 'brand/light', 'brand/dark'], 'brand/dark'), 'brand/dark');
    // Removed system: before, no tile could take focus with Tab.
    assert.equal(lookTabStop(['', 'other/light'], 'brand/dark'), '');
    // Never restyled (the original tile is hidden): the first system look, as before.
    assert.equal(lookTabStop(['brand/light', 'brand/dark'], ORIGINAL_LOOK), 'brand/light');
    assert.equal(lookTabStop([], 'brand/dark'), null);
  });

  // A recent look whose design system was removed can't be switched back to (applyLook finds nothing): it is shown
  // unavailable, with its reason, instead of a button that does nothing. Original look always stays available.
  const entry = (look: string): LookEntry => ({ look, title: look || 'Original look', colors: { background: '#fff' } });
  const ids = (looks: ReturnType<typeof recentLooks>) => looks.map((r) => [r.entry.look, r.available]);

  it('marks a recent look unavailable when its system was removed, while the current look is still offered', () => {
    const recent = [entry('brand/dark'), entry('old/light'), entry(ORIGINAL_LOOK)];
    assert.deepEqual(ids(recentLooks(recent, 'brand/dark', ['', 'brand/light', 'brand/dark'], true)), [['old/light', false], ['', true]]);
  });

  it('marks it unavailable when the current look is gone too, and keeps Original look and offered looks available', () => {
    const recent = [entry('brand/dark'), entry('old/light'), entry('other/light'), entry(ORIGINAL_LOOK)];
    assert.deepEqual(ids(recentLooks(recent, 'brand/dark', ['', 'other/light'], true)), [['old/light', false], ['other/light', true], ['', true]]);
  });

  it('says nothing is unavailable while the installed systems are still being read', () => {
    const recent = [entry('brand/dark'), entry('old/light')];
    assert.deepEqual(ids(recentLooks(recent, 'brand/dark', [''], false)), [['old/light', true]]);
  });

  it('leaves out the first (current) look and lists nothing without memory', () => {
    assert.deepEqual(ids(recentLooks([entry('a/y'), entry('a/x')], 'a/y', ['', 'a/x', 'a/y'], true)), [['a/x', true]]);
    assert.deepEqual(ids(recentLooks([entry('a/x'), entry('a/y')], 'a/y', ['', 'a/x', 'a/y'], true)), [], 'the current look is never listed as recent');
    assert.deepEqual(recentLooks(undefined, 'a/y', ['a/y'], true), []);
  });
});
