import test from 'node:test';
import assert from 'node:assert/strict';
import { addBoardPage, DEFAULT_BOARD_PAGE_ID, elementsForBoardPage, MAX_BOARD_PAGES, moveBoardPage, readBoardPages, renameBoardPage } from '../src/pages.ts';

test('legacy boards have an independent virtual default and do not require a store rewrite', () => {
  const legacy = readBoardPages(undefined)!;
  assert.deepEqual(legacy, { v: 1, pages: [{ id: DEFAULT_BOARD_PAGE_ID, title: 'Page 1' }] });
  assert.notStrictEqual(legacy.pages, readBoardPages(undefined)!.pages);
});

test('page metadata round-trips and mutations preserve page ids and input', () => {
  const legacy = readBoardPages(undefined)!;
  const added = addBoardPage(addBoardPage(legacy, 'p2', ' Notes '), 'p3', 'Sketches');
  const renamed = renameBoardPage(added, 'p2', 'Drafts');
  const moved = moveBoardPage(renamed, 'p3', null);
  assert.deepEqual(readBoardPages(JSON.parse(JSON.stringify(moved))), moved);
  assert.deepEqual(moved.pages.map((p) => [p.id, p.title]), [['p3', 'Sketches'], [DEFAULT_BOARD_PAGE_ID, 'Page 1'], ['p2', 'Drafts']]);
  assert.equal(legacy.pages.length, 1);
  assert.equal(added.pages[1]!.title, 'Notes');
  assert.strictEqual(moveBoardPage(moved, 'p3', 'missing'), moved);
  assert.strictEqual(renameBoardPage(moved, 'p2', ' '), moved);
});

test('invalid metadata and future versions fail without silently using defaults', () => {
  const defaultPage = { id: DEFAULT_BOARD_PAGE_ID, title: 'Page 1' };
  for (const value of [null, { v: 2, pages: [defaultPage] }, { v: 1, pages: [] }, { v: 1, pages: [defaultPage, defaultPage] }, { v: 1, pages: [{ id: 'other', title: 'Other' }] }, { v: 1, pages: [defaultPage, { id: '../x', title: 'Invalid' }] }]) {
    assert.equal(readBoardPages(value), null);
  }
});

test('maximum page count and stable id uniqueness are enforced', () => {
  let record = readBoardPages(undefined)!;
  for (let i = 1; i < MAX_BOARD_PAGES; i++) record = addBoardPage(record, `p${i}`, `Page ${i + 1}`);
  assert.equal(record.pages.length, MAX_BOARD_PAGES);
  assert.strictEqual(addBoardPage(record, 'overflow', 'Too many'), record);
  assert.equal(readBoardPages({ ...record, pages: [...record.pages, { id: 'overflow', title: 'Too many' }] }), null);
  const legacy = readBoardPages(undefined)!;
  assert.strictEqual(addBoardPage(legacy, DEFAULT_BOARD_PAGE_ID, 'Duplicate'), legacy);
});

import { composeBoard, decomposeBoard } from '../src/codec.ts';
import { parseBoardContent } from '../src/normalize.ts';

test('valid ownership round-trips; page projection preserves order and never exposes orphan content', () => {
  const pages = addBoardPage(readBoardPages(undefined)!, 'review', 'Review');
  const content = parseBoardContent({
    pages,
    elements: [
      { id: 'legacy', type: 'note', x: 0, y: 0 },
      { id: 'right', type: 'note', pageId: 'review', x: 0, y: 0 },
      { id: 'orphan', type: 'note', pageId: 'missing', x: 0, y: 0 },
      { id: 'right-two', type: 'note', pageId: 'review', x: 0, y: 0 },
    ],
  });
  const roundtrip = parseBoardContent(composeBoard(decomposeBoard({ title: '', content })).content);
  assert.deepEqual(elementsForBoardPage(roundtrip, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy']);
  assert.deepEqual(elementsForBoardPage(roundtrip, 'review').map((e) => e.id), ['right', 'right-two']);
  assert.deepEqual(elementsForBoardPage(roundtrip, 'missing'), []);
  assert.equal(roundtrip.elements.find((e) => e.id === 'orphan')?.pageId, 'missing', 'do not delete or reassign orphan elements');
});
