/**
 * The Dev panel and the Chat pane take their room from the same page, so one closes for the other (`shell/bridge.ts`):
 * the Chat pane opening asks the page to close its panel; the Dev button closes the pane; a panel that comes back open
 * with the page closes a pane that opened by itself and gives way to one the person opened.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

// The UI kit's entry pulls in `.tsx`, which Node cannot load; the bridge only takes its `toast`.
const UI_STUB = 'data:text/javascript,export const toast = { add() {} }; export const errorToast = () => {};';
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === '@openartifactsai/ui' ? { url: UI_STUB, shortCircuit: true } : nextResolve(specifier, context),
});

const ORIGIN = 'http://127.0.0.1:4000';
const onMessage = new Set<(ev: unknown) => void>();
const win: Record<string, unknown> = {
  addEventListener: (type: string, fn: (ev: unknown) => void) => void (type === 'message' && onMessage.add(fn)),
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void (type === 'message' && onMessage.delete(fn)),
};
win.parent = win;
let refocused = 0;
Object.assign(globalThis, {
  window: win,
  document: { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => ({ focus: () => void refocused++ }) },
  location: new URL('http://127.0.0.1:3000/a/art_dev000000002'),
});

const bridge = await import('../src/shell/bridge.ts');
const { useShell } = await import('../src/shell/store.ts');

const boot = { id: 'art_dev000000002', type: 'page', title: 'Dev', page: `${ORIGIN}/page`, pageUrl: null, pageKind: 'editor', problem: null, url: 'http://127.0.0.1:3000/a/art_dev000000002', version: '1' };

describe('the Dev panel and the Chat pane: one at a time', () => {
  let sent: { openArtifacts?: string; cmd?: string; open?: boolean }[] = [];
  let stop: () => void = () => {};
  const page = { postMessage: (message: never) => void sent.push(message) };
  const devCommands = (): unknown[] => sent.filter((m) => m.cmd === 'dev').map((m) => m.open);
  const report = (open: boolean): void => useShell.getState().setReport({ dev: { open } });

  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    sent = [];
    refocused = 0;
    useShell.setState(useShell.getInitialState(), true);
    useShell.getState().setBoot(boot as never);
    bridge.attachFrame({ contentWindow: page, focus: () => {} } as unknown as HTMLIFrameElement, ORIGIN);
    stop = bridge.startBridge();
  });
  afterEach(() => {
    stop();
    bridge.attachFrame(null, ORIGIN);
    mock.timers.reset();
  });

  it('the Dev button closes the Chat pane and opens the panel', () => {
    report(false);
    useShell.getState().setAskOpen(true, { byPerson: true });
    bridge.showDev(true);
    assert.equal(useShell.getState().askOpen, false);
    assert.deepEqual(devCommands(), [true]);
    report(true);
    assert.deepEqual(devCommands(), [true], 'the panel’s own report closes nothing');
  });

  it('a panel in its own window leaves the Chat pane open, whichever is pressed first, and keeps the focus there', () => {
    let focused = 0;
    bridge.attachFrame({ contentWindow: page, focus: () => void focused++ } as unknown as HTMLIFrameElement, ORIGIN);
    const name = `dev-${'a'.repeat(20)}`;
    const opened: string[][] = [];
    let closed = 0;
    // The panel's window is of the page's origin, which this one may not read; one made just now, for want of it, it may.
    let there = true;
    Object.assign(win, {
      open: (...asked: string[]) => {
        opened.push(asked);
        return { get document() { if (there) throw new Error('SecurityError'); return { getElementById: () => null }; }, close: () => void closed++ };
      },
    });
    useShell.getState().setReport({ dev: { open: false, window: name } });
    useShell.getState().setAskOpen(true, { byPerson: true });
    assert.deepEqual(devCommands(), []);
    bridge.showDev(true);
    assert.equal(useShell.getState().askOpen, true);
    assert.deepEqual(opened, [['', name]], 'the window comes to the front, with nothing loaded in it');
    assert.equal(closed, 0);
    assert.deepEqual(devCommands(), [true]);
    assert.equal(focused, 0);
    there = false;
    bridge.showDev(true);
    assert.equal(closed, 1, 'an empty window is not left there');
    assert.deepEqual(devCommands(), [true, true], 'and the page is asked for its panel');
  });

  it('a panel that comes back from its own window has the room: the Chat pane opened meanwhile closes, not the panel', () => {
    useShell.getState().setReport({ dev: { open: false, window: `dev-${'a'.repeat(20)}` } });
    useShell.getState().setAskOpen(true, { byPerson: true });
    report(true);
    assert.equal(useShell.getState().askOpen, false);
    assert.deepEqual(devCommands(), []);
  });

  it('the Chat pane opening closes an open panel, once, and leaves a closed one alone', () => {
    report(false);
    useShell.getState().setAskOpen(true, { byPerson: true });
    assert.deepEqual(devCommands(), []);
    useShell.getState().setAskOpen(false);
    report(true);
    useShell.getState().setAskOpen(true, { byPerson: true });
    assert.deepEqual(devCommands(), [false]);
    // Another report before the panel's own: nothing more is asked.
    useShell.getState().setReport({ dev: { open: true }, title: 'New' });
    assert.deepEqual(devCommands(), [false]);
    assert.equal(useShell.getState().askOpen, true);
  });

  it('a panel that comes back open closes a pane that opened by itself, and gives way to the person’s', () => {
    useShell.getState().setAskOpen(true);
    report(true);
    assert.equal(useShell.getState().askOpen, false);
    assert.deepEqual(devCommands(), []);

    report(false);
    useShell.getState().setAskOpen(true, { byPerson: true });
    report(true);
    assert.equal(useShell.getState().askOpen, true);
    assert.deepEqual(devCommands(), [false]);
  });

  it('with no bar no Chat pane is drawn, so the panel is left alone', () => {
    useShell.getState().setBarHidden(true);
    useShell.getState().setAskOpen(true, { byPerson: true });
    report(true);
    assert.deepEqual(devCommands(), []);
  });

  it('the panel closed by the Chat pane does not take the focus from it', () => {
    const refocus = (): void => onMessage.forEach((fn) => fn({ data: { openArtifacts: 'dev_refocus' }, source: page, origin: ORIGIN }));
    report(true);
    refocus();
    assert.equal(refocused, 1, 'closed on its own: back to the Dev button');
    useShell.getState().setAskOpen(true, { byPerson: true });
    refocus();
    assert.equal(refocused, 1);
  });
});
