/**
 * The inner shell's Dev panel (client/shell.ts), in a vm with a small document of its own: the button is made only
 * when the session names the panel with documents (`session.dev.duvidas`), opening it moves the focus to the panel and
 * reads the open questions a page at a time (GETs only), Esc in the panel closes it and gives the focus back to the
 * button, and inspect mode (Alt+I, Esc) keeps working around it. Loading, none, failed and refused are each shown,
 * and a session that stops naming the panel (the artifact turned it off, or is no longer its owner's alone) takes the
 * open panel and the button away.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const SHELL_SRC = stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'shell.ts'), 'utf8'));
const HERE = 'http://127.0.0.1:4100';
const CONTENT = 'http://art-x.frame.localhost:4100';

/** A stand-in for any DOM object the test does not look at: every property is another stand-in, every call returns one. */
function stub(name = 'stub'): Any {
  const bag: Record<string | symbol, unknown> = {};
  return new Proxy(function () {} as Any, {
    get(_, key) {
      if (key in bag) return bag[key];
      if (key === Symbol.toPrimitive) return () => '';
      if (key === 'then') return undefined;
      return (bag[key] = stub(`${name}.${String(key)}`));
    },
    set(_, key, value) {
      bag[key] = value;
      return true;
    },
    has: () => true,
    apply: () => stub(`${name}()`),
  });
}

/** An element of the small document: its children (elements and text), attributes, listeners and focus. */
class El {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  type = '';
  lang = '';
  tabIndex = 0;
  title = '';
  name = '';
  src = '';
  allow = '';
  referrerPolicy = '';
  onclick: (() => void) | null = null;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  contentWindow: unknown = null;
  parent: El | null = null;
  children: (El | string)[] = [];
  attrs: Record<string, string> = {};
  private readonly on = new Map<string, (() => void)[]>();
  private readonly doc: { activeElement: El | null };

  constructor(tag: string, doc: { activeElement: El | null }) {
    this.tagName = tag.toUpperCase();
    this.doc = doc;
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(text: string) {
    this.children = text ? [text] : [];
  }
  append(...nodes: (El | string)[]): void {
    for (const n of nodes) {
      if (typeof n !== 'string') n.parent = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes: (El | string)[]): void {
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  toggleAttribute(): void {}
  addEventListener(type: string, fn: () => void): void {
    (this.on.get(type) ?? this.on.set(type, []).get(type)!).push(fn);
  }
  fire(type: string): void {
    this.on.get(type)?.forEach((fn) => fn());
  }
  click(): void {
    this.fire('click');
    this.onclick?.();
  }
  /** Shown: neither it nor anything above it is hidden. */
  get shown(): boolean {
    for (let at: El | null = this; at; at = at.parent) if (at.hidden) return false;
    return true;
  }
  /** As a browser: a hidden element takes no focus. */
  focus(): void {
    if (this.shown) this.doc.activeElement = this;
  }
  contains(other: unknown): boolean {
    for (let at = other as El | null; at; at = at.parent) if (at === this) return true;
    return false;
  }
  remove(): void {}
  /**
   * The nearest of itself and its ancestors that is a field, or a dialog, menu or list (what the shell's shortcuts
   * stay out of): all the selectors the shell asks about.
   */
  closest(): El | null {
    for (let at: El | null = this; at; at = at.parent) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(at.tagName) || 'contenteditable' in at.attrs) return at;
      if (['dialog', 'alertdialog', 'menu', 'listbox', 'combobox'].includes(at.attrs.role ?? '')) return at;
    }
    return null;
  }
  /** Every element below, in document order. */
  all(): El[] {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [c, ...c.all()]));
  }
  byClass(name: string): El[] {
    return this.all().filter((e) => e.className.split(' ').includes(name));
  }
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Ask {
  id: string;
  order: number;
  q: string;
  why: string;
  options: string[];
  rec: number | null;
  conf: string | null;
}
const ask = (n: number, more: Partial<Ask> = {}): Ask => ({ id: `q${n}`, order: n, q: `Question ${n}?`, why: `Because of ${n}.`, options: [`No ${n}`, `Yes ${n}`], rec: 1, conf: 'provavel', ...more });

