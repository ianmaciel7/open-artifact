import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { controlFor, initialProps, liveScript, LivePropsLink, parseDefault, literalSelectOptions, literalSelectRead, literalSelectValue } from '../src/lib/live-props.ts';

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

describe('typed literal select values', () => {
  it('keeps mixed literal prop types and an empty string distinct from an omitted optional prop', () => {
    const control = controlFor({ name: 'variant', type: "1 | '1' | true | 'true' | '' | 'primary'" });
    if (control?.kind !== 'select') assert.fail('expected selectable literals');
    const choices = literalSelectOptions(control, true);
    assert.equal(choices.length, 7);
    assert.equal(new Set(choices.map((option) => option.value)).size, choices.length);
    assert.equal(new Set(choices.map((option) => option.label)).size, choices.length);
    assert.notEqual(literalSelectValue(control, ''), literalSelectValue(control, undefined));
    for (const value of [1, '1', true, 'true', '', 'primary', undefined]) {
      assert.strictEqual(literalSelectRead(control, literalSelectValue(control, value)), value);
    }
    assert.equal(literalSelectRead(control, 'unknown'), undefined);
    assert.equal(literalSelectOptions(control, false).length, 6, 'required props have no omit option');
    const frame = bootFrame(liveScript('DS', 'Button', { variant: 1 }, 'typed-1'));
    for (const [rev, value] of ['1', true, 'true', ''].entries()) {
      const decoded = literalSelectRead(control, literalSelectValue(control, value));
      frame.deliver({ id: 'typed-1', openArtifactsProps: { variant: decoded }, rev: rev + 1 });
    }
    assert.deepEqual(frame.renders, [{ variant: 1 }, { variant: '1' }, { variant: true }, { variant: 'true' }, { variant: '' }]);
  });

  it('keeps ordinary variant labels and defaults unchanged', () => {
    const control = controlFor({ name: 'size', type: "'sm' | 'md' | 'lg'" });
    if (control?.kind !== 'select') assert.fail('expected selectable literals');
    assert.deepEqual(literalSelectOptions(control, false).map((option) => option.label), ['sm', 'md', 'lg']);
    const props = initialProps([{ name: 'size', type: "'sm' | 'md' | 'lg'", optional: false, defaultValue: "'md'" }]);
    assert.equal(literalSelectRead(control, literalSelectValue(control, props.size)), 'md');
  });
});

describe('liveScript', () => {
  it('escapes markup in the props', () => {
    const script = liveScript('DS', 'Button', { children: '</script><b>' }, 'x');
    assert.ok(!script.slice(8, -9).includes('</script>'));
  });
});

/**
 * A preview frame running `liveScript` against a stand-in React, as the browser would boot it. The stand-in renders
 * the frame's error boundary as React does: one instance per key (a new key remounts it), `getDerivedStateFromError`
 * and `componentDidCatch` when its child throws, and a boundary in its failed state renders nothing.
 */
