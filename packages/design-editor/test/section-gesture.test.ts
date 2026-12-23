import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_SECTION_SIZE, MIN_SECTION_SIZE, type DesignSection } from '@openartifactsai/design-core';
import { followSectionGesture, releasedSectionEdit, sectionGestureKey, type SectionGesture } from '../src/lib/section-gesture.ts';

const item: DesignSection = { title: 'Flow', x: 100, y: 50, w: 400, h: 300 };
const gesture = (kind: SectionGesture['kind'], zoom = 1): SectionGesture => ({
  id: 's1', kind, pointer: 1, x: 10, y: 10, worldX: 0, worldY: 0, zoom, started: false, item,
});

describe('section drag gestures', () => {
  it('starts only once the pointer has moved 4 px', () => {
    const g = gesture('move');
    assert.equal(followSectionGesture(g, 12, 11), null);
    assert.equal(g.started, false);
    assert.deepEqual(followSectionGesture(g, 14, 10), { dx: 4, dy: 0 });
    assert.equal(g.started, true);
    // Once started, a smaller offset still follows the pointer.
    assert.deepEqual(followSectionGesture(g, 11, 10), { dx: 1, dy: 0 });
  });

  it('moves by the pointer offset in world units, and resizes within the limits', () => {
    const move = gesture('move', 2);
    followSectionGesture(move, 30, 50);
    assert.deepEqual(releasedSectionEdit(move, 30, 50), { kind: 'move', id: 's1', dx: 10, dy: 20 });

    const resize = gesture('resize');
    followSectionGesture(resize, 60, 10);
    assert.deepEqual(releasedSectionEdit(resize, 60, 10), { kind: 'resize', id: 's1', w: 450, h: 300 });
    const shrink = gesture('resize');
    followSectionGesture(shrink, -1000, -1000);
    assert.deepEqual(releasedSectionEdit(shrink, -1000, -1000), { kind: 'resize', id: 's1', w: MIN_SECTION_SIZE, h: MIN_SECTION_SIZE });
    const grow = gesture('resize', 0.001);
    followSectionGesture(grow, 1000, 1000);
    assert.deepEqual(releasedSectionEdit(grow, 1000, 1000), { kind: 'resize', id: 's1', w: MAX_SECTION_SIZE, h: MAX_SECTION_SIZE });
  });

  it('makes no edit for a press that never started, or that ends where it began', () => {
    const press = gesture('move');
    assert.equal(releasedSectionEdit(press, 40, 40), null);
    const back = gesture('move');
    followSectionGesture(back, 40, 40);
    assert.equal(releasedSectionEdit(back, 10, 10), null);
    const sameSize = gesture('resize');
    followSectionGesture(sameSize, -1000, 10);
    assert.equal(releasedSectionEdit({ ...sameSize, item: { ...item, w: MIN_SECTION_SIZE } }, -1000, 10), null);
  });

  it('Escape cancels a running move or resize, so the release that follows edits nothing', () => {
    for (const kind of ['move', 'resize'] as const) {
      const g = gesture(kind);
      followSectionGesture(g, 80, 90);
      assert.equal(sectionGestureKey(g, { type: 'keydown', key: 'Escape' }), 'cancel');
    }
  });

  it('Escape drops a press that has not started, without taking the key from the canvas', () => {
    const g = gesture('move');
    followSectionGesture(g, 11, 11);
    assert.equal(sectionGestureKey(g, { type: 'keydown', key: 'Escape' }), 'drop');
  });

  it('leaves other keys, key-ups, compositions and an idle handle alone', () => {
    const g = gesture('move');
    followSectionGesture(g, 80, 90);
    assert.equal(sectionGestureKey(g, { type: 'keydown', key: 'Enter' }), 'ignore');
    assert.equal(sectionGestureKey(g, { type: 'keyup', key: 'Escape' }), 'ignore');
    assert.equal(sectionGestureKey(g, { type: 'keydown', key: 'Escape', isComposing: true }), 'ignore');
    assert.equal(sectionGestureKey(g, { type: 'keydown', key: 'Escape', keyCode: 229 }), 'ignore');
    assert.equal(sectionGestureKey(null, { type: 'keydown', key: 'Escape' }), 'ignore');
  });
});