interface Shell {
  body: El;
  doc: { activeElement: El | null };
  frame: El;
  /** What `api/frame/session` answers: a test changes it to say what the server would say next. */
  session: Record<string, unknown>;
  /** Every request the shell made: its method and its path below `api/frame/`. */
  fetched: { method: string; path: string }[];
  toPage: Any[];
  button(): El | undefined;
  panel(): El | undefined;
  /** A key pressed with the focus where it is. */
  key(ev: Record<string, unknown>): void;
  /** An event of the stream. */
  event(m: Record<string, unknown>): void;
  /** Waits until `done` holds. */
  until(done: () => boolean, what: string): Promise<void>;
}

type Route = (url: URL) => Response | Promise<Response>;

/** The inner shell in a vm, its session carrying `dev` as given; `duvidas` answers `dev/duvidas`. */
async function innerShell(opts: { dev?: { duvidas: boolean }; snapshot?: boolean; duvidas?: Route } = {}): Promise<Shell> {
  const doc: { activeElement: El | null } = { activeElement: null };
  const fetched: { method: string; path: string }[] = [];
  const toPage: Any[] = [];
  const winListeners = new Map<string, ((event: unknown) => void)[]>();
  const docListeners = new Map<string, ((event: unknown) => void)[]>();
  const pageWin = { postMessage: (m: unknown, origin: string) => void (origin === CONTENT && toPage.push(JSON.parse(JSON.stringify(m)))) };
  const byId = new Map<string, El>();
  const made: El[] = [];
  const body = new El('body', doc);
  const sockets: Any[] = [];
  const location = new URL(`${HERE}/f/art_x/`);
  const own: Record<string | symbol, unknown> = {

    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    fullscreenElement: null,
    documentElement: Object.assign(stub('html'), { dataset: {} }),
    body,
    addEventListener: (type: string, fn: (event: unknown) => void) => void (docListeners.get(type) ?? docListeners.set(type, []).get(type)!).push(fn),
    hasFocus: () => true,
    // The elements of shell.html (stage, problem, toast…), made when first asked for.
    getElementById: (id: string) => body.all().find((e) => e.id === id) ?? byId.get(id) ?? byId.set(id, Object.assign(new El('div', doc), { id })).get(id),
    createElement: (tag: string) => {
      const el = new El(tag, doc);
      if (tag === 'iframe') el.contentWindow = pageWin;
      made.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  // The document: what is above, the focus as it is now, and a stand-in for anything else.
  const rest = stub('document');
  const document = new Proxy(own, {
    get: (target, key) => (key === 'activeElement' ? doc.activeElement : key in target ? target[key] : rest[key]),
    set: (target, key, value) => ((target[key] = value), true),
    has: () => true,
  });
  const session: Record<string, unknown> = {
    id: 'art_x',
    title: 'Notes',
    key: null,
    ver: 'v1',
    contract: '0.2.92',
    contentOrigin: CONTENT,
    shellOrigin: HERE,
    brokerGen: 3,
    grants: [],
    stubs: {},
    configs: {},
    capabilities: {},
    flags: {},
    readyTimeoutS: 60,
    me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' },
    comments: { available: false, count: 0 },
    agent: { available: false, name: null },
    ...(opts.dev ? { dev: opts.dev } : {}),
    ...(opts.snapshot ? { snapshot: true } : {}),
  };
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/f\/art_x\/api\/frame\//, '') + url.search;
    fetched.push({ method: init?.method ?? 'GET', path });
    if (path === 'session') return json(session);
    if (path.startsWith('dev/duvidas') && opts.duvidas) return opts.duvidas(url);
    return json({ error: { code: 'not_found', message: path } }, 404);
  };
  class FakeSocket {
    onmessage: ((ev: { data: string }) => void) | null = null;
    onopen: unknown = null;
    onclose: unknown = null;
    constructor() {
      sockets.push(this);
    }
    close(): void {}
    send(): void {}
  }
  const win: Record<string, unknown> = {
    location,
    document,
    history: { replaceState: () => undefined, state: null },
    navigator: { language: 'pt-BR' },
    crypto: globalThis.crypto,
    fetch,
    WebSocket: FakeSocket,
    Element: El,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: (type: string, fn: (event: unknown) => void) => void (winListeners.get(type) ?? winListeners.set(type, []).get(type)!).push(fn),
    removeEventListener: () => undefined,
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args).unref(),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    setInterval: () => 0,
    clearInterval: () => undefined,
    requestAnimationFrame: () => 0,
    performance: { now: () => Date.now() },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Response,
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    queueMicrotask,
    structuredClone,
    getComputedStyle: () => stub('style'),
    innerWidth: 1280,
    innerHeight: 800,
  };
  win.window = win;
  win.self = win;
  win.top = win;
  win.parent = win;
  vm.runInContext(SHELL_SRC, vm.createContext(win));

  const until = async (done: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 400; i++) {
      if (done()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  await until(() => made.some((el) => el.tagName === 'IFRAME'), 'the shell to mount the page');
  const frame = made.find((el) => el.tagName === 'IFRAME')!;
  frame.fire('load');
  return {
    body,
    doc,
    frame,
    session,
    fetched,
    toPage,
    button: () => body.all().find((e) => e.id === 'devOpen'),
    panel: () => body.all().find((e) => e.id === 'devPanel'),
    key: (ev) =>
      docListeners.get('keydown')?.forEach((fn) =>
        fn({ altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false, keyCode: 0, code: '', repeat: false, target: doc.activeElement, preventDefault: () => undefined, ...ev }),
      ),
    event: (m) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(m) }),
    until,
  };
}

