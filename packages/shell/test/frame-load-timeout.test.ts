/**
 * The page's frame that has not loaded and not reported (`shell/bridge.ts`): after `FRAME_LOAD_TIMEOUT_MS` of visible
 * time the Shell says so over the cover, with Try again, and leaves the frame loading. A late `load` or report takes
 * the notice away. A `load`, a report or an unmount ends the watch.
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
const pageListeners = new Set<() => void>();
const page = {
  visibilityState: 'visible',
  addEventListener: (type: string, listener: () => void) => void (type === 'visibilitychange' && pageListeners.add(listener)),
  removeEventListener: (type: string, listener: () => void) => void (type === 'visibilitychange' && pageListeners.delete(listener)),
};
/** The monotonic clock (`performance.now()`), moved together with the mocked timers. */
let now = 0;
const pass = (ms: number) => {
  now += ms;
  mock.timers.tick(ms);
};
const setVisibility = (state: 'visible' | 'hidden') => {
  page.visibilityState = state;
  for (const listener of [...pageListeners]) listener();
};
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

describe('a page frame that has not loaded', () => {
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
    mock.method(performance, 'now', () => now);
    page.visibilityState = 'visible';
    useShell.getState().setBoot(boot as never);
  });
  afterEach(() => {
    bridge.attachFrame(null, ORIGIN);
    mock.timers.reset();
    mock.restoreAll();
  });

  /** What the Shell says about the frame: the slow notice, or a problem state (which would take the frame away). */
  const shownProblem = () => useShell.getState().boot?.problem ?? (useShell.getState().frameSlow ? 'slow' : null);
  const report = (frame: HTMLIFrameElement) =>
    listeners.get('message')!({ source: frame.contentWindow, origin: ORIGIN, data: { openArtifacts: 'chrome_report', report: {} } });

  it('says so and keeps the frame loading', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT - 1000);
    assert.equal(shownProblem(), null);
    pass(1000);
    assert.equal(shownProblem(), 'slow');
    // The frame stays: the boot still has its page and no problem, and the cover is still over it.
    assert.equal(useShell.getState().boot?.page, boot.page);
    assert.equal(useShell.getState().boot?.problem, null);
    assert.equal(useShell.getState().pageReady, false);
  });

  it('shows the page when its load comes late', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT + 10_000);
    bridge.frameLoaded();
    pass(2000);
    assert.equal(shownProblem(), null);
    assert.equal(useShell.getState().pageReady, true);
  });

  it('shows the page when its report comes late', () => {
    const frame = newFrame();
    bridge.attachFrame(frame, ORIGIN);
    pass(TIMEOUT + 10_000);
    report(frame);
    assert.equal(shownProblem(), null);
    assert.equal(useShell.getState().pageReady, true);
  });

  it('takes the notice away with the frame', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT);
    bridge.attachFrame(null, ORIGIN);
    assert.equal(shownProblem(), null);
  });

  it('counts only the time the tab is visible', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    setVisibility('hidden');
    pass(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
    setVisibility('visible');
    pass(TIMEOUT);
    assert.notEqual(shownProblem(), null);
  });

  it('is not watched once it loaded', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    bridge.frameLoaded();
    pass(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
  });

  it('is not watched once it reported, even while it asks for the cover', () => {
    const frame = newFrame();
    bridge.attachFrame(frame, ORIGIN);
    listeners.get('message')!({ source: frame.contentWindow, origin: ORIGIN, data: { openArtifacts: 'chrome_report', report: { ready: false } } });
    pass(TIMEOUT * 4);
    assert.equal(shownProblem(), null);
  });

  it('is not watched once it unmounted, and a new frame gets its own time', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT - 1000);
    bridge.attachFrame(null, ORIGIN);
    pass(TIMEOUT);
    assert.equal(shownProblem(), null);
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT - 1000);
    assert.equal(shownProblem(), null);
    pass(1000);
    assert.notEqual(shownProblem(), null);
  });

  it('adds up short visible stretches, not the moments it looks', () => {
    setVisibility('hidden');
    bridge.attachFrame(newFrame(), ORIGIN);
    for (let i = 0; i < TIMEOUT / 1000; i++) {
      pass(999);
      setVisibility('visible');
      pass(1);
      setVisibility('hidden');
    }
    assert.equal(shownProblem(), null);
    setVisibility('visible');
    pass(TIMEOUT - TIMEOUT / 1000 - 1);
    assert.equal(shownProblem(), null);
    pass(1);
    assert.notEqual(shownProblem(), null);
  });

  it('counts visible time that passed while its timer could not run', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    now += 45_000; // the thread was busy: no timer ran
    setVisibility('hidden');
    assert.equal(shownProblem(), null);
    setVisibility('visible');
    pass(1);
    assert.notEqual(shownProblem(), null);
  });

  it('gives each frame in turn its own time, and listens only while it watches', () => {
    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT - 1000);
    const second = newFrame();
    bridge.attachFrame(second, ORIGIN);
    assert.equal(pageListeners.size, 1);
    setVisibility('hidden');
    setVisibility('visible');
    pass(TIMEOUT - 1);
    assert.equal(shownProblem(), null);
    bridge.frameLoaded();
    assert.equal(pageListeners.size, 0);

    const third = newFrame();
    bridge.attachFrame(third, ORIGIN);
    listeners.get('message')!({ source: third.contentWindow, origin: ORIGIN, data: { openArtifacts: 'chrome_report', report: {} } });
    assert.equal(pageListeners.size, 0);

    bridge.attachFrame(newFrame(), ORIGIN);
    bridge.attachFrame(null, ORIGIN);
    assert.equal(pageListeners.size, 0);
    setVisibility('hidden');
    setVisibility('visible');
    pass(TIMEOUT * 4);
    assert.equal(shownProblem(), null);

    bridge.attachFrame(newFrame(), ORIGIN);
    pass(TIMEOUT);
    assert.notEqual(shownProblem(), null);
    assert.equal(pageListeners.size, 0);
  });

  const reloadFrame = () => {
    let reloads = 0;
    const frame = { contentWindow: { postMessage() {}, location: { reload() { reloads++; } } } } as unknown as HTMLIFrameElement;
    return { frame, reloads: () => reloads };
  };

  it('reloads the same frame after an unacknowledged files_changed', () => {
    const first = reloadFrame();
    bridge.attachFrame(first.frame, ORIGIN);
    bridge.filesChanged(['old.txt']);
    pass(999);
    assert.equal(first.reloads(), 0);
    pass(1);
    assert.equal(first.reloads(), 1);
  });

  it('does not reload a replacement frame for the old frame’s files_changed', () => {
    const first = reloadFrame();
    const second = reloadFrame();
    bridge.attachFrame(first.frame, ORIGIN);
    bridge.filesChanged(['old.txt']);
    pass(500);
    bridge.attachFrame(second.frame, ORIGIN);
    pass(500);
    assert.equal(first.reloads(), 0);
    assert.equal(second.reloads(), 0);
  });

  it('does not reload a remounted frame for a notification before unmount', () => {
    const first = reloadFrame();
    const second = reloadFrame();
    bridge.attachFrame(first.frame, ORIGIN);
    bridge.filesChanged(['old.txt']);
    bridge.attachFrame(null, ORIGIN);
    bridge.attachFrame(second.frame, ORIGIN);
    pass(1000);
    assert.equal(first.reloads(), 0);
    assert.equal(second.reloads(), 0);
  });

  it('keeps the fallback when attaching the same frame and origin again', () => {
    const first = reloadFrame();
    bridge.attachFrame(first.frame, ORIGIN);
    bridge.filesChanged(['old.txt']);
    bridge.attachFrame(first.frame, ORIGIN);
    pass(1000);
    assert.equal(first.reloads(), 1);
  });

  it('gives a replacement frame its own files_changed fallback', () => {
    const first = reloadFrame();
    const second = reloadFrame();
    bridge.attachFrame(first.frame, ORIGIN);
    bridge.filesChanged(['old.txt']);
    pass(500);
    bridge.attachFrame(second.frame, ORIGIN);
    bridge.filesChanged(['new.txt']);
    pass(500);
    assert.equal(second.reloads(), 0);
    pass(500);
    assert.equal(first.reloads(), 0);
    assert.equal(second.reloads(), 1);
  });
});
