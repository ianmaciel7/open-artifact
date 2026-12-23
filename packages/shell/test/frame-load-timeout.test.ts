/**
 * The page's frame that never loads and never reports (`shell/bridge.ts`): after `FRAME_LOAD_TIMEOUT_MS` of visible
 * time the cover gives way to the problem state with Try again. A `load`, a report or an unmount ends the watch.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

// The UI kit's entry pulls in `.tsx`, which Node cannot load; the bridge only takes its `toast`.
const UI_STUB = 'data:text/javascript,export const toast = { add() {} }; export const errorToast = () => {};';
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === '@openartifactsai/ui' ? { url: UI_STUB, shortCircuit: true } : nextResolve(specifier, context),
});

const ORIGIN = 'http://127.0.0.1:4000';
const TIMEOUT = 30_000;
const listeners = new Map<string, (event: unknown) => void>();
const page = { visibilityState: 'visible' };
const win: Record<string, unknown> = {
  addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  removeEventListener: (type: string) => listeners.delete(type),
};
win.parent = win;
Object.assign(globalThis, { window: win, document: page, location: new URL('http://127.0.0.1:3000/a/art_slow00000001') });

const bridge = await import('../src/shell/bridge.ts');
const { useShell } = await import('../src/shell/store.ts');

const boot = { id: 'art_slow00000001', type: 'page', title: 'Slow', page: `${ORIGIN}/page`, pageUrl: null, pageKind: 'editor', problem: null, url: 'http://127.0.0.1:3000/a/art_slow00000001', version: '1' };
const newFrame = () => ({ contentWindow: { postMessage() {} } }) as unknown as HTMLIFrameElement;

describe('a page frame that never loads', () => {
  let stop: () => void;
  before(() => {
    useShell.getState().setBoot(boot as never);
    stop = bridge.startBridge();
  });
  after(() => {
    stop();
    useShell.setState(useShell.getInitialState(), true);
  });
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    page.visibilityState = 'visible';
    useShell.getState().setBoot(boot as never);
  });
  afterEach(() => {
    bridge.attachFrame(null, ORIGIN);
    mock.timers.reset();
  });

  const shownProblem = () => useShell.getState().boot?.problem ?? null;

  it('gives way to the problem state, with Try again', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    assert.equal(useShell.getState().pageReady, false);
    mock.timers.tick(TIMEOUT - 1000);
    assert.equal(shownProblem(), null);
    mock.timers.tick(1000);
    assert.match(shownProblem() ?? '', /did not finish loading/);
    assert.equal(useShell.getState().canRetry, true);
    assert.equal(useShell.getState().pageReady, true);
    assert.equal(useShell.getState().boot?.page, null);
  });

  it('counts only the time the tab is visible', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    page.visibilityState = 'hidden';
    mock.timers.tick(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
    page.visibilityState = 'visible';
    mock.timers.tick(TIMEOUT);
    assert.notEqual(shownProblem(), null);
  });

  it('is not watched once it loaded', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    bridge.frameLoaded();
    mock.timers.tick(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
  });

  it('is not watched once it reported, even while it asks for the cover', () => {
    const frame = newFrame();
    bridge.attachFrame(frame, ORIGIN);
    listeners.get('message')!({ source: frame.contentWindow, origin: ORIGIN, data: { openArtifacts: 'chrome_report', report: { ready: false } } });
    mock.timers.tick(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
  });

  it('is not watched once it unmounted, and a new frame gets its own time', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    mock.timers.tick(TIMEOUT - 1000);
    bridge.attachFrame(null, ORIGIN);
    mock.timers.tick(TIMEOUT);
    assert.equal(shownProblem(), null);
    bridge.attachFrame(newFrame(), ORIGIN);
    mock.timers.tick(TIMEOUT - 1000);
    assert.equal(shownProblem(), null);
    mock.timers.tick(1000);
    assert.notEqual(shownProblem(), null);
  });
});
