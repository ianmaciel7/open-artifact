// End-to-end tests, in Chrome, of what shares the page with the Dev panel: the frame's comment views beside it, and the
// Chat pane that closes for it. Both are bundled here from source, so only Chrome is needed, and nothing built.
//
// The comment views are mounted as the frame's shell mounts them, under its own stylesheet, with the room the panel
// takes on the left, on the right or on neither side: the list of names an @ opens is at the @, inside the page's area,
// and the menu and tooltips of a card stay in it too; a pin that is dragged lands at the page's own point.
//
// The Chat pane talks to an API that answers when the test says so. Closed while a message is on its way and opened
// again, it sends it once; a directed reply comes back as the reply it was, and tried again it is the same message; an
// artifact handed over leaves no text behind and opens no Chat over a Dev panel opened meanwhile. A page without a Dev
// panel keeps no draft.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { build } from 'esbuild';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, repoRoot } from './lib/target.mjs';

const T = { timeout: 60000 };
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
const shots = screenshots();

/** Serves `files` (path: [type, body]), and `api` under /api/, on this computer; the page is at `/`. */
async function serve(files, api) {
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (api && pathname.startsWith('/api/')) {
      let body = '';
      for await (const part of req) body += part;
      const { status = 200, json } = await api(pathname, JSON.parse(body || '{}'));
      return res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json ?? {}));
    }
    const file = files[pathname];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': file[0] }).end(file[1]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

async function bundle(contents, resolveDir) {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: path.join(repoRoot, resolveDir), loader: 'tsx' },
    jsx: 'automatic', bundle: true, write: false, outdir: 'out', target: 'es2022', platform: 'browser', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty', '.woff2': 'empty' },
  });
  return outputFiles.find(f => f.path.endsWith('.js')).text;
}