function bootFrame(script: string, components: Record<string, unknown> | null = { Button: () => null }) {
  const posted: Record<string, unknown>[] = [];
  const renders: Record<string, unknown>[] = [];
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  let roots = 0;
  let mounts = 0;
  // Objects made in the frame's realm, compared here as plain data.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const parent = { postMessage: (message: Record<string, unknown>) => { posted.push(plain(message)); } };
  interface Element { type: unknown; key: unknown; props: Record<string, unknown> }
  interface Boundary { props: Record<string, unknown>; state: Record<string, unknown>; render(): unknown; componentDidMount?(): void; componentDidUpdate?(): void; componentDidCatch?(error: unknown): void }
  function Component(this: Boundary, props: Record<string, unknown>) {
    this.props = props;
  }
  const React = {
    Component,
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => {
      const { key = null, ...rest } = props ?? {};
      return { type, key, props: children.length ? { ...rest, children: children[0] } : rest };
    },
  };
  /** One root: renders an element, keeping the boundary instance while its key stays the same. */
  const createRoot = () => {
    roots++;
    let instance: Boundary | null = null;
    let key: unknown;
    const leaf = (element: Element): void => {
      // A memo or forwardRef component is an object holding the function React calls.
      const exotic = element.type as { type?: unknown; render?: unknown };
      const call = typeof element.type === 'function' ? element.type : (exotic.type ?? exotic.render);
      (call as (props: Record<string, unknown>) => unknown)(element.props);
      renders.push(plain(element.props));
    };
    return {
      render: (element: Element) => {
        const type = element.type as { prototype?: { render?: unknown }; getDerivedStateFromError?(error: unknown): Record<string, unknown> } & (new (props: Record<string, unknown>) => Boundary);
        if (!type.prototype?.render) return leaf(element);
        const fresh = !instance || key !== element.key;
        if (fresh) {
          instance = new type(element.props);
          key = element.key;
          mounts++;
        } else instance!.props = element.props;
        const boundary = instance!;
        const child = boundary.render() as Element | null;
        let caught: unknown;
        try {
          if (child) leaf(child);
        } catch (error) {
          caught = error;
          boundary.state = { ...boundary.state, ...type.getDerivedStateFromError?.(error) };
        }
        if (fresh) boundary.componentDidMount?.();
        else boundary.componentDidUpdate?.();
        if (caught !== undefined) boundary.componentDidCatch?.(caught);
      },
    };
  };
  // `null` stands for a bundle that never set its namespace.
  const window: Record<string, unknown> = { React, ReactDOM: { createRoot }, DS: components ?? undefined };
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
  return { parent, posted, renders, deliver, roots: () => roots, mounts: () => mounts, listening: () => listeners.length > 0 };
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
    assert.deepEqual(sent, [{ id: 'live-1.1', openArtifactsProps: { size: 'lg' }, rev: 1 }]);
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
    assert.deepEqual(sent, [{ id: 'live-1.2', openArtifactsProps: { size: 'lg' }, rev: 1 }]);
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

describe('live props render errors', () => {
  const Button = (props: Record<string, unknown>) => {
    if (props.size === 'boom') throw new Error('Button cannot be boom');
    return null;
  };
  const errors = (posted: Record<string, unknown>[]) => posted.filter((message) => 'openArtifactsPreviewError' in message);

  it('reports a render error with the props revision that caused it', () => {
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'), { Button });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'boom' }, rev: 1 });
    assert.deepEqual(errors(frame.posted), [{ openArtifactsPreviewError: 'Button cannot be boom', id: 'live-1.1', rev: 1 }]);
  });

  it('renders the next props after a render error, instead of staying blank', () => {
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'), { Button });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'boom' }, rev: 1 });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'lg' }, rev: 2 });
    assert.deepEqual(frame.renders.at(-1), { size: 'lg' }, 'the component is back with the props that work');
    assert.equal(errors(frame.posted).length, 1, 'the props that work report nothing');
    assert.equal(frame.roots(), 1, 'recovering does not make a new React root');
  });

  it('keeps the component mounted across ordinary props changes, so its own state stays', () => {
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'), { Button });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'lg' }, rev: 1 });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'lg', variant: 'danger' }, rev: 2 });
    assert.equal(frame.mounts(), 1, 'a props change re-renders the same instance');
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'boom' }, rev: 3 });
    frame.deliver({ id: 'live-1.1', openArtifactsProps: { size: 'sm' }, rev: 4 });
    assert.equal(frame.mounts(), 2, 'only a failed render is mounted again');
  });

  it('numbers the props it sends, from the document written with revision 0', () => {
    const sent: unknown[] = [];
    const link = new LivePropsLink((message) => sent.push(message));
    link.load('live-1.1', { size: 'sm' });
    link.update({ size: 'md' });
    link.update({ size: 'lg' }); // Both before the frame listens: only the latest is replayed, with its number.
    link.receive({ openArtifactsLiveReady: true, id: 'live-1.1' });
    link.update({ size: 'xl' });
    assert.deepEqual(sent, [
      { id: 'live-1.1', openArtifactsProps: { size: 'lg' }, rev: 2 },
      { id: 'live-1.1', openArtifactsProps: { size: 'xl' }, rev: 3 },
    ]);
  });

  it('shows an error of the props the document was written with, when the page repeats them on mount', () => {
    const link = new LivePropsLink(() => assert.fail('the document already has these props'));
    const written = { size: 'boom' };
    link.load('live-1.1', written);
    link.update(written); // The page's props effect runs once on mount with the same props.
    const frame = bootFrame(liveScript('DS', 'Button', written, 'live-1.1'), { Button });
    const results = frame.posted.map((message) => link.receive(message));
    assert.deepEqual(results.filter(Boolean), [{ error: 'Button cannot be boom' }]);
  });

  it('ignores an error from props it has since replaced, and shows one from the latest', () => {
    const sent: { openArtifactsProps: Record<string, unknown> }[] = [];
    const link = new LivePropsLink((message) => sent.push(message));
    link.load('live-1.1', { size: 'sm' });
    const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'live-1.1'), { Button });
    for (const message of frame.posted) link.receive(message);
    link.update({ size: 'boom' });
    frame.deliver(sent.at(-1)); // The frame fails on "boom"...
    link.update({ size: 'lg' }); // ...while the owner has already picked "lg".
    for (const message of errors(frame.posted)) assert.equal(link.receive(message), null, 'the "boom" error is about props no longer shown');
    frame.deliver(sent.at(-1));
    assert.deepEqual(frame.renders.at(-1), { size: 'lg' });
    link.update({ size: 'boom' });
    frame.deliver(sent.at(-1));
    assert.deepEqual(link.receive(errors(frame.posted).at(-1)), { error: 'Button cannot be boom' }, 'an error of the latest props is shown');
    assert.deepEqual(link.receive({ openArtifactsPreviewError: 'React is not loaded', id: 'live-1.1' }), { error: 'React is not loaded' }, 'an error of the document itself is always shown');
  });
});

