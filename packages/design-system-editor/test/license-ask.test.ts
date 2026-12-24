/**
 * The question a font upload asks before it takes in a WOFF2 file, whose
 * licence cannot be read (issue #34, the owner's decision of 24/12): only the
 * person's yes adds the font, and a question closed or replaced counts as no.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { licenseAsk, licenseQuestionText } from '../src/lib/license-ask.ts';

describe('the licence question of a font upload (issue #34)', () => {
  it('waits for the person and resolves with their answer', async () => {
    const ask = licenseAsk();
    let changes = 0;
    ask.subscribe(() => changes++);
    const yes = ask.ask(['Brand.woff2']);
    const first = ask.current()!;
    assert.deepEqual(first.names, ['Brand.woff2']);
    ask.answer(first.id, true);
    assert.equal(await yes, true);
    assert.equal(ask.current(), null);
    const no = ask.ask(['Brand.woff2']);
    ask.answer(ask.current()!.id, false);
    assert.equal(await no, false);
    assert.equal(changes, 4);
  });

  it('answers an open question "no" when a newer one replaces it, and ignores an answer with none open', async () => {
    const ask = licenseAsk();
    const first = ask.ask(['A.woff2']);
    const firstId = ask.current()!.id;
    const second = ask.ask(['B.woff2']);
    assert.equal(await first, false);
    assert.deepEqual(ask.current()!.names, ['B.woff2']);
    ask.answer(ask.current()!.id, true);
    assert.equal(await second, true);
    ask.answer(firstId, true);
    assert.equal(ask.current(), null);
  });

  it('ignores a late answer that names an earlier question', async () => {
    const ask = licenseAsk();
    void ask.ask(['A.woff2']);
    const stale = ask.current()!.id;
    const second = ask.ask(['B.woff2']);
    ask.answer(stale, true);
    assert.deepEqual(ask.current()!.names, ['B.woff2']);
    ask.answer(stale, false);
    assert.deepEqual(ask.current()!.names, ['B.woff2']);
    ask.answer(ask.current()!.id, false);
    assert.equal(await second, false);
  });

  it('says that the licence stays unknown and names every file', () => {
    const one = licenseQuestionText(['Brand.woff2']);
    assert.match(one.title, /Brand\.woff2/);
    assert.match(one.description, /stays marked unknown/);
    assert.match(one.description, /embed/);
    const many = licenseQuestionText(['A.woff2', 'B.woff2']);
    assert.match(many.title, /2 fonts/);
    assert.match(many.description, /A\.woff2, B\.woff2/);
  });
});
