// End-to-end test of making an artifact without an agent, in Chrome: a real daemon (in this process, from source, in a
// temporary home) and no agent session at all. The home page's (the library page's) Docs tile makes a blank doc, which
// opens in its editor rather than the empty state with the hand-over prompt, and its New button (+) lists the types
// only, one of them making it as its tile does; an empty whiteboard made earlier opens on
// the empty state, and its "Start blank" opens the editor. An empty design's hand-over prompt carries what the person types it should be. A blank Design System's "Start by hand" goes to its Colors section. The Design
// tile makes an empty design, for an agent. What is sent from a blank doc no session owns waits, and a session that adopts it
// later gets it; with a session online, the Ask pane hands the artifact to it and it gets the message at once. An empty
// artifact is handed over on its own page, to a session online or to a connected app that starts a new one, with what
// the person said it should be; the page shows once it is written, and the Ask pane opens by itself beside it. A message
// the Ask pane shows as waiting for the session shows as delivered once the session has it. On a blank dashboard, a
// picked format and file are shown, and Build says its request waits until a session adopts the dashboard.
//
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** The command line from source, as an agent's app runs it. */
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
/** The Shell framed the artifact's page, and the empty state is not shown. */
const IN_EDITOR = "location.pathname.startsWith('/a/') && !!document.querySelector('iframe[name]') && !document.querySelector('[data-testid=empty-artifact]')";
/** The Shell's save indicator: '' once nothing waits to be saved. */
const SAVE_STATE = "[...document.querySelectorAll('header [data-shell-save-state]')].map(e => e.dataset.shellSaveState).join(',')";
/** A button (or menu item) by its visible text or its aria-label. */
const buttonNamed = name =>
  `[...document.querySelectorAll('button, [role="menuitem"]')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(name)} || b.textContent.trim() === ${JSON.stringify(name)})`;
