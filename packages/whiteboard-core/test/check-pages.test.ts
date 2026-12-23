import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBoardDocuments } from '../src/check.ts';
import type { DocumentValue } from '../src/codec.ts';
import { BOARD_PAGES_PATH, DEFAULT_BOARD_PAGE_ID, MAX_BOARD_PAGES } from '../src/pages.ts';

const note = { type: 'note', x: 0, y: 0, text: 'Hi' };
const first = { id: DEFAULT_BOARD_PAGE_ID, title: 'Page 1' };
const board = (pages: unknown, elements: Record<string, DocumentValue> = { n1: note }): Map<string, DocumentValue> => {
  const docs = new Map<string, DocumentValue>([['board/meta', { v: 1, title: 'Board', order: Object.keys(elements) }]]);
  if (pages !== undefined) docs.set(BOARD_PAGES_PATH, pages as DocumentValue);
  for (const [id, value] of Object.entries(elements)) docs.set(`elements/${id}`, value);
  return docs;
};
const about = (docs: Map<string, DocumentValue>, path: string) => checkBoardDocuments(docs).filter((f) => f.path === path);

describe('board pages check', () => {
  it('reads a valid page list without findings, and a board without one stays clean', () => {
    assert.deepEqual(checkBoardDocuments(board({ v: 1, pages: [first, { id: 'review', title: 'Review' }] })), []);
    assert.deepEqual(checkBoardDocuments(board(undefined)), []);
  });

  it('reports a page list the board cannot read, saying why', () => {
    const cases: Array<[unknown, string]> = [
      [{ v: 2, pages: [first] }, '"v"'],
      [{ v: 1, pages: [] }, 'at least one page'],
      [{ v: 1, pages: [first, ...Array.from({ length: MAX_BOARD_PAGES }, (_, i) => ({ id: `p${i}`, title: `P${i}` }))] }, `at most ${MAX_BOARD_PAGES}`],
      [{ v: 1, pages: [first, first] }, 'more than once'],
      [{ v: 1, pages: [first, { id: '../x', title: 'Bad' }] }, 'not a page id'],
      [{ v: 1, pages: [first, { id: 'p2', title: ' padded ' }] }, 'title'],
      [{ v: 1, pages: [{ id: 'other', title: 'Other' }] }, DEFAULT_BOARD_PAGE_ID],
    ];
    for (const [pages, words] of cases) {
      const findings = about(board(pages), BOARD_PAGES_PATH);
      assert.equal(findings.length, 1, JSON.stringify(pages));
      assert.equal(findings[0]!.level, 'error');
      assert.ok(findings[0]!.message.includes(words), `${findings[0]!.message} should mention ${words}`);
      assert.ok(findings[0]!.message.includes('one page'), 'says what the board does instead');
    }
  });

  it('warns about an element whose page is not on the board', () => {
    const pages = { v: 1, pages: [first, { id: 'review', title: 'Review' }] };
    const docs = board(pages, { n1: { ...note, pageId: 'review' }, n2: { ...note, pageId: 'gone' } });
    assert.deepEqual(about(docs, 'elements/n1'), []);
    const [finding] = about(docs, 'elements/n2');
    assert.equal(finding?.level, 'warning');
    assert.ok(finding!.message.includes('"gone"') && finding!.message.includes(DEFAULT_BOARD_PAGE_ID));
    // Without a page list only the default page exists.
    assert.equal(about(board(undefined, { n1: { ...note, pageId: 'review' } }), 'elements/n1').length, 1);
    assert.deepEqual(about(board(undefined, { n1: { ...note, pageId: DEFAULT_BOARD_PAGE_ID } }), 'elements/n1'), []);
  });
});