/** Answers `dev/duvidas` from a list, `size` questions a page, as the server does (the cursor is the next start). */
function pagesOf(list: () => Ask[], size: number, documents = (): number => list().length): Route {
  return (url) => {
    const start = Number(url.searchParams.get('cursor') ?? 0);
    const limit = Math.min(size, Number(url.searchParams.get('limit') ?? size));
    const all = list();
    const items = all.slice(start, start + limit);
    return json({ items, total: all.length, documents: documents(), ...(start + limit < all.length ? { next_cursor: String(start + limit) } : {}) });
  };
}

const ESC = { key: 'Escape', keyCode: 27, code: 'Escape' };
const ALT_I = { key: 'i', altKey: true, keyCode: 73, code: 'KeyI' };
const state = (shell: Shell): string => shell.panel()?.byClass('dev-state')[0]?.textContent ?? '';
const asks = (shell: Shell): El[] => shell.panel()?.byClass('dev-ask') ?? [];
const inspectMessages = (shell: Shell): Any[] => shell.toPage.filter((m) => m && m.__open_artifacts_inspect === true);

describe('the inner shell’s Dev button: only for a session that names the panel with documents', () => {
  it('no session.dev (a viewer, a guest, an anonymous visit): no element at all, and no read', async () => {
    const shell = await innerShell({ duvidas: () => json({ items: [ask(1)], total: 1, documents: 1 }) });
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    shell.event({ t: 'hello', ver: 'v1', brokerGen: 3, peers: [], count: 0 });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(shell.button(), undefined);
    assert.equal(shell.panel(), undefined);
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')), [], 'the route is never asked');
  });

  it('session.dev without documents (no `duvidas` collection): no button', async () => {
    const shell = await innerShell({ dev: { duvidas: false } });
    assert.equal(shell.button(), undefined);
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')), []);
  });

  it('a snapshot’s view shows nothing of it', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, snapshot: true });
    assert.equal(shell.button(), undefined);
  });

  it('session.dev with documents: the button, and the panel closed; nothing is read until it opens', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    const button = shell.button()!;
    assert.ok(button, 'the button is there');
    assert.equal(button.tagName, 'BUTTON');
    assert.equal(button.textContent, 'Dev');
    assert.equal(button.shown, true);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.getAttribute('aria-controls'), 'devPanel');
    assert.equal(shell.panel()!.shown, false);
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')), []);
  });
});

