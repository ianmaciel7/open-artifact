/** The global Design System keyboard listener must not also handle a shortcut consumed by a child,
 * an input method, or the Alt/Option chord. Test the real listener and shared key helpers with
 * synthetic targets: the only substituted modules are the services that would save or edit. */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { isApplePlatform } from '../../editor-kit/src/keys.ts';

const calls: string[] = [];
// Test-only services. The listener is imported after this module has finished evaluating.
export function flush(): Promise<void> { calls.push('save'); return Promise.resolve(); }
export function undo(): void { calls.push('undo'); }
export function redo(): void { calls.push('redo'); }
export function runCollabShortcut(): boolean { return false; }
export const useView = { getState: () => { throw new Error('unexpected view command'); } };

let installKeyboard: typeof import('../src/components/keys.ts').installKeyboard;
before(async () => {
  // The package barrels load React components the Node runner cannot load. Use the actual keys modules.
  const handler = new URL('../src/components/keys.ts', import.meta.url).href;
  const imports = new Map([
    ['@openartifactsai/editor-kit', new URL('../../editor-kit/src/keys.ts', import.meta.url).href],
    ['@openartifactsai/ui', new URL('../../ui/src/keys.ts', import.meta.url).href],
    ['../state/view.ts', import.meta.url],
    ['../services/sync.ts', import.meta.url],
    ['../services/collab.ts', import.meta.url],
    ['../services/edit.ts', import.meta.url],
  ]);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const url = context.parentURL === handler ? imports.get(specifier) : undefined;
      return url === undefined ? next(specifier, context) : { url, shortCircuit: true };
    },
  });
  try { ({ installKeyboard } = await import('../src/components/keys.ts')); }
  finally { hook.deregister(); }
});

const win = new EventTarget();
let stop: () => void;
let previousWindow: PropertyDescriptor | undefined;
beforeEach(() => {
  calls.length = 0;
  previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  stop = installKeyboard();
});
afterEach(() => {
  stop();
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

interface KeyOptions {
  key?: string;
  code?: string;
  composing?: boolean;
  keyCode?: number;
  consumed?: boolean;
  alt?: boolean;
  shift?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean };
}
function press(letter: string, options: KeyOptions = {}): boolean {
  calls.length = 0;
  const event = new Event('keydown', { cancelable: true });
  const fields = {
    key: options.key ?? letter, code: options.code ?? ('Key' + letter.toUpperCase()),
    ctrlKey: !isApplePlatform(), metaKey: isApplePlatform(), altKey: options.alt ?? false,
    shiftKey: options.shift ?? false, isComposing: options.composing ?? false,
    keyCode: options.keyCode ?? 0, target: options.target ?? { tagName: 'SECTION' },
  };
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  if (options.consumed) event.preventDefault();
  win.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('Design System global save and history shortcuts', () => {
  for (const key of ['s', 'z', 'y']) {
    it('does not repeat a consumed ' + key + ' command', () => {
      assert.equal(press(key, { consumed: true }), true);
      assert.deepEqual(calls, []);
    });
    it('does not run ' + key + ' during input method composition, including keycode 229', () => {
      for (const options of [{ composing: true }, { keyCode: 229 }]) {
        assert.equal(press(key, options), false);
        assert.deepEqual(calls, []);
      }
    });
    it('does not run ' + key + ' when Alt/Option is held', () => {
      assert.equal(press(key, { alt: true }), false);
      assert.deepEqual(calls, []);
    });
  }
  it('still saves, undoes and redoes on their standard chords', () => {
    for (const [key, shift, expected] of [
      ['s', false, 'save'], ['z', false, 'undo'], ['y', false, 'redo'], ['z', true, 'redo'],
    ] as const) {
      assert.equal(press(key, { shift }), true);
      assert.deepEqual(calls, [expected]);
    }
    assert.equal(press('s', { key: 'ы', code: 'KeyS', target: { tagName: 'INPUT' } }), true);
    assert.deepEqual(calls, ['save']);
  });
  it('leaves undo and redo to native text fields', () => {
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'DIV', isContentEditable: true }]) {
      for (const options of [{ key: 'z' }, { key: 'y' }, { key: 'z', shift: true }]) {
        assert.equal(press(options.key, { ...options, target }), false);
        assert.deepEqual(calls, []);
      }
    }
  });
  it('removes the listener when the page uninstalls it', () => {
    stop();
    assert.equal(press('z'), false);
    assert.deepEqual(calls, []);
  });
});