const page = (css, script) => ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title><style>${css}</style></head><body><div id="stage"></div><div id="comments-ui"></div><div id="root"></div><script src="/app.js"></script>${script}</body></html>`];
const WAIT = 5000;

describe('the comment views beside the Dev panel', { skip }, () => {
  const ctx = {};
  const run = expression => ctx.page.evaluate(expression);
  const until = async expression => assert.ok(await ctx.page.waitFor(expression, WAIT), `not so: ${expression}`);
  /** Runs `find` over the views, their shadow roots included; what it finds first. */
  const DEEP = `const deep = (sel, root = document) => { const hit = root.querySelector(sel); if (hit) return hit; for (const el of root.querySelectorAll('*')) { const found = el.shadowRoot && deep(sel, el.shadowRoot); if (found) return found; } return null; };`;
  const rect = selector => run(`(() => { ${DEEP} const el = deep(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
  const shown = selector => until(`(() => { ${DEEP} const el = deep(${JSON.stringify(selector)}); return !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility === 'visible'; })()`);
  const press = async selector => { const r = await rect(selector); await ctx.page.click((r.left + r.right) / 2, (r.top + r.bottom) / 2); };
  const dock = (left, right) => run(`(() => { ui.close(); document.documentElement.style.setProperty('--dock-left', '${left}px'); document.documentElement.style.setProperty('--dock-right', '${right}px'); })()`);
  const inside = (box, left, right, what) => assert.ok(box.left >= left && box.right <= right && box.top >= 0 && box.bottom <= 700, `${what} is at ${JSON.stringify(box)}, not within ${left} to ${right}`);

  before(async () => {
    const app = await bundle("import './main.tsx';", 'packages/server-sdk/src/frame/client/comments-ui');
    const css = fs.readFileSync(path.join(repoRoot, 'packages/server-sdk/src/frame/client/shell.css'), 'utf8');
    ctx.server = await serve({
      '/': page(css, `<script>
        const at = '2026-01-01T00:00:00Z';
        const ui = window.__openArtifactsFrameComments.mount(document.getElementById('comments-ui'), {
          cap: async () => ({}), sendToAgent: async () => ({}), refresh: async () => {}, agent: () => ({ available: true, name: 'Helper', wakesIdle: true }),
          activeChanged() {}, listChanged() {}, modeChanged() {}, composingChanged() {}, reveal() {}, toast() {}, move: (id, to) => { window.moved = { id, ...to }; },
        }, {});
        ui.setMode(true);
        ui.setMovable(true);
        ui.setThreads([{ id: 't1', anchor: { a: 1 }, label: 'Title', resolved: false, agent: null, messages: [{ id: 'm1', author: { kind: 'person', name: 'Ana' }, text: 'Look', at }] }]);
      </script>`),
      '/app.js': ['text/javascript', app],
    });
    ctx.browser = await launch({ width: 1280, height: 700 });
    ctx.page = await ctx.browser.load(ctx.server.origin, { ready: "typeof ui === 'object'", ignore: [/favicon\.ico/] });
    await ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 700, deviceScaleFactor: 1, mobile: false });
  }, { timeout: 120000 });
  after(async () => { try { await ctx.browser?.close(); } finally { await ctx.server?.close(); } });

  for (const [name, left, right] of [['closed', 0, 0], ['on the left', 420, 0], ['on the left, at its widest', 720, 0], ['on the right', 0, 420]]) {
    const end = 1280 - right;
    it(`the panel ${name}: the names an @ opens are at the @, inside the page's area`, T, async () => {
      await dock(left, right);
      // A new comment in the middle of the page's area, then one by its right edge.
      for (const x of [120, end - left - 40]) {
        await run(`(ui.compose({ a: 2 }, { x: ${x}, y: 200 }, 'Title'), true)`);
        await shown('textarea');
        await press('textarea');
        await ctx.page.type('@');
        await shown('[data-mention-list]');
        const [box, list] = [await rect('textarea'), await rect('[data-mention-list]')];
        inside(list, left, end, 'the list');
        // At the @, but for what keeps it 16 px from the edges.
        assert.ok(Math.abs(list.left - box.left) <= 24 || Math.abs(list.right - (end - 16)) <= 1, `the list opens at ${list.left}, the box at ${box.left}`);
        assert.ok(list.top - box.bottom < 40 && box.top - list.bottom < 40, 'just under or over its line');
        if (left === 420) await shots(ctx.page, `beside-mentions-${x}.png`);
        await ctx.page.press('Escape');
        await run('(ui.close(), true)');
      }
    });

    it(`the panel ${name}: a pin dragged is moved to the page's own point under it`, T, async () => {
      await dock(left, right);
      await run("(window.moved = null, ui.setPlaced({ t1: { x: 100, y: 300 } }), true)");
      await shown('[data-comment-pin="t1"]');
      const pin = await rect('[data-comment-pin="t1"]');
      const from = [(pin.left + pin.right) / 2, (pin.top + pin.bottom) / 2];
      inside(pin, left, left + 140, 'the pin');
      await ctx.page.dragMouse(from, [from[0] + 60, from[1] + 40]);
      await until('!!window.moved');
      const { id, x, y } = await run('window.moved');
      assert.equal(id, 't1');
      assert.ok(Math.abs(x - 160) <= 1 && Math.abs(y - 340) <= 1, `moved to ${x}, ${y}`);
    });

    it(`the panel ${name}: a card's menu and tooltips stay in the page's area`, T, async () => {
      await dock(left, right);
      for (const x of [120, end - left - 30]) {
        await run(`(ui.setPlaced({ t1: { x: ${x}, y: 200 } }), ui.openThread('t1', { x: ${x}, y: 200 }))`);
        await shown('[aria-haspopup="menu"]');
        const button = await rect('[aria-haspopup="menu"]');
        inside(button, left, end, 'the card');
        await ctx.page.hover((button.left + button.right) / 2, (button.top + button.bottom) / 2);
        await shown('[data-cds="Tooltip"]');
        inside(await rect('[data-cds="Tooltip"]'), left, end, 'the tooltip');
        await press('[aria-haspopup="menu"]');
        await shown('[role="menu"]');
        const menu = await rect('[role="menu"]');
        inside(menu, left, end, 'the menu');
        assert.ok(menu.left - button.right < 20 && button.left - menu.right < 20 && menu.top - button.bottom < 20, `the menu, at ${JSON.stringify(menu)}, is by its button`);
        if (left === 420) await shots(ctx.page, `beside-menu-${x}.png`);
        await ctx.page.press('Escape');
        await run('(ui.close(), true)');
      }
    });
  }
});

