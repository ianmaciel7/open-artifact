/**
 * The frame runtime's own comment mode (a page that declared `comments` and places no anchors itself): the element
 * under the pointer is outlined with its name and size beside it, and a click opens the composer with that name as
 * the label and where it is (selector, size, point, viewport) as the detail the agent reads. Outside comment mode the
 * page's clicks are its own. Run in a vm against a small fake document: this test imports nothing but Node.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const RUNTIME = join(import.meta.dirname, '..', 'src', 'frame', 'client', 'runtime.ts');
const SHELL = 'http://127.0.0.1:1';

type Packet = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Listener = (event: Packet) => void;

interface FakeElement {
  nodeType: number;
  tagName: string;
  id: string;
  textContent: string;
  style: Record<string, string>;
  parentElement: FakeElement | null;
  previousElementSibling: FakeElement | null;
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
  append(child: FakeElement): void;
  appendChild(child: FakeElement): void;
  remove(): void;
  addEventListener(): void;
  click(): void;
  children: FakeElement[];
}

function element(tag: string, opts: { id?: string; text?: string; attrs?: Record<string, string>; rect?: [number, number, number, number]; parent?: FakeElement | null } = {}): FakeElement {
  const [left, top, width, height] = opts.rect ?? [0, 0, 0, 0];
  const el: FakeElement = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: opts.id ?? '',
    textContent: opts.text ?? '',
    style: {},
    parentElement: opts.parent ?? null,
    previousElementSibling: null,
    attrs: { ...opts.attrs },
    getAttribute: (name) => (name in el.attrs ? el.attrs[name] : null),
    setAttribute: (name, value) => { el.attrs[name] = value; },
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
    append: (child) => { el.children.push(child); },
    appendChild: (child) => { el.children.push(child); },
    remove: () => undefined,
    addEventListener: () => undefined,
    click: () => undefined,
    children: [],
  };
  return el;
}

/** The runtime in a vm: its posts, the document's listeners, and a way to send it messages from the shell. */
function page() {
  const src = stripTypeScriptTypes(readFileSync(RUNTIME, 'utf8'));
  const posts: Packet[] = [];
  const winListeners = new Map<string, Listener>();
  const docListeners = new Map<string, Listener>();
  const documentElement = element('html');
  const body = element('body', { parent: documentElement });
  const head = element('head', { parent: documentElement });
  const parent = { postMessage: (packet: Packet) => posts.push(packet) };
  const win: Record<string, unknown> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL, id: 'art_x', grants: ['comments'], stubs: [], contract: '0.2.92' },
    parent,
    location: { pathname: '/_f/abc/' },
    document: {
      readyState: 'complete',
      documentElement,
      body,
      head,
      createElement: (tag: string) => element(tag),
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener: (name: string, fn: Listener) => docListeners.set(name, fn),
      removeEventListener: (name: string) => docListeners.delete(name),
    },
    addEventListener: (name: string, fn: Listener) => winListeners.set(name, fn),
    removeEventListener: () => undefined,
    navigator: {},
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    queueMicrotask,
    URL,
    Blob,
    MessageChannel,
    structuredClone,
    // The runtime's own timers (asking for the shell) do not keep the test process alive.
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms).unref(),
    clearTimeout,
    console,
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    // Paints at once, so a move shows its outline before the test looks (0: no frame left pending).
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
  };
  win.window = win;
  win.self = win;
  vm.runInContext(src, vm.createContext(win));
  const receive = (data: Packet) => winListeners.get('message')!({ data, origin: SHELL, source: parent });
  receive({ __frame_init: { capabilities: { comments: {} } } });
  const fire = (name: string, event: Packet) => docListeners.get(name)?.(event);
  const pointer = (target: FakeElement, x: number, y: number) => ({ target, clientX: x, clientY: y, preventDefault: () => undefined, stopPropagation: () => undefined });
  const tag = () => documentElement.children.find((child) => 'data-open-artifacts-hover-tag' in child.attrs);
  const composes = () => posts.filter((p) => p.__frame_cap && p.cap === 'comments' && p.method === 'compose').map((p) => p.args[0]);
  return { receive, fire, pointer, tag, composes, docListeners, body };
}

