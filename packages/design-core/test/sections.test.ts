import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyCanvas, moveCanvasPage, parseCanvas, serializeCanvas } from '../src/canvas.ts';
import { checkDesignProject } from '../src/check.ts';
import { mergeCanvas } from '../src/merge.ts';
import {
  checkDesignSections, copiedBoardMembership, danglingSectionMembers, editDesignSections, listDesignSections, readDesignSections, sectionOfBoard, sectionsAfterDeletingPage,
} from '../src/sections.ts';

const section = { title: 'Flow', x: -12, y: 23, w: 880, h: 560, page: 'a' };
const first = 'Main.dc.html', second = 'More.dc.html', third = 'Other.dc.html';

function setup() {
  return { ...emptyCanvas(), pages: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], boards: {
    [first]: { x: 0, y: 50, w: 320, h: 240, page: 'a' },
    [second]: { x: 335, y: 50, w: 320, h: 240 },
    [third]: { x: 22, y: 36, w: 320, h: 240, page: 'b' },
  }, order: [first, second, third] };
}
const create = (canvas = setup()) => editDesignSections(canvas, { kind: 'create', id: 'flow', item: section })!;

test('section metadata round trips without changing legacy indices or Board order', () => {
  const base = setup();
  assert.equal(Object.hasOwn(parseCanvas(serializeCanvas(base)).canvas, 'sections'), false);
  const canvas = create(base);
  const result = parseCanvas(serializeCanvas(canvas)).canvas;
  assert.deepEqual(readDesignSections(result.sections)?.items.flow, section);
  assert.deepEqual(result.boards, base.boards);
  assert.deepEqual(result.order, base.order);
  assert.deepEqual(checkDesignSections(result), []);
  assert.equal(editDesignSections(result, { kind: 'create', id: '__proto__', item: section }), undefined);
});

test('move is atomic, preserves relative positions and does not touch unassigned boards', () => {
  const base = create();
  const one = editDesignSections(base, { kind: 'assign', path: first, id: 'flow' })!;
  const two = editDesignSections(one, { kind: 'assign', path: second, id: 'flow' })!;
  const moved = editDesignSections(two, { kind: 'move', id: 'flow', dx: 42, dy: -8 })!;
  assert.equal(moved.boards[first].x, 42);
  assert.equal(moved.boards[first].y, 42);
  assert.equal(moved.boards[second].x - moved.boards[first].x, two.boards[second].x - two.boards[first].x);
  assert.equal(moved.boards[third], two.boards[third]);
  assert.equal(readDesignSections(moved.sections)?.items.flow?.x, section.x + 42);
  assert.equal(two.boards[first].x, 0);
  assert.equal(editDesignSections(two, { kind: 'assign', path: third, id: 'flow' }), undefined);
  const locked = { ...two, boards: { ...two.boards, [first]: { ...two.boards[first], locked: true } } };
  assert.equal(editDesignSections(locked, { kind: 'move', id: 'flow', dx: 1, dy: 1 }), undefined);
  assert.equal(editDesignSections(two, { kind: 'move', id: 'flow', dx: Infinity, dy: 1 }), undefined);
});

test('rename and resize only affect section geometry; detach and delete preserve content', () => {
  const one = editDesignSections(create(), { kind: 'assign', path: first, id: 'flow' })!;
  const two = editDesignSections(one, { kind: 'assign', path: second, id: 'flow' })!;
  const renamed = editDesignSections(two, { kind: 'rename', id: 'flow', title: '  Questions  ' })!;
  const resized = editDesignSections(renamed, { kind: 'resize', id: 'flow', w: 900, h: 601 })!;
  assert.deepEqual(readDesignSections(resized.sections)?.items.flow, { ...section, title: 'Questions', w: 900, h: 601 });
  assert.equal(resized.boards[first], two.boards[first]);
  assert.equal(editDesignSections(resized, { kind: 'resize', id: 'flow', w: 0, h: 60 }), undefined);
  const detached = editDesignSections(resized, { kind: 'assign', path: second, id: null })!;
  assert.equal(detached.boards[second].section, undefined);
  const removed = editDesignSections(detached, { kind: 'remove', id: 'flow' })!;
  assert.deepEqual(removed.boards, setup().boards);
  assert.deepEqual(removed.order, setup().order);
});

test('validation diagnoses bad geometry, missing/cross-page membership and unknown versions', () => {
  const unknown = { ...setup(), sections: { v: 2, items: { flow: section }, extra: 'preserve' } };
  assert.deepEqual(parseCanvas(serializeCanvas(unknown)).canvas.sections, unknown.sections);
  assert.equal(editDesignSections(unknown, { kind: 'remove', id: 'flow' }), undefined);
  const canvas = create();
  const stale = { ...canvas, boards: { ...canvas.boards, [first]: { ...canvas.boards[first], section: 'missing' }, [third]: { ...canvas.boards[third], section: 'flow' } } };
  assert.deepEqual(checkDesignSections(stale), []);
  assert.deepEqual(danglingSectionMembers(stale), [first, third]);
  const diag = checkDesignProject(new Map([['canvas.json', JSON.stringify(stale)]]));
  assert.equal(diag.filter(x => x.level === 'warning' && x.message.includes('not on its page')).length, 2);
  assert.ok(!diag.some(x => x.level === 'error' && x.message.includes('section')));
  const malformed = { ...canvas, boards: { ...canvas.boards, [first]: { ...canvas.boards[first], section: 7 } } };
  assert.equal(checkDesignSections(malformed as never).length, 1);
  assert.equal(readDesignSections({ v: 1, items: { flow: { ...section, w: Infinity } } }), undefined);
});

