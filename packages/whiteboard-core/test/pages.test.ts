import test from 'node:test';
import assert from 'node:assert/strict';
import { addBoardPage, appendRawBoardPage, changeBoardPageElements, DEFAULT_BOARD_PAGE_ID, editableNotesForBoardPage, elementPageId, elementsForBoardPage, MAX_BOARD_PAGES, moveBoardPage, readBoardPages, renameBoardPage, reorderRawBoardPages } from '../src/pages.ts';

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

test('element page ids are not accepted or persisted yet', () => {
  const pages = addBoardPage(readBoardPages(undefined)!, 'review', 'Review');
  const content = parseBoardContent({ pages, elements: [{ id: 'note', type: 'note', pageId: 'review', x: 0, y: 0 }] });
  assert.equal('pageId' in content.elements[0]!, false);
  const roundtrip = parseBoardContent(composeBoard(decomposeBoard({ title: '', content })).content);
  assert.equal('pageId' in roundtrip.elements[0]!, false);
  assert.deepEqual(roundtrip.pages, pages, 'the pages metadata itself still round-trips');
});

test('page projection preserves order and shows elements of a missing page on the default page', () => {
  const pages = addBoardPage(readBoardPages(undefined)!, 'review', 'Review');
  const parsed = parseBoardContent({
    pages,
    elements: [
      { id: 'legacy', type: 'note', x: 0, y: 0 },
      { id: 'right', type: 'note', x: 0, y: 0 },
      { id: 'orphan', type: 'note', x: 0, y: 0 },
      { id: 'right-two', type: 'note', x: 0, y: 0 },
    ],
  });
  // Page ids are set by hand: normalizeElement does not accept them yet.
  const owner: Record<string, string> = { right: 'review', orphan: 'missing', 'right-two': 'review' };
  const content = { ...parsed, elements: parsed.elements.map((e) => (owner[e.id] ? { ...e, pageId: owner[e.id] } : e)) };
  assert.deepEqual(elementsForBoardPage(content, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy', 'orphan']);
  assert.deepEqual(elementsForBoardPage(content, 'review').map((e) => e.id), ['right', 'right-two']);
  assert.deepEqual(elementsForBoardPage(content, 'missing'), []);
  assert.equal(content.elements.find((e) => e.id === 'orphan')?.pageId, 'missing', 'the projection does not rewrite elements');
  // Without pages metadata only the default page exists, so every element is on it.
  const legacy = { ...content, pages: undefined };
  assert.deepEqual(elementsForBoardPage(legacy, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy', 'right', 'orphan', 'right-two']);
  assert.equal(elementPageId({ pageId: 'review' }, pages), 'review');
  assert.equal(elementPageId({ pageId: 'missing' }, pages), DEFAULT_BOARD_PAGE_ID);
  assert.equal(elementPageId({}), DEFAULT_BOARD_PAGE_ID);
});

test('editable preview notes are only the unlocked notes stored on the chosen page, never another page or an orphan', () => {
  const pages = addBoardPage(readBoardPages(undefined)!, 'review', 'Review');
  const parsed = parseBoardContent({
    pages,
    elements: [
      { id: 'legacy', type: 'note', x: 0, y: 0, text: 'Legacy' },
      { id: 'right', type: 'note', x: 0, y: 0, text: 'Review note' },
      { id: 'orphan', type: 'note', x: 0, y: 0, text: 'Orphan' },
      { id: 'locked', type: 'note', x: 0, y: 0, text: 'Locked', locked: true },
    ],
  });
  const owner: Record<string, string> = { right: 'review', orphan: 'missing' };
  const content = { ...parsed, elements: parsed.elements.map((e) => (owner[e.id] ? { ...e, pageId: owner[e.id] } : e)) };
  // The orphan is still shown on the default page, but a save refuses it, so it is not offered for editing.
  assert.deepEqual(elementsForBoardPage(content, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy', 'orphan', 'locked']);
  assert.deepEqual(editableNotesForBoardPage(content, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy']);
  assert.deepEqual(editableNotesForBoardPage(content, 'review').map((e) => e.id), ['right']);
  assert.deepEqual(editableNotesForBoardPage(content, 'missing'), []);
  // Without pages metadata, a note that names another page is shown on the default page but still not editable there.
  assert.deepEqual(editableNotesForBoardPage({ ...content, pages: undefined }, DEFAULT_BOARD_PAGE_ID).map((e) => e.id), ['legacy']);
});

test('scoped edits preserve inactive elements, prevent id collisions and keep legacy ownership untouched', () => {
  const pages = addBoardPage(readBoardPages(undefined)!, 'review', 'Review');
  const { elements: [legacy, other, added] } = parseBoardContent({ elements: [
    { id: 'legacy', type: 'note', x: 0, y: 0 },
    { id: 'other', type: 'note', x: 0, y: 0 },
    { id: 'added', type: 'note', x: 0, y: 0 },
  ] });
  const owned = { ...other!, pageId: 'review' };
  const content = { pages, elements: [legacy!, owned] };
  assert.strictEqual(changeBoardPageElements(content, 'unknown', () => assert.fail('must not run')), content);
  assert.strictEqual(changeBoardPageElements(content, 'review', (items) => [...items, legacy!]), content);
  const next = changeBoardPageElements(content, 'review', (items) => {
    assert.deepEqual(items.map((e) => e.id), ['other']);
    return [...items, added!];
  });
  assert.strictEqual(next.elements[0], legacy);
  assert.strictEqual(next.elements[1], owned);
  assert.equal(next.elements[2]?.pageId, 'review');
  const cleared = changeBoardPageElements(next, 'review', () => []);
  assert.deepEqual(cleared.elements, [legacy]);
  assert.equal('pageId' in cleared.elements[0]!, false);
});

test('reorder preserves raw page records and refuses stale orders and edges', () => {
  const first = { id: DEFAULT_BOARD_PAGE_ID, title: 'Page 1', custom: { value: 7 } };
  const second = { id: 'review', title: 'Review', next: true };
  const raw = { v: 1, pages: [first, second] };
  const order = [first.id, second.id];
  const moved = reorderRawBoardPages(raw, order, second.id, -1);
  assert.strictEqual(moved?.[0], second);
  assert.strictEqual(moved?.[1], first);
  assert.deepEqual(raw.pages, [first, second]);
  assert.equal(reorderRawBoardPages(raw, [...order].reverse(), second.id, -1), null);
  assert.equal(reorderRawBoardPages(raw, order, second.id, 1), null);
  assert.equal(reorderRawBoardPages({ ...raw, v: 2 }, order, second.id, -1), null);
});

test('append preserves raw pages, validates the witnessed list and rejects invalid inputs', () => {
  const seed = { id: 'page-1', title: 'Page 1', accent: 'green' };
  const raw = { v: 1, pages: [seed] };
  const appended = appendRawBoardPage(raw, ['page-1'], 'new-id', ' Draft ');
  assert.deepEqual(appended, [seed, { id: 'new-id', title: 'Draft' }]);
  assert.equal(appended?.[0], seed);
  assert.equal(raw.pages.length, 1);
  assert.equal(appendRawBoardPage(raw, ['stale'], 'new-id', 'Draft'), null);
  assert.equal(appendRawBoardPage(raw, ['page-1'], 'page-1', 'Duplicate'), null);
  assert.equal(appendRawBoardPage(raw, ['page-1'], 'new-id', '  '), null);
  assert.equal(appendRawBoardPage({ ...raw, v: 2 }, ['page-1'], 'new-id', 'Draft'), null);
  const full = { v: 1, pages: [seed, ...Array.from({ length: MAX_BOARD_PAGES - 1 }, (_, i) => ({ id: 'entry-' + i, title: 'Existing' }))] };
  assert.equal(appendRawBoardPage(full, full.pages.map(({ id }) => id), 'new-id', 'Draft'), null);
});
