// End-to-end test of a page's inspect mode, in Chrome: a real daemon (in this process, from source, in a temporary
// home) shows a page that declares nothing. Alt+I, pressed while the page has focus, turns inspect mode on through
// the frame's shell: the element under the real mouse is outlined with its name, its size and the distances to its
// parent's edges, its clicks stay the page's own, G shows the layout grid, a reload comes back inspecting, and Esc
// leaves. Alt+C still turns comment mode on (every page has it by default), and a comment written there is kept.
//
// OA_E2E_SHOTS=<folder> saves what the tab shows at each step (inspect-*.png).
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
const shots = screenshots();

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Inspect check</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #f6f6f4; }
  main { margin: 40px auto; width: 640px; }
  .card { position: relative; padding: 24px 32px; background: #fff; border-radius: 12px; }
  h1 { margin: 0 0 12px; font-size: 28px; }
  #save { display: block; width: 160px; height: 40px; }
</style></head>
<body><main>
  <section class="card" id="card">
    <h1>Weekly results</h1>
    <p class="note">Due Friday</p>
    <button id="save" aria-label="Save draft">Save</button>
    <p id="clicks">0</p>
  </section>
</main>
<script>
  let n = 0;
  document.getElementById('save').addEventListener('click', () => { document.getElementById('clicks').textContent = String(++n); });
</script>
</body></html>`;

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

describe('a page in inspect mode', { skip: skip() }, () => {
  const ctx = {};
  const tool = async args => {
    const out = await ctx.daemon.tools.call('Artifact', args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** The page's own frame answers `expression`, or undefined. */
  const inPage = async expression => (await ctx.page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  /**
   * Where the page's element `selector` is in the tab (its centre, or `at` within it as fractions): the page's own
   * rect, plus the offsets of the frames it is in. Each frame up the chain says where its one iframe is.
   */
  async function inTab(selector, at = [0.5, 0.5]) {
    const own = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width * ${at[0]}, y: r.top + r.height * ${at[1]} }; })()`);
    assert.ok(own, `no ${selector} in the page`);
    const frames = await ctx.page.evaluateAll(`${IN_PAGE} ? undefined : (() => { const f = [...document.querySelectorAll('iframe')].find(f => f.getBoundingClientRect().width > 100); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left + f.clientLeft, y: r.top + f.clientTop }; })()`);
    const offsets = frames.filter(v => v && typeof v.x === 'number');
    return { x: own.x + offsets.reduce((s, o) => s + o.x, 0), y: own.y + offsets.reduce((s, o) => s + o.y, 0) };
  }
  const tagText = () => inPage("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block' ? document.querySelector('[data-open-artifacts-hover-tag]').textContent : null");
  const gridShown = () => inPage("[...document.querySelectorAll('[data-open-artifacts-inspect-grid]')].some(g => g.style.display === 'block')");
  async function waitIn(expression, ms = 10000) {
    assert.ok(await ctx.page.waitFor(`${IN_PAGE} && (${expression})`, ms), `not so in the page: ${expression}`);
  }
  /** Focus in the page (a press on its empty margin), then Alt and the letter. */
  async function altKey(letter) {
    const p = await inTab('main', [0.5, 1.6]);
    await ctx.page.click(p.x, p.y);
    await ctx.page.press(letter, { alt: true });
  }

  before(async () => {
    const tmp = tmpDir('page-inspect');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-inspect', workspace };
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Inspect check', open: 'never' });
    ctx.url = made.url;
    await tool({ action: 'publish', url: made.url, files: { 'index.html': PAGE } });
    ctx.id = ctx.daemon.store.require(made.url).id;
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `${IN_PAGE} && !!document.getElementById('save')`, ignore: [/favicon\.ico/] });
   }, { timeout: 120000 });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('Alt+I turns it on: the element under the mouse gets its name, size and distances to its parent', T, async () => {
    await altKey('i');
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'");
    const expected = await inPage(`(() => {
      const r = document.getElementById('save').getBoundingClientRect(), p = document.getElementById('card').getBoundingClientRect();
      const n = v => String(Math.round(v) || 0);
      return 'button "Save draft" · ' + Math.round(r.width) + '×' + Math.round(r.height) + ' · ↑' + n(r.top - p.top) + ' ←' + n(r.left - p.left) + ' →' + n(p.right - r.right) + ' ↓' + n(p.bottom - r.bottom) + ' to parent';
    })()`);
    assert.equal(await tagText(), expected);
    assert.equal(await inPage("[...document.querySelectorAll('[data-open-artifacts-inspect-guide]')].filter(g => g.style.display === 'block').length >= 5"), true, 'the parent outline and the guides');
    await shots(ctx.page, 'inspect-1-hover-button.png');
    const heading = await inTab('h1');
    await ctx.page.hover(heading.x, heading.y);
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.textContent.startsWith('heading \"Weekly results\"')");
    await shots(ctx.page, 'inspect-2-hover-heading.png');
  });

  it("leaves the page's clicks its own", T, async () => {
    const save = await inTab('#save');
    await ctx.page.click(save.x, save.y);
    await waitIn("document.getElementById('clicks').textContent === '1'");
    assert.equal(await inPage("!!document.querySelector('[data-open-artifacts-hover-tag]')"), true);
  });

  it('G shows the layout grid, and a reload comes back inspecting with it', T, async () => {
    await ctx.page.press('g');
    await waitIn("[...document.querySelectorAll('[data-open-artifacts-inspect-grid]')].some(g => g.style.display === 'block')");
    assert.equal(await inPage("[...document.querySelectorAll('[data-open-artifacts-inspect-grid]')].find(g => g.textContent)?.textContent"), '12 columns · 24 px gutter · 24 px margin · 8 px rows · G hides');
    const note = await inTab('#save');
    await ctx.page.hover(note.x, note.y + 2);
    await sleep(200);
    await shots(ctx.page, 'inspect-3-grid.png');
    await inPage('location.reload()');
    await sleep(500);
    await ctx.page.waitFor(`${IN_PAGE} && !!document.getElementById('save')`, 15000);
    await waitIn("[...document.querySelectorAll('[data-open-artifacts-inspect-grid]')].some(g => g.style.display === 'block')");
  });

  it('Esc leaves inspect mode and takes down what it drew', T, async () => {
    const p = await inTab('main', [0.5, 1.6]);
    await ctx.page.click(p.x, p.y);
    await ctx.page.press('Escape');
    await waitIn("![...document.querySelectorAll('[data-open-artifacts-inspect-grid]')].some(g => g.style.display === 'block')");
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    await sleep(300);
    assert.equal(await tagText(), null, 'nothing follows the mouse');
    assert.equal(await gridShown(), false);
  });

  it("Esc with the focus in the frame's shell, outside the page, leaves inspect mode too", T, async () => {
    await altKey('i');
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'");
    // The frame's shell is the document that holds the page's frame (the Shell around it is the tab's top page).
    const focused = await ctx.page.evaluateAll(`!${IN_PAGE} && window !== top ? (() => { document.activeElement?.blur(); window.focus(); return document.hasFocus() && document.activeElement === document.body; })() : undefined`);
    assert.ok(focused.includes(true), "the frame's shell has the focus");
    await ctx.page.press('Escape');
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'none'");
    await ctx.page.hover(save.x, save.y + 3);
    await sleep(300);
    assert.equal(await tagText(), null, 'nothing follows the mouse');
  });

  it("Alt+C still comments: the outline names the element, and a click is the composer's, not the page's", T, async () => {
    await altKey('c');
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y);
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.textContent === 'button \"Save draft\" · ' + Math.round(document.getElementById('save').getBoundingClientRect().width) + '×' + Math.round(document.getElementById('save').getBoundingClientRect().height)");
    // The reload above started the page's own count again.
    const before = await inPage("document.getElementById('clicks').textContent");
    await ctx.page.click(save.x, save.y);
    await sleep(800);
    await shots(ctx.page, 'inspect-4-comment-click.png');
    assert.equal(await inPage("document.getElementById('clicks').textContent"), before, 'the click went to the composer, not the page');
    // This page declares nothing, so its Comments are the default ones: what is written in the composer becomes a
    // thread on that element, and the page's own script is given no `comments`.
    await ctx.page.cdp('Input.insertText', { text: 'Too close to the edge' });
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
    await ctx.page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
    await ctx.page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    const file = path.join(ctx.daemon.store.require(ctx.url).root, 'comments.json');
    for (let i = 0; i < 50 && !fs.existsSync(file); i++) await sleep(100);
    const [thread] = JSON.parse(fs.readFileSync(file, 'utf8')).threads;
    assert.equal(thread.messages[0].text, 'Too close to the edge');
    assert.equal(thread.label, 'button "Save draft"');
    assert.equal(await inPage("window.openArtifacts.use('comments').then(c => String(c))"), 'null');
    await shots(ctx.page, 'inspect-5-comment-kept.png');
  });

  it('comments turned off while comment mode is on: the page gets its clicks back, with nobody reloading the tab', T, async () => {
    // Comment mode is still on from the case above.
    const save = await inTab('#save');
    await ctx.page.hover(save.x, save.y + 2);
    await waitIn("document.querySelector('[data-open-artifacts-hover-tag]')?.style.display === 'block'");
    await inPage('(window.beforeOff = true)');
    await tool({ action: 'publish', url: ctx.url, capabilities: { comments: false } });
    await waitIn("!window.beforeOff && document.readyState === 'complete' && !!document.getElementById('save')", 15000);
    await sleep(1000);
    const again = await inTab('#save');
    await ctx.page.click(again.x, again.y);
    await waitIn("document.getElementById('clicks').textContent === '1'");
    assert.equal(await tagText(), null, 'nothing follows the mouse');
    await altKey('c');
    await ctx.page.click(again.x, again.y);
    await waitIn("document.getElementById('clicks').textContent === '2'");
    await shots(ctx.page, 'inspect-6-comments-off.png');
  });
});