describe('comment mode names what it points at', () => {
  it('listens to nothing of the page until comment mode is on, and lets go when it is off', () => {
    const p = page();
    assert.ok(!p.docListeners.has('click'), 'no click listener outside comment mode');
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    assert.ok(p.docListeners.has('click') && p.docListeners.has('mousemove'));
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: false });
    assert.ok(!p.docListeners.has('click') && !p.docListeners.has('mousemove'));
  });

  it('shows the name and size of the element under the pointer, and hides it when the pointer leaves', () => {
    const p = page();
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    const save = element('button', { text: '  Save   draft ', rect: [40, 100, 120.4, 32.6], parent: p.body });
    p.fire('mousemove', p.pointer(save, 50, 110));
    const tag = p.tag();
    assert.ok(tag, 'a name tag beside the outline');
    assert.equal(tag.textContent, 'button "Save draft" · 120×33');
    assert.equal(tag.attrs['aria-hidden'], 'true');
    assert.equal(tag.style.pointerEvents, 'none');
    assert.equal(tag.style.display, 'block');
    p.fire('mouseleave', {});
    assert.equal(tag.style.display, 'none');
  });

  it('opens the composer with the name as the label and where it is as the detail', () => {
    const p = page();
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    const total = element('div', { id: 'total', text: '42', rect: [0, 0, 200, 50], parent: p.body });
    p.fire('click', p.pointer(total, 50, 25));
    const [compose] = p.composes();
    assert.ok(compose, 'a compose call');
    assert.equal(compose.label, 'div#total');
    // Spread: the vm made the object, in its own realm.
    assert.deepEqual({ ...compose.anchor }, { path: '#total', x: 0.25, y: 0.5 });
    assert.equal(compose.detail, 'selector #total · size 200×50 px · point 25% × 50% of it · viewport 1280×800');
    assert.equal(compose.click, true);
  });

  it('prefers the name the page gave, then a stable handle, then role and words, then tag and classes', () => {
    const p = page();
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    const cases: [FakeElement, string][] = [
      [element('button', { id: 'go', text: 'x', attrs: { 'aria-label': 'Close dialog' }, rect: [0, 0, 10, 10] }), 'button "Close dialog"'],
      [element('input', { attrs: { type: 'checkbox', title: 'Done' }, rect: [0, 0, 10, 10] }), 'checkbox "Done"'],
      [element('section', { text: 'Long words', attrs: { 'data-testid': 'summary' }, rect: [0, 0, 10, 10] }), 'section[data-testid="summary"]'],
      [element('a', { text: 'Read more', attrs: { href: '#more' }, rect: [0, 0, 10, 10] }), 'link "Read more"'],
      [element('h2', { text: 'Results', rect: [0, 0, 10, 10] }), 'heading "Results"'],
      [element('p', { text: 'Due Friday', attrs: { class: 'note  muted extra 1bad' }, rect: [0, 0, 10, 10] }), 'p.note.muted "Due Friday"'],
      [element('div', { attrs: { class: 'spacer' }, rect: [0, 0, 10, 10] }), 'div.spacer'],
      // Names from the page's markup are looked up as its own, not as anything an object inherits.
      [element('input', { attrs: { type: 'constructor' }, rect: [0, 0, 10, 10] }), 'textbox'],
      [element('toString', { rect: [0, 0, 10, 10] }), 'tostring'],
    ];
    for (const [el, name] of cases) {
      el.parentElement = p.body;
      p.fire('mousemove', p.pointer(el, 1, 1));
      assert.equal(p.tag()!.textContent.split(' · ')[0], name);
    }
  });

  it('keeps the tag inside the viewport: below an element at the top edge', () => {
    const p = page();
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    const bar = element('header', { rect: [-30, 0, 1400, 40], parent: p.body });
    p.fire('mousemove', p.pointer(bar, 5, 5));
    const tag = p.tag()!;
    assert.equal(tag.style.top, '44px');
    assert.equal(tag.style.left, '0px');
  });
});
