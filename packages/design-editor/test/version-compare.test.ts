/** Tests of drawing a kept version from its own files, and of what two versions side by side show. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeCanvas, type Canvas } from '@openartifactsai/design-core';
import { frameDocument } from '../src/lib/frame.ts';
import { boardMark, comparedPages, versionProjectUrl } from '../src/lib/version-compare.ts';

const canvas = (pages: string[], boards: Record<string, string | undefined>, notes: Record<string, string> = {}): Canvas =>
  normalizeCanvas({
    pages: pages.map((id) => ({ id, name: id })),
    boards: Object.fromEntries(Object.entries(boards).map(([path, page]) => [path, { x: 0, y: 0, w: 100, h: 100, page }])),
    notes: Object.fromEntries(Object.entries(notes).map(([id, page]) => [id, { x: 0, y: 0, page }])),
  });

describe('a version of the design', () => {
  it('has its own project folder as the base of its artboards', () => {
    const page = 'http://127.0.0.1:4000/design/token/index.html?x=1#page=p';
    const project = versionProjectUrl(3, page);
    assert.equal(project, 'http://127.0.0.1:4000/design/token/_api/history/tree/3/project/');
    const source = '<!doctype html><html><head><link rel="stylesheet" href="../ds/tokens.css"></head><body></body></html>';
    const base = (n: number): string => /<base href="([^"]+)"/.exec(frameDocument('sub/A.dc.html', source, { runtime: 'http://x/support.js', project: versionProjectUrl(n, page) }))![1]!;
    assert.equal(new URL('../ds/tokens.css', base(3)).pathname, '/design/token/_api/history/tree/3/project/ds/tokens.css');
    assert.notEqual(base(3), base(4));
  });
});

describe('comparedPages', () => {
  const boards = (side: { boards: string[] } | null): string[] | null => side && side.boards;

  it('shows the viewer\'s page on both sides, and says when one side did not have it', () => {
    const before = canvas(['p1'], { 'A.dc.html': 'p1' });
    const after = canvas(['p1', 'p2'], { 'A.dc.html': 'p1', 'B.dc.html': 'p2' }, { n1: 'p2' });
    let shown = comparedPages(before, after, 'p1');
    assert.deepEqual([boards(shown.before), boards(shown.after)], [['A.dc.html'], ['A.dc.html']]);
    shown = comparedPages(before, after, 'p2');
    assert.equal(shown.before, null, 'never another page in its place');
    assert.deepEqual(shown.after, { boards: ['B.dc.html'], notes: ['n1'] });
  });

  it('falls back to one same page when neither has the viewer\'s', () => {
    const before = canvas(['p1'], { 'A.dc.html': 'p1' });
    const after = canvas(['p0', 'p1'], { 'A.dc.html': 'p1', 'B.dc.html': 'p0' });
    const shown = comparedPages(before, after, 'gone');
    assert.deepEqual([boards(shown.before), boards(shown.after)], [null, ['B.dc.html']]);
  });

  it('takes a design from before it had pages as its first page', () => {
    const before = canvas([], { 'A.dc.html': undefined });
    const after = canvas(['p1', 'p2'], { 'A.dc.html': 'p1', 'B.dc.html': 'p2' });
    assert.deepEqual(boards(comparedPages(before, after, 'p1').before), ['A.dc.html']);
    assert.equal(comparedPages(before, after, 'p2').before, null);
    const none = comparedPages(before, before, null);
    assert.deepEqual([boards(none.before), boards(none.after)], [['A.dc.html'], ['A.dc.html']]);
  });

  it('marks an artboard the other version does not have', () => {
    const one = canvas([], { 'A.dc.html': undefined });
    const two = canvas([], { 'A.dc.html': undefined, 'B.dc.html': undefined });
    assert.equal(boardMark('A.dc.html', 'after', one), null);
    assert.equal(boardMark('B.dc.html', 'after', one), 'Added');
    assert.equal(boardMark('B.dc.html', 'before', one), 'Removed');
    assert.equal(boardMark('B.dc.html', 'before', two), null);
  });
});
