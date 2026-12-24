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
  const key = (k: string, code: string, extra: Packet = {}) => {
    const ev: Packet = { key: k, code, altKey: false, ctrlKey: false, metaKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: body, prevented: false, ...extra };
    ev.preventDefault = () => { ev.prevented = true; };
    fire('keydown', ev);
    return ev;
  };
  const marked = (attr: string) => documentElement.children.filter((child) => attr in child.attrs);
  const inspects = () => posts.filter((p) => p.__frame_inspect === true).map((p) => ({ on: p.on, grid: p.grid }));
  return { document: win.document as Packet, receive, fire, pointer, tag, composes, docListeners, body, key, marked, posts, inspects };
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

/** Esc is decided once the event has been through every listener: after a task. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('inspect mode names, sizes and measures what it points at, and shows a layout grid', () => {
  const inspectOn = (p: ReturnType<typeof page>, grid = false) => p.receive({ __open_artifacts_inspect: true, on: true, grid });

  it('follows the pointer only while on, and never takes the page\'s clicks', () => {
    const p = page();
    assert.ok(!p.docListeners.has('mousemove'), 'nothing followed before inspect mode');
    inspectOn(p);
    assert.ok(p.docListeners.has('mousemove'), 'the pointer is followed');
    assert.ok(!p.docListeners.has('click'), 'no click listener: the page stays usable');
    p.receive({ __open_artifacts_inspect: true, on: false });
    assert.ok(!p.docListeners.has('mousemove'));
  });

  it('puts the distances to the parent\'s edges in the tag, and draws them as guides', () => {
    const p = page();
    inspectOn(p);
    const card = element('div', { attrs: { class: 'card' }, rect: [100, 50, 400, 300], parent: p.body });
    const save = element('button', { text: 'Save', rect: [124, 66, 120, 32], parent: card });
    p.fire('mousemove', p.pointer(save, 130, 70));
    assert.equal(p.tag()!.textContent, 'button "Save" · 120×32 · ↑16 ←24 →256 ↓252 to parent');
    const guides = p.marked('data-open-artifacts-inspect-guide');
    assert.equal(guides.length, 9, 'the parent\'s outline, four lines and four lengths');
    assert.ok(guides.every((g) => g.attrs['aria-hidden'] === 'true' && g.style.pointerEvents === 'none'));
    const [outline, ...rest] = guides;
    assert.deepEqual([outline.style.left, outline.style.top, outline.style.width, outline.style.height], ['100px', '50px', '400px', '300px']);
    const labels = rest.slice(4).map((l) => l.textContent);
    assert.deepEqual(labels, ['16', '256', '252', '24'], 'top, right, bottom, left');
    p.fire('mouseleave', {});
    assert.ok(guides.every((g) => g.style.display === 'none'), 'gone with the pointer');
  });

  it('measures to the viewport when the element has no parent element to measure to', () => {
    const p = page();
    inspectOn(p);
    const free = element('section', { id: 'hero', rect: [0, 0, 1280, 200], parent: null });
    p.fire('mousemove', p.pointer(free, 10, 10));
    assert.equal(p.tag()!.textContent, 'section#hero · 1280×200 · ↑0 ←0 →0 ↓600 to viewport');
  });

  it('keeps the comment-mode tag as it was when inspect mode is off, and its distances when both are on', () => {
    const p = page();
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    const card = element('div', { rect: [0, 0, 200, 100], parent: p.body });
    const save = element('button', { text: 'Save', rect: [10, 10, 50, 20], parent: card });
    p.fire('mousemove', p.pointer(save, 12, 12));
    assert.equal(p.tag()!.textContent, 'button "Save" · 50×20');
    inspectOn(p);
    assert.equal(p.tag()!.textContent, 'button "Save" · 50×20 · ↑10 ←10 →140 ↓70 to parent');
    // Comment mode ends; inspecting goes on following the pointer.
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: false });
    assert.ok(p.docListeners.has('mousemove') && !p.docListeners.has('click'));
  });

  it('shows the grid for the viewport\'s width, G hides it, and Esc leaves inspect mode with everything it drew', async () => {
    const p = page();
    inspectOn(p, true);
    const grid = p.marked('data-open-artifacts-inspect-grid');
    assert.equal(grid.length, 3, 'baseline rows, columns and their note');
    assert.ok(grid.every((g) => g.style.display === 'block' && g.style.pointerEvents === 'none' && g.attrs['aria-hidden'] === 'true'));
    const [rows, cols, note] = grid;
    assert.equal(note.textContent, '12 columns · 24 px gutter · 24 px margin · 8 px rows · G hides');
    // 1280 wide: 24 px margins leave 1232, less eleven 24 px gutters, over twelve columns: 80.66… px each.
    assert.equal(cols.style.left, '24px');
    assert.equal(cols.style.width, '1232px');
    assert.match(cols.style.backgroundImage, /^repeating-linear-gradient\(to right, rgba\(255, 0, 0, 0\.1\) 0 80\.66/);
    assert.match(rows.style.backgroundImage, /transparent 1px 8px\)$/);
    const g = p.key('g', 'KeyG');
    assert.ok(g.prevented);
    assert.ok(grid.every((box) => box.style.display === 'none'), 'G hid the grid');
    p.key('g', 'KeyG');
    assert.ok(grid.every((box) => box.style.display === 'block'), 'G showed it again');
    p.key('Escape', 'Escape');
    await tick();
    assert.ok(grid.every((box) => box.style.display === 'none'));
    assert.ok(!p.docListeners.has('mousemove'), 'inspect mode is off');
    assert.deepEqual(p.inspects(), [{ on: true, grid: false }, { on: true, grid: true }, { on: false, grid: false }], 'the shell is told each time');
  });

  it('leaves G and Esc to the page outside inspect mode, in its fields, and with a modifier', () => {
    const p = page();
    assert.equal(p.key('g', 'KeyG').prevented, false, 'not inspecting');
    inspectOn(p);
    assert.equal(p.key('g', 'KeyG', { ctrlKey: true }).prevented, false, 'Ctrl+G is the page\'s');
    const field = { ...element('input'), closest: (sel: string) => (sel.startsWith('input') ? field : null) };
    assert.equal(p.key('g', 'KeyG', { target: field }).prevented, false, 'typing a g in a field');
    assert.deepEqual(p.marked('data-open-artifacts-inspect-grid'), [], 'no grid drawn');
    // Commenting, Esc is comment mode's (the shell closes what is open there first).
    p.receive({ __open_artifacts_comments: true, op: 'mode', on: true });
    p.key('Escape', 'Escape');
    assert.ok(p.posts.some((m) => m.__frame_escape === true));
    assert.deepEqual(p.inspects(), [], 'inspect mode stays on');
  });

  it('finds a field inside a shadow root by the event\'s path: G there is typed, not taken', () => {
    const p = page();
    inspectOn(p);
    const field = { ...element('input'), closest: (sel: string) => (sel.startsWith('input') ? field : null) };
    // The listener on the document sees the shadow host as the target; the input is first in the composed path.
    const host = { ...element('my-editor'), closest: () => null, isContentEditable: false };
    const g = p.key('g', 'KeyG', { target: host, composedPath: () => [field, host] });
    assert.equal(g.prevented, false, 'the g reaches the field');
    assert.deepEqual(p.marked('data-open-artifacts-inspect-grid'), [], 'no grid drawn');
  });

  it('keeps inspecting when Esc was the page\'s or a field\'s', async () => {
    const p = page();
    inspectOn(p);
    // A page listener that runs after the runtime's (a dialog closing) prevents the default.
    const handled = p.key('Escape', 'Escape');
    handled.defaultPrevented = true;
    await tick();
    assert.deepEqual(p.inspects(), [], 'a handled Esc keeps the mode');
    assert.ok(p.docListeners.has('mousemove'));
    const field = { ...element('input'), closest: (sel: string) => (sel.startsWith('input') ? field : null) };
    p.key('Escape', 'Escape', { target: field });
    await tick();
    assert.deepEqual(p.inspects(), [], 'Esc in a field is the field\'s');
    p.key('Escape', 'Escape');
    await tick();
    assert.deepEqual(p.inspects(), [{ on: false, grid: false }], 'a plain Esc leaves');
  });
});

describe('the Dev panel’s comments: the page says which element, and where their pins go', () => {
  const ask = (p: ReturnType<typeof page>, nonce = 'n1') => p.receive({ __open_artifacts_notes: true, on: true, nonce, pins: [] });
  const end = (p: ReturnType<typeof page>) => p.receive({ __open_artifacts_notes: true, on: false, pins: [] });
  const answers = (p: ReturnType<typeof page>) => p.posts.filter((m) => m.__open_artifacts_note_at).map((m) => ({ nonce: m.nonce, place: m.place && { ...m.place } }));
  /** A click with what it did to the page's own handling. */
  const press = (p: ReturnType<typeof page>, target: FakeElement, x: number, y: number) => {
    const kept: string[] = [];
    p.fire('click', { ...p.pointer(target, x, y), preventDefault: () => kept.push('prevented'), stopImmediatePropagation: () => kept.push('stopped') });
    return kept;
  };

  it('the next click names the element, is kept from the page, and so on until the shell ends it; none of the page’s own comments is composed', () => {
    const p = page();
    assert.ok(!p.docListeners.has('click'), 'nothing before it is asked');
    ask(p);
    const save = element('button', { id: 'save', text: 'Save', rect: [0, 0, 200, 50], parent: p.body });
    p.fire('mousemove', p.pointer(save, 50, 25));
    assert.equal(p.tag()!.style.display, 'block', 'the element under the pointer is outlined and named');
    assert.deepEqual(press(p, save, 50, 25), ['prevented', 'stopped']);
    assert.deepEqual(answers(p), [
      { nonce: 'n1', place: { path: '#save', x: 0.25, y: 0.5, label: 'button #save', detail: 'selector #save · size 200×50 px · point 25% × 50% of it · viewport 1280×800' } },
    ]);
    assert.deepEqual(p.composes(), []);
    assert.deepEqual({ ...p.posts.find((m) => m.__open_artifacts_note_at)!.at }, { x: 50, y: 25 }, 'where the box opens');
    assert.deepEqual(press(p, save, 50, 25), ['prevented', 'stopped'], 'while the box is open too');
    end(p);
    assert.ok(!p.docListeners.has('click') && !p.docListeners.has('mousemove'), 'the page has its clicks back');
    assert.equal(p.tag()!.style.display, 'none');
  });

  it('the page gets no part of the press while pointing: not its start, not its end; a touch still makes its click', () => {
    const p = page();
    const NAMES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend'];
    assert.ok(!NAMES.some((name) => p.docListeners.has(name)));
    ask(p);
    const save = element('button', { id: 'save', rect: [0, 0, 200, 50], parent: p.body });
    for (const name of NAMES) {
      const kept: string[] = [];
      p.fire(name, { ...p.pointer(save, 5, 5), type: name, preventDefault: () => kept.push('prevented'), stopImmediatePropagation: () => kept.push('stopped') });
      assert.deepEqual(kept, name === 'mousedown' ? ['stopped', 'prevented'] : ['stopped'], name);
    }
    assert.deepEqual(answers(p), [], 'the click is what answers');
    press(p, save, 5, 5);
    assert.equal(answers(p).length, 1);
    end(p);
    assert.ok(!NAMES.some((name) => p.docListeners.has(name)), 'the page has its presses back');
  });

  it('Esc gives up, Enter takes the focused element, and other keys stay the page’s', () => {
    const p = page();
    const press1 = (key: string, active: FakeElement | null) => {
      p.document.activeElement = active;
      return p.key(key, key, { stopImmediatePropagation: () => undefined }).prevented;
    };
    ask(p);
    assert.equal(press1('Tab', p.body), false);
    assert.equal(press1('Enter', p.body), false, 'nothing is focused');
    assert.deepEqual(answers(p), []);
    assert.equal(press1('Escape', p.body), true);
    assert.deepEqual(answers(p), [{ nonce: 'n1', place: null }]);
    ask(p, 'n2');
    assert.equal(press1('Enter', element('div', { id: 'total', rect: [0, 0, 10, 10], parent: p.body })), true);
    const last = answers(p).at(-1)!;
    assert.deepEqual([last.nonce, last.place.path, last.place.x, last.place.y], ['n2', '#total', 0.5, 0.5]);
  });

  it('the shell takes it back: the page has its clicks and nothing is answered', () => {
    const p = page();
    ask(p);
    end(p);
    assert.ok(!p.docListeners.has('click'));
    assert.deepEqual(answers(p), []);
  });

  it('their pins are placed with no comment mode and no grant, and the same places are not told twice', () => {
    const p = page();
    const save = element('button', { id: 'save', rect: [10, 20, 200, 50], parent: p.body });
    p.document.querySelector = (path: string) => (path === '#save' ? save : null);
    const pins = [{ id: 'n1', anchor: { path: '#save', x: 0.5, y: 0 } }, { id: 'n2', anchor: { path: '#gone', x: 0, y: 0 } }];
    p.receive({ __open_artifacts_notes: true, on: false, pins });
    const maps = p.posts.filter((m) => m.__open_artifacts_notes_placed).map((m) => JSON.parse(JSON.stringify(m.map)));
    assert.deepEqual(maps, [{ n1: { x: 110, y: 20 }, n2: null }]);
    assert.ok(!p.docListeners.has('click'), 'the page keeps its clicks');
  });
});
