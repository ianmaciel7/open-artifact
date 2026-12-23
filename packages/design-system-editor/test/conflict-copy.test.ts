import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { useFiles } from '../src/state/files.ts';
import { keepMine as keepMineIn, saveMineAsCopy as saveMineAsCopyIn, takeTheirs, type ConflictEffects } from '../src/lib/conflict-choices.ts';

const copies: string[] = [];
const effects: ConflictEffects = { schedule() {}, savedCopy: (copy) => void copies.push(copy) };
const keepMine = (path: string): void => keepMineIn(path, effects);
const saveMineAsCopy = (path: string): void => saveMineAsCopyIn(path, effects);

/** A conflict on notes.md: ours says "mine", theirs says "theirs". */
const conflicted = (readOnly: boolean, preview: number | null = null): void => {
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'notes.md': { hash: 'h0', size: 4 } }, server: { 'notes.md': 'base' } });
  useFiles.getState().edit({ 'notes.md': 'mine' });
  useFiles.getState().addConflict({ path: 'notes.md', mine: 'mine', theirs: 'theirs', theirsHash: 'h1' });
  if (readOnly) useFiles.setState({ readOnly: true, save: 'readonly' });
  if (preview !== null) useFiles.setState({ preview });
};

describe('Keep as copy', () => {
  it('saves ours as a copy next to theirs while the page can be edited', () => {
    conflicted(false);
    saveMineAsCopy('notes.md');
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'theirs');
    assert.equal(state.texts['notes-mine.md'], 'mine');
    assert.deepEqual(state.conflicts, []);
  });

  it('does not discard ours when write access was lost (no copy can be staged)', () => {
    conflicted(true);
    saveMineAsCopy('notes.md');
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'mine', 'our version is still the working copy');
    assert.equal(state.texts['notes-mine.md'], undefined, 'no copy was written');
    assert.equal(state.conflicts.length, 1, 'the conflict stays open');
    assert.equal(state.conflicts[0]!.mine, 'mine');
  });

  it('does not discard ours while a version is previewed', () => {
    conflicted(false, 3);
    saveMineAsCopy('notes.md');
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'mine');
    assert.equal(state.conflicts.length, 1);
  });
});

describe('Keep mine without write access', () => {
  it('leaves the conflict open instead of pretending it will be saved', () => {
    conflicted(true);
    keepMine('notes.md');
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'mine');
    assert.equal(state.conflicts.length, 1);
    assert.equal(state.server['notes.md'], 'base', 'theirs is not acknowledged as accepted');
  });

  it('Use theirs still works read-only (it only takes the server text)', () => {
    conflicted(true);
    takeTheirs('notes.md');
    const state = useFiles.getState();
    assert.equal(state.texts['notes.md'], 'theirs');
    assert.deepEqual(state.conflicts, []);
  });
});

describe('Keep as copy, notified', () => {
  it('tells the viewer about the copy only when one was staged', () => {
    copies.length = 0;
    conflicted(true);
    saveMineAsCopy('notes.md');
    assert.deepEqual(copies, []);
    conflicted(false);
    saveMineAsCopy('notes.md');
    assert.deepEqual(copies, ['notes-mine.md']);
  });

  it('picks a free name next to an existing copy', () => {
    conflicted(false);
    useFiles.getState().acknowledge({ 'notes-mine.md': { text: 'old', hash: 'hx' } });
    saveMineAsCopy('notes.md');
    assert.equal(useFiles.getState().texts['notes-mine-2.md'], 'mine');
    assert.equal(useFiles.getState().texts['notes-mine.md'], 'old');
  });
});
