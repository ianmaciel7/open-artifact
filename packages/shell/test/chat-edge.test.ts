/**
 * Regression tests for the Chat pane's resize edge (`ChatEdge`, `useChatWidth`), `HandOverPicker`'s Send icon outside
 * Chat, and `AskPane`'s empty-state guard while directed history is loading, failed, or switching artifact/role.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { build } from 'esbuild';

interface Listener {
  fn: (event: unknown) => void;
  capture: boolean;
}

function makeFakeWindow(innerWidth = 1200) {
  const listeners = new Map<string, Listener[]>();
  const view = {
    innerWidth,
    addEventListener(type: string, fn: (event: unknown) => void, capture = false): void {
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (event: unknown) => void, capture = false): void {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.capture !== Boolean(capture)),
      );
    },
    fire(type: string, event: Record<string, unknown> = {}): void {
      for (const entry of [...(listeners.get(type) ?? [])]) {
        entry.fn({ type, ...event });
      }
    },
    listenerCount(type?: string): number {
      if (type) return listeners.get(type)?.length ?? 0;
      let total = 0;
      for (const list of listeners.values()) total += list.length;
      return total;
    },
  };
  return view;
}

function makeFakeDocument(view: ReturnType<typeof makeFakeWindow>) {
  const appended: Array<{ isConnected: boolean; remove(): void }> = [];
  const doc = {
    defaultView: view,
    fullscreenElement: null,
    createElement() {
      const node = {
        attributes: new Map<string, string>(),
        style: { cssText: '' },
        parent: null as unknown,
        get isConnected() {
          return this.parent !== null;
        },
        setAttribute(name: string, value: string) {
          this.attributes.set(name, value);
        },
        remove() {
          this.parent = null;
        },
      };
      appended.push(node);
      return node;
    },
    body: {
      append(node: { parent: unknown }) {
        node.parent = doc.body;
      },
    },
    hasCover(): boolean {
      return appended.some((node) => node.isConnected);
    },
  };
  return doc;
}

function makeFakeTarget(doc: ReturnType<typeof makeFakeDocument>, opts: { throwOnCapture?: boolean; fireLostOnRelease?: boolean } = {}) {
  const captured = new Set<number>();
  let releaseCalls = 0;
  let focusCalls = 0;
  let onLost: ((event: { pointerId: number }) => void) | null = null;
  const target = {
    ownerDocument: doc,
    focus() {
      focusCalls += 1;
    },
    setPointerCapture(id: number) {
      if (opts.throwOnCapture) throw new Error('InvalidPointerId');
      captured.add(id);
    },
    hasPointerCapture(id: number) {
      return captured.has(id);
    },
    releasePointerCapture(id: number) {
      releaseCalls += 1;
      const had = captured.delete(id);
      if (had && opts.fireLostOnRelease && onLost) onLost({ pointerId: id });
    },
    setLostHandler(fn: (event: { pointerId: number }) => void) {
      onLost = fn;
    },
    get releaseCalls() {
      return releaseCalls;
    },
    get focusCalls() {
      return focusCalls;
    },
    isCaptured(id: number) {
      return captured.has(id);
    },
  };
  return target;
}

interface Harness {
  render<T>(fn: () => T): T;
  unmount(): void;
  setStateCallsAfterUnmount(): number;
}

function createReactHarness(): { hooks: Record<string, unknown>; create: () => Harness } {
  let current: {
    states: unknown[];
    refs: Array<{ current: unknown }>;
    effects: Array<{ deps?: unknown[]; fn: () => void | (() => void); cleanup?: () => void }>;
    cursor: number;
    pending: Array<() => void>;
    mounted: boolean;
    writesAfterUnmount: number;
  } | null = null;

  const sameDeps = (a?: unknown[], b?: unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((item, idx) => Object.is(item, b[idx]));

  const hooks = {
    useState<T>(init: T | (() => T)) {
      const inst = current!;
      const idx = inst.cursor++;
      if (!(idx in inst.states)) {
        inst.states[idx] = typeof init === 'function' ? (init as () => T)() : init;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        if (!inst.mounted) {
          inst.writesAfterUnmount += 1;
          return;
        }
        const prev = inst.states[idx] as T;
        inst.states[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      };
      return [inst.states[idx] as T, setState] as const;
    },
    useRef<T>(init: T) {
      const inst = current!;
      const idx = inst.cursor++;
      if (!(idx in inst.refs)) inst.refs[idx] = { current: init };
      return inst.refs[idx] as { current: T };
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const inst = current!;
      const idx = inst.cursor++;
      const prev = inst.effects[idx];
      if (!prev || !sameDeps(prev.deps, deps)) {
        inst.pending.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          inst.effects[idx] = { deps, fn, ...(typeof cleanup === 'function' ? { cleanup } : {}) };
        });
      }
    },
  };

  return {
    hooks,
    create(): Harness {
      const inst = {
        states: [] as unknown[],
        refs: [] as Array<{ current: unknown }>,
        effects: [] as Array<{ deps?: unknown[]; fn: () => void | (() => void); cleanup?: () => void }>,
        cursor: 0,
        pending: [] as Array<() => void>,
        mounted: true,
        writesAfterUnmount: 0,
      };
      return {
        render<T>(fn: () => T): T {
          current = inst;
          inst.cursor = 0;
          inst.pending = [];
          const out = fn();
          const tasks = inst.pending;
          inst.pending = [];
          for (const task of tasks) task();
          current = null;
          return out;
        },
        unmount() {
          inst.mounted = false;
          for (const effect of [...inst.effects].reverse()) effect?.cleanup?.();
        },
        setStateCallsAfterUnmount: () => inst.writesAfterUnmount,
      };
    },
  };
}

const reactStub = createReactHarness();
const jsxStub = {
  jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  Fragment: Symbol('Fragment'),
};

async function loadChatEdgeModule() {
  const result = await build({
    entryPoints: [join(import.meta.dirname, '../src/shell/components/ChatEdge.tsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    logLevel: 'silent',
  });
  const mod = { exports: {} as Record<string, unknown> };
  const fn = new Function('require', 'module', 'exports', result.outputFiles[0]!.text);
  fn(
    (id: string) => {
      if (id === 'react') return reactStub.hooks;
      if (id === 'react/jsx-runtime') return jsxStub;
      throw new Error(`Unexpected require: ${id}`);
    },
    mod,
    mod.exports,
  );
  return mod.exports as {
    useChatWidth: (artifactId: string) => {
      width: number | null;
      max: number;
      drag: (width: number | null) => void;
      set: (width: number) => void;
      reset: () => void;
    };
    ChatEdge: (props: { controls: string; size: unknown; width: number }) => {
      props: Record<string, unknown>;
    };
  };
}

const { ChatEdge, useChatWidth } = await loadChatEdgeModule();

type EdgeProps = {
  'data-dragging'?: string;
  onPointerDown: (e: unknown) => void;
  onPointerMove: (e: unknown) => void;
  onPointerUp: (e: unknown) => void;
  onPointerCancel: (e: unknown) => void;
  onLostPointerCapture: (e: unknown) => void;
  onDoubleClick: () => void;
  onKeyDown: (e: unknown) => void;
};

describe('ChatEdge and useChatWidth drag cleanup', () => {
  const hadWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const hadStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  let view: ReturnType<typeof makeFakeWindow>;
  let doc: ReturnType<typeof makeFakeDocument>;
  let stored: Map<string, string>;

  beforeEach(() => {
    view = makeFakeWindow(1200);
    doc = makeFakeDocument(view);
    stored = new Map();
    Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => void stored.set(k, v),
      },
      configurable: true,
    });
  });

  afterEach(() => {
    if (hadWindow) Object.defineProperty(globalThis, 'window', hadWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (hadDocument) Object.defineProperty(globalThis, 'document', hadDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (hadStorage) Object.defineProperty(globalThis, 'localStorage', hadStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const mountConnected = (initialId = 'art_1') => {
    let artifactId = initialId;
    const widthHarness = reactStub.create();
    const edgeHarness = reactStub.create();
    let edgeMounted = true;
    let size = widthHarness.render(() => useChatWidth(artifactId));
    let props = (edgeHarness.render(() => ChatEdge({ controls: 'pane', size, width: size.width ?? 420 })).props as EdgeProps);

    const rerender = () => {
      size = widthHarness.render(() => useChatWidth(artifactId));
      if (size.width === null) {
        if (edgeMounted) {
          edgeHarness.unmount();
          edgeMounted = false;
        }
      } else {
        edgeMounted = true;
        props = edgeHarness.render(() => ChatEdge({ controls: 'pane', size, width: size.width! })).props as EdgeProps;
      }
    };
    return {
      get size() {
        return size;
      },
      get props() {
        return props;
      },
      get edgeMounted() {
        return edgeMounted;
      },
      edgeHarness,
      widthHarness,
      rerender,
      setArtifact(nextId: string) {
        artifactId = nextId;
        rerender();
      },
      resize(width: number) {
        view.innerWidth = width;
        view.fire('resize');
        rerender();
      },
    };
  };

  const pEvent = (target: unknown, over: Record<string, unknown> = {}) => ({
    button: 0,
    buttons: 1,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 800,
    currentTarget: target,
    preventDefault() {},
    ...over,
  });

  const keyEvent = (key: string) => ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault() {},
  });

  it('clears uncommitted dragged width when narrowing below 768 and restores saved width on widen', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);
    assert.equal(app.size.width, 420);

    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 680 }));
    app.rerender();
    assert.equal(app.size.width, 540);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), undefined);

    app.resize(700);
    assert.equal(app.size.width, null);
    assert.equal(app.edgeMounted, false);
    assert.equal(doc.hasCover(), false);
    assert.equal(target.isCaptured(1), false);
    assert.equal(view.listenerCount('blur'), 0);

    app.resize(1200);
    assert.equal(app.size.width, 420);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), undefined);

    app.props.onKeyDown(keyEvent('ArrowRight'));
    app.rerender();
    assert.equal(app.size.width, 396);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), '396');
  });

  it('keeps an active drag at exact breakpoint 768', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);
    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 760 }));
    app.rerender();
    assert.equal(app.size.width, 460);

    app.resize(768);
    assert.equal(app.edgeMounted, true);
    assert.equal(app.size.width, 460);
    assert.equal(doc.hasCover(), true);
  });

  it('scopes dragged width by artifactId so switching artifacts never leaks a stale drag', () => {
    stored.set('open-artifacts.chat-panel.art_2', '500');
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);
    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 650 }));
    app.rerender();
    assert.equal(app.size.width, 570);

    app.setArtifact('art_2');
    assert.equal(app.size.width, 500);
    app.setArtifact('art_1');
    assert.equal(app.size.width, 420);
  });

  it('cleans up drag state, cover, and listeners when setPointerCapture throws', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc, { throwOnCapture: true });

    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    assert.equal(app.props['data-dragging'], undefined);
    assert.equal(doc.hasCover(), false);
    assert.equal(target.releaseCalls, 0);
    assert.equal(view.listenerCount('blur'), 0);
    assert.equal(view.listenerCount('pointermove'), 0);
    assert.equal(view.listenerCount('mousemove'), 0);

    app.props.onKeyDown(keyEvent('ArrowRight'));
    app.rerender();
    assert.equal(app.size.width, 396);

    const nextTarget = makeFakeTarget(doc);
    app.props.onPointerDown(pEvent(nextTarget, { clientX: 800, pointerId: 2 }));
    app.rerender();
    assert.equal(app.props['data-dragging'], '');
    assert.equal(doc.hasCover(), true);
  });

  it('cancels drag on window blur after effective capture and ignores re-entrant lostcapture and late pointerup', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc, { fireLostOnRelease: true });
    target.setLostHandler((ev) => app.props.onLostPointerCapture(ev));

    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 680 }));
    app.rerender();
    assert.equal(app.size.width, 540);
    assert.equal(target.isCaptured(1), true);

    view.fire('blur');
    app.rerender();
    assert.equal(app.size.width, 420);
    assert.equal(app.props['data-dragging'], undefined);
    assert.equal(doc.hasCover(), false);
    assert.equal(target.isCaptured(1), false);
    assert.equal(target.releaseCalls, 1);
    assert.equal(view.listenerCount('blur'), 0);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), undefined);

    // Late pointerup must not commit the discarded width.
    app.props.onPointerUp(pEvent(target, { clientX: 680 }));
    app.rerender();
    assert.equal(app.size.width, 420);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), undefined);

    app.props.onKeyDown(keyEvent('ArrowRight'));
    app.rerender();
    assert.equal(app.size.width, 396);
  });

  it('cancels mouse drag on zero-buttons pointermove or mousemove, ignoring other pointers and touch', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);

    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 1, pointerType: 'mouse' }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 700, pointerId: 1, pointerType: 'mouse', buttons: 1 }));
    app.rerender();
    assert.equal(app.size.width, 520);

    // Other pointer with buttons: 0 must be ignored.
    view.fire('pointermove', { pointerId: 99, pointerType: 'mouse', buttons: 0 });
    app.rerender();
    assert.equal(app.size.width, 520);
    assert.equal(doc.hasCover(), true);

    // Same mouse pointer with buttons: 0 cancels.
    view.fire('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0 });
    app.rerender();
    assert.equal(app.size.width, 420);
    assert.equal(doc.hasCover(), false);
    assert.equal(target.isCaptured(1), false);

    // Late pointerup is ignored.
    app.props.onPointerUp(pEvent(target, { clientX: 700, pointerId: 1 }));
    app.rerender();
    assert.equal(app.size.width, 420);

    // Mousemove with buttons: 0 also cancels mouse drag.
    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 2, pointerType: 'mouse' }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 700, pointerId: 2, pointerType: 'mouse', buttons: 1 }));
    app.rerender();
    view.fire('mousemove', { buttons: 0 });
    app.rerender();
    assert.equal(app.size.width, 420);
    assert.equal(doc.hasCover(), false);

    // Touch drag ignores zero-buttons pointermove and mousemove.
    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 3, pointerType: 'touch' }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 720, pointerId: 3, pointerType: 'touch', buttons: 0 }));
    view.fire('pointermove', { pointerId: 3, pointerType: 'touch', buttons: 0 });
    view.fire('mousemove', { buttons: 0 });
    app.rerender();
    assert.equal(app.size.width, 500);
    assert.equal(doc.hasCover(), true);
    app.props.onPointerUp(pEvent(target, { clientX: 720, pointerId: 3, pointerType: 'touch' }));
    app.rerender();
    assert.equal(app.size.width, 500);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), '500');
  });

  it('preserves normal pointerup, pointercancel, and lostpointercapture commit behavior', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);

    // Normal pointerup commits.
    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 1 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 756, pointerId: 1 }));
    app.rerender();
    app.props.onPointerUp(pEvent(target, { clientX: 756, pointerId: 1 }));
    app.rerender();
    assert.equal(app.size.width, 464);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), '464');

    // pointercancel discards.
    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 2 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 600, pointerId: 2 }));
    app.rerender();
    app.props.onPointerCancel(pEvent(target, { clientX: 600, pointerId: 2 }));
    app.rerender();
    assert.equal(app.size.width, 464);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), '464');

    // lostpointercapture keeps existing commit contract.
    app.props.onPointerDown(pEvent(target, { clientX: 800, pointerId: 3 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 740, pointerId: 3 }));
    app.rerender();
    app.props.onLostPointerCapture(pEvent(target, { pointerId: 3 }));
    app.rerender();
    assert.equal(app.size.width, 524);
    assert.equal(stored.get('open-artifacts.chat-panel.art_1'), '524');
  });

  it('cleans up listeners, cover, capture, and dragged width on unmount without calling setState on the unmounted edge', () => {
    const app = mountConnected('art_1');
    const target = makeFakeTarget(doc);
    app.props.onPointerDown(pEvent(target, { clientX: 800 }));
    app.rerender();
    app.props.onPointerMove(pEvent(target, { clientX: 680 }));
    app.rerender();
    assert.equal(app.size.width, 540);

    app.edgeHarness.unmount();
    assert.equal(app.edgeHarness.setStateCallsAfterUnmount(), 0);
    assert.equal(doc.hasCover(), false);
    assert.equal(target.isCaptured(1), false);
    assert.equal(view.listenerCount('blur'), 0);
    assert.equal(view.listenerCount('pointermove'), 0);
    assert.equal(view.listenerCount('mousemove'), 0);
    assert.equal(app.widthHarness.render(() => useChatWidth('art_1')).width, 420);
  });

  it('keeps Send icon on HandOverPicker outside Chat and omits it inside Chat, and guards chatEmpty on directed history', () => {
    const handOver = readFileSync(join(import.meta.dirname, '../src/shell/components/HandOver.tsx'), 'utf8');
    assert.match(handOver, /icon=\{inChat \? undefined : <Send className="size-3\.5" \/>\}/);

    const askPane = readFileSync(join(import.meta.dirname, '../src/shell/components/AskPane.tsx'), 'utf8');
    assert.match(askPane, /<ChatEdge key=\{boot\.id\}/);
    assert.match(askPane, /const chatEmpty = !sent\.length && !chat\.length && !takesOver && \(!directedAvailable \|\| chatLoadedFor === boot\.id\);/);
  });
});