test('concurrent edits to different sections survive a three-way save', () => {
  const base = create();
  const ours = editDesignSections(base, { kind: 'rename', id: 'flow', title: 'Ours' })!;
  const theirs = editDesignSections(base, { kind: 'create', id: 'new', item: { ...section, title: 'Theirs' } })!;
  const result = mergeCanvas(base, ours, theirs);
  assert.deepEqual(Object.values(readDesignSections(result.sections)!.items).map(x => x.title).sort(), ['Ours', 'Theirs']);
});

test('reordering the first page pins implicit sections and their members to it', () => {
  const implicit = { ...section, page: undefined };
  const base = editDesignSections(setup(), { kind: 'create', id: 'flow', item: implicit })!;
  const grouped = editDesignSections(base, { kind: 'assign', path: second, id: 'flow' })!;
  const moved = moveCanvasPage(grouped, 'b', null);
  assert.equal(readDesignSections(moved.sections)?.items.flow?.page, 'a');
  assert.equal(moved.boards[second].page, 'a');
  assert.deepEqual(checkDesignSections(moved), []);
  const unknown = { ...setup(), sections: { v: 2, opaque: true } };
  assert.equal(moveCanvasPage(unknown, 'b', null).sections, unknown.sections);
});

test('page deletion removes implicit and explicit sections only from the deleted page', () => {
  let canvas = create();
  canvas = editDesignSections(canvas, { kind: 'create', id: 'implicit', item: { ...section, page: undefined } })!;
  canvas = editDesignSections(canvas, { kind: 'create', id: 'other', item: { ...section, page: 'b' } })!;
  const next = sectionsAfterDeletingPage(canvas, 'a');
  assert.deepEqual(Object.keys(readDesignSections(next.sections)!.items), ['other']);
  assert.equal(next.boards, canvas.boards);
  assert.deepEqual(Object.keys(readDesignSections(canvas.sections)!.items), ['flow', 'implicit', 'other']);
  assert.equal(sectionsAfterDeletingPage(canvas, 'missing'), canvas);
  const unknown = { ...canvas, sections: { v: 2, opaque: true } };
  assert.equal(sectionsAfterDeletingPage(unknown, 'a'), unknown);
});

test('a membership left by a concurrent removal reads as none and does not block edits', () => {
  const base = editDesignSections(create(), { kind: 'create', id: 'other', item: { ...section, title: 'Other' } })!;
  const removed = editDesignSections(base, { kind: 'remove', id: 'flow' })!;
  const assigned = editDesignSections(base, { kind: 'assign', path: first, id: 'flow' })!;
  const merged = mergeCanvas(base, removed, assigned);
  assert.equal(merged.boards[first].section, 'flow');
  assert.equal(sectionOfBoard(merged, merged.boards[first]), undefined);
  assert.deepEqual(checkDesignSections(merged), []);
  // Old documents stay untouched until a section edit, which then drops the stale id.
  assert.equal(parseCanvas(serializeCanvas(merged)).canvas.boards[first].section, 'flow');
  const renamed = editDesignSections(merged, { kind: 'rename', id: 'other', title: 'Renamed' })!;
  assert.equal(Object.hasOwn(renamed.boards[first], 'section'), false);
  const joined = editDesignSections(merged, { kind: 'assign', path: first, id: 'other' })!;
  assert.equal(joined.boards[first].section, 'other');
  const recreated = editDesignSections(merged, { kind: 'create', id: 'flow', item: section })!;
  assert.equal(sectionOfBoard(recreated, recreated.boards[first]), undefined);
});

test('a duplicate keeps its section only while that section is on its page', () => {
  const canvas = editDesignSections(create(), { kind: 'assign', path: first, id: 'flow' })!;
  const entry = canvas.boards[first];
  assert.equal(copiedBoardMembership(canvas, entry), entry);
  assert.equal(Object.hasOwn(copiedBoardMembership(canvas, { ...entry, section: 'missing' }), 'section'), false);
  assert.equal(Object.hasOwn(copiedBoardMembership(canvas, { ...entry, page: 'b' }), 'section'), false);
  assert.equal(Object.hasOwn(copiedBoardMembership(canvas, { ...entry, x: 999 }), 'section'), true);
});

test('list returns stable section IDs, geometry and only valid on-page artboards without changing the canvas', () => {
  const canvas = create();
  canvas.boards[first]!.section = 'flow';
  canvas.boards[third]!.section = 'flow';
  const before = serializeCanvas(canvas);
  assert.deepEqual(listDesignSections(canvas), [{ id: 'flow', ...section, artboards: [first] }]);
  assert.equal(serializeCanvas(canvas), before);
  assert.deepEqual(listDesignSections(setup()), []);
  assert.throws(() => listDesignSections({ ...canvas, sections: { v: 2, items: {} } }), /Unsupported/);
});
