/**
 * An edit made right after Undo is a step of its own (issue #61): it must not
 * merge into the older step that Undo left on top, even when that step has the
 * same key and is still inside the merge window. Yjs's UndoManager does the
 * same (it stops capturing on undo).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { useFiles } from '../src/state/files.ts';

const start = (server: Record<string, string>): void => {
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, edits: 0 });
  const listing = Object.fromEntries(Object.entries(server).map(([path, text]) => [path, { hash: `${path}-h0`, size: text.length }]));
  useFiles.getState().load({ title: 'T', readOnly: false, listing, server });
};
const text = (path: string) => useFiles.getState().texts[path];

describe('undo: an edit after Undo starts its own step', () => {
  it('does not merge into the same-key step Undo left on top', () => {
    start({ 'a.md': 'a0\n', 'b.md': 'b0\n' });
    const files = useFiles.getState();
    files.edit({ 'a.md': 'a1\n' }, 'field:a');
    files.edit({ 'b.md': 'b1\n' }, 'field:b');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(text('b.md'), 'b0\n');
    // Back in field a, well inside the merge window of its first edit.
    useFiles.getState().edit({ 'a.md': 'a2\n' }, 'field:a');
    assert.equal(useFiles.getState().undo.length, 2, 'the edit after Undo is a new step');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(text('a.md'), 'a1\n', 'Undo takes back only the edit made after Undo');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(text('a.md'), 'a0\n');
  });

  it('still merges same-key edits typed in a row', () => {
    start({ 'a.md': 'a0\n' });
    useFiles.getState().edit({ 'a.md': 'a1\n' }, 'field:a');
    useFiles.getState().edit({ 'a.md': 'a2\n' }, 'field:a');
    assert.equal(useFiles.getState().undo.length, 1);
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(text('a.md'), 'a0\n');
  });
});
