/** The Before and After pickers of the Compare view (no DOM here, so the source is read). */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const views = readFileSync(new URL('../src/collab/HistoryViews.tsx', import.meta.url), 'utf8');

describe('the Compare version pickers', () => {
  it('are one picker drawn for both sides, which keeps a long label on one line', () => {
    const pickers = views.match(/<SelectInput\b[\s\S]*?\n\s*\/>/g) ?? [];
    assert.equal(pickers.length, 1, 'one SelectInput, drawn for Before and for After');
    assert.match(views, /\(\['before', 'after'\] as const\)\.map\(\(side\) =>/);
    assert.match(pickers[0]!, /\btruncate\b/);
    assert.match(pickers[0]!, /label: versionLabel\(version, viewerId\)/);
  });
});
