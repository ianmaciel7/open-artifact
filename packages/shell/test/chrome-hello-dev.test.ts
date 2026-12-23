/**
 * What `chrome_hello` says the Shell draws (`shell/bridge.ts`): the Dev button is the bar's, so a Shell with no bar
 * (`?toolbar=0`) leaves `dev` out and the page's frame shows its own button.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, describe, it, mock } from 'node:test';
import { CHROME_DRAWS } from '@openartifactsai/protocol';

// The UI kit's entry pulls in `.tsx`, which Node cannot load; the bridge only takes its `toast`.
const UI_STUB = 'data:text/javascript,export const toast = { add() {} }; export const errorToast = () => {};';
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === '@openartifactsai/ui' ? { url: UI_STUB, shortCircuit: true } : nextResolve(specifier, context),
});

const ORIGIN = 'http://127.0.0.1:4000';
const win: Record<string, unknown> = { addEventListener: () => {}, removeEventListener: () => {} };
win.parent = win;
Object.assign(globalThis, {
  window: win,
  document: { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} },
  location: new URL('http://127.0.0.1:3000/a/art_dev000000001?toolbar=0'),
});

const bridge = await import('../src/shell/bridge.ts');
const { useShell } = await import('../src/shell/store.ts');

const boot = { id: 'art_dev000000001', type: 'page', title: 'Dev', page: `${ORIGIN}/page`, pageUrl: null, pageKind: 'editor', problem: null, url: 'http://127.0.0.1:3000/a/art_dev000000001', version: '1' };

/** The `draws` of the `chrome_hello` a loaded frame is sent. */
function draws(barHidden: boolean): unknown {
  const sent: Array<{ openArtifacts?: string; draws?: unknown }> = [];
  useShell.getState().setBoot(boot as never);
  useShell.getState().setBarHidden(barHidden);
  bridge.attachFrame({ contentWindow: { postMessage: (message: never) => void sent.push(message) } } as unknown as HTMLIFrameElement, ORIGIN);
  bridge.frameLoaded();
  return sent.find((m) => m.openArtifacts === 'chrome_hello')?.draws;
}

describe('the Dev button in `chrome_hello`', () => {
  afterEach(() => {
    bridge.attachFrame(null, ORIGIN);
    mock.timers.reset();
  });
  after(() => useShell.setState(useShell.getInitialState(), true));

  it('is the Shell’s where it draws its bar', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    assert.deepEqual(draws(false), [...CHROME_DRAWS]);
  });

  it('is left to the page’s frame where the bar is hidden', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    assert.deepEqual(draws(true), CHROME_DRAWS.filter((draw) => draw !== 'dev'));
  });
});
