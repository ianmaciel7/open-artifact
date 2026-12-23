/**
 * Typing a spacing, radius or other list-family value on the page (#58, T58-3): a value the page would not keep is
 * refused with the reason, and tokens.json and the undo stack stay as they were, instead of the token vanishing
 * from the page on the next read.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, beforeEach, describe, it } from 'node:test';

// The toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let edit: typeof import('../src/services/edit.ts');
let useFiles: typeof import('../src/state/files.ts').useFiles;
let toasts: import('./toast-stub.ts').ToastSeen[];

before(async () => {
  edit = await import('../src/services/edit.ts');
  ({ useFiles } = await import('../src/state/files.ts'));
  ({ toasts } = await import('./toast-stub.ts'));
});

const TOKENS = `${JSON.stringify({
  spacing: { tokens: [{ name: 'sm', value: 8 }, { name: 'md', value: '16px' }] },
  radius: { tokens: [{ name: 'card', value: '12px' }] },
}, null, 2)}\n`;

const tokens = (): string | null | undefined => useFiles.getState().texts['tokens.json'];

beforeEach(() => {
  toasts.length = 0;
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'tokens.json': { hash: 'h0', size: TOKENS.length } }, server: { 'tokens.json': TOKENS } });
});

describe('typing a scale value', () => {
  it('writes a number as a number and a length as text', () => {
    assert.notEqual(edit.editPlainValue('spacing', 'md', ' 20 '), false, 'the field keeps what was saved');
    assert.equal(JSON.parse(tokens()!).spacing.tokens[1].value, 20);
    assert.notEqual(edit.editPlainValue('radius', 'card', 'full'), false);
    assert.equal(JSON.parse(tokens()!).radius.tokens[0].value, 'full');
    assert.equal(toasts.length, 0);
  });

  it('ignores an empty value, and the field shows the stored value again', () => {
    assert.equal(edit.editPlainValue('spacing', 'md', '   '), false);
    assert.equal(tokens(), TOKENS);
    assert.equal(toasts.length, 0);
  });

  for (const [family, name, value, accepted] of [
    ['spacing', 'md', '16 px', 'A spacing must be a length such as 16px or 1.5rem, or 0.'],
    ['radius', 'card', 'round', 'A radius must be a length such as 16px or 1.5rem, 0, or full.'],
  ] as const) {
    it(`refuses ${family}.${name} = ${value}, says what is accepted, and leaves tokens.json as it was`, () => {
      // CommitInput puts the stored value back in the field only when its onCommit returns false.
      assert.equal(edit.editPlainValue(family, name, value), false, 'the field shows the stored value again');
      assert.equal(tokens(), TOKENS, 'nothing was written');
      assert.equal(useFiles.getState().undo.length, 0, 'no undo step for an edit that did not happen');
      assert.equal(toasts.length, 1);
      assert.equal(toasts[0]!.title, `${value} was not saved`);
      assert.equal(toasts[0]!.description, accepted);
    });
  }

  it('gives the field back its stored value when tokens.json cannot be edited', () => {
    useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'tokens.json': { hash: 'h1', size: 3 } }, server: { 'tokens.json': '{x' } });
    assert.equal(edit.editPlainValue('spacing', 'md', '20px'), false);
    assert.equal(tokens(), '{x');
  });

  for (const stored of ['md', '--md', '.md', ' md ']) {
    it(`refuses a bad value for a token stored as ${JSON.stringify(stored)} and leaves tokens.json and undo as they were`, () => {
      const text = `${JSON.stringify({ spacing: { tokens: [{ name: 'sm', value: 8 }, { name: stored, value: '16px' }] } }, null, 2)}\n`;
      useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'tokens.json': { hash: 'h1', size: text.length } }, server: { 'tokens.json': text } });
      assert.equal(edit.editPlainValue('spacing', 'md', 'wide'), false, 'the field shows the stored value again');
      assert.equal(tokens(), text, 'nothing was written');
      assert.equal(useFiles.getState().undo.length, 0, 'no undo step for an edit that did not happen');
      assert.equal(toasts.length, 1);
      assert.equal(toasts[0]!.title, 'wide was not saved');
      assert.equal(toasts[0]!.description, 'A spacing must be a length such as 16px or 1.5rem, or 0.');
      // A valid value is still written, under the name as stored.
      edit.editPlainValue('spacing', 'md', '24px');
      const saved = JSON.parse(tokens()!).spacing.tokens[1];
      assert.deepEqual([saved.name, saved.value], [stored, '24px']);
      assert.equal(toasts.length, 1);
    });
  }
});
