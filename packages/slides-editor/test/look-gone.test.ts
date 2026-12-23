/**
 * The Theme panel's Looks list when the deck wears a look that no installed
 * design system offers any more (its system was removed, or its copy is
 * missing): the look is called out, and the list keeps a tab stop.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storeSystems, useDesignSystems } from '../src/services/design-systems.ts';
import { ORIGINAL_LOOK, lookGone, lookTabStop } from '../src/services/theme/restyle.ts';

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
});
