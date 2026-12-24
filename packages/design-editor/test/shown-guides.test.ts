import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultColumns, shownGuides } from '../src/lib/shown-guides.ts';

const rows = { kind: 'rows', hidden: true } as const;
const grid = { kind: 'grid', size: 8 } as const;

describe('the guides drawn over an artboard', () => {
  it('are its own that are on', () => {
    assert.deepEqual(shownGuides({ w: 390, guides: [rows, grid] }, false), [grid]);
    assert.deepEqual(shownGuides({ w: 390 }, false), []);
  });

  it('are all of its own while every grid is shown, one turned off too, and its entry is left as it was', () => {
    const entry = { w: 390, guides: [{ ...rows }, { ...grid }] };
    const before = structuredClone(entry);
    assert.deepEqual(shownGuides(entry, true), [rows, grid]);
    assert.deepEqual(entry, before);
  });

  it('are columns for its width where it has none, and nothing on a loose element', () => {
    assert.deepEqual([390, 768, 1440].map((w) => shownGuides({ w }, true)[0]!.count), [4, 8, 12]);
    assert.deepEqual(shownGuides({ w: 1024, guides: [] }, true), [defaultColumns(1024)]);
    assert.deepEqual(shownGuides({ w: 390, frameless: true }, true), []);
  });

  it('are columns that can be seen at any width an artboard has, from the smallest', () => {
    for (const w of [40, 64, 80, 81, 200, 319, 320, 390, 599, 600, 1023, 1024]) {
      const { count, gutter, margin } = defaultColumns(w) as { count: number; gutter: number; margin: number };
      assert.ok((w - 2 * margin - (count - 1) * gutter) / count >= w / 20, `${w} px wide`);
    }
  });
});