describe('live props export check', () => {
  const errors = (frame: ReturnType<typeof bootFrame>) => frame.posted.filter((m) => 'openArtifactsPreviewError' in m).map((m) => String(m['openArtifactsPreviewError']));

  it('says the bundle did not set its namespace when window.<namespace> is missing', () => {
    const frame = bootFrame(liveScript('DS', 'Button', {}, 'x'), null);
    assert.deepEqual(frame.renders, []);
    const [error, ...more] = errors(frame);
    assert.equal(more.length, 0);
    assert.match(error!, /window\.DS is not set/);
    assert.match(error!, /components\/bundle\.js/);
  });

  it('names what the namespace does export when the component is not among them', () => {
    const frame = bootFrame(liveScript('DS', 'Button', {}, 'x'), { Badge: () => null, Card: () => null });
    assert.deepEqual(frame.renders, []);
    const [error] = errors(frame);
    assert.match(error!, /Button is not on window\.DS/);
    assert.match(error!, /Badge, Card/);
  });

  it('refuses an export that is not a component instead of rendering it as an HTML element', () => {
    // React renders a string type as a plain element: `"button"` would show a native button, an imitation of the real one.
    for (const value of ['button', 42, { label: 'Button' }, null]) {
      const frame = bootFrame(liveScript('DS', 'Button', { children: 'Go' }, 'x'), { Button: value });
      assert.deepEqual(frame.renders, [], `nothing renders for ${JSON.stringify(value)}`);
      const [error] = errors(frame);
      assert.match(error!, /window\.DS\.Button is not a React component/, `the error for ${JSON.stringify(value)}`);
    }
  });

  it('renders a memo or forwardRef component', () => {
    const inner = (props: Record<string, unknown>) => props;
    for (const kind of ['react.memo', 'react.forward_ref']) {
      const component = kind === 'react.memo' ? { $$typeof: Symbol.for(kind), type: inner } : { $$typeof: Symbol.for(kind), render: inner };
      const frame = bootFrame(liveScript('DS', 'Button', { size: 'sm' }, 'x'), { Button: component });
      assert.deepEqual(errors(frame), [], kind);
      assert.deepEqual(frame.renders, [{ size: 'sm' }], kind);
    }
  });

  it('checks the export again on the next props, so a bundle that sets it late renders', () => {
    const components: Record<string, unknown> = {};
    const frame = bootFrame(liveScript('DS', 'Button', {}, 'x'), components);
    assert.equal(errors(frame).length, 1);
    components['Button'] = () => null;
    frame.deliver({ id: 'x', openArtifactsProps: { size: 'lg' }, rev: 1 });
    assert.deepEqual(frame.renders, [{ size: 'lg' }]);
    assert.equal(errors(frame).length, 1, 'no new error');
  });
});