describe('the Dev panel: opening, the list, keyboard and focus', () => {
  it('opens with the focus on the panel, reads every page in order with GETs only, and lists question, reason, options and the recommended one', async () => {
    const list = [ask(1), ask(2, { why: '', options: [], rec: null, conf: null }), ask(3, { rec: 0, conf: 'certo' }), ask(4), ask(5, { q: '<b>not markup</b>' })];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 2) });
    const before = shell.fetched.length;
    shell.button()!.click();
    const panel = shell.panel()!;
    assert.equal(panel.shown, true);
    assert.equal(shell.doc.activeElement, panel, 'the focus went to the panel');
    assert.equal(panel.tabIndex, -1);
    assert.equal(panel.getAttribute('aria-labelledby'), 'devTitle');
    assert.equal(shell.button()!.getAttribute('aria-expanded'), 'true');
    assert.equal(state(shell), 'Carregando…', 'loading is said first');
    assert.match(panel.textContent, /Responda no painel da página\./);

    await shell.until(() => asks(shell).length === 5, 'the five questions');
    assert.equal(state(shell), '5 dúvidas abertas');
    assert.deepEqual(asks(shell).map((a) => a.all().find((e) => e.tagName === 'H3')!.textContent), ['Question 1?', 'Question 2?', 'Question 3?', 'Question 4?', '<b>not markup</b>']);
    // The first: its reason, its options in order, and which one is recommended.
    const first = asks(shell)[0]!;
    assert.match(first.byClass('dev-why')[0]!.textContent, /Because of 1\./);
    const options = first.byClass('dev-opts')[0]!.children as El[];
    assert.deepEqual(options.map((o) => o.textContent), ['No 1', 'Yes 1 (recomendo)']);
    assert.deepEqual(options.map((o) => o.className), ['', 'rec']);
    assert.match(first.byClass('dev-conf')[0]!.textContent, /Acho provável/);
    // The second has no reason, no options, no confidence: none is drawn.
    assert.equal(asks(shell)[1]!.byClass('dev-why').length, 0);
    assert.equal(asks(shell)[1]!.byClass('dev-opts').length, 0);
    assert.equal(asks(shell)[1]!.byClass('dev-conf').length, 0);
    // The third recommends its first option.
    assert.deepEqual((asks(shell)[2]!.byClass('dev-opts')[0]!.children as El[]).map((o) => o.className), ['rec', '']);
    // Read only: nothing in the list can be pressed.
    assert.deepEqual(panel.byClass('dev-list')[0]!.all().filter((e) => e.tagName === 'BUTTON' || e.tagName === 'TEXTAREA' || e.tagName === 'INPUT'), []);

    const made = shell.fetched.slice(before);
    assert.deepEqual(made.map((f) => f.method), ['GET', 'GET', 'GET'], 'opening only reads');
    assert.deepEqual(made.map((f) => f.path), ['dev/duvidas?limit=50', 'dev/duvidas?limit=50&cursor=2', 'dev/duvidas?limit=50&cursor=4']);
  });

  it('a confidence word it does not know says nothing, a property name of every object included', async () => {
    const words = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', 'talvez'];
    const list = [...words.map((conf, i) => ask(i + 1, { conf })), ask(7, { conf: 'chute' })];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 50) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 7, 'the seven questions');
    for (const [i, word] of words.entries()) assert.equal(asks(shell)[i]!.byClass('dev-conf').length, 0, word);
    assert.equal(asks(shell)[6]!.byClass('dev-conf')[0]!.textContent, 'Certeza: É um chute');
    assert.doesNotMatch(shell.panel()!.textContent, /function|native code|object Object/);
  });

  it('Esc in the panel closes it and gives the focus back to the button; the Close button does the same', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    assert.equal(button.shown, false, 'the panel covers the button: it is out of the way while open');

    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(button.shown, true);
    assert.equal(shell.doc.activeElement, button, 'Esc gave the focus back to the button');
    assert.equal(button.getAttribute('aria-expanded'), 'false');

    button.click();
    assert.equal(shell.doc.activeElement, shell.panel());
    const close = shell.panel()!.all().find((e) => e.id === 'devClose')!;
    assert.equal(close.getAttribute('aria-label'), 'Fechar o painel Dev');
    close.focus();
    close.click();
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.doc.activeElement, button);

    // Esc from a control inside the panel closes it too.
    button.click();
    shell.panel()!.all().find((e) => e.id === 'devClose')!.focus();
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false);
    assert.equal(shell.doc.activeElement, button);
  });

  it('leaves inspect mode alone: Alt+I works with the focus in the panel, and Esc there closes the panel, not inspect', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1)], 50) });
    // Without the panel, as before: Alt+I turns inspect mode on, Esc in the shell turns it off.
    shell.key(ALT_I);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: true, grid: false });
    shell.key(ESC);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: false, grid: false });

    shell.button()!.click();
    shell.key(ALT_I);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: true, grid: false }, 'Alt+I with the focus in the panel');
    const said = inspectMessages(shell).length;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, false, 'Esc closed the panel');
    assert.equal(inspectMessages(shell).length, said, 'and inspect mode stayed on');
    // The next Esc, with the focus back on the button (outside the panel), is the shell's as before: inspect goes off.
    shell.key(ESC);
    assert.deepEqual(inspectMessages(shell).at(-1), { __open_artifacts_inspect: true, on: false, grid: false });
    // Esc with the panel open but the focus elsewhere in the shell is not the panel's.
    shell.button()!.click();
    shell.doc.activeElement = null;
    shell.key(ESC);
    assert.equal(shell.panel()!.shown, true);
  });
});

