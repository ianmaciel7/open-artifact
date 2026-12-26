// End-to-end test of the frame's Dev panel (the open questions, and the owner's answers), in Chrome: a real daemon (in
// this process, from source, in a temporary home) shows a page whose document store holds `duvidas` the agent wrote
// with ArtifactData. The Shell's bar shows a Dev button beside the Chat button (the frame's corner button is hidden);
// pressed from the keyboard it opens the panel with the focus on it and lists the open questions in order, with their
// reason, options and the recommended one. Esc closes it and the focus is back on the bar's button. A question the
// agent writes or answers meanwhile shows without a reload. Opening the panel changes no file of the artifact; pressing
// a ready answer writes it into the question's document. Inspect mode (Alt+I) keeps working with the panel open. The
// artifact turns the panel on itself (`capabilities: {dev: true}`); this computer's own view is its owner's, so it
// shows there. A page with no `duvidas` has no button, and neither has one whose `duvidas` are there but that does not
// turn it on.
//
// A second suite opens the page's frame at its own address, with no Shell around it, so it needs Chrome and nothing
// built (the frame's shell runs from source): the panel docked beside the page. The page's frame really gets narrower
// and nothing overlaps; the edge is moved with the keyboard and dragged over the page; a place pointed
// at beside the panel is the element clicked; a reload brings it back as it was; a narrow window has it over the page;
// and the panel in a browser window of its own is live there (the plan too), and beside the page again when that window goes.
//
// OA_E2E_SHOTS=<folder> saves what the tab shows at each step (dev-panel-*.png).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 60000 };
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";
/** In the frame's shell: the document that holds the page's frame (the Shell around it is the tab's top page). */
const IN_SHELL = `!${IN_PAGE} && window !== top`;
const shots = screenshots();

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Dev panel check</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #f6f6f4; }
  main { margin: 40px 40px 40px 460px; width: 560px; }
  .card { padding: 24px 32px; background: #fff; border-radius: 12px; }
  #save { display: block; width: 160px; height: 40px; }
</style></head>
<body><main>
  <section class="card" id="card">
    <h1>Prototype</h1>
    <button id="save" aria-label="Save draft">Save</button>
  </section>
</main></body></html>`;

/** Synthetic questions: out of order, one answered, one with no options. */
const DUVIDAS = {
  d3: { order: 30, q: 'Which chart for the weekly view?', why: 'Two fit the data.', options: ['Bars', 'Lines'], rec: 1, conf: 'provavel', answer: '' },
  d1: { order: 10, q: 'Keep the sidebar open by default?', why: 'It hides part of the table on a small screen.', options: ['Open', 'Closed', 'Remember the last state'], rec: 2, conf: 'certo' },
  d2: { order: 20, q: 'Already decided', options: ['Yes', 'No'], rec: 0, answer: 'Yes', answeredAt: 1 },
};

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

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

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Every file under a folder: its size, time and bytes. */
function filesOf(root) {
  const out = {};
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(file, name);
      else {
        const st = fs.statSync(file);
        out[name] = `${st.size}:${st.mtimeMs}:${fs.readFileSync(file).toString('base64')}`;
      }
    }
  };
  walk(root, '');
  return out;
}

describe("the Dev panel of a page's frame", { skip: skip() }, () => {
  const ctx = {};
  const tool = async (name, args) => {
    const out = await ctx.daemon.tools.call(name, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const first = values => values.find(v => v !== undefined);
  /** The frame's shell answers `expression`, or undefined. */
  const inShell = async (expression, page = ctx.page) => first(await page.evaluateAll(`${IN_SHELL} ? (${expression}) : undefined`).catch(() => []));
  const inPage = async expression => first(await ctx.page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => []));
  async function waitShell(expression, ms = 10000) {
    assert.ok(await ctx.page.waitFor(`${IN_SHELL} && (${expression})`, ms), `not so in the frame's shell: ${expression}`);
  }
  /** Where the top page put the frame's shell. */
  const shellOffset = async () => first(await ctx.page.evaluateAll(`window === top ? (() => { const f = [...document.querySelectorAll('iframe')].find(f => f.getBoundingClientRect().width > 100); if (!f) return undefined; const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })() : undefined`));
  /** Where the page's element `selector` is in the tab: its own rect, plus the offsets of the frames it is in. */
  async function inTab(selector) {
    const own = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.ok(own, `no ${selector} in the page`);
    const frames = await ctx.page.evaluateAll(`${IN_PAGE} ? undefined : (() => { const f = [...document.querySelectorAll('iframe')].find(f => f.getBoundingClientRect().width > 100); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    const offsets = frames.filter(v => v && typeof v.x === 'number');
    return { x: own.x + offsets.reduce((s, o) => s + o.x, 0), y: own.y + offsets.reduce((s, o) => s + o.y, 0) };
  }
  /** Where the shell's own element `selector` is in the tab. */
  async function shellPoint(selector) {
    const own = await inShell(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const offset = await shellOffset();
    assert.ok(own && offset, `no ${selector} in the frame's shell`);
    return { x: own.x + offset.x, y: own.y + offset.y };
  }
  const questions = () => inShell("[...document.querySelectorAll('#devPanel .dev-ask h3')].map(h => h.textContent)");
  /** The bar's own Dev button, in the tab's top document (the Shell). */
  const BAR = "document.querySelector('header [data-shell-dev]')";
  const inBar = (expression, page = ctx.page) => page.evaluate(expression);
  const barFocused = () => inBar(`document.activeElement === ${BAR}`);
  const barExpanded = () => inBar(`${BAR}.getAttribute('aria-expanded')`);
  async function barPoint() {
    return inBar(`(() => { const r = ${BAR}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  }
  const panelOpen = () => inShell("!!document.getElementById('devPanel') && !document.getElementById('devPanel').hidden");
  const focusId = () => inShell('document.activeElement?.id ?? null');
  const tagShown = () => inPage("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'");

  before(async () => {
    const tmp = tmpDir('page-dev-panel');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-page-dev-panel', workspace };
    const publish = async (title, capabilities = { db: true, dev: true }) => {
      const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, capabilities, open: 'never' });
      await tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': PAGE } });
      return made.url;
    };
    ctx.url = await publish('Dev panel check');
    ctx.plainUrl = await publish('No questions here');
    ctx.offUrl = await publish('Questions, panel off', { db: true });
    // The agent's questions, written the way an agent writes them, before anyone opens the page.
    for (const [id, data] of Object.entries(DUVIDAS)) {
      await tool('ArtifactData', { action: 'set', url: ctx.url, path: `duvidas/${id}`, data });
      await tool('ArtifactData', { action: 'set', url: ctx.offUrl, path: `duvidas/${id}`, data });
    }
    // Another collection alone does not bring the button.
    await tool('ArtifactData', { action: 'set', url: ctx.plainUrl, path: 'andamento/a1', data: { order: 1, status: 'voce', title: 'Not a question' } });
    ctx.id = ctx.daemon.store.require(ctx.url).id;
    ctx.root = ctx.daemon.store.require(ctx.url).root;
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `${IN_PAGE} && !!document.getElementById('save')`, ignore: [/favicon\.ico/] });
  }, { timeout: 120000 });

  after(async () => {
    // The daemon is closed whatever the browser's own close does (its type servers would keep this process alive).
    try {
      await ctx.browser?.close();
    } finally {
      await ctx.daemon?.close();
      removeTmp();
    }
  });

  it('shows the Dev button in the bar, beside Chat, with the panel closed and no corner button', T, async () => {
    assert.ok(await ctx.page.waitFor(`window === top && !!${BAR}`, 10000), 'no Dev button in the bar');
    assert.match(await inBar(`${BAR}.textContent`), /^Dev\d*$/);
    assert.equal(await barExpanded(), 'false');
    assert.deepEqual(
      await inBar(`(() => { const chat = ${BAR}.nextElementSibling; return [chat?.textContent, chat?.getAttribute('aria-label')?.startsWith('Chat with ')]; })()`),
      ['Chat', true],
    );
    await waitShell("!!document.getElementById('devOpen') && document.getElementById('devOpen').hidden");
    assert.equal(await panelOpen(), false);
    await shots(ctx.page, 'dev-panel-1-button.png');
  });

  it('opens from the keyboard with the focus on the panel, and lists the open questions in order; no file changed', T, async () => {
    // Past the daemon's own bookkeeping for the page's first load, so the folder is at rest.
    await sleep(1500);
    const before = filesOf(ctx.root);
    await inBar(`${BAR}.focus()`);
    assert.equal(await barFocused(), true);
    await ctx.page.press('Enter');
    await waitShell("!document.getElementById('devPanel').hidden");
    assert.equal(await focusId(), 'devPanel', 'the focus went to the panel');
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 2");
    assert.deepEqual(await questions(), ['Keep the sidebar open by default?', 'Which chart for the weekly view?']);
    assert.equal(await inShell("document.querySelector('#devPanel .dev-state').textContent"), '2 perguntas abertas');
    assert.equal(await inShell("document.querySelector('#devPanel .dev-note').textContent"), '');
    // The first question: its reason, its options in order, and the recommended one marked in words.
    assert.match(await inShell("document.querySelector('#devPanel .dev-ask .dev-why').textContent"), /It hides part of the table on a small screen\./);
    assert.deepEqual(await inShell("[...document.querySelector('#devPanel .dev-ask .dev-opts').children].map(li => [li.className, li.textContent])"), [['', 'Open'], ['', 'Closed'], ['rec', 'Remember the last state recomendo']]);
    assert.equal(await barExpanded(), 'true');
    // Each ready answer is a button, and each question has a field for another answer.
    assert.equal(await inShell("document.querySelectorAll('#devPanel .dev-pick').length"), 5);
    assert.equal(await inShell("document.querySelectorAll('#devPanel .dev-answer textarea').length"), 2);
    // The panel is where it says, on screen, and the page is still there beside it.
    const box = await inShell("(() => { const r = document.getElementById('devPanel').getBoundingClientRect(); return { left: r.left, width: r.width, height: r.height, inner: innerHeight }; })()");
    assert.equal(box.width, 420);
    assert.equal(box.height, box.inner);
    assert.equal(box.left, await inShell("document.querySelector('#stage iframe').getBoundingClientRect().right"));
    await shots(ctx.page, 'dev-panel-2-open.png');
    await sleep(1500);
    assert.deepEqual(filesOf(ctx.root), before, 'opening the panel changed no file of the artifact');
  });

  it('Esc closes it and the focus is back on the bar’s button', T, async () => {
    await ctx.page.press('Escape');
    await waitShell("document.getElementById('devPanel').hidden");
    assert.ok(await ctx.page.waitFor(`window === top && document.activeElement === ${BAR}`, 5000), 'the focus is not on the bar’s button');
    assert.equal(await barExpanded(), 'false');
    // Enter opens it again, Tab goes through its edge, "Comentar na página" and "Abrir em outra janela" to its Close button, Enter there closes it: the focus is
    // back on the Dev button.
    await ctx.page.press('Enter');
    await waitShell("!document.getElementById('devPanel').hidden");
    assert.equal(await focusId(), 'devPanel');
    for (const id of ['devEdge', 'devComment', 'devAway', 'devClose']) {
      await ctx.page.press('Tab');
      assert.equal(await focusId(), id);
    }
    await ctx.page.press('Enter');
    await waitShell("document.getElementById('devPanel').hidden");
    assert.ok(await ctx.page.waitFor(`window === top && document.activeElement === ${BAR}`, 5000), 'the focus is not on the bar’s button');
  });

  it('a question the agent writes or answers shows without a reload', T, async () => {
    const at = await barPoint();
    await ctx.page.click(at.x, at.y);
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 2");
    assert.equal(await focusId(), 'devPanel', 'a click opens it with the focus on the panel too');
    await tool('ArtifactData', { action: 'set', url: ctx.url, path: 'duvidas/d0', data: { order: 5, q: 'New and first?', options: ['Yes', 'No'], rec: 0, conf: 'chute' } });
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 3");
    assert.deepEqual(await questions(), ['New and first?', 'Keep the sidebar open by default?', 'Which chart for the weekly view?']);
    await tool('ArtifactData', { action: 'update', url: ctx.url, path: 'duvidas/d1', data: { answer: 'Remember the last state', answeredAt: 2 } });
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 2");
    assert.deepEqual(await questions(), ['New and first?', 'Which chart for the weekly view?']);
    assert.equal(await focusId(), 'devPanel', 'the list was drawn again under the focus, which stayed');
    await shots(ctx.page, 'dev-panel-3-live.png');
  });

  it('a click on a ready answer writes it into the question’s document', T, async () => {
    const before = await tool('ArtifactData', { action: 'get', url: ctx.url, path: 'duvidas/d3' });
    assert.ok(!JSON.stringify(before).includes('answeredAt'), 'd3 is still open');
    // d3 is the last question; its second option is "Lines".
    const at = await shellPoint('#devPanel .dev-ask:last-child .dev-opts li:nth-child(2) .dev-pick');
    await ctx.page.click(at.x, at.y);
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 1");
    assert.match(await inShell("document.querySelector('#devPanel .dev-state').textContent"), /Resposta gravada\./);
    const after = JSON.stringify(await tool('ArtifactData', { action: 'get', url: ctx.url, path: 'duvidas/d3' }));
    assert.match(after, /answeredAt/);
    assert.match(after, /"answer\\?":\s*\\?"Lines/);
    await shots(ctx.page, 'dev-panel-3b-answered.png');
  });

  it('inspect mode still works: Alt+I with the focus in the panel, and Esc there closes the panel only', T, async () => {
    assert.equal(await inShell('document.activeElement.dataset.devKey'), 'card:d0', 'the next card has the focus');
    await ctx.page.press('i', { alt: true });
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    assert.ok(await ctx.page.waitFor(`${IN_PAGE} && document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'`, 10000), 'inspect mode did not turn on');
    await shots(ctx.page, 'dev-panel-4-inspect.png');
    // Back in the panel (the hover moved no focus): Esc closes the panel, and inspect mode stays.
    assert.equal(await inShell('document.activeElement.dataset.devKey'), 'card:d0');
    await ctx.page.press('Escape');
    await waitShell("document.getElementById('devPanel').hidden");
    assert.ok(await ctx.page.waitFor(`window === top && document.activeElement === ${BAR}`, 5000), 'the focus is not on the bar’s button');
    // Back into the page, so the next Esc is the frame's.
    await ctx.page.click(save.x, save.y + 120);
    await ctx.page.hover(save.x, save.y + 3);
    await sleep(300);
    assert.equal(await tagShown(), true, 'inspect mode is still on');
    // The next Esc, outside the panel, is the shell's as before: it leaves inspect mode.
    await ctx.page.press('Escape');
    assert.ok(await ctx.page.waitFor(`${IN_PAGE} && document.querySelector('[data-open-artifacts-hover-tag]')?.style.display !== 'block'`, 10000), 'Esc did not leave inspect mode');
  });

  it('loaded again with the panel open, it is open again beside the page; on a narrow window it is closed, its button there', T, async () => {
    const at = await barPoint();
    await ctx.page.click(at.x, at.y);
    await waitShell("!document.getElementById('devPanel').hidden");
    const reload = async width => {
      await ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await inBar('(window.before = true)');
      await ctx.page.cdp('Page.reload');
      assert.ok(await ctx.page.waitFor(`window === top && !window.before && !!${BAR}`, 15000), 'the page did not load again');
      await waitShell("!!document.getElementById('devPanel')");
    };
    await reload(1280);
    await waitShell("!document.getElementById('devPanel').hidden");
    assert.equal(await inShell("document.getElementById('devPanel').getBoundingClientRect().width"), 420);
    assert.equal(await barExpanded(), 'true');
    await reload(500);
    await sleep(1000);
    assert.equal(await panelOpen(), false);
    assert.equal(await barExpanded(), 'false');
    await ctx.page.cdp('Emulation.clearDeviceMetricsOverride');
  });

  it('in a window of its own the bar’s button brings that window forward, the same one, and its own button docks it again', T, async () => {
    const at = await barPoint();
    if (!(await panelOpen())) await ctx.page.click(at.x, at.y);
    await waitShell("!!document.getElementById('devAway') && !document.getElementById('devPanel').hidden");
    const away = await shellPoint('#devAway');
    await ctx.page.click(away.x, away.y);
    const own = await ctx.browser.popup();
    assert.ok(await ctx.page.waitFor(`window === top && /another window/.test(${BAR}.title)`, 5000), 'the bar’s button does not say where the panel is');
    assert.equal(await barExpanded(), 'false');
    const windows = (await ctx.browser.tabs()).length;
    // That it is then in front of the others is not asked: without a screen every window is.
    await ctx.page.click(at.x, at.y);
    await sleep(500);
    assert.equal((await ctx.browser.tabs()).length, windows, 'no other window');
    assert.deepEqual(await own.evaluate("[!!document.getElementById('devPanel'), document.URL]"), [true, 'about:blank']);
    // The Chat pane may be open beside the page meanwhile; the panel that comes back takes its place, and stays.
    await inBar(`(${BAR}.nextElementSibling.click(), true)`);
    await sleep(300);
    assert.equal(await inBar(`${BAR}.nextElementSibling.getAttribute('aria-expanded')`), 'true');
    await own.evaluate("document.getElementById('devClose').click()").catch(() => {});
    await waitShell("!!document.getElementById('devPanel') && !document.getElementById('devPanel').hidden");
    await sleep(500);
    assert.equal(await panelOpen(), true);
    assert.equal(await barExpanded(), 'true');
    assert.equal(await inBar(`${BAR}.nextElementSibling.getAttribute('aria-expanded')`), 'false');
    assert.equal((await ctx.browser.tabs()).length, windows - 1);
  });

  it('a page with no `duvidas` has the Dev button all the same (a note can be written), and its panel closed', T, async () => {
    const plain = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.daemon.store.require(ctx.plainUrl).id}`, { ready: `${IN_PAGE} && !!document.getElementById('save')`, ignore: [/favicon\.ico/] });
    await sleep(500);
    assert.equal(await inBar(`!!${BAR}`, plain), true);
    assert.equal(await inShell("document.getElementById('devPanel').hidden", plain), true);
    await shots(plain, 'dev-panel-0-no-questions.png');
    await plain.close?.();
  });

  it('a page whose `duvidas` are there but that does not turn the panel on has no Dev button', T, async () => {
    const off = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.daemon.store.require(ctx.offUrl).id}`, { ready: `${IN_PAGE} && !!document.getElementById('save')`, ignore: [/favicon\.ico/] });
    await sleep(500);
    assert.equal(await inBar(`!!${BAR}`, off), false);
    assert.equal(await inShell("!!document.getElementById('devOpen')", off), false);
    assert.equal(await inShell("!!document.getElementById('devPanel')", off), false);
    await off.close?.();
  });
});

