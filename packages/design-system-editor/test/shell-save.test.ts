import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { saveNowAction, shellSaved } from '../src/lib/shell-save.ts';
import type { FilesState } from '../src/state/files.ts';

type Files = Pick<FilesState, 'texts' | 'server' | 'listing' | 'conflicts' | 'readOnly' | 'save'>;

const listing = { 'tokens.json': { hash: 'h0', size: 2 }, 'README.md': { hash: 'h1', size: 2 } };
const server = { 'tokens.json': '{}', 'README.md': '# A' };
const files = (texts: Record<string, string | null>, extra: Partial<Files> = {}): Files => ({ texts, server, listing, conflicts: [], readOnly: false, save: 'dirty', ...extra });

describe('saveNowAction', () => {
  it('is offered, and off, while there is nothing to save', () => {
    assert.deepEqual(saveNowAction(files({ ...server })), { id: 'save_now', disabled: true });
  });

  it('can run while an edit waits, including after a save failed offline', () => {
    assert.deepEqual(saveNowAction(files({ ...server, 'README.md': '# B' })), { id: 'save_now', disabled: false });
  });

  it('is off when the only unsaved edits wait in the conflict bar (a save would not write them)', () => {
    const conflicts = [{ path: 'README.md' }] as unknown as FilesState['conflicts'];
    assert.deepEqual(saveNowAction(files({ ...server, 'README.md': '# B' }, { conflicts })), { id: 'save_now', disabled: true });
    assert.deepEqual(saveNowAction(files({ 'tokens.json': '{"a":1}', 'README.md': '# B' }, { conflicts })), { id: 'save_now', disabled: false });
  });

  it('is off for a viewer who cannot edit', () => {
    assert.deepEqual(saveNowAction(files({ ...server, 'README.md': '# B' }, { readOnly: true })), { id: 'save_now', disabled: true });
    assert.deepEqual(saveNowAction(files({ ...server }, { readOnly: true, save: 'offline' })), { id: 'save_now', disabled: true });
  });

  it('can run after a failed save that carried only generated files (no edit of the viewer\'s waits)', () => {
    assert.deepEqual(saveNowAction(files({ ...server }, { save: 'offline' })), { id: 'save_now', disabled: false });
    // …also when the viewer's only edits wait in the conflict bar: the retry still writes the generated files.
    const conflicts = [{ path: 'README.md' }] as unknown as FilesState['conflicts'];
    assert.deepEqual(saveNowAction(files({ ...server, 'README.md': '# B' }, { conflicts, save: 'offline' })), { id: 'save_now', disabled: false });
  });
});

describe('shellSaved', () => {
  it('reports a failed save as reconnecting and edits held by a conflict as unsaved', () => {
    assert.equal(shellSaved('saved'), 'saved');
    assert.equal(shellSaved('saving'), 'saving');
    assert.equal(shellSaved('dirty'), 'saving');
    assert.equal(shellSaved('dirty', true), 'unsaved');
    assert.equal(shellSaved('offline'), 'reconnecting');
    assert.equal(shellSaved('readonly'), 'readonly');
  });
});
