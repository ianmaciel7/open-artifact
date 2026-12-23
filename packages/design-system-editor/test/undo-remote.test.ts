import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isDirty, useFiles } from '../src/state/files.ts';

type Token = { name: string; value: string; usage?: string };
const tokens = (colors: Token[]): string => `${JSON.stringify({ color: { themes: [{ id: 'light', name: 'Light' }], tokens: colors } }, null, 2)}\n`;
const colors = (path = 'tokens.json'): Token[] => (JSON.parse(useFiles.getState().texts[path] as string) as { color: { tokens: Token[] } }).color.tokens;

const BASE = tokens([
  { name: 'ink', value: '#111111' },
  { name: 'paper', value: '#ffffff' },
]);
const EDITED = tokens([
  { name: 'ink', value: '#222222' },
  { name: 'paper', value: '#ffffff' },
]);

const start = (server: Record<string, string>): void => {
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, edits: 0 });
  const listing = Object.fromEntries(Object.entries(server).map(([path, text]) => [path, { hash: `${path}-h0`, size: text.length }]));
  useFiles.getState().load({ title: 'T', readOnly: false, listing, server });
};

/** The save of the working copy is acknowledged, as `services/sync.ts` does. */
const saved = (path: string, hash: string): void => {
  const text = useFiles.getState().texts[path] as string;
  useFiles.getState().acknowledge({ [path]: { text, hash, adopt: true, keep: false } });
};

/** Someone else's change arrives while the working copy has no unsaved change. */
const remote = (path: string, text: string, hash: string): void => {
  useFiles.getState().acknowledge({ [path]: { text, hash, adopt: true } });
};

