/** The Theme tab's line for an installed copy, and whether it offers Sync. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyStatusLine } from '../src/lib/design-systems.ts';

describe('Copy status line', () => {
  it('says the copy is behind and offers Sync when files changed', () => {
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 2, removed: 0 }), { text: 'Behind source', canSync: true });
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 1, removed: 2 }), { text: 'Behind source · 2 removed from source', canSync: true });
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 0, removed: 1 }), { text: '1 removed from source', canSync: false });
  });

  it('names the source file that does not parse and offers no Sync while it waits', () => {
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 2, removed: 0, invalid: ['tokens.json'] }), { text: 'tokens.json does not parse in the source, so Sync waits for it', canSync: false });
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 3, removed: 1, invalid: ['tokens.json', 'design-system.json'] }), {
      text: 'tokens.json, design-system.json do not parse in the source, so Sync waits for them · 1 removed from source',
      canSync: false,
    });
  });

  it('an empty invalid list holds nothing (a status from before it was reported)', () => {
    assert.deepEqual(copyStatusLine({ state: 'behind', changed: 1, removed: 0, invalid: [] }), { text: 'Behind source', canSync: true });
  });

  it('says the other states, with no Sync', () => {
    assert.deepEqual(copyStatusLine({ state: 'current', changed: 0, removed: 0 }), { text: 'Up to date', canSync: false });
    assert.deepEqual(copyStatusLine({ state: 'missing', changed: 0, removed: 0 }), { text: 'Installed copy missing', canSync: false });
    assert.deepEqual(copyStatusLine({ state: 'unavailable', changed: 0, removed: 0 }), { text: 'Source not found', canSync: false });
    assert.deepEqual(copyStatusLine(null), { text: 'Checking source…', canSync: false });
  });
});
