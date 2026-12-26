/**
 * A selected component stays selected only while a component of exactly that
 * name is in the catalog. When it is renamed or deleted the selection clears:
 * it never moves to another component by position or by a similar name.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { listComponents } from '@openartifactsai/design-system-core';
import type { AgentRequest } from '@openartifactsai/runtime';

// The toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let liveFocus: typeof import('../src/lib/stale-focus.ts').liveFocus;
let pruneFocus: typeof import('../src/lib/stale-focus.ts').pruneFocus;
let watchStaleFocus: typeof import('../src/lib/stale-focus.ts').watchStaleFocus;
let useView: typeof import('../src/state/view.ts').useView;
let useFiles: typeof import('../src/state/files.ts').useFiles;
let agent: typeof import('../src/services/agent.ts');
let provideSession: typeof import('../src/services/session.ts').provideSession;
type Focus = import('../src/state/view.ts').Focus;

before(async () => {
  ({ liveFocus, pruneFocus, watchStaleFocus } = await import('../src/lib/stale-focus.ts'));
  ({ useView } = await import('../src/state/view.ts'));
  ({ useFiles } = await import('../src/state/files.ts'));
  agent = await import('../src/services/agent.ts');
  ({ provideSession } = await import('../src/services/session.ts'));
});

const card = (group: string) => `<!-- @dsCard group="${group}" -->\n<div></div>\n`;

/** The catalog the page derives from these component folders. */
const catalog = (...names: string[]) => listComponents(new Map(names.map((name) => [`components/${name}/preview.html`, card('Actions')])));

const button: Focus = { kind: 'component', name: 'Button' };

describe('liveFocus', () => {
  it('clears the selection when the component is renamed', () => {
    assert.equal(liveFocus(button, catalog('ActionButton', 'Toggle')), null);
  });

  it('clears the selection when the component is deleted', () => {
    assert.equal(liveFocus(button, catalog('Toggle')), null);
    assert.equal(liveFocus(button, []), null);
  });

  it('keeps the selection while the name still exists', () => {
    const before = catalog('Button', 'Toggle');
    assert.equal(liveFocus(button, before), button);
    // Moved to another group, or listed in another order: still the same name.
    const moved = listComponents(new Map([
      ['components/Toggle/preview.html', card('Inputs')],
      ['components/Button/preview.html', card('Forms')],
    ]));
    assert.equal(liveFocus(button, moved), button);
  });

  it('never matches a similar name', () => {
    for (const names of [
      ['ButtonGroup', 'IconButton'],
      ['button', 'BUTTON'],
      ['Button ', 'Butto'],
      ['Button-2', 'Buttons'],
    ]) assert.equal(liveFocus(button, catalog(...names)), null, `matched one of ${names.join(', ')}`);
  });

  it('never matches the component that took its place in the list', () => {
    // Button was first; after a delete, the first component is another one.
    assert.equal(liveFocus(button, catalog('Alert', 'Toggle')), null);
  });

  it('leaves other kinds of selection alone', () => {
    const token: Focus = { kind: 'token', family: 'color', name: 'brand' };
    const cover: Focus = { kind: 'cover', name: 'Cover' };
    assert.equal(liveFocus(token, []), token);
    assert.equal(liveFocus(cover, []), cover);
    assert.equal(liveFocus(null, []), null);
  });
});

/** The files store holding these component folders, loaded. */
const load = (...names: string[]): void => {
  const server = Object.fromEntries(names.map((name) => [`components/${name}/preview.html`, card('Actions')]));
  const listing = Object.fromEntries(Object.keys(server).map((path) => [path, { hash: path, size: 1 }]));
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null });
  useFiles.getState().load({ title: 'T', readOnly: false, listing, server });
};

/** One edit that renames a component folder (its preview moves). */
const rename = (from: string, to: string): void =>
  useFiles.getState().edit({ [`components/${from}/preview.html`]: null, [`components/${to}/preview.html`]: card('Actions') });