describe('undo after a remote change (issue #61)', () => {
  it('reverts only the viewer\'s token edit and keeps an independent remote note', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    saved('tokens.json', 'h1');
    remote('tokens.json', tokens([
      { name: 'ink', value: '#222222' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]), 'h2');

    useFiles.getState().undoStep();
    assert.deepEqual(colors(), [
      { name: 'ink', value: '#111111' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]);
    assert.ok(isDirty(useFiles.getState()), 'the undo is left to save');

    useFiles.getState().redoStep();
    assert.deepEqual(colors(), [
      { name: 'ink', value: '#222222' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]);
    assert.ok(!isDirty(useFiles.getState()), 'redo is back at what the server holds');
  });

  it('refuses an undo that would overwrite a remote change to the same token, touching nothing', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    saved('tokens.json', 'h1');
    const theirs = tokens([
      { name: 'ink', value: '#333333' },
      { name: 'paper', value: '#ffffff' },
    ]);
    remote('tokens.json', theirs, 'h2');
    const before = useFiles.getState();

    assert.equal(useFiles.getState().undoStep(), 'conflict');
    const after = useFiles.getState();
    assert.equal(after.texts['tokens.json'], theirs);
    assert.equal(after.undo, before.undo);
    assert.equal(after.redo, before.redo);
    assert.equal(after.listing['tokens.json']!.hash, 'h2');
    assert.ok(!isDirty(after));
  });

  it('plans every file of a step before changing any of them', () => {
    start({ 'tokens.json': BASE, 'notes.md': 'one\ntwo\nthree\n' });
    useFiles.getState().edit({ 'tokens.json': EDITED, 'notes.md': 'ONE\ntwo\nthree\n' });
    saved('tokens.json', 'h1');
    saved('notes.md', 'n1');
    // tokens.json gets an independent change, notes.md a change to the same line.
    remote('tokens.json', tokens([
      { name: 'ink', value: '#222222' },
      { name: 'paper', value: '#fafafa' },
    ]), 'h2');
    remote('notes.md', 'One!\ntwo\nthree\n', 'n2');
    const tokensBefore = useFiles.getState().texts['tokens.json'];

    assert.equal(useFiles.getState().undoStep(), 'conflict');
    assert.equal(useFiles.getState().texts['tokens.json'], tokensBefore);
    assert.equal(useFiles.getState().texts['notes.md'], 'One!\ntwo\nthree\n');
    assert.equal(useFiles.getState().undo.length, 1);
  });

  it('merges text files line by line', () => {
    start({ 'notes.md': 'one\ntwo\nthree\n' });
    useFiles.getState().edit({ 'notes.md': 'ONE\ntwo\nthree\n' });
    saved('notes.md', 'n1');
    remote('notes.md', 'ONE\ntwo\nthree\nfour\n', 'n2');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(useFiles.getState().texts['notes.md'], 'one\ntwo\nthree\nfour\n');
  });

  it('does not let the viewer\'s index win a key someone else changed', () => {
    const index = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`;
    start({ 'design-system.json': index({ name: 'Acme', tagline: 'Old' }) });
    useFiles.getState().edit({ 'design-system.json': index({ name: 'Acme', tagline: 'Mine' }) });
    saved('design-system.json', 'i1');
    remote('design-system.json', index({ name: 'Acme', tagline: 'Theirs' }), 'i2');
    assert.equal(useFiles.getState().undoStep(), 'conflict');
    assert.equal(JSON.parse(useFiles.getState().texts['design-system.json'] as string).tagline, 'Theirs');
  });

  it('starts a new undo step when a remote change came between two same-key edits', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    saved('tokens.json', 'h1');
    remote('tokens.json', tokens([
      { name: 'ink', value: '#222222' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]), 'h2');
    useFiles.getState().edit({ 'tokens.json': tokens([
      { name: 'ink', value: '#444444' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]) }, 'token:ink');
    assert.equal(useFiles.getState().undo.length, 2);

    useFiles.getState().undoStep();
    useFiles.getState().undoStep();
    assert.deepEqual(colors(), [
      { name: 'ink', value: '#111111' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]);
  });

  it('still undoes plainly when nothing else changed the file', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(useFiles.getState().texts['tokens.json'], BASE);
    assert.equal(useFiles.getState().redoStep(), 'done');
    assert.equal(useFiles.getState().texts['tokens.json'], EDITED);
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.equal(useFiles.getState().undoStep(), 'empty');
  });
});

describe('undo and redo cycles keep their direction', () => {
  const text = (path: string) => useFiles.getState().texts[path];

  it('edit: undo, redo, undo, redo give A, B, A, B', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    for (let round = 0; round < 2; round++) {
      assert.equal(useFiles.getState().undoStep(), 'done');
      assert.equal(text('tokens.json'), BASE, `undo ${round + 1}`);
      assert.equal(useFiles.getState().redoStep(), 'done');
      assert.equal(text('tokens.json'), EDITED, `redo ${round + 1}`);
    }
  });

  it('create: undo removes the file, redo brings it back, twice', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'notes.md': 'hello\n' });
    for (let round = 0; round < 2; round++) {
      assert.equal(useFiles.getState().undoStep(), 'done');
      assert.equal(text('notes.md') ?? null, null, `undo ${round + 1}`);
      assert.equal(useFiles.getState().redoStep(), 'done');
      assert.equal(text('notes.md'), 'hello\n', `redo ${round + 1}`);
    }
  });

  it('delete: undo restores the file, redo deletes it again, twice', () => {
    start({ 'tokens.json': BASE, 'notes.md': 'hello\n' });
    useFiles.getState().edit({ 'notes.md': null });
    for (let round = 0; round < 2; round++) {
      assert.equal(useFiles.getState().undoStep(), 'done');
      assert.equal(text('notes.md'), 'hello\n', `undo ${round + 1}`);
      assert.equal(useFiles.getState().redoStep(), 'done');
      assert.equal(text('notes.md') ?? null, null, `redo ${round + 1}`);
    }
  });

  it('a remote change between cycles is kept through undo and redo', () => {
    start({ 'tokens.json': BASE });
    useFiles.getState().edit({ 'tokens.json': EDITED }, 'token:ink');
    saved('tokens.json', 'h1');
    useFiles.getState().undoStep();
    useFiles.getState().redoStep();
    saved('tokens.json', 'h2');
    remote('tokens.json', tokens([
      { name: 'ink', value: '#222222' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]), 'h3');
    assert.equal(useFiles.getState().undoStep(), 'done');
    assert.deepEqual(colors(), [
      { name: 'ink', value: '#111111' },
      { name: 'paper', value: '#ffffff', usage: 'Page background' },
    ]);
  });
});
