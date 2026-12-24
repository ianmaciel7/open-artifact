/** The Theme tab's line for an installed copy, and whether it offers Sync. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { confirmationStands, copyStatusLine, copyStatusView, latestRequest } from '../src/lib/design-systems.ts';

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

describe('Copy status view (line plus the last error)', () => {
  const behind = { state: 'behind', changed: 2, removed: 0 };
  const held = { state: 'behind', changed: 2, removed: 0, invalid: ['tokens.json'] };

  it('says the conflict while Sync is still offered', () => {
    assert.deepEqual(copyStatusView(behind, 'conflict'), { text: 'The source changed since it was checked. Sync again to check it.', canSync: true });
  });

  it('a held source after a conflict shows the held line, not "Sync again", with no Sync', () => {
    assert.deepEqual(copyStatusView(held, 'conflict'), { text: 'tokens.json does not parse in the source, so Sync waits for it', canSync: false });
    assert.deepEqual(copyStatusView({ state: 'current', changed: 0, removed: 0 }, 'conflict'), { text: 'Up to date', canSync: false });
  });

  it('says the other errors over the line, and the line when there is none', () => {
    assert.deepEqual(copyStatusView(held, 'check'), { text: 'Could not check the source.', canSync: false });
    assert.deepEqual(copyStatusView(behind, 'sync'), { text: 'Could not sync this copy.', canSync: true });
    assert.deepEqual(copyStatusView(held, ''), copyStatusLine(held));
  });
});

describe('Latest request gate', () => {
  it('drops an older answer that arrives after a newer one', async () => {
    const begin = latestRequest();
    let release!: (v: string) => void;
    const older = new Promise<string>(r => { release = r; });
    const applied: string[] = [];
    const run = (answer: Promise<string>) => { const current = begin(); return answer.then(v => { if (current()) applied.push(v); }); };
    const first = run(older); // the older check: the source still parsed
    await run(Promise.resolve('held')); // the newer check answers first
    release('behind');
    await first;
    assert.deepEqual(applied, ['held']);
  });

  it('applies each answer when requests do not overlap', async () => {
    const begin = latestRequest();
    const a = begin();
    assert.equal(a(), true);
    const b = begin();
    assert.equal(a(), false);
    assert.equal(b(), true);
  });
});

describe('Sync confirmation against the newest check', () => {
  const asked = { state: 'behind', changed: 2, removed: 0, sourceToken: 'old' };

  it('stands while the newest check still offers Sync for the same source', () => {
    assert.equal(confirmationStands(asked, asked), true);
    assert.equal(confirmationStands(asked, { ...asked, removed: 1 }), true);
  });

  it('closes when a focus check finds the source held, with a new token', () => {
    assert.equal(confirmationStands(asked, { state: 'behind', changed: 2, removed: 0, invalid: ['tokens.json'], sourceToken: 'new' }), false);
  });

  it('closes when the source changed since the dialog asked, even if Sync is still offered', () => {
    assert.equal(confirmationStands(asked, { ...asked, sourceToken: 'new' }), false);
  });

  it('closes when the newest check is held or no longer behind, whatever its token', () => {
    assert.equal(confirmationStands(asked, { ...asked, invalid: ['tokens.json'] }), false);
    assert.equal(confirmationStands(asked, { state: 'current', changed: 0, removed: 0, sourceToken: 'old' }), false);
    assert.equal(confirmationStands(asked, null), false);
  });
});