const remove = (name: string): void => useFiles.getState().edit({ [`components/${name}/preview.html`]: null });
const add = (name: string): void => useFiles.getState().edit({ [`components/${name}/preview.html`]: card('Actions') });
const select = (name: string): void => useView.getState().setFocus({ kind: 'component', name });
const focus = (): Focus | null => useView.getState().focus;

describe('pruneFocus', () => {
  beforeEach(() => useView.getState().setFocus(null));

  it('checks the selection against the catalog the store holds now', () => {
    load('Button', 'IconButton');
    select('Button');
    pruneFocus();
    assert.deepEqual(focus(), button);

    remove('Button');
    pruneFocus();
    assert.equal(focus(), null);
  });
});

describe('watchStaleFocus: the store update itself prunes, with no render or effect in between', () => {
  let stop: () => void = () => undefined;
  beforeEach(() => {
    useView.getState().setFocus(null);
    load('Button', 'IconButton');
    stop = watchStaleFocus();
  });
  afterEach(() => stop());

  it('keeps a selection of the new name made right after a rename', () => {
    select('Button');
    rename('Button', 'Toggle');
    assert.equal(focus(), null, 'the old name is no longer selected once the rename is in the store');
    // Selected straight away, before anything else runs: the catalog it is checked against is the renamed one.
    select('Toggle');
    assert.deepEqual(focus(), { kind: 'component', name: 'Toggle' });
  });

  it('clears a removed component at once', () => {
    select('Button');
    remove('Button');
    assert.equal(focus(), null);
  });

  it('does not bring back a selection when a removed name is added again', () => {
    select('Button');
    remove('Button');
    add('Button');
    assert.equal(focus(), null);
  });

  it('clears a selection made of a name that is not in the catalog', () => {
    select('Toggle');
    assert.equal(focus(), null);
    select('IconButton');
    assert.deepEqual(focus(), { kind: 'component', name: 'IconButton' });
  });

  it('leaves the selection alone while the files load', () => {
    stop();
    useFiles.setState({ status: 'loading', texts: {}, listing: {} });
    stop = watchStaleFocus();
    select('Button');
    assert.deepEqual(focus(), button);
    load('Button');
    assert.deepEqual(focus(), button);
  });
});

describe('the agent boundary', () => {
  let sent: AgentRequest[];
  beforeEach(() => {
    sent = [];
    provideSession({
      artifact: {},
      viewer: { name: 'Ana' },
      canEdit: true,
      isOwner: true,
      agent: { send: async (request: AgentRequest) => (sent.push(request), { status: 'delivered' }) },
      assets: null, room: null, downloads: null, comments: null, history: null, shell: null,
    } as unknown as Parameters<typeof provideSession>[0]);
    load('Button', 'IconButton');
    // No watcher here: the selection is left stale, as it is between a change and its check.
    select('Button');
    remove('Button');
    assert.deepEqual(focus(), button, 'the stale selection is still in the view store');
  });

  it('does not name a removed component in the view context', () => {
    assert.equal(agent.currentViewContext().focus, null);
    select('IconButton');
    assert.deepEqual(agent.currentViewContext().focus, { kind: 'component', name: 'IconButton' });
  });

  it('does not name a removed component in "Send to agent"', async () => {
    await agent.sendToAgent('make it bigger');
    assert.equal(sent.length, 1);
    const [request] = sent;
    assert.equal(request!.text, 'make it bigger');
    assert.equal(request!.selectionSnapshot, undefined);
    assert.equal((request!.context as { view: { focus: unknown } }).view.focus, null);
  });

  it('still names a component that exists', async () => {
    select('IconButton');
    await agent.sendToAgent('make it bigger');
    assert.match(sent[0]!.text, /IconButton/);
    assert.ok(sent[0]!.selectionSnapshot);
  });
});