describe('the Chat pane that closes for the Dev panel', { skip }, () => {
  const ctx = {};
  const run = expression => ctx.page.evaluate(expression);
  const until = async expression => assert.ok(await ctx.page.waitFor(expression, WAIT), `not so: ${expression}`);
  const BOX = "document.querySelector('aside form textarea')";
  const value = () => run(`${BOX}.value`);
  const chat = async open => {
    await run(`(useShell.getState().setAskOpen(${open}, { byPerson: true }), true)`);
    await until(`!!document.querySelector('aside') === ${open}`);
  };
  const type = async text => { await until(`document.activeElement === ${BOX}`); await ctx.page.type(text); };
  const named = name => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const click = async name => { await until(`!!${named(name)} && !${named(name)}.disabled`); await run(`(${named(name)}.click(), true)`); };
  /** The calls of `route` (and `action`), once there are `count`. */
  const calls = (route, action) => ctx.calls.filter(c => c.route === route && (!action || c.body.action === action)).map(c => c.body);
  async function reached(route, action, count) {
    for (let i = 0; i < 100 && calls(route, action).length < count; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(calls(route, action).length, count);
  }
  /** Holds the answers to `route` (or its `action`) until the returned function is called with one. */
  function hold(name) {
    let answer;
    ctx.held = { name, answer: new Promise(resolve => (answer = resolve)) };
    return reply => { ctx.held = null; answer(reply); };
  }
  const BOOT = { url: '/a/x', title: 'Fixture', type: 'page', typeTitle: 'Page', root: '', page: null, pageUrl: null, pageKind: null, problem: null, empty: false, prompt: null, agentName: 'Agent', userName: 'Ana', version: '1' };
  const OWNER = { harness: 'dsh', session: 's1', live: true };
  const sent = { json: { status: 'delivered', via: 'channel' } };
  /** A new page showing `boot`, which `owner` has (or no session), with the Chat pane open. */
  async function start(boot, { owner = null, dev = true } = {}) {
    ctx.calls = [];
    ctx.held = null;
    ctx.page = await ctx.browser.load(ctx.server.origin, { ready: "typeof useShell === 'function'", ignore: [/favicon\.ico/, /Failed to load resource/] });
    await run(`(useShell.setState({ boot: ${JSON.stringify({ ...BOOT, id: `art_${++ctx.n}`, ...boot })}, artifact: ${JSON.stringify({ id: `art_${ctx.n}`, owner })}, report: ${dev ? '{ dev: { open: false } }' : '{}'} }), true)`);
    await chat(true);
  }

  before(async () => {
    ctx.n = 0;
    const app = await bundle(`
      import {createRoot} from 'react-dom/client';
      import {AskPane} from './src/shell/components/AskPane.tsx';
      import {useShell} from './src/shell/store.ts';
      window.useShell = useShell;
      const App = () => useShell(s => s.askOpen && s.boot) ? <AskPane/> : null;
      createRoot(document.getElementById('root')).render(<App/>);
    `, 'packages/shell');
    const message = { id: 'm1', thread_id: 't1', reply_to: null, sender_id: 'g1', text: 'A question', sent_at: '2026-01-01T00:00:00Z', receipts: [] };
    const answers = {
      participants: { self: 'me', participants: [{ id: 'me', alias: 'Ana', label: 'Ana' }, { id: 'g1', alias: 'Dot', label: 'Dot' }] },
      history: { items: [message] },
      roster_options: { enabled: true, members: [], candidates: [] },
      send: { status: 'stored' },
      ask: sent.json,
      harnesses: { harnesses: [], sessions: [{ key: 'dsh:s9', harness: 'dsh', session: 's9', label: 'Session nine', live: true }] },
      assign: { artifact: { id: 'x', owner: OWNER } },
      artifact: { artifact: { id: 'x', owner: OWNER } },
    };
    ctx.server = await serve({ '/': page('', ''), '/app.js': ['text/javascript', app] }, async (pathname, body) => {
      const route = pathname.split('.').at(-1);
      ctx.calls.push({ route, body });
      const name = route === 'chat' ? body.action : route;
      if (ctx.held?.name === name) return ctx.held.answer;
      return { json: answers[name] ?? {} };
    });
    ctx.browser = await launch({ width: 1280, height: 800 });
  }, { timeout: 120000 });
  after(async () => { try { await ctx.browser?.close(); } finally { await ctx.server?.close(); } });

  it('closed while a message is on its way and opened again: it is sent once, and leaves the box', T, async () => {
    await start({}, { owner: OWNER });
    const answer = hold('ask');
    await type('Only once');
    await ctx.page.press('Enter');
    await reached('ask', null, 1);
    await chat(false);
    await chat(true);
    await until(`document.activeElement === ${BOX}`);
    await ctx.page.press('Enter');
    await ctx.page.type('x');
    answer(sent);
    await until(`${BOX}.value === ''`);
    await ctx.page.press('Enter');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(calls('ask').map(b => b.text), ['Only once']);
    // Sent while the pane was closed: gone too. Not sent: still there.
    for (const [reply, left] of [[sent, ''], [{ status: 500, json: { error: { message: 'no' } } }, 'Again']]) {
      const later = hold('ask');
      await type('Again');
      await ctx.page.press('Enter');
      await until(`${BOX}.readOnly`);
      await chat(false);
      later(reply);
      await new Promise(r => setTimeout(r, 300));
      await chat(true);
      assert.equal(await value(), left);
    }
  });

  it('a page without a Dev panel: the box is empty when the pane opens again, as before', T, async () => {
    await start({}, { owner: OWNER, dev: false });
    await type('Not kept');
    await chat(false);
    await chat(true);
    assert.equal(await value(), '');
  });

  it('a directed reply comes back as a reply, and tried again after no answer it is the same message', T, async () => {
    await start({ cloud: { user: { id: 'u1', name: 'Ana' }, role: 'owner', appOrigin: '', signInUrl: '', signOutUrl: '' } });
    await click('Responder');
    await type('yes');
    const lost = hold('send');
    await ctx.page.press('Enter');
    await reached('chat', 'send', 1);
    lost({ status: 500, json: {} });
    await until("document.body.textContent.includes('Envio não confirmado')");
    await chat(false);
    await chat(true);
    assert.equal(await value(), '@Dot yes');
    assert.ok(await run("document.body.textContent.includes('Respondendo a uma mensagem')"));
    await click('Enviar para mencionados');
    await reached('chat', 'send', 2);
    const [first, second] = calls('chat', 'send');
    assert.equal(second.reply_to, 'm1');
    assert.equal(second.request_id, first.request_id);
    await until(`${BOX}.value === ''`);
  });

  it('handed over with the pane closed for the Dev panel: the panel stays, and the text sent does not come back', T, async () => {
    await start({});
    await until("!!document.querySelector('[data-testid=assign-button]') && !document.querySelector('[data-testid=assign-button]').disabled");
    await type('For the session');
    const answer = hold('assign');
    await run("(document.querySelector('[data-testid=assign-button]').click(), true)");
    await reached('assign', null, 1);
    await chat(false);
    await run('(useShell.setState({ report: { dev: { open: true } } }), true)');
    answer({ json: { artifact: { id: 'x', owner: OWNER } } });
    await new Promise(r => setTimeout(r, 500));
    assert.equal(await run('useShell.getState().askOpen'), false, 'no Chat over the panel');
    await chat(true);
    assert.equal(await value(), '');
  });
});