describe('the Dev panel: none, failed, refused, and changes', () => {
  it('says so when no question is open', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50, () => 3) });
    shell.button()!.click();
    await shell.until(() => state(shell) !== 'Carregando…', 'the answer');
    assert.equal(state(shell), 'Nada esperando você. Nenhuma dúvida aberta.');
    assert.equal(asks(shell).length, 0);
  });

  it('says so when the read fails, and reads again on “Tentar de novo”', async () => {
    let fail = true;
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (fail ? json({ error: { code: 'upstream_error', message: 'down' } }, 500) : pagesOf(() => [ask(1)], 50)(url)) });
    shell.button()!.click();
    await shell.until(() => state(shell) !== 'Carregando…', 'the failure');
    assert.equal(state(shell), 'Não foi possível carregar as dúvidas.');
    assert.equal(shell.panel()!.byClass('dev-state')[0]!.getAttribute('role'), 'status');
    const retry = shell.panel()!.byClass('dev-body')[0]!.all().find((e) => e.tagName === 'BUTTON')!;
    assert.equal(retry.textContent, 'Tentar de novo');
    fail = false;
    retry.focus();
    retry.click();
    assert.equal(shell.doc.activeElement, shell.panel(), 'the focus is kept in the panel when the button that had it goes');
    await shell.until(() => asks(shell).length === 1, 'the list after the retry');
    assert.equal(state(shell), '1 dúvida aberta');
  });

  it('a refusal (403) takes the panel and the button away', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: () => json({ error: { code: 'forbidden', message: 'no' } }, 403) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false);
    assert.doesNotMatch(shell.panel()!.textContent, /Question/);
  });

  it('a refusal with the list on screen and the focus in the panel: the list is gone from the document, the focus is on the page', async () => {
    let refuse = false;
    const ok = pagesOf(() => [ask(1), ask(2)], 50);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : ok(url)) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    assert.equal(shell.doc.activeElement, shell.panel());
    // The artifact stopped being its owner's alone: the next read, on a change of the collection, is refused.
    refuse = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.children.length, 0, 'nothing it showed is left, hidden or not');
    assert.doesNotMatch(shell.panel()!.textContent, /Question|Because of/);
    assert.equal(shell.doc.activeElement, shell.frame, 'the focus left the hidden panel for the page');
  });

  it('a refusal with the focus elsewhere leaves the focus where it is', async () => {
    let refuse = false;
    const ok = pagesOf(() => [ask(1)], 50);
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: (url) => (refuse ? json({ error: { code: 'forbidden', message: 'no' } }, 403) : ok(url)) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 1, 'the list');
    shell.frame.focus();
    const other = shell.body.all().find((e) => e.id !== 'devOpen' && e.id !== 'devPanel' && !shell.panel()!.contains(e) && e !== shell.frame);
    other?.focus();
    const at = shell.doc.activeElement;
    refuse = true;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(shell.doc.activeElement, at);
    assert.equal(shell.panel()!.byClass('dev-body')[0]!.children.length, 0);
  });

  it('questions that change between two pages (409): the list is read again from the top, whole and once', async () => {
    // The server's list, and the revision its cursors are cut from.
    let list = Array.from({ length: 60 }, (_, i) => ask(i + 1));
    let rev = 1;
    const route: Route = (url) => {
      const cursor = url.searchParams.get('cursor');
      const [at, from] = cursor ? cursor.split('@').map(Number) : [0, rev];
      if (from !== rev) return json({ error: { code: 'stale_cursor', message: 'changed' } }, 409);
      const limit = Number(url.searchParams.get('limit'));
      const items = list.slice(at, at! + limit);
      // Between the first page and the second, the agent moves the last question to the top.
      if (!cursor && rev === 1) {
        list = [list.at(-1)!, ...list.slice(0, -1)];
        rev = 2;
      }
      return json({ items, total: list.length, documents: list.length, ...(at! + limit < list.length ? { next_cursor: `${at! + limit}@${from}` } : {}) });
    };
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: route });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 60, 'the whole list');
    const shown = asks(shell).map((row) => row.all().find((e) => e.tagName === 'H3')!.textContent);
    assert.equal(shown[0], 'Question 60?', 'the list as it is now');
    assert.equal(new Set(shown).size, 60, 'no question twice, none passed over');
    assert.deepEqual(
      shell.fetched.filter((f) => f.path.startsWith('dev/')).map((f) => f.path),
      ['dev/duvidas?limit=50', 'dev/duvidas?limit=50&cursor=50%401', 'dev/duvidas?limit=50', 'dev/duvidas?limit=50&cursor=50%402'],
    );
  });

  it('questions that keep changing between pages: after a few tries from the top, the list says it could not be read', async () => {
    let rev = 0;
    const route: Route = (url) => {
      if (url.searchParams.get('cursor')) return json({ error: { code: 'stale_cursor', message: 'changed' } }, 409);
      rev++;
      return json({ items: [ask(rev)], total: 2, documents: 2, next_cursor: `1@${rev}` });
    };
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: route });
    shell.button()!.click();
    await shell.until(() => state(shell) === 'Não foi possível carregar as dúvidas.', 'the failure');
    assert.equal(rev, 4, 'the first read and three more from the top, then it stops');
    assert.equal(asks(shell).length, 0);
  });

  it('a session that stops naming the panel takes the open panel and the button away, and reads no more', async () => {
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [ask(1), ask(2)], 50) });
    const button = shell.button()!;
    button.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    // The artifact stopped declaring `dev`, or is no longer its owner's alone: the next session says nothing of it.
    delete shell.session.dev;
    shell.event({ t: 'rewired', brokerGen: 4, caps: [], reason: 'files' });
    await shell.until(() => !shell.panel()!.shown, 'the panel to close');
    assert.equal(button.shown, false, 'the button went with it');
    const reads = (): number => shell.fetched.filter((f) => f.path.startsWith('dev/')).length;
    const before = reads();
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reads(), before, 'a later change of the collection asks the server nothing');
  });

  it('reads the open list again when a question changes, and only then', async () => {
    let list = [ask(1), ask(2)];
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => list, 50) });
    shell.button()!.click();
    await shell.until(() => asks(shell).length === 2, 'the list');
    const reads = (): number => shell.fetched.filter((f) => f.path.startsWith('dev/')).length;
    const before = reads();
    // Another collection's change is not the panel's.
    shell.event({ t: 'db', paths: ['andamento/a1', 'conferencia/x'] });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reads(), before);
    // The second question was answered in the page's panel.
    list = [ask(1)];
    shell.event({ t: 'db', paths: ['duvidas/q2'] });
    await shell.until(() => asks(shell).length === 1, 'the shorter list');
    assert.equal(state(shell), '1 dúvida aberta');
    assert.deepEqual(shell.fetched.filter((f) => f.method !== 'GET'), [], 'the shell wrote nothing at any point');
  });

  it('while closed, the button follows the collection: gone with its last document, back with a new one', async () => {
    let documents = 2;
    const shell = await innerShell({ dev: { duvidas: true }, duvidas: pagesOf(() => [], 50, () => documents) });
    const button = shell.button()!;
    documents = 0;
    shell.event({ t: 'db', paths: ['duvidas/q1'] });
    await shell.until(() => !button.shown, 'the button to go');
    assert.deepEqual(shell.fetched.filter((f) => f.path.startsWith('dev/')).map((f) => f.path), ['dev/duvidas?limit=1'], 'one question asked for, none shown');
    documents = 1;
    shell.event({ t: 'db', paths: [] });
    await shell.until(() => button.shown, 'the button to come back');
  });
});
