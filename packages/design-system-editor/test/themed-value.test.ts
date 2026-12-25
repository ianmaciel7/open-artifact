/**
 * Typing a token value on the page (#58, T58-3): a value the page would not keep (not a color, an alias of a missing
 * token, of the token itself, or one that closes a circle) is refused with the reason, and tokens.json is left as it
 * was, instead of being written and then read as if the token, or that theme of it, did not exist.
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
  color: {
    themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }],
    tokens: [{ name: 'ink', value: '#111111' }, { name: 'text', value: '{ink}' }],
  },
  shadow: { tokens: [{ name: 'raise', value: '0 1px 2px #0003' }] },
}, null, 2)}\n`;

const tokens = (): string | null | undefined => useFiles.getState().texts['tokens.json'];

beforeEach(() => {
  toasts.length = 0;
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'tokens.json': { hash: 'h0', size: TOKENS.length } }, server: { 'tokens.json': TOKENS } });
});

describe('typing a token value', () => {
  it('writes a value the page keeps', () => {
    assert.notEqual(edit.editThemedValue('color', 'ink', '#222222', 'dark'), false, 'the field keeps what was saved');
    assert.deepEqual(JSON.parse(tokens()!).color.tokens[0].value, { light: '#111111', dark: '#222222' });
    assert.equal(toasts.length, 0);
  });

  for (const [value, reason] of [
    ['bluish', /value "bluish" for "dark"/],
    ['{ink}', /alias \{ink\} in "dark" does not resolve/],
    ['{missing}', /alias \{missing\} in "dark" does not resolve/],
    ['{text}', /does not resolve/],
  ] as const) {
    it(`refuses ${value} with the reason and leaves tokens.json as it was`, () => {
      assert.equal(edit.editThemedValue('color', 'ink', value, 'dark'), false, 'the field shows the stored value again');
      assert.equal(tokens(), TOKENS, 'nothing was written');
      assert.equal(useFiles.getState().undo.length, 0, 'no undo step for an edit that did not happen');
      assert.equal(toasts.length, 1);
      assert.equal(toasts[0]!.title, `${value} was not saved`);
      assert.match(toasts[0]!.description ?? '', reason);
    });
  }

  it('refuses typing again a value the file already holds and the page drops, and keeps the other theme', () => {
    const held = `${JSON.stringify({
      color: { themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }], tokens: [{ name: 'ink', value: { light: '#111111', dark: 'bluish' } }] },
    }, null, 2)}\n`;
    useFiles.getState().load({ title: 'T', readOnly: false, listing: { 'tokens.json': { hash: 'h1', size: held.length } }, server: { 'tokens.json': held } });
    edit.editThemedValue('color', 'ink', 'bluish', 'dark');
    assert.equal(tokens(), held, 'nothing was written');
    assert.equal(useFiles.getState().undo.length, 0, 'no undo step');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0]!.title, 'bluish was not saved');
    assert.match(toasts[0]!.description ?? '', /color\.ink: value "bluish" for "dark"/);

    toasts.length = 0;
    edit.editThemedValue('color', 'ink', '#222222', 'light');
    assert.deepEqual(JSON.parse(tokens()!).color.tokens[0].value, { light: '#222222', dark: 'bluish' }, 'a valid edit of light keeps dark as it was');
    assert.equal(toasts.length, 0);
  });

  it('refuses a shadow the page would drop', () => {
    edit.editThemedValue('shadow', 'raise', '0 0 4px var(--glow)', null);
    assert.equal(tokens(), TOKENS);
    assert.match(toasts[0]?.description ?? '', /shadow\.raise/);
  });
});