describe('the Dev panel docked beside the page, in the frame alone', { skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false }, () => {
  const ctx = {};
  const READY = `${IN_PAGE} && !!document.getElementById('save')`;
  const inShell = expression => ctx.page.evaluate(expression);
  const inPage = async expression => (await ctx.page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`)).find(v => v !== undefined);
  const waitShell = async (expression, ms = 10000) => assert.ok(await ctx.page.waitFor(`window === top && (${expression})`, ms), `not so in the frame's shell: ${expression}`);
  const rect = selector => inShell(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height }; })()`);
  const middle = async selector => inShell(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  /** Waits until the page itself, whose window is its frame, is `width` wide. */
  const pageIs = async width => assert.ok(await ctx.page.waitFor(`${IN_PAGE} && innerWidth === ${width}`, 5000), `the page is ${await inPage('innerWidth')} px wide, not ${width}`);
  /** The page and the panel share the window, edge to edge, and the comment views lie exactly over the page. */
  async function sideBySide(width) {
    const total = await inShell('innerWidth');
    await pageIs(total - width);
    const [page, panel, views] = [await rect('#stage iframe'), await rect('#devPanel'), await rect('#comments-ui')];
    assert.equal(panel.width, width);
    assert.equal(page.width, total - width);
    assert.deepEqual([page.left, page.right, panel.right], [0, panel.left, total]);
    assert.deepEqual([views.left, views.width, views.height], [page.left, page.width, page.height]);
  }
  /** The window's inside gets this big. */
  const windowIs = (width, height = 700) => ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  before(async () => {
    const tmp = tmpDir('page-dev-panel-docked');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    const caller = { harness: 'dsh', session: 'e2e-page-dev-panel-docked', workspace };
    const tool = async (name, args) => {
      const out = await ctx.daemon.tools.call(name, args, caller);
      assert.equal(out.error, undefined, JSON.stringify(out.error));
      return out;
    };
    const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Docked', capabilities: { db: true, dev: true, assets: true }, open: 'never' });
    await tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': PAGE.replace('margin: 40px 40px 40px 460px; width: 560px;', 'margin: 40px;') } });
    ctx.write = (path, data) => tool('ArtifactData', { action: 'update', url: made.url, path, data });
    ctx.read = path => tool('ArtifactData', { action: 'get', url: made.url, path });
    ctx.root = made.root;
    ctx.batch = writes => tool('ArtifactData', { action: 'batch', url: made.url, writes });
    ctx.republish = html => tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': html } });
    ctx.notes = async () => (await tool('ArtifactData', { action: 'list', url: made.url, path: 'dev_notes' }));
    ctx.withComments = async () => {
      const both = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Both', capabilities: { db: true, dev: true, comments: true }, open: 'never' });
      await tool('Artifact', { action: 'publish', url: both.url, files: { 'index.html': PAGE.replace('margin: 40px 40px 40px 460px; width: 560px;', 'margin: 40px;') } });
      return (await ctx.daemon.openPage(ctx.daemon.store.require(both.url))).page;
    };
    ctx.draftFixture = async () => {
      const draft = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Element draft fixture', capabilities: { db: true, dev: true }, open: 'never' });
      const html = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:40px;font:16px system-ui}button{display:block;color:#123456;margin-bottom:20px}</style></head><body><button id="save" data-oa-edit-id="title">Original</button><input id="draft-state" value="initial"></body></html>';
      const publish = source => tool('Artifact', { action: 'publish', url: draft.url, files: { 'index.html': source } });
      await publish(html);
      const record = ctx.daemon.store.require(draft.url);
      const address = (await ctx.daemon.openPage(record)).page;
      return { address, html, publish, root: record.root };
    };
    ctx.address = (await ctx.daemon.openPage(ctx.daemon.store.require(made.url))).page;
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.page = await ctx.browser.load(ctx.address, { ready: READY, ignore: [/favicon\.ico/, /comments\.(js|css)/] });
    // The window's own frame takes some of what `launch` asks for on some systems.
    await windowIs(1280, 800);
  }, { timeout: 120000 });

  after(async () => {
    try {
      await ctx.browser?.close();
    } finally {
      await ctx.daemon?.close();
      removeTmp();
    }
  });

  it('opening it narrows the page and covers nothing of it; closing gives the page the whole window back', T, async () => {
    await waitShell("!!document.getElementById('devOpen') && !document.getElementById('devOpen').hidden");
    await pageIs(1280);
    const at = await middle('#devOpen');
    await ctx.page.click(at.x, at.y);
    await waitShell("!document.getElementById('devPanel').hidden");
    await sideBySide(420);
    // What the comment views fix to the window (their list, their button) stays over the page too.
    const fixed = await inShell("(() => { const el = document.createElement('div'); el.style.cssText = 'position:fixed;right:0;top:0;width:10px;height:10px'; document.getElementById('comments-ui').append(el); const right = el.getBoundingClientRect().right; el.remove(); return right; })()");
    assert.equal(fixed, 860);
    await shots(ctx.page, 'dev-panel-5-docked.png');
    await ctx.page.press('Escape');
    await waitShell("document.getElementById('devPanel').hidden");
    await pageIs(1280);
    assert.equal(await inShell('document.activeElement.id'), 'devOpen');
  });

  it('the edge moves with the keyboard, and with the mouse over the page, which does not take the drag', T, async () => {
    await ctx.page.press('Enter');
    await waitShell("!document.getElementById('devPanel').hidden");
    await ctx.page.press('Tab');
    assert.equal(await inShell('document.activeElement.id'), 'devEdge');
    await ctx.page.press('ArrowLeft');
    await sideBySide(444);
    await ctx.page.press('Home');
    await sideBySide(320);
    await ctx.page.press('End');
    await sideBySide(768);
    // Dragged narrower, then wider over the page's frame, and let go there: the page never hears the pointer.
    const from = await middle('#devEdge');
    await inPage("(window.heard = 0, addEventListener('pointermove', () => window.heard++, true), true)");
    const mouse = (type, x, more = {}) => ctx.page.cdp('Input.dispatchMouseEvent', { type, x, y: 300, button: 'left', buttons: 1, clickCount: 1, ...more });
    await mouse('mouseMoved', from.x, { button: 'none', buttons: 0 });
    await mouse('mousePressed', from.x);
    for (const by of [40, 120, 260]) await mouse('mouseMoved', from.x + by);
    for (const by of [200, 160]) await mouse('mouseMoved', from.x + by);
    await mouse('mouseReleased', from.x + 160, { buttons: 0 });
    await sideBySide(608);
    const now = await middle('#devEdge');
    await mouse('mouseMoved', now.x, { button: 'none', buttons: 0 });
    await mouse('mousePressed', now.x);
    for (const by of [30, 90]) await mouse('mouseMoved', now.x - by);
    assert.equal(await inPage('window.heard'), 0, 'the page heard none of the drag');
    await mouse('mouseReleased', now.x - 90, { buttons: 0 });
    await sideBySide(698);
    // A double click goes back to the usual width.
    const edge = await middle('#devEdge');
    await ctx.page.clickTimes(edge.x, 300, 2);
    await sideBySide(420);
  });

  /** `find` over the shell's document and the shadow roots in it. */
  const DEEP = `const deep = (sel, root = document) => { const hit = root.querySelector(sel); if (hit) return hit; for (const el of root.querySelectorAll('*')) { const found = el.shadowRoot && deep(sel, el.shadowRoot); if (found) return found; } return null; };`;
  const deep = body => `(() => { ${DEEP} ${body} })()`;
  const waitDeep = (selector, more = 'true') => waitShell(deep(`const el = deep(${JSON.stringify(selector)}); return !!el && el.getBoundingClientRect().width > 0 && (${more});`));
  const deepMiddle = selector => inShell(deep(`const r = deep(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`));
  const press = async at => ctx.page.click(at.x, at.y);
  const save = () => inPage("(() => { const r = document.getElementById('save').getBoundingClientRect(); return { x: r.left + r.width / 4, y: r.top + r.height / 2 }; })()");
  /** Another place, clear of the first comment's pin. */
  const elsewhere = async () => { const at = await save(); return { x: at.x + 150, y: at.y + 120 }; };
  const PIN = '[data-comment-pin]';

  it('a local owner can pick a real Page element and edit only its isolated draft preview', T, async () => {
    const fixture = await ctx.draftFixture();
    const page = await ctx.browser.load(fixture.address, { ready: READY, ignore: [/favicon\.ico/, /comments\.(js|css)/] });
    const shell = expression => page.evaluate(expression);
    const live = async expression => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`)).find(v => v !== undefined);
    const wait = async expression => assert.ok(await page.waitFor(`window === top && (${expression})`, 15000), `not so in the draft shell: ${expression}`);
    const pressShell = async selector => {
      const at = await shell(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const r = e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
      await page.click(at.x, at.y);
    };
    const pressLive = async selector => {
      const offset = await shell("(() => { const r = document.querySelector('#stage iframe').getBoundingClientRect(); return {x:r.left,y:r.top}; })()");
      const at = await live(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
      await page.click(offset.x + at.x, offset.y + at.y);
    };
    const selecting = "!document.getElementById('devPointBar')?.hidden && !!document.getElementById('devPointBar')";
    const shown = "!!document.querySelector('dialog[open] iframe') && document.querySelector('dialog iframe').contentDocument?.querySelector('[data-oa-edit-id=title]') && !document.querySelector('dialog button[type=submit]').disabled";
    const preview = "document.querySelector('dialog iframe').contentDocument.querySelector('[data-oa-edit-id=title]')";
    const selection = async selector => { await pressShell('#devDraft'); await wait(selecting); await pressLive(selector); };
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await wait("!!document.getElementById('devOpen') && !document.getElementById('devOpen').hidden");
      await pressShell('#devOpen');
      await wait("!document.getElementById('devPanel').hidden && !!document.getElementById('devDraft') && !document.getElementById('devDraft').hidden");
      const before = fs.readFileSync(path.join(fixture.root, 'index.html'));
      // A real input and a real action on the original document, never cloned into the preview.
      await pressLive('#draft-state');
      await page.press('End');
      await page.type(' unsaved');
      assert.equal(await live("document.getElementById('draft-state').value"), 'initial unsaved');
      await live("(window.draftOriginal=document.getElementById('save'), window.draftClicks=0, draftOriginal.addEventListener('click',()=>window.draftClicks++), true)");
      await shell("(window.draftOriginalFrame=document.querySelector('#stage iframe'), window.draftOriginalSrc=draftOriginalFrame.src, window.draftLoads=0, draftOriginalFrame.addEventListener('load',()=>window.draftLoads++), true)");

      // Observe original-frame marker before the centered modal is shown. Capture at mutation time,
      // rather than polling a 160ms visual window across processes.
      await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await shell(`(window.draftModalShownAt=0, new MutationObserver(()=>{if(!draftModalShownAt&&document.querySelector('dialog[open]'))window.draftModalShownAt=Date.now()}).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']}), true)`);
      await live(`(window.draftSelectionSeen=null, new MutationObserver(()=>{
        const marker=document.querySelector('[data-open-artifacts-draft-selection]');
        if (!marker || draftSelectionSeen) return;
        const r=marker.getBoundingClientRect(),t=document.getElementById('save').getBoundingClientRect();
        window.draftSelectionSeen={at:Date.now(),geometry:Math.abs(r.left-t.left)<1&&Math.abs(r.top-t.top)<1&&Math.abs(r.width-t.width)<1&&Math.abs(r.height-t.height)<1,pointer:getComputedStyle(marker).pointerEvents,hidden:marker.getAttribute('aria-hidden')};
      }).observe(document.documentElement,{subtree:true,childList:true}), true)`);
      // Browser helper dispatches CDP Input events (trusted); the selected button does not run its own click action.
      await selection('#save'); await wait(shown);
      const seen = await live('window.draftSelectionSeen');
      assert.ok(seen?.geometry && seen.hidden === 'true' && seen.pointer === 'none', 'temporary outline matches original target without intercepting input');
      const modalAt = await shell('window.draftModalShownAt');
      assert.ok(modalAt && seen.at < modalAt, 'original selection feedback precedes the native modal');

      assert.equal(await shell(`${preview}.textContent`), 'Original');
      assert.equal(await live('window.draftClicks'), 0);
      assert.equal(await shell("document.querySelector('dialog iframe').getAttribute('sandbox')"), 'allow-same-origin');
      assert.match(await shell("document.querySelector('dialog').textContent"), /Nenhuma alteração será gravada/);
      await pressShell('dialog textarea');
      await page.press('a', { ctrl: true });
      await page.type('Changed only here');
      // Native color-picker UI is OS-specific; change the control's value, then Apply via real CDP click.
      await shell("(document.querySelector('dialog input[type=color]').value='#2563eb',true)");
      await pressShell('dialog button[type=submit]');
      await wait(`${preview}.textContent === 'Changed only here' && ${preview}.style.color === 'rgb(37, 99, 235)' && ${preview}.getAttribute('data-oa-draft-changed') === 'true'`);
      assert.equal(await live("window.draftOriginal===document.getElementById('save') && draftOriginal.textContent==='Original' && document.getElementById('draft-state').value==='initial unsaved'"), true);
      assert.equal(await shell("window.draftOriginalFrame===document.querySelector('#stage iframe') && draftOriginalFrame.src===draftOriginalSrc && draftLoads===0"), true);
      assert.deepEqual(fs.readFileSync(path.join(fixture.root, 'index.html')), before, 'preview writes no original bytes');

      await pressShell('dialog button[type=button]');
      await wait("!document.querySelector('dialog')");
      assert.ok(await page.waitFor(`${IN_PAGE} && !document.querySelector('[data-open-artifacts-draft-selection]')`, 15000), 'discard cleans selection marker');
      // Cancel before picking, then refuse an unsupported input without opening a draft.
      await pressShell('#devDraft'); await wait(selecting); await page.press('Escape');
      await wait("document.getElementById('devPointBar').hidden && !document.querySelector('dialog')");
      await selection('#draft-state');
      await wait("document.getElementById('devPointBar').hidden && !document.querySelector('dialog')");
      assert.equal(await live("document.getElementById('draft-state').value"), 'initial unsaved');

      // A real publish is intentional, and invalidates the open sample rather than leaving it editable.
      await selection('#save'); await wait(shown);
      await fixture.publish(fixture.html.replace('>Original<', '>New revision<'));
      await wait("!document.querySelector('dialog')");
      assert.ok(await page.waitFor(`${IN_PAGE} && document.getElementById('save')?.textContent==='New revision'`, 15000));
      assert.equal(await live("document.getElementById('save').textContent"), 'New revision');
    } finally { await page.close(); }
  });

  it('a comment on the page, from any tab: the box opens at the click, the comment is sent, its pin stays and the list goes to it', T, async () => {
    await press(await middle('#devTab-andamento'));
    await press(await middle('#devComment'));
    await waitShell("!document.getElementById('devPointBar').hidden");
    await sideBySide(420);
    const bar = await rect('#devPointBar');
    assert.ok(Math.abs((bar.left + bar.right) / 2 - 860 / 2) < 1, 'the line that says so is in the middle of the page');
    const at = await save();
    await press(at);
    await waitDeep('[data-cds=CommentComposer] textarea', 'el.getRootNode().activeElement === el');
    const box = await inShell(deep("const r = deep('[data-cds=CommentComposer]').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };"));
    assert.ok(Math.abs(box.left - at.x) < 60 && Math.abs(box.top - at.y) < 120 && box.right <= 860, `the box is at ${JSON.stringify(box)}, the click at ${JSON.stringify(at)}`);
    await ctx.page.type('It jumps when saved');
    await shots(ctx.page, 'dev-panel-6-comment-box.png');
    await ctx.page.press('Enter');
    await waitDeep(PIN);
    await waitDeep('[data-cds=CommentCard]', "el.textContent.includes('It jumps when saved')");
    await waitShell(deep("return !!deep('[data-shell-part]')?.shadowRoot.textContent.includes('Nova');"));
    await shots(ctx.page, 'dev-panel-7-comment-card.png');
    // The mode is over: the page's own button works again, and closes the card.
    await press(await save());
    await waitShell(deep("return !deep('[data-cds=CommentCard]') && !!deep('[data-comment-pin]');"));
    await press(await middle('#devTab-notas'));
    await waitShell("!!document.querySelector('.dev-where')");
    assert.match(await inShell("document.querySelector('.dev-place').textContent"), /Save draft/);
    await inPage("(document.body.style.paddingBottom = '3000px', scrollTo(0, 2000), true)");
    await waitShell(deep("return !deep('[data-comment-pin]');"));
    await press(await middle('.dev-detail'));
    await waitDeep('[data-cds=CommentCard]', "el.textContent.includes('It jumps when saved')");
    await waitDeep(PIN);
    assert.ok(await inPage('scrollY < 2000'), 'the page came back to it');
    const [pin, there] = [await deepMiddle(PIN), await save()];
    assert.ok(Math.abs(pin.x - there.x) < 30 && Math.abs(pin.y - there.y) < 40, `the pin is at ${JSON.stringify(pin)}, the place at ${JSON.stringify(there)}`);
    await shots(ctx.page, 'dev-panel-8-comment-from-list.png');
    await ctx.page.press('Escape');
    await waitShell(deep("return !deep('[data-cds=CommentCard]') && !document.getElementById('devPanel').hidden;"));
    await inPage("(document.body.style.paddingBottom = '', scrollTo(0, 0), true)");
  });

  it('a comment given up keeps its words for the next one; a narrow window shows the page meanwhile', T, async () => {
    await press(await middle('#devComment'));
    await waitShell("!document.getElementById('devPointBar').hidden");
    await press(await elsewhere());
    await waitDeep('[data-cds=CommentComposer] textarea', 'el.getRootNode().activeElement === el');
    await ctx.page.type('Half a thought');
    await ctx.page.press('Escape');
    await waitShell(deep("return !deep('[data-cds=CommentComposer]') && document.activeElement.id === 'devComment';"));
    try {
      await windowIs(500, 700);
      await waitShell("document.getElementById('devPanel').dataset.narrow === ''");
      await press(await middle('#devComment'));
      await waitShell("document.getElementById('devPanel').hidden");
      await press(await elsewhere());
      await waitDeep('[data-cds=CommentComposer] textarea', "el.value === 'Half a thought'");
      assert.equal(await inShell(deep("return deep('[data-cds=CommentComposer]').textContent.includes('a página')")), true, 'a click on nothing in particular is about the page');
      await shots(ctx.page, 'dev-panel-9-comment-narrow.png');
      await ctx.page.press('Escape');
      await waitShell("!document.getElementById('devPanel').hidden");
    } finally {
      await windowIs(1280, 800);
    }
    await sideBySide(420);
  });

  it('a picture pasted in the box on the page goes with the comment, and the open card follows what the agent says', T, async () => {
    await press(await middle('#devComment'));
    await waitShell("!document.getElementById('devPointBar').hidden");
    await press(await elsewhere());
    await waitDeep('[data-cds=CommentComposer] textarea', 'el.getRootNode().activeElement === el');
    await inShell(`(async () => { ${DEEP}
      const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
      canvas.getContext('2d').fillRect(0, 0, 40, 30);
      const blob = await new Promise(r => canvas.toBlob(r));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      deep('[data-cds=CommentComposer] textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, composed: true, cancelable: true }));
    })()`);
    await waitDeep('[data-shell-part] img, .dev-photo img', 'el.naturalWidth === 40');
    await ctx.page.evaluate(deep("const t = deep('[data-cds=CommentComposer] textarea'); t.focus(); t.select();"));
    await ctx.page.type('Look at this');
    await shots(ctx.page, 'dev-panel-10-comment-photo.png');
    await ctx.page.press('Enter');
    await waitDeep('[data-cds=CommentCard]', "el.textContent.includes('Look at this')");
    await waitDeep('[data-cds=CommentCard] [data-shell-part]', "el.shadowRoot.querySelector('img')?.naturalWidth === 40");
    const ids = new Set([...JSON.stringify(await ctx.notes()).matchAll(/dev_notes\/([\w-]+)/g)].map(m => m[1]));
    assert.equal(ids.size, 2);
    for (const one of ids) await ctx.write(`dev_notes/${one}`, { status: 'fixing', understood: 'The words are cut' });
    await waitDeep('[data-cds=CommentCard] [data-shell-part]', "/Em conserto/.test(el.shadowRoot.textContent) && /The words are cut/.test(el.shadowRoot.textContent)");
    await shots(ctx.page, 'dev-panel-11-comment-photo-card.png');
    await ctx.page.press('Escape');
    await waitShell(deep("return !deep('[data-cds=CommentCard]');"));
  });

  it('a comment that cannot be written keeps its words and says why, whole however long, and refused while it is too long; closed while it goes, its words do not come back', T, async () => {
    const box = '[data-cds=CommentComposer] textarea';
    const start = async () => {
      await press(await middle('#devComment'));
      await waitShell("!document.getElementById('devPointBar').hidden");
      await press(await elsewhere());
      await waitDeep(box, 'el.getRootNode().activeElement === el');
    };
    const sent = async () => new Set([...JSON.stringify(await ctx.notes()).matchAll(/dev_notes\/([\w-]+)/g)].map(m => m[1])).size;
    const had = await sent();
    // The next POST of a note fails, or is held until told.
    await inShell(`(() => { const real = window.fetch; window.fetch = async (url, init) => {
      if (!String(url).includes('dev/notes')) return real(url, init);
      if (init?.method !== 'POST') return window.readsFail ? new Response('{}', { status: 500 }) : real(url, init);
      if (window.noteFails) { window.noteFails = false; return new Response('{"error":{"code":"upstream_error","message":"down"}}', { status: 500 }); }
      if (window.noteHeld) await window.noteHeld;
      return real(url, init);
    }; window.noteFails = true; })()`);
    await start();
    // Over the limit it is all there, with what to take out, and it does not go.
    await inShell(deep(`deep('${box}').focus();`));
    await ctx.page.cdp('Input.insertText', { text: 'ç'.repeat(41000) });
    await waitDeep('[data-shell-part]', "/São 41\\.000 caracteres, e cabem 40\\.000: tire 1\\.000\\./.test(el.shadowRoot.textContent)");
    assert.equal(await inShell(deep(`return deep('${box}').value.length;`)), 41000);
    await shots(ctx.page, 'dev-panel-12-comment-too-long.png');
    const ctrlEnter = async () => { for (const type of ['keyDown', 'keyUp']) await ctx.page.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); };
    await ctrlEnter();
    await waitDeep('[data-shell-part]', "/Nada foi enviado\\. Tire 1\\.000 caracteres/.test(el.shadowRoot.textContent)");
    assert.equal(await inShell(deep(`return deep('${box}').value.length;`)), 41000);
    assert.equal(await inShell('window.noteFails'), true, 'no request was made');
    // 39000 letters, 78000 bytes: far more than a page's own comment holds.
    await inShell(deep(`const el = deep('${box}'); el.focus(); el.select();`));
    await ctx.page.cdp('Input.insertText', { text: 'ç'.repeat(39000) });
    await ctrlEnter();
    await waitDeep('[data-shell-part]', "/Não foi possível enviar o comentário/.test(el.shadowRoot.textContent)");
    assert.equal(await inShell(deep(`return deep('${box}').value.length;`)), 39000);
    assert.equal(await inShell("/could not be saved|too long/.test(document.body.innerText)"), false);
    assert.equal(await sent(), had);
    await shots(ctx.page, 'dev-panel-12-comment-failed.png');
    await waitDeep(box, '!el.readOnly');
    // Written, but the list cannot be read after it: the box closes all the same, so it is not sent twice.
    await inShell(deep(`window.readsFail = true; deep('${box}').focus();`));
    await ctrlEnter();
    await waitDeep('[data-cds=CommentCard]', "el.textContent.includes('ççç')");
    await inShell('(window.readsFail = false, true)');
    assert.equal(await sent(), had + 1);
    await ctx.page.press('Escape');

    await start();
    await inShell("(window.noteHeld = new Promise(go => { window.noteGo = go; }), true)");
    await ctx.page.type('Already on its way');
    await ctx.page.press('Enter');
    await waitDeep(box, 'el.readOnly');
    await ctx.page.press('Escape');
    await inShell("(window.noteGo(), window.noteHeld = null, true)");
    await waitShell("document.getElementById('devBody').textContent.includes('Already on its way')");
    if (await inShell(deep("return !!deep('[data-cds=CommentCard]') || !!deep('[data-cds=CommentComposer]');"))) await ctx.page.press('Escape');
    await waitShell(deep("return !deep('[data-cds=CommentCard]') && !deep('[data-cds=CommentComposer]');"));
    await start();
    assert.equal(await inShell(deep(`return deep('${box}').value;`)), '');
    assert.equal(await sent(), had + 2);
    await ctx.page.press('Escape');
    await waitShell(deep("return !deep('[data-cds=CommentComposer]');"));
  });

  const BOX = '[data-cds=CommentComposer] textarea';
  const CARD = '[data-cds=CommentCard]';
  const comment = async () => {
    await press(await middle('#devComment'));
    await waitShell("!document.getElementById('devPointBar').hidden");
    await press(await elsewhere());
    await waitDeep(BOX, 'el.getRootNode().activeElement === el');
  };
  const nothingOpen = () => waitShell(deep(`return !deep('${CARD}') && !deep('${BOX}');`));

  it('a pin pressed while a comment is written opens its card, and the words are in the next box', T, async () => {
    await comment();
    await ctx.page.type('Half written');
    // The first comment's pin, clear of the box.
    await inShell(deep("deep('[data-comment-pin]').click(); return true;"));
    await waitDeep(CARD);
    await ctx.page.press('Escape');
    await nothingOpen();
    await comment();
    assert.equal(await inShell(deep(`return deep('${BOX}').value;`)), 'Half written');
    await ctx.page.press('Escape');
    await nothingOpen();
  });

  it('a comment whose box was closed while it went: refused, a notice says so and its words come back; written with the panel closed, no card opens', T, async () => {
    const hold = () => inShell('(window.noteHeld = new Promise(go => { window.noteGo = go; }), true)');
    await comment();
    await inShell("(window.realFetch = window.fetch, window.fetch = async (url, init) => { if (init?.method === 'POST' && String(url).includes('dev/notes') && window.noteRefused) { await window.noteHeld; return new Response('{}', { status: 500 }); } return window.realFetch(url, init); }, window.noteRefused = true)");
    await hold();
    await ctx.page.press('Enter');
    await waitDeep(BOX, 'el.readOnly');
    await ctx.page.press('Escape');
    await inShell('(window.noteGo(), window.noteHeld = null, true)');
    await waitShell("!document.getElementById('toast').hidden && document.getElementById('toast').textContent.includes('Não foi possível enviar o comentário')");
    await inShell('(window.noteRefused = false, true)');
    await comment();
    assert.equal(await inShell(deep(`return deep('${BOX}').value;`)), 'Half written');
    await hold();
    await ctx.page.press('Enter');
    await waitDeep(BOX, 'el.readOnly');
    await press(await middle('#devClose'));
    await waitShell("document.getElementById('devPanel').hidden");
    await inShell('(window.noteGo(), window.noteHeld = null, true)');
    await sleep(800);
    await nothingOpen();
    await press(await middle('#devOpen'));
    await waitShell("document.getElementById('devBody').textContent.includes('Half written')");
  });

  it('closed while the list is read again after it: the comment sent does not come back in the next box, nor its card over a closed panel', T, async () => {
    await inShell("(window.fetchBefore = window.fetch, window.fetch = async (url, init) => { const late = window.readHeld; if (init?.method !== 'POST' && String(url).includes('dev/notes') && late) { window.reading = true; await late; } return window.fetchBefore(url, init); }, true)");
    const sendHeld = async words => {
      await comment();
      await ctx.page.type(words);
      await inShell('(window.reading = false, window.readHeld = new Promise(go => { window.readGo = go; }), true)');
      await ctx.page.press('Enter');
      await waitShell('window.reading');
    };
    const release = async words => {
      await inShell('(window.readGo(), window.readHeld = null, true)');
      if (words) await waitShell(`document.getElementById('devBody').textContent.includes(${JSON.stringify(words)})`);
      await sleep(400);
    };
    await sendHeld('Sent once');
    await ctx.page.press('Escape');
    await release('Sent once');
    if (await inShell(deep(`return !!deep('${CARD}');`))) await ctx.page.press('Escape');
    await comment();
    assert.equal(await inShell(deep(`return deep('${BOX}').value;`)), '');
    await ctx.page.press('Escape');
    // Another place asked for while it is on its way: neither that box nor the next has the words sent.
    await sendHeld('Sent, then another place');
    await ctx.page.press('Escape');
    await comment();
    await release('Sent, then another place');
    if (await inShell(deep(`return !!deep('${BOX}');`))) await ctx.page.press('Escape');
    await nothingOpen();
    await comment();
    assert.equal(await inShell(deep(`return deep('${BOX}').value;`)), '');
    await ctx.page.press('Escape');
    await sendHeld('Sent, then closed');
    await press(await middle('#devClose'));
    await release('');
    await nothingOpen();
    await inShell('(window.fetch = window.fetchBefore, true)');
    await press(await middle('#devOpen'));
    await waitShell("document.getElementById('devBody').textContent.includes('Sent, then closed')");
  });

  it('the list drawn again leaves the focus where it was, and a card opened from it gives the focus back', T, async () => {
    await press(await middle('#devTab-notas'));
    await waitShell("!!document.querySelector('.dev-where')");
    await inShell("(document.querySelector('.dev-where').focus(), window.focusedKey = document.activeElement.dataset.devKey, true)");
    const id = (await inShell('window.focusedKey')).replace('where:', '');
    await ctx.write(`dev_notes/${id}`, { status: 'seen', understood: 'Read by the agent' });
    await waitShell("document.getElementById('devBody').textContent.includes('Read by the agent')");
    assert.equal(await inShell('document.activeElement.dataset.devKey === window.focusedKey'), true, 'still on the same comment');
    await ctx.page.press('Enter');
    await waitDeep(CARD);
    await ctx.page.press('Escape');
    await waitShell('document.activeElement?.dataset.devKey === window.focusedKey');
  });

  it('a read that answers late does not take back a comment written since, nor close its card', T, async () => {
    await inShell("(window.fetch = async (url, init) => { const out = await window.realFetch(url, init); const late = window.readHeld; if (init?.method !== 'POST' && String(url).includes('dev/notes') && late) { const text = await out.text(); await late; return new Response(text, { status: out.status }); } return out; }, window.readHeld = new Promise(go => { window.readGo = go; }), true)");
    const id = (await inShell('window.focusedKey')).replace('where:', '');
    await ctx.write(`dev_notes/${id}`, { status: 'fixing' });
    await sleep(600);
    await inShell('(window.readHeld = null, true)');
    await comment();
    await ctx.page.type('Written since');
    await ctx.page.press('Enter');
    await waitDeep(CARD, "el.textContent.includes('Written since')");
    await inShell('(window.readGo(), true)');
    await sleep(500);
    await waitDeep(CARD, "el.textContent.includes('Written since')");
    assert.equal(await inShell("document.getElementById('devBody').textContent.includes('Written since')"), true);
    await ctx.page.press('Escape');
    await nothingOpen();
  });

  it('a page slow to start still has its pins where they belong, and they follow it', T, async () => {
    const slow = http.createServer((_request, response) => setTimeout(() => { response.setHeader('content-type', 'text/javascript'); response.end(''); }, 1500));
    await new Promise(done => slow.listen(0, '127.0.0.1', done));
    try {
      await ctx.republish(PAGE.replace('margin: 40px 40px 40px 460px; width: 560px;', 'margin: 40px;').replace('<style>', `<script src="http://127.0.0.1:${slow.address().port}/slow.js"></script><style>`));
      await sleep(1000);
      assert.ok(await ctx.page.waitFor(READY, 10000));
      const tops = () => inShell(deep(`return [...deep('${PIN}')?.getRootNode().querySelectorAll('${PIN}') ?? []].map(pin => pin.getBoundingClientRect().top);`));
      const beside = async () => { const at = await inPage("document.getElementById('save').getBoundingClientRect().top"); return (await tops()).some(pin => Math.abs(pin - at) < 40); };
      for (let tries = 0; !(await beside()); tries++) { assert.ok(tries < 50, `the pins are at ${await tops()}`); await sleep(100); }
      await inPage("(document.querySelector('main').style.paddingTop = '200px', true)");
      for (let tries = 0; !(await beside()); tries++) { assert.ok(tries < 50, `the pins stayed at ${await tops()}`); await sleep(100); }
    } finally {
      slow.close();
    }
  });

  it('loaded again, it is open as it was: width and tab, its text as large as that width has it', T, async () => {
    await inShell("document.getElementById('devEdge').focus()");
    await ctx.page.press('End');
    await sideBySide(768);
    await ctx.page.cdp('Page.reload');
    await sleep(500);
    await waitShell("!!document.getElementById('devPanel') && !document.getElementById('devPanel').hidden");
    assert.ok(await ctx.page.waitFor(READY, 10000));
    await sideBySide(768);
    assert.equal(await inShell("getComputedStyle(document.getElementById('devBody')).fontSize"), '15px');
    assert.equal(await inShell("document.getElementById('devTab-notas').getAttribute('aria-selected')"), 'true');
    assert.notEqual(await inShell('document.activeElement.id'), 'devPanel', 'it took no focus');
  });

  it('at the least width and the most, its head and tabs stay inside it', T, async () => {
    const edge = async key => {
      await inShell("document.getElementById('devEdge').focus()");
      await ctx.page.press(key);
    };
    for (const width of [768, 320]) {
      await edge(width === 320 ? 'Home' : 'End');
      await sideBySide(width);
      const out = await inShell("(() => { const p = document.getElementById('devPanel').getBoundingClientRect(); return [...document.querySelectorAll('#devPanel button')].filter(b => { const r = b.getBoundingClientRect(); return r.width && (r.left < p.left || r.right > p.right); }).map(b => b.id || b.textContent); })()");
      assert.deepEqual(out, [], `${width} px wide`);
      await shots(ctx.page, `dev-panel-7-width-${width}.png`);
    }
  });

  it('a narrow window has it over the page, whole, with its close button; wider again, it is beside the page', T, async () => {
    await windowIs(500);
    await waitShell("innerWidth === 500 && document.getElementById('devPanel').getBoundingClientRect().width === 500");
    await pageIs(500);
    assert.equal(await inShell("document.getElementById('devEdge').getBoundingClientRect().width"), 0);
    const close = await rect('#devClose');
    assert.ok(close.width > 40 && close.right <= 500);
    await shots(ctx.page, 'dev-panel-8-narrow.png');
    await windowIs(1000);
    await sideBySide(320);
  });

  /** Pastes a small picture in the panel's `selector`, as the clipboard gives it. */
  const pastePicture = selector => `(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
    canvas.getContext('2d').fillRect(0, 0, 40, 30);
    const blob = await new Promise(r => canvas.toBlob(r));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, composed: true, cancelable: true }));
  })()`;
  /** What an agent reads of an answer, its picture being a file of the artifact. */
  const answered = async id => {
    const { data } = await ctx.read(`duvidas/${id}`);
    for (const photo of data.answerPhotos ?? []) assert.ok(fs.statSync(path.join(ctx.root, '_blobs', photo)).size > 0);
    return data;
  };

  it('an answer takes a pasted picture and a long text whole, says when it is too long, and loses neither when the list changes', T, async () => {
    await windowIs(1280, 800);
    await press(await middle('#devTab-voce'));
    await ctx.write('duvidas/p1', { order: 1, q: 'What do you see?', why: 'I cannot tell.', options: ['This', 'That'], rec: 0, conf: 'talvez' });
    const card = "[...document.querySelectorAll('.dev-ask')].find(el => el.querySelector('h3').textContent === 'What do you see?')";
    await waitShell(`!!${card}?.querySelector('textarea')`);
    const area = '.dev-ask .dev-answer textarea';
    assert.equal(await inShell(pastePicture(area)), false, 'the picture is taken, not left to the field');
    await waitShell("document.querySelector('.dev-ask .dev-photo img')?.naturalWidth === 40");
    await inShell(`document.querySelector('${area}').focus()`);
    await ctx.page.cdp('Input.insertText', { text: 'ç'.repeat(41234) });
    assert.equal(await inShell(`document.querySelector('${area}').value.length`), 41234);
    await waitShell("/São 41\\.234 caracteres, e cabem 40\\.000: tire 1\\.234\\./.test(document.querySelector('.dev-limit').textContent)");
    const scrolled = await inShell(`(() => { const el = document.querySelector('${area}'); el.scrollTop = 300; return [el.scrollHeight > el.clientHeight, el.scrollTop, el.clientHeight < innerHeight / 2]; })()`);
    assert.deepEqual(scrolled, [true, 300, true], 'it scrolls inside the panel');
    await shots(ctx.page, 'dev-panel-18-answer-too-long.png');
    await press(await middle('.dev-ask .dev-send'));
    await waitShell("/Nada foi enviado\\. Tire 1\\.234 caracteres/.test(document.querySelector('.dev-ask .dev-said').textContent)");
    assert.equal((await answered('p1')).answer, undefined);
    // The agent asks something else meanwhile.
    await inShell(`document.querySelector('${area}').scrollTop = 300`);
    await ctx.write('duvidas/p2', { order: 2, q: 'And then?', options: ['Go on'] });
    await waitShell("document.querySelectorAll('.dev-ask').length === 2");
    assert.deepEqual(await inShell(`(() => { const el = document.querySelector('${area}'); return [el.value.length, el.scrollTop, document.activeElement === el, document.querySelector('.dev-ask .dev-photo img').naturalWidth]; })()`), [41234, 300, true, 40]);
    // Long, and over the 64 KiB a request that outlives its page may have.
    await inShell(`document.querySelector('${area}').select()`);
    await ctx.page.cdp('Input.insertText', { text: 'ç'.repeat(39000) });
    await waitShell("!document.querySelector('.dev-limit').textContent");
    assert.equal(await inShell("document.querySelector('.dev-limit').offsetHeight"), 0, 'it takes no room');
    await press(await middle('.dev-ask .dev-send'));
    await waitShell("document.querySelectorAll('.dev-ask').length === 1");
    const said = await answered('p1');
    assert.equal(said.answer, 'ç'.repeat(39000));
    assert.equal(said.answerPhotos.length, 1);
    await press(await middle('.dev-ask .dev-pick'));
    await waitShell("document.querySelectorAll('.dev-ask').length === 0");
    assert.equal('answerPhotos' in await answered('p2'), false);
  });

  it('Plano: a point is gone into from the keyboard and left with Esc, a question is answered there, and it all stays inside the panel', T, async () => {
    await windowIs(1280, 800);
    for (const [name, data] of Object.entries({
      'andamento/p1': { order: 1, status: 'feito', title: 'Draw the first version', updatedAt: 1 },
      'andamento/p2': { order: 1, status: 'fazendo', title: 'Build the weekly view, with a long name that needs more than one line of the panel', detail: 'One chart for each week.' },
      'andamento/p3': { order: 1, status: 'fila', title: 'Write the tests' },
      'duvidas/p4': { order: 1, q: 'Which chart for the weekly view?', options: ['Bars', 'Lines'], rec: 1 },
    })) await ctx.write(name, data);
    await inShell("document.getElementById('devTab-plano').click()");
    const nodes = "[...document.querySelectorAll('#devPanel .dev-node')]";
    await waitShell(`${nodes}.length === 4`);
    assert.deepEqual(await inShell(`${nodes}.map(n => n.querySelector('small').textContent)`), ['Feito', 'Dúvida', 'Em execução', 'Planejado']);
    assert.equal(await inShell("document.querySelector('#devPanel .dev-state').textContent"), 'Atenção · 1 ponto em aberto');
    const inside = "(() => { const b = document.getElementById('devBody'); return b.scrollWidth <= b.clientWidth; })()";
    for (const key of ['End', 'Home']) {
      await inShell("document.getElementById('devEdge').focus()");
      await ctx.page.press(key);
      assert.equal(await inShell(inside), true, key);
    }
    await inShell(`${nodes}[2].focus()`);
    await ctx.page.press('Enter');
    await waitShell("document.querySelector('#devPanel .dev-trail')?.textContent.startsWith('Plano › Build')");
    assert.match(await inShell('document.activeElement.textContent'), /^Build the weekly view.* Em execução$/);
    assert.equal(await inShell("document.querySelector('#devPanel .dev-group:last-child .dev-detail').textContent"), 'One chart for each week.');
    await sleep(400);
    assert.equal(await inShell(inside), true, 'a long name stays inside');
    await shots(ctx.page, 'dev-panel-9-plan-point.png');
    await ctx.page.press('Escape');
    await waitShell(`document.activeElement === ${nodes}[2]`);
    assert.equal(await inShell("document.getElementById('devPanel').hidden"), false);
    await sleep(400);
    await shots(ctx.page, 'dev-panel-9-plan.png');
    await inShell(`${nodes}[1].click()`);
    await waitShell("document.querySelectorAll('#devPanel .dev-pick').length === 2");
    await sleep(400);
    const lines = await middle('#devPanel .dev-opts li:nth-child(2) button');
    await ctx.page.click(lines.x, lines.y);
    await waitShell("[...document.querySelectorAll('#devPanel .dev-card')].some(c => c.textContent.includes('Lines'))");
    assert.equal(await inShell("document.querySelectorAll('#devPanel .dev-ask').length"), 0);
  });

  it('in a window of its own: the page whole, the panel live there, and beside the page again when that window goes', T, async () => {
    const until = async (window, expression) => {
      for (let tries = 0; !(await window.evaluate(`!!(${expression})`).catch(() => false)); tries++) {
        assert.ok(tries < 200, `not so in the panel's window: ${expression}`);
        await sleep(100);
      }
    };
    const pressIn = async (window, selector) => {
      const at = await window.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await window.click(at.x, at.y);
    };
    await windowIs(1280, 800);
    await inShell("document.getElementById('devEdge').focus()");
    await ctx.page.press('Home');
    await sideBySide(320);
    await press(await middle('#devAway'));
    const own = await ctx.browser.popup();
    await until(own, "getComputedStyle(document.getElementById('devPanel')).position === 'fixed'");
    // Neither the page's address nor what is in it.
    assert.deepEqual([own.url, await own.evaluate('location.href'), await own.evaluate('document.URL')], ['about:blank', 'about:blank', 'about:blank']);
    await pageIs(1280);
    assert.equal(await inShell("!!document.getElementById('devPanel')"), false);
    await shots(ctx.page, 'dev-panel-15-page-whole.png');
    // It fills its window, whatever its size, and nothing of it is cut at the side.
    for (const [width, height] of [[1280, 720], [1920, 1080], [420, 700]]) {
      await own.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(own, `innerWidth === ${width}`);
      assert.deepEqual(await own.evaluate("(() => { const p = document.getElementById('devPanel'), r = p.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, document.documentElement.scrollWidth, [...p.querySelectorAll('button')].filter(b => { const at = b.getBoundingClientRect(); return at.width && (at.left < 0 || at.right > innerWidth); }).map(b => b.id || b.textContent)]; })()"), [0, 0, width, height, width, []]);
    }
    await own.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    // What the agent writes shows there, and what is answered there is written.
    await pressIn(own, '#devTab-voce');
    await ctx.write('duvidas/w1', { order: 1, q: 'Which side for the list?', why: 'Both work.', options: ['Left', 'Right'], rec: 0, conf: 'certo' });
    await until(own, "document.querySelector('.dev-ask h3')?.textContent === 'Which side for the list?'");
    if (shots.dir) await own.screenshot(path.join(shots.dir, 'dev-panel-16-own-window.png'));
    await pressIn(own, '.dev-ask .dev-pick');
    await until(own, "document.querySelectorAll('.dev-ask').length === 0 && /Resposta gravada/.test(document.body.textContent)");
    // An answer takes a picture and a long text there too.
    await ctx.write('duvidas/w2', { order: 1, q: 'What is on your screen?' });
    await until(own, "!!document.querySelector('.dev-ask textarea')");
    assert.equal(await own.evaluate(pastePicture('.dev-ask textarea')), false);
    await until(own, "document.querySelector('.dev-ask .dev-photo img')?.naturalWidth === 40");
    await own.evaluate("document.querySelector('.dev-ask textarea').focus()");
    await own.cdp('Input.insertText', { text: 'a'.repeat(40001) });
    await until(own, "/tire 1\\./.test(document.querySelector('.dev-limit').textContent)");
    if (shots.dir) await own.screenshot(path.join(shots.dir, 'dev-panel-17-own-window-answer.png'));
    await own.evaluate("document.querySelector('.dev-ask textarea').select()");
    await own.cdp('Input.insertText', { text: 'b'.repeat(40000) });
    await pressIn(own, '.dev-ask .dev-send');
    await until(own, "document.querySelectorAll('.dev-ask').length === 0");
    const there = await answered('w2');
    assert.deepEqual([there.answer.length, there.answerPhotos.length], [40000, 1]);
    // A new version of the page loads in it and leaves the window alone.
    await ctx.republish(PAGE.replace('Prototype', 'Second version'));
    assert.ok(await ctx.page.waitFor(`${IN_PAGE} && document.body.textContent.includes('Second version')`, 10000));
    assert.equal(await own.evaluate("!!document.getElementById('devPanel')"), true);
    // A comment is asked for there and placed on the page.
    await pressIn(own, '#devComment');
    await until(own, "/janela da página/.test(document.querySelector('.dev-told').textContent)");
    await waitShell("!document.getElementById('devPointBar').hidden");
    await press(await save());
    await waitDeep('[data-cds=CommentComposer] textarea', 'el.getRootNode().activeElement === el');
    await ctx.page.type('Placed from afar');
    await ctx.page.press('Enter');
    await pressIn(own, '#devTab-notas');
    await until(own, "document.getElementById('devBody').textContent.includes('Placed from afar')");
    // Its own button puts it back; so does closing the window, words being written kept.
    await pressIn(own, '#devClose');
    await waitShell("!!document.getElementById('devPanel') && document.activeElement.id === 'devPanel'");
    await sideBySide(320);
    assert.equal(await inShell("document.getElementById('devTab-notas').getAttribute('aria-selected')"), 'true');
    await press(await middle('#devAway'));
    const again = await ctx.browser.popup();
    await until(again, "!!document.querySelector('#devPanel textarea')");
    await again.evaluate("(() => { const t = document.querySelector('#devPanel textarea'); t.focus(); document.execCommand('insertText', false, 'Half said'); })()");
    await again.close();
    await waitShell("document.querySelector('#devPanel textarea')?.value === 'Half said'");
    await sideBySide(320);
    // The page loaded again takes the window with it.
    await press(await middle('#devAway'));
    await ctx.browser.popup();
    await ctx.page.cdp('Page.reload');
    await waitShell("!!document.getElementById('devPanel') && !document.getElementById('devPanel').hidden");
    assert.equal((await ctx.browser.tabs()).filter(url => url === 'about:blank').length <= 1, true, 'only the tab Chrome started with');
    assert.ok(await ctx.page.waitFor(READY, 10000));
    await sideBySide(320);
  });

  it('Plano in a window of its own: into a point and back with Voltar and Esc; an answer not sent yet is kept there, beside the page, and with more questions than the plan carries', { timeout: 120000 }, async () => {
    await windowIs(1280, 800);
    await ctx.write('duvidas/x1', { order: 500, q: 'Which name for the list?', options: ['Folder', 'Group'], rec: 0 });
    await inShell("document.getElementById('devTab-plano').click()");
    await waitShell("document.querySelectorAll('#devPanel .dev-node').length > 1");
    await press(await middle('#devAway'));
    const own = await ctx.browser.popup();
    const until = async expression => {
      for (let tries = 0; !(await own.evaluate(`!!(${expression})`).catch(() => false)); tries++) {
        assert.ok(tries < 200, `not so in the panel's window: ${expression}`);
        await sleep(100);
      }
    };
    /** Clicks what `expression` gives, once it does not move any more. */
    const click = async expression => {
      await sleep(400);
      const at = await own.evaluate(`(() => { const el = ${expression}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await own.click(at.x, at.y);
    };
    const key = async (name, code) => {
      const text = name === 'Enter' ? '\r' : undefined;
      await own.cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code, text });
      await own.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
    };
    const node = name => `[...document.querySelectorAll('.dev-node')].find(n => n.textContent.startsWith('${name}'))`;
    await until("getComputedStyle(document.getElementById('devPanel')).position === 'fixed'");
    await until(node('Build the weekly'));
    await own.evaluate(`${node('Build the weekly')}.focus()`);
    for (const leave of [() => click("document.querySelector('.dev-inside-bar button')"), () => key('Escape', 27)]) {
      await key('Enter', 13);
      await until("document.querySelector('.dev-trail')?.textContent.startsWith('Plano › Build') && document.activeElement.textContent.startsWith('Build the weekly')");
      await leave();
      await until(`${node('Build the weekly')} && document.activeElement === ${node('Build the weekly')}`);
    }
    await key('Escape', 27);
    await sleep(200);
    assert.equal(await own.evaluate("!!document.getElementById('devPanel')"), true, 'Esc on the path leaves the window open');
    // Words not sent yet: the list drawn again there, then the panel beside the page.
    await click(node('Perguntas'));
    await until("document.querySelectorAll('.dev-ask').length === 1");
    await sleep(400);
    if (shots.dir) await own.screenshot(path.join(shots.dir, 'dev-panel-17-plan-own-window.png'));
    await click("document.querySelector('.dev-ask textarea')");
    await own.cdp('Input.insertText', { text: 'Half an answer' });
    await ctx.write('duvidas/x2', { order: 501, q: 'Which colour?', options: ['Blue', 'Green'], rec: 0 });
    await until("document.querySelectorAll('.dev-ask').length === 2");
    const typed = "[...document.querySelectorAll('.dev-ask textarea')].find(t => t.getAttribute('aria-label').includes('Which name'))?.value";
    assert.equal(await own.evaluate(typed), 'Half an answer');
    await click("document.getElementById('devClose')");
    await waitShell("document.querySelector('#devPanel .dev-trail')?.textContent === 'Plano › Perguntas'");
    assert.equal(await inShell(typed), 'Half an answer');
    // More questions than the plan carries: this one is not among them, and what was written for it is not forgotten.
    const many = Array.from({ length: 200 }, (_, i) => `duvidas/y${i}`);
    const inParts = async writes => {
      for (let i = 0; i < writes.length; i += 50) await ctx.batch(writes.slice(i, i + 50));
    };
    await inParts(many.map((path, i) => ({ op: 'set', path, data: { order: i, q: `Made-up question ${i}?`, options: ['Yes', 'No'], rec: 0 } })));
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 200");
    assert.equal(await inShell(`${typed} ?? null`), null);
    await inShell("document.getElementById('devTab-voce').click()");
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 202");
    assert.equal(await inShell(typed), 'Half an answer');
    await inParts([...many, 'duvidas/x1', 'duvidas/x2'].map(path => ({ op: 'delete', path, if_match: '*' })));
    // The question is gone, and what was written for it is there until it is let go.
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 1 && !!document.querySelector('#devPanel .dev-left')");
    assert.equal(await inShell("document.querySelector('#devPanel .dev-left textarea').value"), 'Half an answer');
    await shots(ctx.page, 'dev-panel-19-not-sent.png');
    await press(await middle('#devPanel .dev-left button'));
    await waitShell("document.querySelectorAll('#devPanel .dev-ask').length === 0");
  });

  it('on a page with comments of its own the two are apart: one mode at a time, each pin opens its own card, and the tab lists both', T, async () => {
    const page = await ctx.withComments();
    const other = await ctx.browser.load(page, { ready: READY, ignore: [/favicon\.ico/] });
    const mine = ctx.page;
    ctx.page = other;
    try {
      await windowIs(1280, 800);
      await waitShell("!!document.getElementById('devOpen') && !document.getElementById('devOpen').hidden");
      if (await inShell("!document.getElementById('devPanel') || document.getElementById('devPanel').hidden")) await press(await middle('#devOpen'));
      await waitShell("!!document.getElementById('devComment') && !document.getElementById('devPanel').hidden");
      const inHost = (host, body) => deep(`const el = deep(${JSON.stringify(body)}, document.getElementById('${host}') ?? document.createElement('i')); return el;`);
      const has = (host, sel) => `!!${inHost(host, sel)}`;
      const at = async (host, sel) => inShell(`(() => { const r = ${inHost(host, sel)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const altC = async () => { for (const type of ['keyDown', 'keyUp']) await ctx.page.cdp('Input.dispatchKeyEvent', { type, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 1 }); };
      // The page's own comment, by its key.
      await altC();
      await new Promise(r => setTimeout(r, 300));
      await press(await save());
      await waitShell(has('comments-ui', '[data-cds=CommentComposer] textarea'));
      await ctx.page.type('For everyone');
      await ctx.page.press('Enter');
      await waitShell(has('comments-ui', PIN));
      // The owner's, while the other mode may still be on.
      await press(await middle('#devComment'));
      await waitShell("!document.getElementById('devPointBar').hidden");
      await press(await elsewhere());
      await waitShell(has('notes-ui', '[data-cds=CommentComposer] textarea'));
      assert.equal(await inShell(has('comments-ui', '[data-cds=CommentComposer]')), false, 'one box');
      await ctx.page.type('For the agent');
      await ctx.page.press('Enter');
      await waitShell(has('notes-ui', '[data-cds=CommentCard]'));
      await ctx.page.press('Escape');
      await waitShell(`!${has('notes-ui', '[data-cds=CommentCard]')}`);
      // The page's own pins are there in its own mode only, as ever; the owner's stay.
      await altC();
      await waitShell(`${has('comments-ui', PIN)} && ${has('notes-ui', PIN)}`);
      await press(await at('comments-ui', PIN));
      await waitShell(`${has('comments-ui', '[data-cds=CommentCard]')} && !${has('notes-ui', '[data-cds=CommentCard]')}`);
      await shots(ctx.page, 'dev-panel-13-both.png');
      await press(await at('notes-ui', PIN));
      await waitShell(`${has('notes-ui', '[data-cds=CommentCard]')} && !${has('comments-ui', '[data-cds=CommentCard]')}`);
      await inShell(`(${inHost('comments-ui', PIN)}.click(), true)`);
      await waitShell(`${has('comments-ui', '[data-cds=CommentCard]')} && !${has('notes-ui', '[data-cds=CommentCard]')}`);
      await press(await at('notes-ui', PIN));
      await ctx.page.press('Escape');
      // A comment that lands late leaves the box the person is typing in now, of either kind, and the focus in it.
      await inShell("(window.realFetch = window.fetch, window.fetch = async (url, init) => { const held = window.held; if (init?.method === 'POST' && held && !String(url).includes('/list')) await held; return window.realFetch(url, init); }, true)");
      const holding = () => inShell('(window.held = new Promise(go => { window.letGo = go; }), true)');
      const landed = async words => { await inShell('(window.letGo(), window.held = null, true)'); await waitShell(`document.getElementById('devBody').textContent.includes(${JSON.stringify(words)})`); await sleep(300); };
      const typing = async (host, words) => {
        await ctx.page.type(' and more');
        await waitShell(`${inHost(host, '[data-cds=CommentComposer] textarea')}?.value === ${JSON.stringify(`${words} and more`)}`);
        assert.equal(await inShell(`${has('notes-ui', '[data-cds=CommentCard]')} || ${has('comments-ui', '[data-cds=CommentCard]')}`), false, 'no card over it');
      };
      // Each its own spot, clear of the pins before it.
      let spot = 0;
      const place = async () => { const p = await elsewhere(); return { x: p.x + 80, y: p.y + 70 * ++spot }; };
      const own = async () => { await inShell('(document.activeElement.shadowRoot?.activeElement?.blur(), document.activeElement.blur(), true)'); if (await inShell(`!${has('comments-ui', PIN)}`)) await altC(); await sleep(200); await press(await place()); await waitShell(has('comments-ui', '[data-cds=CommentComposer] textarea')); };
      const note = async () => { await press(await middle('#devComment')); await waitShell("!document.getElementById('devPointBar').hidden"); await press(await place()); await waitShell(has('notes-ui', '[data-cds=CommentComposer] textarea')); };
      await press(await middle('#devTab-notas'));
      await own();
      await ctx.page.type('Page one, slow');
      await holding();
      await ctx.page.press('Enter');
      await sleep(100);
      await note();
      await ctx.page.type('A note meanwhile');
      await landed('Page one, slow');
      await typing('notes-ui', 'A note meanwhile');
      await holding();
      await ctx.page.press('Enter');
      await sleep(100);
      await own();
      await ctx.page.type('Page two meanwhile');
      await landed('A note meanwhile and more');
      await typing('comments-ui', 'Page two meanwhile');
      // A pin the person presses does open its card, and the page's comment keeps its words.
      await inShell(`(${inHost('notes-ui', PIN)}.click(), true)`);
      await waitShell(has('notes-ui', '[data-cds=CommentCard]'));
      assert.equal(await inShell(`${inHost('comments-ui', '[data-cds=CommentComposer] textarea')}?.value`), 'Page two meanwhile and more');
      await ctx.page.press('Escape');
      await ctx.page.press('Escape');
      await press(await middle('#devTab-notas'));
      await waitShell("['For everyone', 'For the agent'].every(t => document.getElementById('devBody').textContent.includes(t))");
      await ctx.page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await new Promise(r => setTimeout(r, 300));
      await shots(ctx.page, 'dev-panel-14-both-light.png');
    } finally {
      ctx.page = mine;
    }
  });
});
