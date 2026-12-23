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
// OA_E2E_SHOTS=<folder> saves what the tab shows at each step (dev-panel-*.png).
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    assert.equal(await inBar(`${BAR}.textContent`), 'Dev');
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
    assert.equal(await inShell("document.querySelector('#devPanel .dev-state').textContent"), '2 dúvidas abertas');
    assert.match(await inShell("document.querySelector('#devPanel .dev-note').textContent"), /Clique numa resposta pronta/);
    // The first question: its reason, its options in order, and the recommended one marked in words.
    assert.match(await inShell("document.querySelector('#devPanel .dev-ask .dev-why').textContent"), /It hides part of the table on a small screen\./);
    assert.deepEqual(await inShell("[...document.querySelector('#devPanel .dev-ask .dev-opts').children].map(li => [li.className, li.textContent])"), [['', 'Open'], ['', 'Closed'], ['rec', 'Remember the last state (recomendo)']]);
    assert.equal(await barExpanded(), 'true');
    // Each ready answer is a button, and each question has a field for another answer.
    assert.equal(await inShell("document.querySelectorAll('#devPanel .dev-pick').length"), 5);
    assert.equal(await inShell("document.querySelectorAll('#devPanel .dev-answer textarea').length"), 2);
    // The panel is where it says, on screen, and the page is still there beside it.
    const box = await inShell("(() => { const r = document.getElementById('devPanel').getBoundingClientRect(); return { left: r.left, width: r.width, height: r.height, inner: innerHeight }; })()");
    assert.equal(box.left, 0);
    assert.equal(box.width, 380);
    assert.equal(box.height, box.inner);
    await shots(ctx.page, 'dev-panel-2-open.png');
    await sleep(1500);
    assert.deepEqual(filesOf(ctx.root), before, 'opening the panel changed no file of the artifact');
  });

  it('Esc closes it and the focus is back on the bar’s button', T, async () => {
    await ctx.page.press('Escape');
    await waitShell("document.getElementById('devPanel').hidden");
    assert.ok(await ctx.page.waitFor(`window === top && document.activeElement === ${BAR}`, 5000), 'the focus is not on the bar’s button');
    assert.equal(await barExpanded(), 'false');
    // Enter opens it again, Tab reaches its Close button, Enter there closes it: the focus is back on the Dev button.
    await ctx.page.press('Enter');
    await waitShell("!document.getElementById('devPanel').hidden");
    assert.equal(await focusId(), 'devPanel');
    await ctx.page.press('Tab');
    assert.equal(await focusId(), 'devClose');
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
    assert.equal(await focusId(), 'devPanel');
    await ctx.page.press('i', { alt: true });
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    assert.ok(await ctx.page.waitFor(`${IN_PAGE} && document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'`, 10000), 'inspect mode did not turn on');
    await shots(ctx.page, 'dev-panel-4-inspect.png');
    // Back in the panel (the hover moved no focus): Esc closes the panel, and inspect mode stays.
    assert.equal(await focusId(), 'devPanel');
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

  it('a page with no `duvidas` has no Dev button', T, async () => {
    const plain = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.daemon.store.require(ctx.plainUrl).id}`, { ready: `${IN_PAGE} && !!document.getElementById('save')`, ignore: [/favicon\.ico/] });
    await sleep(500);
    assert.equal(await inBar(`!!${BAR}`, plain), false);
    assert.equal(await inShell("!!document.getElementById('devOpen')", plain), false);
    assert.equal(await inShell("!!document.getElementById('devPanel')", plain), false);
    await shots(plain, 'dev-panel-0-no-button.png');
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