/** `expression` in the artifact's own page, the one the Shell frames (the first frame where it is not undefined or null). */
const framed = async (page, expression) => (await page.evaluateAll(`window !== top ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined && v !== null);
/** Every file under `dir`, by its path there, with its text. */
function readTree(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isFile()) out[name] = fs.readFileSync(file, 'utf8');
  }
  return out;
}

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  for (const ui of ['shell', 'home', 'home/library']) {
    if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', ui, 'index.html'))) return `the ${ui} page is not built (npm run build)`;
  }
  return false;
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe('making an artifact without an agent', { skip: skip() }, () => {
  const ctx = {};
  /** A real click in the middle of the element `selector` of the top page, once it has stopped moving. */
  const clickOn = async (page, selector) => {
    const box = await page.evaluate(`(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = null;
      for (let i = 0; i < 20; i++) {
        await frame();
        const r = el.getBoundingClientRect();
        const now = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        if (last && last.x === now.x && last.y === now.y) return now;
        last = now;
      }
      return last;
    })()`);
    assert.ok(box, `nothing matches ${selector}`);
    await page.click(box.x, box.y);
  };
  /** Where the Shell draws the artifact's frame. */
  const frameOrigin = page => page.evaluate("(() => { const r = document.querySelector('iframe[name]').getBoundingClientRect(); return [r.x, r.y]; })()");
  /** The middle of `element` (an expression) in the framed page, in the tab's viewport, once it has a box. */
  const pointInFrame = async (page, element, ms = 10000) => {
    let at = null;
    await until(async () => (at = await framed(page, `(() => { const e = ${element}; if (!e) return null; e.scrollIntoView?.({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`)), ms).catch(() => {});
    assert.ok(at, `nothing in the framed page matches ${element}`);
    const [fx, fy] = await frameOrigin(page);
    return [fx + at[0], fy + at[1]];
  };
  /** A real click on `element` (an expression) in the framed page. */
  const clickInFrame = async (page, element) => page.click(...(await pointInFrame(page, element)));
  /** Waits for the Shell to say everything is saved. */
  const saved = async page => assert.ok(await page.waitFor(`${SAVE_STATE} === ''`, 15000), `still saving: ${await page.evaluate(SAVE_STATE)}`);

  /** The home page (the library page) once its type tiles are drawn. */
  const loadHome = () => ctx.browser.load(`${ctx.daemon.origin}/`, { ready: "!!document.querySelector('.oa-tile[data-type]')", ignore: [/favicon\.ico/] });
  /**
   * The home page's tile for `typeId` (one its editor starts blank): makes an untitled one. Resolves the page (in the
   * editor, still open) and the new artifact's id, once it is checked as owned by nobody.
   */
  const newFromHome = async (typeId) => {
    const page = await loadHome();
    assert.deepEqual(page.problems, []);
    await clickOn(page, `.oa-tile[data-type=${typeId}]`);
    assert.ok(await page.waitFor(IN_EDITOR, 30000), `not in the editor: ${await page.evaluate("location.href + ' ' + (document.querySelector('[role=alert]')?.textContent ?? '') + (document.querySelector('[data-testid=empty-artifact]') ? ' (empty state)' : '')")}`);
    const id = await page.evaluate("location.pathname.split('/')[2]");
    const record = ctx.daemon.store.require(id);
    assert.equal(record.type, typeId);
    assert.match(record.title, /^Untitled /);
    assert.equal(record.owner, null);
    assert.equal(record.createdBy, null);
    assert.ok(record.root.startsWith(ctx.workspace), record.root);
    return { page, id, root: record.root };
  };
  /** How many elements the whiteboard draws (undefined until it draws). */
  const countNotes = page => framed(page, "document.querySelector('.wb-elements') ? document.querySelectorAll('.wb-elements [data-wb-id]').length : undefined");
  /** What waits in the unowned inbox for `id`. */
  const waitingFor = (id) => ctx.daemon.inbox.peek('unowned').filter((m) => m.artifactId === id);
  /** The artifact's page in the Shell again, as after a reload: a new tab, `ready` an expression in the framed page. */
  const reopen = async (id, ready, show = 'document.body.innerText.slice(0, 300)') => {
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('iframe[name]')", ignore: [/favicon\.ico/] });
    assert.ok(await until(() => framed(page, `(${ready}) || null`), 30000), `after the reload, not shown: ${ready}; the page shows ${await framed(page, show)}`);
    return page;
  };

  before(async () => {
    const tmp = tmpDir('home-new');
    ctx.home = path.join(tmp, 'home');
    ctx.workspace = path.join(tmp, 'home-workspace');
    fs.mkdirSync(ctx.home, { recursive: true });
    // The home page creates in the home workspace: here, not ~/OpenArtifacts.
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: ctx.workspace }));
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS']) delete process.env[name];
    const port = await freePort();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(port),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null });
    ctx.browser = await launch({ width: 1100, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('the Docs tile makes a blank doc and opens its editor, owned by nobody; the Design tile makes an empty design', T, async () => {
    const { page, root } = await newFromHome('docs');
    try {
      assert.ok(fs.existsSync(path.join(root, 'doc', 'doc.json')), 'the doc has its starting files');
    } finally {
      await page.close();
    }
    // Design is made for an agent: empty, on the page that hands it over.
    const home = await loadHome();
    try {
      await clickOn(home, '.oa-tile[data-type=design]');
      assert.ok(await home.waitFor("location.pathname.startsWith('/a/') && !!document.querySelector('[data-testid=empty-artifact]')", 30000), `not the empty state: ${await home.evaluate('location.href')}`);
      const design = ctx.daemon.store.require(await home.evaluate("location.pathname.split('/')[2]"));
      assert.equal(design.type, 'design');
      assert.equal(design.owner, null);
      assert.deepEqual(home.problems, []);
    } finally {
      await home.close();
    }
  });

  it('the New button at the end of the tab row lists Folder, the types (no New session here), then Import from link; one of the types makes it as its tile does', T, async () => {
    const page = await loadHome();
    try {
      assert.deepEqual(page.problems, []);
      await clickOn(page, '.oa-tabbar .oa-tools .oa-tool[aria-label=New]');
      assert.ok(await page.waitFor("!!document.querySelector('.oa-menu [role=menuitem]')", 10000), 'the New menu opens');
      const items = await page.evaluate("[...document.querySelectorAll('.oa-menu [role=menuitem]')].map(b => b.dataset.type ?? b.dataset.testid ?? b.textContent.trim())");
      const tiles = await page.evaluate("[...document.querySelectorAll('.oa-tile[data-type]')].map(b => b.dataset.type)");
      assert.deepEqual(items, ['new-folder', ...tiles, 'import-link'], 'the menu is Folder, the types, as the tiles are, then Import from link');
      // Two rules: after Folder, and between the types and Import from link.
      assert.equal(await page.evaluate("document.querySelectorAll('.oa-menu .oa-menu-rule').length"), 2);
      assert.equal(await page.evaluate("document.querySelectorAll('.oa-menu .oa-menu-rule')[1].nextElementSibling.dataset.testid"), 'import-link');
      await clickOn(page, '.oa-menu [role=menuitem][data-type=sheets]');
      assert.ok(await page.waitFor(IN_EDITOR, 30000), `not in the editor: ${await page.evaluate('location.href')}`);
      const record = ctx.daemon.store.require(await page.evaluate("location.pathname.split('/')[2]"));
      assert.equal(record.type, 'sheets');
      assert.match(record.title, /^Untitled /);
      assert.equal(record.owner, null);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  // The way out of this stage, in a browser with no agent at all: make a doc, write in it, comment and send that to the
  // agent; it is all still there after a reload; a session that takes the doc later gets the comment, once.
  it('no agent: the Docs tile, write, comment and Send to agent; a reload keeps both; a session that adopts it gets the comment once', T, async () => {
    const words = 'The ferry leaves at nine.';
    const comment = 'Say when the last one leaves';
    const { page, id, root } = await newFromHome('docs');
    try {
      // Write a line in the blank doc.
      await clickInFrame(page, "document.querySelector('.doc-text p')");
      await page.type(words);
      assert.ok(await page.waitFor(`document.querySelector('.doc-text')?.innerText.includes(${JSON.stringify(words)})`, 5000), 'the line is not in the doc');
      await saved(page);
      assert.ok(await until(() => Object.values(readTree(path.join(root, 'doc'))).some(text => text.includes(words)), 10000), 'the line is not on disk');
      // Comment on it, sent to the agent.
      await page.press('Home');
      await page.press('End', { shift: true });
      await clickInFrame(page, buttonNamed('Comment'));
      const field = 'textarea[aria-label="Add a comment"]';
      assert.ok(await page.waitFor(`document.activeElement?.matches('${field}')`, 5000), 'no comment box');
      const sendBox = "document.querySelector('[data-comment-card=new] [data-send-to-agent] input')";
      assert.ok(await page.waitFor(`!!${sendBox}`, 5000), '"Send to agent" is not offered on an artifact no session owns');
      if (!(await framed(page, `${sendBox}?.checked`))) await clickInFrame(page, sendBox);
      assert.ok(await page.waitFor(`${sendBox}?.checked === true`, 5000), '"Send to agent" did not check');
      await page.type(comment);
      await page.press('Enter');
      assert.ok(await page.waitFor(`!document.querySelector('${field}')`, 5000), 'the comment was not posted');
      // Nobody owns the doc: the comment waits for whoever takes it (after the merge window).
      assert.ok(await until(() => waitingFor(id).length === 1, 10000), `waiting: ${waitingFor(id).length}`);
      assert.equal(ctx.daemon.store.require(id).owner, null);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const again = await reopen(id, `document.querySelector('.doc-text')?.innerText.includes(${JSON.stringify(words)})`);
    try {
      assert.ok(await until(() => framed(again, `[...document.querySelectorAll('[data-comment-card]')].some(c => c.innerText.includes(${JSON.stringify(comment)})) || null`), 10000), 'the comment is not shown after the reload');
      assert.deepEqual(again.problems, []);
    } finally {
      await again.close();
    }
    const waiting = waitingFor(id);
    assert.equal(waiting.length, 1, 'still once, after the reload');
    // Docs sends a comment thread as an edit request.
    assert.match(waiting[0].text, /^\[Artifact (comment|edit request) sent to agent\]/);
    // Later, a session adopts the doc: its result carries the comment, once.
    const caller = { harness: 'e2e-agent', session: 'takes-the-doc', workspace: ctx.workspace };
    const adopted = await ctx.daemon.tools.call('Artifact', { action: 'adopt', url: `open-artifacts://artifact/${id}` }, caller);
    assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
    assert.equal(adopted.messages?.length, 1, JSON.stringify(adopted.messages));
    assert.match(adopted.messages[0], /^\[Open Artifacts\] The person made .* it is yours now/);
    assert.match(adopted.messages[0], /\n\[Artifact (comment|edit request) sent to agent\]/);
    assert.ok(adopted.messages[0].includes(comment), adopted.messages[0]);
    assert.equal(waitingFor(id).length, 0);
    assert.equal((await ctx.daemon.tools.call('Artifact', { action: 'list' }, caller)).messages, undefined, 'not a second time');
    // What it reads is what the person wrote.
    const threads = await ctx.daemon.tools.call('ArtifactComments', { action: 'read', url: `open-artifacts://artifact/${id}` }, caller);
    assert.ok(JSON.stringify(threads).includes(comment), JSON.stringify(threads).slice(0, 400));
  });

  it('the Sheets tile: a cell typed in the blank sheet is still there after a reload', T, async () => {
    const { page, id, root } = await newFromHome('sheets');
    const text = 'Ferry fares';
    const cell = "document.querySelector('[role=gridcell]')";
    try {
      const before = JSON.stringify(readTree(path.join(root, 'sheet')));
      await clickInFrame(page, cell);
      await page.type(text);
      await page.press('Enter');
      assert.ok(await page.waitFor(`${cell}?.textContent === ${JSON.stringify(text)}`, 5000), 'A1 does not show the text');
      await saved(page);
      assert.ok(await until(() => JSON.stringify(readTree(path.join(root, 'sheet'))) !== before, 10000), 'nothing was written to the sheet on disk');
      assert.ok(await until(() => JSON.stringify(readTree(root)).includes(text), 10000), `the text is not on disk: ${JSON.stringify(readTree(path.join(root, 'sheet'))).slice(0, 600)}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const again = await reopen(id, `${cell}?.textContent === ${JSON.stringify(text)}`, "JSON.stringify([...document.querySelectorAll('[role=gridcell]')].slice(0, 4).map(c => c.textContent))");
    try {
      assert.deepEqual(again.problems, []);
    } finally {
      await again.close();
    }
    assert.equal(ctx.daemon.store.require(id).owner, null, 'editing by hand made nobody its owner');
  });

  it('the Slides tile: a slide added to the blank deck is still there after a reload', T, async () => {
    const { page, id, root } = await newFromHome('slides');
    const deckFile = path.join(root, 'project', 'deck.json');
    const order = () => JSON.parse(fs.readFileSync(deckFile, 'utf8')).order ?? [];
    try {
      assert.deepEqual(order(), [], 'the blank deck has no slides');
      assert.ok(await page.waitFor(`!!${buttonNamed('Add slide')}`, 15000), 'no Add slide');
      await clickInFrame(page, buttonNamed('Add slide'));
      // Adding may ask for a layout first.
      const layout = "document.querySelector('[role=dialog] [data-layout], [role=menu] [role=menuitem], [role=listbox] [role=option]')";
      if (await page.waitFor(`!!${layout}`, 2000)) await clickInFrame(page, layout);
      assert.ok(await until(() => order().length === 1, 10000), `deck order: ${JSON.stringify(order())}`);
      await saved(page);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const slideFile = path.join(root, 'project', 'slides', `${order()[0]}.html`);
    assert.ok(fs.existsSync(slideFile), `${slideFile} was written`);
    const again = await reopen(id, `document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]').length === 1`);
    try {
      assert.equal(order().length, 1);
      assert.deepEqual(again.problems, []);
    } finally {
      await again.close();
    }
    assert.equal(ctx.daemon.store.require(id).owner, null);
  });

  it('an empty whiteboard opens on the empty state; Start blank opens its editor, and a note added there is kept', T, async () => {
    // Made empty, as artifacts.create without blank makes one (what New did before for every type).
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type: 'whiteboard', title: 'Retro' }),
    }).then((r) => r.json());
    assert.ok(made.id, JSON.stringify(made));
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${made.id}`, { ready: "!!document.querySelector('[data-testid=start-blank]')", ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=empty-artifact-prompt]')?.value"), true, 'the hand-over prompt is there too');
      await clickOn(page, '[data-testid=start-blank]');
      assert.ok(await page.waitFor(IN_EDITOR, 30000), `not in the editor: ${await page.evaluate("document.querySelector('[data-testid=empty-artifact] [role=status]')?.textContent ?? ''")}`);
      const record = ctx.daemon.store.require(made.id);
      assert.equal(record.owner, null);
      assert.ok(fs.existsSync(path.join(record.root, 'db', 'board', 'meta.json')), 'the board has its starting files');
      // A note from the board's own menu, on an empty spot: it is written, and still there after a reload.
      assert.equal(await until(async () => (await countNotes(page)) === 0, 15000), true, 'the board is not drawn empty');
      const stored = () => JSON.stringify(readTree(path.join(record.root, 'db')));
      const start = stored();
      const spot = `(() => {
        if (!document.querySelector('.wb-elements')) return undefined;
        // Nearest the middle first: the corners hold the board's own panels.
        const spots = [];
        for (let py = 140; py < innerHeight - 140; py += 40) for (let px = 60; px < innerWidth - 60; px += 40) spots.push([px, py]);
        spots.sort((a, b) => Math.hypot(a[0] - innerWidth / 2, a[1] - innerHeight / 2) - Math.hypot(b[0] - innerWidth / 2, b[1] - innerHeight / 2));
        for (const [px, py] of spots) if (document.elementFromPoint(px, py)?.matches('.wb-surface')) return [px, py];
        return null;
      })()`;
      let empty = null;
      await until(async () => (empty = await framed(page, spot)), 10000);
      assert.ok(empty, `no empty spot on the board: ${await framed(page, "document.querySelector('.wb-elements') ? document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.outerHTML.slice(0, 300) : undefined")}`);
      const [fx, fy] = await frameOrigin(page);
      const item = "[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.trim().startsWith('Add a note here'))";
      // Right away: the board's page has only just loaded (a right-click in its first second once opened nothing).
      await page.rightClick(fx + empty[0], fy + empty[1]);
      const menu = await until(() => framed(page, `${item} ? true : undefined`), 5000);
      assert.ok(menu, `no "Add a note here" in the board menu: ${await framed(page, `document.querySelector('.wb-elements') ? [...document.querySelectorAll('[role=menu]')].map(e => e.textContent).join('|') || 'no menu' : undefined`)}`);
      await clickInFrame(page, item);
      assert.ok(await until(async () => (await countNotes(page)) === 1, 5000), 'the note was not added');
      await page.type('Keep the ferry');
      await page.press('Escape');
      assert.ok(await until(() => stored() !== start, 10000), 'the note was not written to the board');
      await saved(page);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const again = await reopen(made.id, "document.querySelectorAll('.wb-elements [data-wb-id]').length === 1");
    try {
      assert.ok(await until(() => framed(again, "document.querySelector('.wb-elements')?.innerText.includes('Keep the ferry') || null"), 10000), 'the note text is not shown after the reload');
      assert.deepEqual(again.problems, []);
    } finally {
      await again.close();
    }
    assert.equal(ctx.daemon.store.require(made.id).owner, null);
  });

  it('a blank Design System: its welcome page\'s Start by hand goes to the Colors section', T, async () => {
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type: 'design-system', title: 'Brand', blank: true }),
    }).then((r) => r.json());
    assert.ok(made.id, JSON.stringify(made));
    const button = "document.querySelector('[data-testid=ds-start-by-hand]')";
    const colorsTop = "document.getElementById('ds-page-colors')?.getBoundingClientRect().top";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${made.id}`, { ready: `!!${button}`, ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      const inFrame = async (expression) => (await page.evaluateAll(`${button} ? (${expression}) : undefined`)).find((v) => v !== undefined);
      const before = await inFrame(colorsTop);
      assert.ok(before > 300, `Colors starts below the welcome page (${before})`);
      await inFrame(`(${button}.click(), true)`);
      assert.ok(await page.waitFor(`${button} && ${colorsTop} < 200`, 10000), `Colors is not in view: ${await inFrame(colorsTop)}`);
    } finally {
      await page.close();
    }
  });

  /** A blank doc made the way the home page makes one: owned by nobody. */
  const blankDoc = async (title) => {
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type: 'docs', title, blank: true }),
    }).then((r) => r.json());
    assert.ok(made.id, JSON.stringify(made));
    assert.equal(ctx.daemon.store.require(made.id).owner, null);
    return made.id;
  };
  /** What the Ask pane says under each message it sent ("just now · delivered", ...). */
  const SENT_STATE = "[...document.querySelectorAll('aside ol li .chat-kind')].map(s => s.textContent).join(' | ')";
  /** Types `text` in the Ask pane's box and sends it. */
  const sendFromPane = async (page, text) => {
    await clickOn(page, 'aside form textarea');
    await page.type(text);
    await clickOn(page, 'aside form button[type=submit]');
  };
  it('Send to agent from a blank doc with no agent: the message waits, and a session that adopts it later gets it once', T, async () => {
    const id = await blankDoc('Plan');
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}?ask=1`, { ready: "!!document.querySelector('[data-testid=assign-none]')", ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      // No session online: the pane offers the take-over prompt.
      assert.match(await page.evaluate("document.querySelector('[data-testid=assign-none] textarea').value"), /Artifact \{action: "adopt"/);
      await sendFromPane(page, 'Add a summary at the top');
      const waited = await page.waitFor("!!document.querySelector('aside ol li')", 10000);
      assert.ok(waited, 'the pane shows it was sent');
    } finally {
      await page.close();
    }
    const waiting = waitingFor(id);
    assert.equal(waiting.length, 1, 'it waits in the unowned inbox');
    assert.match(waiting[0].text, /Add a summary at the top/);
    // Later, an agent session adopts it: the adopt's result carries the message, and only it.
    const caller = { harness: 'e2e-agent', session: 'adopts-later', workspace: ctx.workspace };
    const adopted = await ctx.daemon.tools.call('Artifact', { action: 'adopt', url: `open-artifacts://artifact/${id}` }, caller);
    assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
    assert.equal(adopted.messages?.length, 1, JSON.stringify(adopted.messages));
    assert.match(adopted.messages[0], /The person made .* it is yours now/);
    assert.match(adopted.messages[0], /Add a summary at the top/);
    assert.equal(waitingFor(id).length, 0);
    assert.equal((await ctx.daemon.tools.call('Artifact', { action: 'list' }, caller)).messages, undefined, 'not a second time');
  });

  it('a blank dashboard with no agent: a picked file is listed by name, Build says it waits, and a session that adopts it gets the request', T, async () => {
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type: 'data', title: 'Sales', blank: true }),
    }).then((r) => r.json());
    assert.ok(made.id, JSON.stringify(made));
    const id = made.id;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('iframe[name]')", ignore: [/favicon\.ico/] });
    try {
      assert.ok(await until(() => framed(page, "document.querySelector('.dash-empty[data-forms]') ? true : null"), 30000), 'no format cards on the empty dashboard');
      // A format card, clicked: it is the one picked.
      await clickInFrame(page, "document.querySelector('.dash-form[data-form=scroll-story]')");
      assert.ok(await until(() => framed(page, "document.querySelector('.dash-form[data-form=scroll-story]')?.hasAttribute('data-checked') || null"), 10000), 'the clicked format is not picked');
      // A file picked: listed under its name, and once stored, as a CSV.
      await framed(page, `(() => {
        const input = document.querySelector('.dash-empty input[type=file]');
        const files = new DataTransfer();
        files.items.add(new File(['month,sales\\n2026-01,120\\n'], 'sales.csv', { type: 'text/csv' }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      const listed = "[...document.querySelectorAll('.dash-picked-file')].map(li => li.dataset.state + ':' + li.querySelector('.dash-picked-name').textContent).join('|') || null";
      assert.ok(await until(async () => (await framed(page, listed)) === 'stored:sales.csv', 15000), `listed: ${await framed(page, listed)}`);
      assert.match(await framed(page, "document.querySelector('.dash-picked-file').textContent"), /sales\.csv.*CSV/);
      // Build: no session owns it, so the page says the request waits for one, and what it holds; no toast that goes.
      await clickInFrame(page, "document.querySelector('.dash-build')");
      assert.ok(await until(() => framed(page, "document.querySelector('.dash-build-sent[data-status=queued]')?.innerText || null"), 15000), 'the page does not say the request waits');
      const said = await framed(page, "document.querySelector('.dash-build-sent').innerText");
      assert.match(said, /Waiting for an agent/);
      assert.match(said, /Scrollyteller · sales\.csv/);
      assert.match(said, /Ask Agent/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const waiting = waitingFor(id);
    assert.equal(waiting.length, 1, 'Build sent one request, and it waits in the unowned inbox');
    assert.match(waiting[0].text, /Build this dashboard as a Scrollyteller from the file I imported: "sales\.csv" at \/_blob\/[0-9a-f]{32} \(CSV\)/);
    const caller = { harness: 'e2e-agent', session: 'builds-the-dashboard', workspace: ctx.workspace };
    const adopted = await ctx.daemon.tools.call('Artifact', { action: 'adopt', url: `open-artifacts://artifact/${id}` }, caller);
    assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
    assert.equal(adopted.messages?.length, 1, JSON.stringify(adopted.messages));
    assert.match(adopted.messages[0], /Build this dashboard as a Scrollyteller/);
  });

  it('with a session online, the Ask pane hands the artifact to it, and it gets what was sent at once', T, async () => {
    const id = await blankDoc('Brief');
    const ref = { harness: 'e2e-agent', session: 'online-now', workspace: ctx.workspace };
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}?ask=1`, { ready: "!!document.querySelector('[data-testid=assign-none]')", ignore: [/favicon\.ico/] });
    try {
      await sendFromPane(page, 'Make the title shorter');
      assert.ok(await page.waitFor("!!document.querySelector('aside ol li')", 10000));
      // A session comes online: the pane lists it.
      const { key } = ctx.daemon.harnesses.pollAttach({ harness: ref.harness, session: ref.session, workspace: ref.workspace });
      assert.ok(await page.waitFor(`document.querySelector('[data-testid=assign-session]')?.value === ${JSON.stringify(`session:${key}`)}`, 10000), 'the online session is offered');
      await clickOn(page, '[data-testid=assign-button]');
      const polled = await ctx.daemon.harnesses.pollWait({ ...ref, timeoutMs: 10000 });
      assert.equal(polled.messages.length, 1);
      assert.match(polled.messages[0].text, /The person picked this session/);
      assert.match(polled.messages[0].text, /Make the title shorter/);
      assert.deepEqual(ctx.daemon.store.require(id).owner, ref);
      // The pane now shows the owner, not the choice, and the message as delivered.
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=assign-box]')", 10000), 'the choice is gone');
      assert.ok(await page.waitFor(`${SENT_STATE}.endsWith('delivered')`, 10000), `the pane says ${await page.evaluate(SENT_STATE)}`);
      assert.equal(waitingFor(id).length, 0);
      ctx.daemon.harnesses.pollDetach(ref);
    } finally {
      await page.close();
    }
  });

  /** The Ask pane is open beside the page. */
  const PANE = "!!document.querySelector('aside form textarea')";
  /** An empty artifact of `type` made the way the home page's "Start with a prompt" makes one: owned by nobody. */
  const emptyOf = async (type, title) => {
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type, title }),
    }).then((r) => r.json());
    assert.ok(made.id, JSON.stringify(made));
    assert.equal(ctx.daemon.store.require(made.id).owner, null);
    return made.id;
  };

  it('an empty artifact is handed over on its own page: the session picked gets it with what the person said it should be, and the page shows once it is written', T, async () => {
    const id = await emptyOf('docs', 'Launch notes');
    const ref = { harness: 'e2e-agent', session: 'builds-it', workspace: ctx.workspace };
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-no-session]')", ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      // The Ask pane opened by itself (nobody asked for it on the address), and left the focus on the page.
      assert.equal(await page.evaluate(PANE), true, 'the Ask pane is not open');
      assert.equal(await page.evaluate("document.activeElement?.getAttribute('data-testid')"), 'empty-artifact-brief');
      // Nobody to hand it to yet: the pane has no picker, and leaves the prompt to paste to the page.
      assert.equal(await page.evaluate("!!document.querySelector('aside [data-testid=assign-box], aside [data-testid=assign-none]')"), false);
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=empty-hand-over-box]')"), false, 'nobody to hand it to yet');
      // A session comes online: the page offers it.
      const { key } = ctx.daemon.harnesses.pollAttach({ harness: ref.harness, session: ref.session, workspace: ref.workspace });
      assert.ok(await page.waitFor(`document.querySelector('[data-testid=empty-hand-over-session]')?.value === ${JSON.stringify(`session:${key}`)}`, 10000), 'the online session is not offered on the page');
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=empty-no-session]')"), false);
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('Release notes for version 2');
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      // The session gets one message: picked by the person, what they said, and how to take the artifact over.
      const polled = await ctx.daemon.harnesses.pollWait({ ...ref, timeoutMs: 10000 });
      assert.equal(polled.messages.length, 1, JSON.stringify(polled.messages));
      assert.match(polled.messages[0].text, /The person picked this session/);
      assert.match(polled.messages[0].text, /Release notes for version 2\n\nTake over artifact open-artifacts:\/\/artifact\//);
      assert.deepEqual(ctx.daemon.store.require(id).owner, ref);
      assert.equal(waitingFor(id).length, 0);
      // The page says the session has it; the pane's log shows what the person said, not the whole prompt.
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=empty-artifact][data-owned]')", 10000), 'the page does not say a session has it');
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=empty-hand-over-box]')"), false);
      const logged = await page.evaluate("[...document.querySelectorAll('aside ol li')].map(li => li.lastChild.textContent).join('|')");
      assert.equal(logged, 'Release notes for version 2');
      // The session writes it (here: the type's starting files): the page takes the empty state's place by itself.
      const started = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.blank`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
        body: JSON.stringify({ id }),
      });
      assert.equal(started.status, 200, await started.text());
      assert.ok(await page.waitFor(IN_EDITOR, 30000), 'the page did not show once the artifact was written');
      assert.equal(await page.evaluate(PANE), true, 'the Ask pane stays open beside the page');
      ctx.daemon.harnesses.pollDetach(ref);
    } finally {
      await page.close();
    }
  });

  it('a connected app that can start a session is offered on the empty page: New session starts it with what the person said, and it owns the artifact', T, async () => {
    const id = await emptyOf('design', 'Launch poster');
    const starts = [];
    // An agent app on the Harness API, with no session attached: it says it can start one.
    const app = await createHarness({
      harness: 'e2e-starter',
      profile: { title: 'Starter App' },
      caps: { tools: 'native' },
      autoStart: false,
      startSession: (request) => {
        starts.push(request);
        return { session: 'started-1', workspace: ctx.workspace };
      },
    });
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      // No session is online: the app is offered as a new session.
      const option = "document.querySelector('[data-testid=empty-hand-over-session] option')";
      assert.equal(await page.evaluate(`${option}.textContent`), 'New session in Starter App');
      assert.match(await page.evaluate("document.querySelector('[data-testid=empty-hand-over-session]').value"), /^app:/);
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('A poster for the spring launch');
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => starts.length === 1, 10000), 'the app was not asked to start a session');
      assert.match(starts[0].text, /^A poster for the spring launch\n\nTake over artifact open-artifacts:\/\/artifact\//);
      assert.equal(starts[0].artifact.id, id);
      // The new session owns it, and the page says so.
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'started-1', 10000), JSON.stringify(ctx.daemon.store.require(id).owner));
      assert.equal(ctx.daemon.store.require(id).owner.harness, 'e2e-starter');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=empty-artifact][data-owned]')", 10000), 'the page does not say a session has it');
      assert.match(await page.evaluate("document.querySelector('aside form [role=status]').textContent"), /Started a session in Starter App/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      await app.close();
    }
  });

  it('a new session runs on the model and reasoning effort the person picks from what the app lists, and the choice is kept for the next one', T, async () => {
    const id = await emptyOf('design', 'Model poster');
    const starts = [];
    const app = await createHarness({
      harness: 'e2e-models',
      profile: { title: 'Model App' },
      caps: { tools: 'native' },
      autoStart: false,
      startSession: (request) => {
        starts.push(request);
        return { session: `picked-${starts.length}`, workspace: ctx.workspace };
      },
      sessionModels: () => ({
        models: [
          { id: 'acme/fast', label: 'Fast', group: 'Acme' },
          { id: 'acme/deep', label: 'Deep', group: 'Acme', efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultEffort: 'low' },
          { id: 'other/plain', label: 'Plain', group: 'Other' },
        ],
        default: { model: 'acme/fast' },
      }),
    });
    const MODEL = "document.querySelector('[data-testid=empty-hand-over-model]')";
    const EFFORT = "document.querySelector('[data-testid=empty-hand-over-effort]')";
    const pick = (select, value) =>
      `(() => { const el = ${select}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      // The app's models are listed under their providers, on its default; a model with no efforts shows no effort picker.
      assert.ok(await page.waitFor(`${MODEL}?.value === 'acme/fast'`, 10000), 'the picker is not on the app\'s default model');
      assert.deepEqual(await page.evaluate(`[...${MODEL}.querySelectorAll('optgroup')].map(g => g.label + ': ' + [...g.querySelectorAll('option')].map(o => o.textContent).join(', '))`), ['Acme: Fast, Deep', 'Other: Plain']);
      assert.equal(await page.evaluate(`!!${EFFORT}`), false);
      // Another model: its efforts are offered, on its default.
      await page.evaluate(pick(MODEL, 'acme/deep'));
      assert.ok(await page.waitFor(`${EFFORT}?.value === 'low'`, 5000), 'the model\'s default effort is not picked');
      await page.evaluate(pick(EFFORT, 'high'));
      assert.ok(await page.waitFor(`${EFFORT}?.value === 'high'`, 5000));
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('A poster on the deep model');
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => starts.length === 1, 10000), 'the app was not asked to start a session');
      assert.equal(starts[0].model, 'acme/deep');
      assert.equal(starts[0].effort, 'high');
      assert.match(starts[0].text, /^A poster on the deep model\n\nTake over artifact /);
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'picked-1', 10000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    // The next artifact handed to the app starts on what the person picked last.
    const next = await emptyOf('design', 'Second poster');
    const again = await ctx.browser.load(`${ctx.daemon.origin}/a/${next}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      assert.ok(await again.waitFor(`${MODEL}?.value === 'acme/deep' && ${EFFORT}?.value === 'high'`, 10000), 'the last choice was not kept');
      // A model with no effort to pick sends none.
      await again.evaluate(pick(MODEL, 'other/plain'));
      assert.ok(await again.waitFor(`!${EFFORT}`, 5000));
      await clickOn(again, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => starts.length === 2, 10000), 'the app was not asked to start the second session');
      assert.equal(starts[1].model, 'other/plain');
      assert.equal(starts[1].effort, undefined);
    } finally {
      await again.close();
      await app.close();
    }
  });

  /**
   * The person's own profile for an app `name`: its `start` is a script that records its arguments in `ran` and prints
   * the session id `session`, with the fields of `start` added. `remove()` takes the profile away again.
   */
  const launcherApp = (name, title, session, start = {}) => {
    const ran = path.join(ctx.home, `${name}-ran.json`);
    const script = path.join(ctx.home, `${name}.mjs`);
    fs.writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';\nconst args = process.argv.slice(2);\nwriteFileSync(${JSON.stringify(ran)}, JSON.stringify(args));\nconsole.log(JSON.stringify({ response: { newConversation: { conversationId: ${JSON.stringify(session)} } } }));\n`,
    );
    const profile = path.join(ctx.home, 'harnesses', `${name}.json`);
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(
      profile,
      JSON.stringify({
        name,
        title,
        source: 'user',
        start: {
          command: [[process.execPath, script]],
          args: ['new-conversation', ['--model=${model}'], ['--title=${title}'], '--', '${text}'],
          session: 'response.newConversation.conversationId',
          models: [{ id: 'fast', label: 'Fast' }, { id: 'pro', label: 'Pro' }],
          ...start,
        },
      }),
    );
    return { args: () => JSON.parse(fs.readFileSync(ran, 'utf8')), remove: () => fs.rmSync(profile, { force: true }) };
  };
  /** Sets a `<select>` (an expression) to `value`, as the person picking it does. */
  const pickIn = (select, value) =>
    `(() => { const el = ${select}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`;

  it('an app with no adapter is offered through the command its profile names: New session runs it with the model picked, and the session it prints owns the artifact', T, async () => {
    const app = launcherApp('e2e-launcher', 'Launcher App', 'launched-1');
    const id = await emptyOf('design', 'Launcher poster');
    const SESSION = "document.querySelector('[data-testid=empty-hand-over-session]')";
    const MODEL = "document.querySelector('[data-testid=empty-hand-over-model]')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      assert.equal(await page.evaluate(`[...${SESSION}.options].find(o => o.value === 'app:profile:e2e-launcher')?.textContent`), 'New session in Launcher App');
      await page.evaluate(pickIn(SESSION, 'app:profile:e2e-launcher'));
      // Its models are the profile's, after the app's own default (the profile names none), with no effort to pick.
      assert.ok(await page.waitFor(`${MODEL}?.options.length === 3`, 10000), 'the profile\'s models are not listed');
      assert.deepEqual(await page.evaluate(`[...${MODEL}.options].map(o => o.textContent)`), ['Default model', 'Fast', 'Pro']);
      assert.equal(await page.evaluate(`${MODEL}.value`), '', 'the picker does not start on the app\'s default');
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=empty-hand-over-effort]')"), false);
      await page.evaluate(pickIn(MODEL, 'pro'));
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('- a poster, started from a command');
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'launched-1', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      assert.equal(ctx.daemon.store.require(id).owner.harness, 'e2e-launcher');
      // One argument list, never a shell: the model, the title and, after `--`, what the person said with the prompt.
      const args = app.args();
      assert.deepEqual(args.slice(0, 4), ['new-conversation', '--model=pro', '--title=Launcher poster', '--']);
      assert.match(args[4], /^- a poster, started from a command\n\nTake over artifact open-artifacts:\/\/artifact\//);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=empty-artifact][data-owned]')", 10000), 'the page does not say a session has it');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      app.remove();
    }
  });

  it('an app whose profile says where it lists its models (modelsFrom): New session offers the running app\'s own models, and Hand over passes the one picked', T, async () => {
    // A stand-in for the app's local server: it answers only with the token from the app's own file.
    const asked = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        asked.push({ url: req.url, method: req.method, token: req.headers['x-app-token'] ?? null, body });
        if (req.headers['x-app-token'] !== 'hub-secret') return res.writeHead(403).end('{}');
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            response: {
              models: { 'neon-high': { displayName: 'Neon (High)' }, 'carbon-low': { displayName: 'Carbon (Low)' }, 'hidden-worker': { displayName: 'Worker' } },
              agentModelSorts: [{ groups: [{ modelIds: ['neon-high', 'carbon-low'] }] }],
            },
          }),
        );
      });
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const hubs = path.join(ctx.home, 'e2e-lister-hubs');
    fs.mkdirSync(hubs, { recursive: true });
    fs.writeFileSync(path.join(hubs, 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: server.address().port, token: 'hub-secret' }));
    const app = launcherApp('e2e-lister', 'Lister App', 'listed-1', {
      envFile: { dir: hubs, pattern: '^hub_\\d+\\.json$', pid: 'pid' },
      env: { LISTER_PORT: '${file.httpPort}' },
      modelsFrom: {
        url: 'http://127.0.0.1:${file.httpPort}/models',
        headers: { 'x-app-token': '${file.token}' },
        ids: 'response.agentModelSorts.*.groups.*.modelIds.*',
        label: 'response.models.${id}.displayName',
      },
    });
    const id = await emptyOf('design', 'Lister poster');
    const SESSION = "document.querySelector('[data-testid=empty-hand-over-session]')";
    const MODEL = "document.querySelector('[data-testid=empty-hand-over-model]')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      await page.evaluate(pickIn(SESSION, 'app:profile:e2e-lister'));
      // The app's models, in its order and with its labels, in place of the profile's own; the app's default first.
      assert.ok(await page.waitFor(`${MODEL}?.options.length === 3`, 10000), 'the app\'s models are not listed');
      assert.deepEqual(await page.evaluate(`[...${MODEL}.options].map(o => o.textContent)`), ['Default model', 'Neon (High)', 'Carbon (Low)']);
      assert.deepEqual([asked[0]?.method, asked[0]?.url, asked[0]?.token, asked[0]?.body], ['POST', '/models', 'hub-secret', '{}']);
      await page.evaluate(pickIn(MODEL, 'carbon-low'));
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'listed-1', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      assert.deepEqual(app.args().slice(0, 4), ['new-conversation', '--model=carbon-low', '--title=Lister poster', '--']);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      app.remove();
      server.close();
    }
  });

  it('an agent of an app that hosts several (Paseo) is offered as its own choice: its models and thinking options are listed, and New session runs the app\'s command line with the ones picked', { ...T, skip: process.platform === 'win32' }, async () => {
    // A stand-in for Paseo's command line: its daemon runs, Claude is available, and `run` records its arguments.
    const ran = path.join(ctx.home, 'e2e-paseo-ran.json');
    const script = path.join(ctx.home, 'e2e-paseo');
    fs.writeFileSync(
      script,
      `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nconst say = (v) => console.log(JSON.stringify(v));\n` +
        `if (args[0] === 'daemon') say({ localDaemon: 'running' });\n` +
        `else if (args[0] === 'provider' && args[1] === 'ls') say([{ provider: 'claude', label: 'Claude', status: 'available', enabled: 'Enabled' }, { provider: 'codex', label: 'Codex', status: 'unavailable', enabled: 'Enabled' }]);\n` +
        `else if (args[0] === 'provider' && args[1] === 'models') say([{ model: 'Opus 5.5', id: 'claude-opus-5-5', thinkingOptionIds: ['low', 'medium', 'high'], defaultThinkingOptionId: 'medium' }, { model: 'Haiku 5.5', id: 'claude-haiku-5-5', thinkingOptionIds: [] }]);\n` +
        `else if (args[0] === 'run') { fs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify(args)); say({ agentId: 'paseo-agent-1', status: 'running' }); }\n` +
        `else process.exit(2);\n`,
      { mode: 0o755 },
    );
    const had = process.env.OPEN_ARTIFACTS_PASEO;
    process.env.OPEN_ARTIFACTS_PASEO = script;
    const id = await emptyOf('design', 'Paseo poster');
    const SESSION = "document.querySelector('[data-testid=empty-hand-over-session]')";
    const MODEL = "document.querySelector('[data-testid=empty-hand-over-model]')";
    const EFFORT = "document.querySelector('[data-testid=empty-hand-over-effort]')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: "!!document.querySelector('[data-testid=empty-hand-over-box]')", ignore: [/favicon\.ico/] });
    try {
      // Only the agent Paseo can run now, named with the app.
      assert.ok(await page.waitFor(`[...${SESSION}.options].some(o => o.value === 'app:host:paseo:claude')`, 10000), 'Paseo\'s agent is not offered');
      assert.equal(await page.evaluate(`[...${SESSION}.options].find(o => o.value === 'app:host:paseo:claude').textContent`), 'New session in Paseo · Claude');
      assert.equal(await page.evaluate(`[...${SESSION}.options].some(o => o.value === 'app:host:paseo:codex')`), false);
      await page.evaluate(pickIn(SESSION, 'app:host:paseo:claude'));
      assert.ok(await page.waitFor(`${MODEL}?.options.length === 3`, 10000), 'Paseo\'s models are not listed');
      assert.deepEqual(await page.evaluate(`[...${MODEL}.options].map(o => o.textContent)`), ['Default model', 'Opus 5.5', 'Haiku 5.5']);
      await page.evaluate(pickIn(MODEL, 'claude-opus-5-5'));
      // Its thinking options are the model's efforts, on the model's own default.
      assert.ok(await page.waitFor(`${EFFORT}?.options.length === 3`, 10000), 'the thinking options are not listed');
      assert.deepEqual(await page.evaluate(`[[...${EFFORT}.options].map(o => o.textContent), ${EFFORT}.value]`), [['Effort: Low', 'Effort: Medium', 'Effort: High'], 'medium']);
      await page.evaluate(pickIn(EFFORT, 'high'));
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('- a poster, started in Paseo');
      await clickOn(page, '[data-testid=empty-hand-over-button]');
      assert.ok(await until(() => fs.existsSync(ran), 15000), 'paseo run was not called');
      const args = JSON.parse(fs.readFileSync(ran, 'utf8'));
      assert.deepEqual(args.slice(0, 7), ['run', '--no-wait', '--json', '--provider=claude', '--model=claude-opus-5-5', '--thinking=high', `--cwd=${ctx.daemon.store.require(id).root}`]);
      assert.deepEqual(args.slice(7, 9), ['--title=Paseo poster', '--']);
      assert.match(args[9], /^- a poster, started in Paseo\n\nTake over artifact open-artifacts:\/\/artifact\//);
      // Paseo says no session id: the new session takes the artifact over itself.
      assert.equal(ctx.daemon.store.require(id).owner, null);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      if (had === undefined) delete process.env.OPEN_ARTIFACTS_PASEO;
      else process.env.OPEN_ARTIFACTS_PASEO = had;
    }
  });

  it('the Ask pane hands over too while no session owns the artifact: its box goes with it to the session picked, and Enter starts a new session on the app\'s default model', T, async () => {
    // A written artifact, a session online: the pane's box hands over instead of sending to nobody.
    const doc = await blankDoc('Handed from the pane');
    const ref = { harness: 'e2e-agent', session: 'pane-pick', workspace: ctx.workspace };
    const { key } = ctx.daemon.harnesses.pollAttach({ harness: ref.harness, session: ref.session, workspace: ref.workspace });
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${doc}?ask=1`, { ready: "!!document.querySelector('aside [data-testid=assign-box]')", ignore: [/favicon\.ico/] });
    try {
      assert.equal(await page.evaluate("document.querySelector('[data-testid=assign-session]').value"), `session:${key}`);
      assert.equal(await page.evaluate("!!document.querySelector('aside button[type=submit]')"), false, 'Send is offered with nobody to send to');
      await clickOn(page, 'aside form textarea');
      await page.type('Tighten the opening');
      await clickOn(page, '[data-testid=assign-button]');
      const polled = await ctx.daemon.harnesses.pollWait({ ...ref, timeoutMs: 10000 });
      assert.equal(polled.messages.length, 1, JSON.stringify(polled.messages));
      assert.match(polled.messages[0].text, /The person picked this session/);
      assert.match(polled.messages[0].text, /Tighten the opening/);
      assert.deepEqual(ctx.daemon.store.require(doc).owner, ref);
      // It has its owner: Send is back, the box is empty, and the log shows what went with it.
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=assign-box]') && !!document.querySelector('aside button[type=submit]')", 10000), 'the pane did not go back to Send');
      assert.equal(await page.evaluate("document.querySelector('aside form textarea').value"), '');
      assert.equal(await page.evaluate("[...document.querySelectorAll('aside ol li')].map(li => li.lastChild.textContent).join('|')"), 'Tighten the opening');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      ctx.daemon.harnesses.pollDetach(ref);
    }
    // An empty artifact, an app that starts sessions: the pane beside its page offers the same picker.
    const app = launcherApp('e2e-pane-launcher', 'Pane Launcher', 'launched-from-pane');
    const id = await emptyOf('design', 'Pane poster');
    const SESSION = "document.querySelector('aside [data-testid=assign-session]')";
    const MODEL = "document.querySelector('aside [data-testid=assign-model]')";
    const empty = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: `!!${SESSION}`, ignore: [/favicon\.ico/] });
    try {
      assert.equal(await empty.evaluate("document.querySelector('aside form textarea').placeholder"), 'What should it be?');
      await empty.evaluate(pickIn(SESSION, 'app:profile:e2e-pane-launcher'));
      assert.ok(await empty.waitFor(`${MODEL}?.options.length === 3 && ${MODEL}.value === ''`, 10000), 'the pane does not start on the app\'s default model');
      await clickOn(empty, 'aside form textarea');
      await empty.type('A poster for the spring sale');
      await empty.press('Enter');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'launched-from-pane', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      // No model was picked, so none is passed: the app starts on its own. The text is what the person wrote, then
      // the empty artifact's prompt.
      const args = app.args();
      assert.deepEqual(args.slice(0, 3), ['new-conversation', '--title=Pane poster', '--']);
      assert.match(args[3], /^A poster for the spring sale\n\nTake over artifact open-artifacts:\/\/artifact\//);
      // The page says the session has it; the pane's picker stays, on that session now (the app can start another).
      assert.ok(await empty.waitFor(`!!document.querySelector('[data-testid=empty-artifact][data-owned]') && ${SESSION}?.value === 'stay'`, 10000), 'the page does not say a session has it');
      assert.equal(await empty.evaluate(`${SESSION}.options[0].textContent`), 'Pane Launcher · current session');
      assert.equal(await empty.evaluate("[...document.querySelectorAll('aside ol li')].map(li => li.lastChild.textContent).join('|')"), 'A poster for the spring sale');
      assert.deepEqual(empty.problems, []);
    } finally {
      await empty.close();
      app.remove();
    }
  });

  it('a session seen lately of an app the daemon can wake is offered under Recent sessions: Hand over wakes it with how to take the artifact over, and it owns the artifact', T, async () => {
    // The person's own profile for an app with no adapter: its `nudge` is a script that records its arguments.
    const ran = path.join(ctx.home, 'nudged.json');
    const script = path.join(ctx.home, 'nudge-app.mjs');
    fs.writeFileSync(script, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2)));\n`);
    const profile = path.join(ctx.home, 'harnesses', 'e2e-nudgy.json');
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(profile, JSON.stringify({ name: 'e2e-nudgy', title: 'Nudgy App', source: 'user', nudge: { command: [[process.execPath, script]], args: ['send-message', '${session}', '${text}'] } }));
    // A session of it the daemon heard from a moment ago (a hook), not attached now.
    const ref = { harness: 'e2e-nudgy', session: 'conv-earlier', workspace: ctx.workspace };
    ctx.daemon.harnesses.remember(ref);
    const id = await blankDoc('Picked up later');
    const SESSION = "document.querySelector('aside [data-testid=assign-session]')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}?ask=1`, { ready: `!!${SESSION}`, ignore: [/favicon\.ico/] });
    try {
      // Named by the app, the folder it works in and when it was last heard from; with nobody else to pick, no heading.
      const option = await page.evaluate(`[...${SESSION}.options].map(o => o.value + '|' + o.textContent).join('\\n')`);
      assert.equal(option, `session:e2e-nudgy:conv-earlier|Nudgy App · ${path.basename(ctx.workspace)} · just now`);
      assert.equal(await page.evaluate("!!document.querySelector('aside button[type=submit]')"), false, 'Send is offered with nobody to send to');
      await clickOn(page, 'aside form textarea');
      await page.type('Add a closing paragraph');
      await clickOn(page, '[data-testid=assign-button]');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'conv-earlier', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      assert.deepEqual(ctx.daemon.store.require(id).owner, ref);
      // The app's command line got the session and one message: the artifact is theirs, and how to take it over.
      const args = JSON.parse(fs.readFileSync(ran, 'utf8'));
      assert.deepEqual(args.slice(0, 2), ['send-message', 'conv-earlier']);
      assert.match(args[2], /^Open Artifacts: the person handed you an artifact from its page\. Take over artifact open-artifacts:\/\/artifact\/.*the messages sent from its page, then read it before you change it\./);
      // What the person wrote waits in that session's inbox, for the turn that was started; nothing waits for nobody.
      const waiting = ctx.daemon.inbox.peek('e2e-nudgy:conv-earlier').filter((m) => m.artifactId === id);
      assert.equal(waiting.length, 1, JSON.stringify(waiting));
      assert.match(waiting[0].text, /Add a closing paragraph/);
      assert.equal(waitingFor(id).length, 0);
      // The pane shows the owner now: Send is back, the box is empty, the log has what went.
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=assign-box]') && !!document.querySelector('aside button[type=submit]')", 10000), 'the pane did not go back to Send');
      assert.equal(await page.evaluate("document.querySelector('aside form textarea').value"), '');
      assert.equal(await page.evaluate("[...document.querySelectorAll('aside ol li')].map(li => li.lastChild.textContent).join('|')"), 'Add a closing paragraph');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      fs.rmSync(profile, { force: true });
    }
  });

  it('once a session owns the artifact, the Ask pane picks who gets what is sent: its current session, another one online, or a new session, and the artifact moves with it', T, async () => {
    const id = await blankDoc('Passed along');
    const has = { harness: 'e2e-agent', session: 'has-it', workspace: ctx.workspace };
    const takes = { harness: 'e2e-agent', session: 'takes-it', workspace: ctx.workspace };
    const hasKey = ctx.daemon.harnesses.pollAttach(has).key;
    const takesKey = ctx.daemon.harnesses.pollAttach(takes).key;
    const assigned = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ id, session: hasKey }),
    });
    assert.equal(assigned.status, 200, await assigned.text());
    const app = launcherApp('e2e-move-launcher', 'Move Launcher', 'launched-by-move');
    const SESSION = "document.querySelector('aside [data-testid=assign-session]')";
    const OPTIONS = `[...${SESSION}.options].map(o => o.textContent).join(' | ')`;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}?ask=1`, { ready: `!!${SESSION}`, ignore: [/favicon\.ico/] });
    try {
      // The picker starts on the session that has it, beside Send; the others are a session online and a new one.
      assert.equal(await page.evaluate(`${SESSION}.value`), 'stay');
      assert.equal(await page.evaluate(OPTIONS), 'e2e-agent · current session | e2e-agent · takes-it | New session in Move Launcher');
      await sendFromPane(page, 'For the one that has it');
      const first = await ctx.daemon.harnesses.pollWait({ ...has, timeoutMs: 10000 });
      assert.match(first.messages.map((m) => m.text).join('\n'), /For the one that has it/);
      assert.deepEqual(ctx.daemon.store.require(id).owner, has);
      // Another session picked: the button hands over, the artifact moves, and what is written goes there only.
      await page.evaluate(pickIn(SESSION, `session:${takesKey}`));
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=assign-button]') && !document.querySelector('aside button[type=submit]')", 5000), 'the button did not become Hand over');
      await clickOn(page, 'aside form textarea');
      await page.type('For the other one');
      await clickOn(page, '[data-testid=assign-button]');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'takes-it', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      const second = await ctx.daemon.harnesses.pollWait({ ...takes, timeoutMs: 10000 });
      assert.match(second.messages.map((m) => m.text).join('\n'), /For the other one/);
      assert.equal(ctx.daemon.inbox.peek(hasKey).filter((m) => m.artifactId === id).length, 0, 'the session it left got the request');
      // The picker is back on the owner, now the other session; the one it left is one to pick.
      assert.ok(await page.waitFor(`${SESSION}?.value === 'stay' && ${OPTIONS}.includes('e2e-agent · has-it')`, 10000), await page.evaluate(OPTIONS));
      assert.equal(await page.evaluate("document.querySelector('aside form textarea').value"), '');
      assert.match(await page.evaluate("document.querySelector('aside [data-testid=assign-box] [role=status]').textContent"), /^Moved to e2e-agent · takes-it/);
      // A new session picked, with nothing written: it starts on the take-over prompt of a written artifact and owns it.
      await page.evaluate(pickIn(SESSION, 'app:profile:e2e-move-launcher'));
      assert.ok(await page.waitFor("document.querySelector('aside [data-testid=assign-model]')?.options.length === 3", 10000), 'the app\'s models are not listed');
      await clickOn(page, '[data-testid=assign-button]');
      assert.ok(await until(() => ctx.daemon.store.require(id).owner?.session === 'launched-by-move', 15000), JSON.stringify(ctx.daemon.store.require(id).owner));
      const args = app.args();
      assert.deepEqual(args.slice(0, 3), ['new-conversation', '--title=Passed along', '--']);
      assert.match(args[3], /^Take over artifact open-artifacts:\/\/artifact\/.*then read it before you change it\./);
      assert.ok(await page.waitFor(`${SESSION}?.value === 'stay' && ${OPTIONS}.startsWith('Move Launcher · current session')`, 10000), await page.evaluate(OPTIONS));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      app.remove();
      ctx.daemon.harnesses.pollDetach(has);
      ctx.daemon.harnesses.pollDetach(takes);
    }
  });

  it('the Ask pane opens by itself beside an empty artifact no session owns, stays closed once the person closed it, and is not opened once it is written', T, async () => {
    const EMPTY = "!!document.querySelector('[data-testid=empty-artifact]')";
    const id = await emptyOf('design', 'Poster');
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: EMPTY, ignore: [/favicon\.ico/] });
    try {
      assert.equal(await page.evaluate(PANE), true, 'the Ask pane did not open by itself');
      assert.equal(await page.evaluate("document.activeElement === document.querySelector('aside form textarea')"), false, 'the pane took the focus from the page');
      // The person closes it: it stays closed on the next load.
      await clickOn(page, 'aside button[aria-label="Hide"]');
      assert.ok(await page.waitFor(`!(${PANE})`, 5000), 'the pane did not close');
      await page.evaluate('location.reload()');
      assert.ok(await page.waitFor(EMPTY, 30000));
      assert.equal(await page.evaluate(PANE), false, 'the pane opened again after the person closed it');
      // Opened again by the person (the bar's button): the message box takes the focus, and it opens by itself again.
      await clickOn(page, 'header button[aria-expanded="false"][title^="Message"]');
      assert.ok(await page.waitFor(`${PANE} && document.activeElement === document.querySelector('aside form textarea')`, 5000), 'the bar\'s button did not open the pane with the focus in it');
      await page.evaluate('location.reload()');
      assert.ok(await page.waitFor(`${EMPTY} && ${PANE}`, 30000), 'the pane did not open by itself after the person opened it again');
      // ?ask=0 keeps it closed (a host with its own conversation beside the page).
      await page.evaluate(`location.replace(${JSON.stringify(`${ctx.daemon.origin}/a/${id}?ask=0`)})`);
      assert.ok(await page.waitFor(`${EMPTY} && location.search === '?ask=0'`, 30000));
      assert.equal(await page.evaluate(PANE), false);
    } finally {
      await page.close();
    }
    // One that is written keeps its editor's width, with or without a session: the person opens the pane themselves.
    const written = await blankDoc('Written');
    const other = await ctx.browser.load(`${ctx.daemon.origin}/a/${written}`, { ready: IN_EDITOR, ignore: [/favicon\.ico/] });
    try {
      assert.equal(await other.evaluate(PANE), false, 'the pane opened beside an editor');
    } finally {
      await other.close();
    }
  });

  it('the owner session is away: the message waits, and shows as delivered once the session takes it', T, async () => {
    const id = await blankDoc('Away');
    const owner = { harness: 'e2e-agent', session: 'away-now', workspace: ctx.workspace };
    await ctx.daemon.tools.call('Artifact', { action: 'adopt', url: `open-artifacts://artifact/${id}` }, owner);
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}?ask=1`, { ready: "!!document.querySelector('aside form textarea')", ignore: [/favicon\.ico/] });
    try {
      await sendFromPane(page, 'Add a summary at the top');
      assert.ok(await page.waitFor(`${SENT_STATE}.endsWith('waiting for the session')`, 10000), `the pane says ${await page.evaluate(SENT_STATE)}`);
      // The session comes back and makes a call: the call's result carries the message.
      const result = await ctx.daemon.tools.call('Artifact', { action: 'list' }, owner);
      assert.equal(result.messages?.length, 1);
      assert.ok(await page.waitFor(`${SENT_STATE}.endsWith('delivered')`, 10000), `the pane says ${await page.evaluate(SENT_STATE)}`);
      // A reload keeps it.
      await page.evaluate('location.reload()');
      assert.ok(await page.waitFor(`!!document.querySelector('aside ol li') && ${SENT_STATE}.endsWith('delivered')`, 15000), `after a reload, the pane says ${await page.evaluate(SENT_STATE).catch(() => '?')}`);
    } finally {
      await page.close();
    }
  });

  it('an empty design shows no Start blank: an agent builds it from what the person says it should be', T, async () => {
    const made = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ctx.daemon.origin },
      body: JSON.stringify({ type: 'design', title: 'Landing' }),
    }).then((r) => r.json());
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${made.id}`, { ready: "!!document.querySelector('[data-testid=empty-artifact]')", ignore: [/favicon\.ico/] });
    try {
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=start-blank]')"), false);
      // The prompt alone tells the agent to ask what it should be: a pasted one with no subject is not a dead end.
      const PROMPT = "document.querySelector('[data-testid=empty-artifact-prompt]').value";
      const bare = await page.evaluate(PROMPT);
      assert.match(bare, /^Take over artifact open-artifacts:\/\/artifact\//);
      assert.match(bare, /ask the person in one short question what it should be, and build it once they answer\. /);
      // It ends telling an agent on another home (a development app's own) not to adopt the folder.
      assert.match(bare, /If adopt answers that there is no such artifact, your Open Artifacts uses another home than the app this message came from: do not adopt its folder/);
      // Such an agent: the command line on a home of its own, with a daemon of its own, adopts what the prompt names.
      // It is told the artifact is another home's; nothing is made there, and the folder is left as the app made it.
      const url = /^Take over artifact (open-artifacts:\/\/artifact\/\S+)/.exec(bare)[1];
      const root = ctx.daemon.store.require(made.id).root;
      const marker = fs.readFileSync(path.join(root, '.artifact.json'), 'utf8');
      const other = path.join(tmpDir('home-new-other'), 'home');
      fs.mkdirSync(other, { recursive: true });
      const otherEnv = { ...process.env, OPEN_ARTIFACTS_HOME: other, OPEN_ARTIFACTS_PORT: String(await freePort()), OPEN_ARTIFACTS_HOME_WORKSPACE: path.join(other, 'workspace') };
      const oa = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: otherEnv, encoding: 'utf8', timeout: 60000 });
      try {
        const adopted = oa('artifact', JSON.stringify({ action: 'adopt', url }), '--session', 'elsewhere');
        const answer = JSON.parse(adopted.stdout || adopted.stderr);
        assert.equal(answer.error?.code, 'not_found', adopted.stdout + adopted.stderr);
        assert.match(answer.error.message, /the Open Artifacts app it came from uses another home/);
        assert.match(answer.error.fix, /Do not adopt the artifact's folder/);
        assert.deepEqual(JSON.parse(oa('artifact', JSON.stringify({ action: 'list' }), '--session', 'elsewhere').stdout).artifacts ?? [], []);
        assert.equal(fs.readFileSync(path.join(root, '.artifact.json'), 'utf8'), marker, 'the folder keeps the app\'s marker');
        assert.equal(ctx.daemon.store.require(made.id).owner, null, "the app's artifact is still nobody's");
      } finally {
        oa('daemon', 'stop');
      }
      // What the person types it should be goes before it, in what Copy and a new session send.
      await clickOn(page, '[data-testid=empty-artifact-brief]');
      await page.type('A landing page for a note-taking app');
      assert.ok(await page.waitFor(`${PROMPT}.startsWith('A landing page for a note-taking app\\n\\nTake over artifact ')`, 5000), `the prompt is ${await page.evaluate(PROMPT)}`);
      assert.ok((await page.evaluate(PROMPT)).endsWith(bare), 'the hand-over prompt follows it unchanged');
    } finally {
      await page.close();
    }
  });
});
