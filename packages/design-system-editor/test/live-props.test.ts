import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { controlFor, initialProps, liveScript, LivePropsLink, parseDefault } from '../src/lib/live-props.ts';

describe('controlFor', () => {
  it('maps declared types to controls', () => {
    assert.deepEqual(controlFor({ name: 'variant', type: "'primary' | 'secondary' | 'ghost'" }), { kind: 'select', options: ['primary', 'secondary', 'ghost'] });
    assert.deepEqual(controlFor({ name: 'disabled', type: 'boolean' }), { kind: 'boolean' });
    assert.deepEqual(controlFor({ name: 'size', type: 'number | undefined' }), { kind: 'number' });
    assert.deepEqual(controlFor({ name: 'label', type: 'string' }), { kind: 'text' });
    assert.deepEqual(controlFor({ name: 'children', type: 'React.ReactNode' }), { kind: 'text', multiline: true });
    assert.deepEqual(controlFor({ name: 'items', type: 'string[]' }), { kind: 'json' });
  });

  it('skips functions and refs', () => {
    assert.equal(controlFor({ name: 'onClick', type: '(event: MouseEvent) => void' }), null);
    assert.equal(controlFor({ name: 'ref', type: 'Ref<HTMLButtonElement>' }), null);
  });
});

describe('initial props', () => {
  it('reads defaults and fills required props', () => {
    assert.equal(parseDefault({ kind: 'select', options: ['a', 'b'] }, "'b'"), 'b');
    assert.equal(parseDefault({ kind: 'boolean' }, 'true'), true);
    assert.deepEqual(
      initialProps([
        { name: 'variant', type: "'primary' | 'ghost'", optional: true, defaultValue: "'ghost'" },
        { name: 'tone', type: "'info' | 'warn'", optional: false },
        { name: 'children', type: 'ReactNode', optional: true },
        { name: 'title', type: 'string', optional: false },
        { name: 'onClick', type: '() => void', optional: true },
      ]),
      { variant: 'ghost', tone: 'info', children: 'Label', title: 'Title' },
    );
  });
});

describe('liveScript', () => {
  it('escapes markup in the props', () => {
    const script = liveScript('DS', 'Button', { children: '</script><b>' }, 'x');
    assert.ok(!script.slice(8, -9).includes('</script>'));
  });
});

/** A preview frame running `liveScript` against a stand-in React, as the browser would boot it. */
function bootFrame(script: string) {
  const posted: Record<string, unknown>[] = [];
  const renders: Record<string, unknown>[] = [];
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  let roots = 0;
  // Objects made in the frame's realm, compared here as plain data.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const parent = { postMessage: (message: Record<string, unknown>) => { posted.push(plain(message)); } };
  const window: Record<string, unknown> = {
    React: { createElement: (_component: unknown, props: Record<string, unknown>) => ({ props }) },
    ReactDOM: { createRoot: () => { roots++; return { render: (element: { props: Record<string, unknown> }) => { renders.push(plain(element.props)); } }; } },
    DS: { Button: () => null },
  };
  const context = {
    window,
    parent,
    document: { getElementById: () => ({}) },
    addEventListener: (name: string, callback: (event: { source: unknown; data: unknown }) => void) => {
      if (name === 'message') listeners.push(callback);
    },
  };
  Object.assign(window, context);
  runInNewContext(script.replace(/^<script>|<\/script>$/g, ''), context);
  const deliver = (data: unknown, source: unknown = parent): void => {
    for (const listener of listeners) listener({ source, data });
  };
  return { parent, posted, renders, deliver, roots: () => roots, listening: () => listeners.length > 0 };
}

describe('live props frame handshake', () => {
  it('says it is ready only once it listens for props', () => {
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'));
    assert.ok(frame.listening());
    assert.deepEqual(frame.posted, [{ openArtifactsLiveReady: true, id: 'live-1.1' }]);
    assert.deepEqual(frame.renders, [{ size: 'sm' }]);
  });

  it('replays props changed before the frame was ready', () => {
    const sent: unknown[] = [];
    const link = new LivePropsLink((message) => sent.push(message));
    link.load('live-1.1', { size: 'sm' });
    link.update({ size: 'lg' }); // The frame's document is still loading: nothing listens yet.
    assert.deepEqual(sent, [], 'nothing is posted into a document that cannot hear it');
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'));
    for (const message of frame.posted) assert.equal(link.receive(message), null);
    assert.deepEqual(sent, [{ id: 'live-1.1', openArtifactsProps: { size: 'lg' } }]);
    for (const message of sent) frame.deliver(message);
    assert.deepEqual(frame.renders.at(-1), { size: 'lg' }, 'the frame ends on the latest props, not the ones in its document');
  });

  it('sends later changes at once and keeps the same React root', () => {
    const sent: unknown[] = [];
    const link = new LivePropsLink((message) => sent.push(message));
    link.load('live-1.1', { size: 'sm' });
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'));
    for (const message of frame.posted) link.receive(message);
    assert.deepEqual(sent, [], 'no replay when the document already has the latest props');
    link.update({ size: 'lg' });
    link.update({ size: 'lg', variant: 'danger' });
    for (const message of sent) frame.deliver(message);
    assert.deepEqual(frame.renders, [{ size: 'sm' }, { size: 'lg' }, { size: 'lg', variant: 'danger' }]);
    assert.equal(frame.roots(), 1, 'a props change re-renders, it does not remount');
  });

  it('ignores the ready and errors of an older document of the same frame', () => {
    const sent: unknown[] = [];
    const link = new LivePropsLink((message) => sent.push(message));
    link.load('live-1.1', { size: 'sm' });
    link.receive({ openArtifactsLiveReady: true, id: 'live-1.1' });
    link.load('live-1.2', { size: 'sm' }); // The head changed: a new document is loading.
    link.update({ size: 'lg' });
    assert.equal(link.receive({ openArtifactsLiveReady: true, id: 'live-1.1' }), null);
    assert.equal(link.receive({ openArtifactsPreviewError: 'old failure', id: 'live-1.1' }), null);
    assert.deepEqual(sent, [], 'the old document is no longer the frame');
    link.receive({ openArtifactsLiveReady: true, id: 'live-1.2' });
    assert.deepEqual(sent, [{ id: 'live-1.2', openArtifactsProps: { size: 'lg' } }]);
    assert.deepEqual(link.receive({ openArtifactsPreviewError: 'new failure', id: 'live-1.2' }), { error: 'new failure' });
  });

  it('ignores malformed messages on the page', () => {
    const link = new LivePropsLink(() => assert.fail('nothing to send'));
    link.load('live-1.1', { size: 'sm' });
    for (const data of [null, 'ready', 42, [], { id: 'live-1.1' }, { id: 'live-1.1', openArtifactsPreviewError: 3 }]) assert.equal(link.receive(data), null);
  });

  it('applies props only from its parent, for its own document, in the right shape', () => {
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'));
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'lg' } }, {}); // Another window.
    frame.deliver({ id: 'live-1.2', openArtifactsProps: { size: 'lg' } }); // Another document.
    for (const props of [null, 'lg', 7, ['lg'], true]) frame.deliver({ id: 'live-1.1', openArtifactsProps: props });
    assert.deepEqual(frame.renders, [{ size: 'sm' }]);
    frame.deliver({ id: 'live-1.1', openArtifactsProps: {} });
    assert.deepEqual(frame.renders, [{ size: 'sm' }, {}], 'empty props are still props');
  });
});
