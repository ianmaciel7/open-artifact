// End-to-end tests, in Chrome, of the Dev panel's own cards, and of what shares the page with the panel: the
// frame's comment views beside it, and the Chat pane that closes for it. All are bundled here from source, so only
// Chrome is needed, and nothing built.
//
// The cards are the frame's real shell, on a session and two lists served here: how they fit (each
// width, a narrow window), and what the keyboard and the mouse do to them.
//
// The comment views are mounted as the frame's shell mounts them, under its own stylesheet, with the room the panel
// takes at the right, or none: the list of names an @ opens is at the @, inside the page's area,
// and the menu and tooltips of a card stay in it too; a pin that is dragged lands at the page's own point.
//
// The Chat pane talks to an API that answers when the test says so. Closed while a message is on its way and opened
// again, it sends it once; a directed reply comes back as the reply it was, and tried again it is the same message; an
// artifact handed over leaves no text behind and opens no Chat over a Dev panel opened meanwhile. A page without a Dev
// panel keeps no draft. The two panels have one shape: their heads, cards, fields and buttons measure the same, and the
// Chat's edge sets its width as the Dev panel's does.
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
    if (api && pathname.includes('/api/')) {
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

const read = file => fs.readFileSync(path.join(repoRoot, 'packages', file), 'utf8');
/** The frame's stylesheet as it is served: the shape it shares with the Chat pane, then its own. */
const frameStyles = () => `${read('ui/src/panel.css')}\n${read('server-sdk/src/frame/client/shell.css')}`;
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
  const dock = right => run(`(() => { ui.close(); document.documentElement.style.setProperty('--dock-right', '${right}px'); })()`);
  const inside = (box, right, what) => assert.ok(box.left >= 0 && box.right <= right && box.top >= 0 && box.bottom <= 700, `${what} is at ${JSON.stringify(box)}, not within 0 to ${right}`);

  before(async () => {
    const app = await bundle("import './main.tsx';", 'packages/server-sdk/src/frame/client/comments-ui');
    const css = frameStyles();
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

  for (const [name, right] of [['closed', 0], ['open', 420], ['open, at its widest here', 768]]) {
    const end = 1280 - right;
    it(`the panel ${name}: the names an @ opens are at the @, inside the page's area`, T, async () => {
      await dock(right);
      // A new comment in the middle of the page's area, then one by its right edge.
      for (const x of [120, end - 40]) {
        await run(`(ui.compose({ a: 2 }, { x: ${x}, y: 200 }, 'Title'), true)`);
        await shown('textarea');
        await press('textarea');
        await ctx.page.type('@');
        await shown('[data-mention-list]');
        const [box, list] = [await rect('textarea'), await rect('[data-mention-list]')];
        inside(list, end, 'the list');
        // At the @, but for what keeps it 16 px from the edges.
        assert.ok(Math.abs(list.left - box.left) <= 24 || Math.abs(list.right - (end - 16)) <= 1, `the list opens at ${list.left}, the box at ${box.left}`);
        assert.ok(list.top - box.bottom < 40 && box.top - list.bottom < 40, 'just under or over its line');
        if (right === 420) await shots(ctx.page, `beside-mentions-${x}.png`);
        await ctx.page.press('Escape');
        await run('(ui.close(), true)');
      }
    });

    it(`the panel ${name}: a pin dragged is moved to the page's own point under it`, T, async () => {
      await dock(right);
      await run("(window.moved = null, ui.setPlaced({ t1: { x: 100, y: 300 } }), true)");
      await shown('[data-comment-pin="t1"]');
      const pin = await rect('[data-comment-pin="t1"]');
      const from = [(pin.left + pin.right) / 2, (pin.top + pin.bottom) / 2];
      inside(pin, 140, 'the pin');
      await ctx.page.dragMouse(from, [from[0] + 60, from[1] + 40]);
      await until('!!window.moved');
      const { id, x, y } = await run('window.moved');
      assert.equal(id, 't1');
      assert.ok(Math.abs(x - 160) <= 1 && Math.abs(y - 340) <= 1, `moved to ${x}, ${y}`);
    });

    it(`the panel ${name}: a card's menu and tooltips stay in the page's area`, T, async () => {
      await dock(right);
      for (const x of [120, end - 30]) {
        await run(`(ui.setPlaced({ t1: { x: ${x}, y: 200 } }), ui.openThread('t1', { x: ${x}, y: 200 }))`);
        await shown('[aria-haspopup="menu"]');
        const button = await rect('[aria-haspopup="menu"]');
        inside(button, end, 'the card');
        await ctx.page.hover((button.left + button.right) / 2, (button.top + button.bottom) / 2);
        await shown('[data-cds="Tooltip"]');
        inside(await rect('[data-cds="Tooltip"]'), end, 'the tooltip');
        await press('[aria-haspopup="menu"]');
        await shown('[role="menu"]');
        const menu = await rect('[role="menu"]');
        inside(menu, end, 'the menu');
        assert.ok(menu.left - button.right < 20 && button.left - menu.right < 20 && menu.top - button.bottom < 20, `the menu, at ${JSON.stringify(menu)}, is by its button`);
        if (right === 420) await shots(ctx.page, `beside-menu-${x}.png`);
        await ctx.page.press('Escape');
        await run('(ui.close(), true)');
      }
    });
  }
});

describe('the cards of the Dev panel', { skip }, () => {
  const ctx = {};
  const run = expression => ctx.page.evaluate(expression);
  const until = async expression => assert.ok(await ctx.page.waitFor(expression, 10000), `not so: ${expression}`);
  const press = async selector => {
    const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()`);
    await ctx.page.click(at.x, at.y);
  };
  const focus = () => run("(e => e.dataset.devKey ?? e.id)(document.activeElement)");
  const windowIs = async (width, height = 800) => {
    await ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width}`);
  };
  const scheme = value => ctx.page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  const open = async () => {
    await run('localStorage.clear(), window.before = true');
    await ctx.page.cdp('Page.reload');
    await until("!window.before && !!document.getElementById('devOpen')");
    await run("document.getElementById('devOpen').click()");
    await until(`document.querySelectorAll('.dev-ask').length === ${ctx.asks.length} && document.querySelectorAll('.dev-waits .dev-card').length === 1`);
  };
  /** What of the panel is out of it, or of its body's width: nothing should be. */
  const OUT = `(() => {
    const p = document.getElementById('devPanel').getBoundingClientRect();
    const body = document.getElementById('devBody');
    const out = [...document.querySelectorAll('#devPanel button, #devPanel textarea, #devPanel h3, #devPanel p, #devPanel li, .dev-conf')]
      .filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.left < p.left - 0.5 || r.right > p.right + 0.5); }).map(el => el.id || el.className || el.textContent);
    if (body.scrollWidth > body.clientWidth) out.push('the body scrolls sideways');
    return out;
  })()`;

  before(async () => {
    const { outputFiles } = await build({ entryPoints: [path.join(repoRoot, 'packages/server-sdk/src/frame/client/shell.ts')], write: false, target: 'es2022', logLevel: 'silent' });
    const source = name => fs.readFileSync(path.join(repoRoot, 'packages/server-sdk/src/frame/client', name), 'utf8');
    const long = 'Uma resposta bem mais comprida, que precisa quebrar em mais de uma linha dentro do cartão sem sair dele';
    ctx.reset = () => {
      ctx.answers = [];
      ctx.asks = [
        { id: 'q1', order: 1, q: 'Como a lista deve abrir?', why: 'Na tela pequena ela esconde parte da tabela.', options: ['Aberta', 'Fechada', 'Como ficou'], rec: 2, conf: 'certo', sha256: '1' },
        { id: 'q2', order: 2, q: 'Qual gráfico usar?', why: '', options: [long, 'Linhas'], rec: 0, conf: 'provavel', sha256: '2' },
        { id: 'r1', order: 3, kind: 'recado', q: 'Troquei os nomes das abas por ícones.', why: 'Dá para desfazer.', options: [], rec: null, conf: null, sha256: '3' },
        { id: 'q3', order: 4, q: 'UmaPalavraSemNenhumEspaçoQueNãoCabeNaLarguraMenorDoPainelENãoPodeSairDele', why: '', options: [], rec: null, conf: 'chute', sha256: '4' },
      ];
    };
    ctx.reset();
    const card = (status, n) => ({ id: `${status}${n}`, order: n, status, title: `Trabalho ${n}`, detail: 'Detalhe.', who: 'agente', updatedAt: null });
    const cards = [card('voce', 1), card('fazendo', 1), card('fila', 1), card('fila', 2), ...[1, 2, 3, 4, 5, 6].map(n => card('feito', n))];
    const files = {
      '/f/art_x/': ['text/html', source('shell.html')], '/f/art_x/shell.css': ['text/css', frameStyles()],
      '/f/art_x/shell.js': ['text/javascript', outputFiles[0].text], '/f/art_x/comments.css': ['text/css', ''], '/f/art_x/comments.js': ['text/javascript', ''],
    };
    ctx.server = await serve(files, async (pathname, body) => {
      const name = pathname.split('/api/frame/')[1];
      if (name === 'session') return { json: {
        id: 'art_x', title: 'Fixture', key: null, ver: 'v1', contract: '0.2.92', contentOrigin: ctx.server.origin, shellOrigin: ctx.server.origin, brokerGen: 1, grants: [], stubs: {}, configs: {},
        capabilities: {}, flags: {}, readyTimeoutS: 600, me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' }, comments: { available: false, count: 0 }, agent: { available: false, name: null }, dev: { duvidas: true },
      } };
      if (name === 'dev/duvidas') return { json: { items: ctx.asks, total: ctx.asks.length, documents: 9 } };
      if (name === 'dev/andamento') return { json: { items: cards, total: cards.length, counts: { voce: 1, fazendo: 1, fila: 2, feito: 6 }, documents: cards.length, read: null } };
      if (name === 'dev/notes') return { json: { open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: true } };
      if (name === 'dev/duvidas/answer') {
        ctx.answers.push({ ...body, at: Date.now() });
        ctx.asks = ctx.asks.filter(a => a.id !== body.id);
        return { json: { id: body.id, answeredAt: 1 } };
      }
      return { status: 404, json: { error: { code: 'not_found', message: name } } };
    });
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.page = await ctx.browser.load(`${ctx.server.origin}/f/art_x/`, { ready: "!!document.getElementById('devOpen')", ignore: [/favicon\.ico/, /WebSocket/, /Failed to load resource/] });
  });
  after(async () => { try { await ctx.browser?.close(); } finally { await ctx.server?.close(); } });

  it('the ready answers are side by side, the recommended one does not look chosen, and the reason is folded', T, async () => {
    await windowIs(1280);
    await scheme('light');
    await open();
    const tops = await run("[...document.querySelectorAll('.dev-ask')[0].querySelectorAll('.dev-pick')].map(b => Math.round(b.getBoundingClientRect().top))");
    assert.equal(new Set(tops.slice(0, 2)).size, 1, 'the first two share a line');
    const looks = await run("[...document.querySelectorAll('.dev-ask')[0].querySelectorAll('.dev-pick')].map(b => { const s = getComputedStyle(b); return [s.backgroundColor, s.borderColor, s.borderWidth, s.color].join(); })");
    assert.equal(new Set(looks).size, 1, 'the recommended one has the look of the others');
    assert.equal(await run("document.querySelector('.dev-ask .dev-opts .rec small').textContent"), 'recomendo');
    assert.equal(await run("document.querySelector('.dev-why').getBoundingClientRect().height"), 0);
    // The certainty is above the answers.
    assert.ok(await run("document.querySelector('.dev-conf').getBoundingClientRect().bottom <= document.querySelector('.dev-opts').getBoundingClientRect().top"));
    await shots(ctx.page, 'dev-cards-1.png');
    await press('.dev-toggle');
    assert.ok(await run("document.querySelector('.dev-why').getBoundingClientRect().height > 0"));
    await shots(ctx.page, 'dev-cards-2-open.png');
  });

  it('nothing leaves the panel: from the least width to the most, with a reason open and an answer waiting; the text follows the width', T, async () => {
    await run("document.getElementById('devEdge').focus()");
    await ctx.page.press('Home');
    await press('.dev-ask:nth-child(2) .dev-pick');
    const sizes = [];
    const tops = [];
    for (const width of [320, 416, 560, 768]) {
      // The arrows take 24 px each: from the least width, up to this one.
      await run("document.getElementById('devEdge').focus()");
      while (await run("document.getElementById('devPanel').getBoundingClientRect().width") < width) await ctx.page.press('ArrowLeft');
      assert.equal(await run("document.getElementById('devPanel').getBoundingClientRect().width"), width);
      sizes.push(Math.round(10 * parseFloat(await run("getComputedStyle(document.getElementById('devBody')).fontSize"))) / 10);
      assert.deepEqual(await run(OUT), [], `${width} px wide`);
      tops.push(await run("Math.round(document.getElementById('devBody').getBoundingClientRect().top)"));
      assert.ok(await run("Math.min(...[...document.querySelectorAll('.dev-toggle')].map(b => b.getBoundingClientRect().height)) >= 24"), 'big enough to press');
      await shots(ctx.page, `dev-cards-3-width-${width}.png`);
    }
    assert.deepEqual(sizes, [13, 13, 13.9, 15]);
    assert.ok(tops.at(-1) <= 280, `what stays above the list leaves it most of the window: ${tops}`);
    await press('.dev-ask:nth-child(2) .dev-wait button');
    assert.deepEqual(ctx.answers, []);
  });

  it('a narrow window: the cards take its width, and nothing leaves it', T, async () => {
    for (const width of [500, 320]) {
      await windowIs(width);
      await until(`document.getElementById('devPanel').getBoundingClientRect().width === ${width}`);
      assert.deepEqual(await run(OUT), [], String(width));
      await shots(ctx.page, `dev-cards-4-narrow-${width}.png`);
    }
    await windowIs(1280);
  });

  it('what waits for the person is under the questions and counted with them, and the work has its own tab', T, async () => {
    await open();
    assert.equal(await run("document.querySelectorAll('.dev-count').length"), 0);
    assert.deepEqual(await run("[...document.querySelectorAll('.dev-tab')].map(b => b.textContent)"), ['Para você 5', 'Comentários', 'Andamento', 'Plano']);
    assert.deepEqual(await run("[...document.querySelectorAll('.dev-group h3')].map(h => h.textContent)"), ['Esperando você (1)']);
    assert.ok(await run("document.querySelector('.dev-waits').getBoundingClientRect().top >= document.querySelector('.dev-list').getBoundingClientRect().bottom"), 'under the questions');
    await press('.dev-waits .dev-card');
    assert.deepEqual(await run(OUT), []);
    await shots(ctx.page, 'dev-cards-5-waits.png');
    await press('#devTab-andamento');
    await until("document.querySelectorAll('.dev-group').length === 4");
    assert.equal(await run('document.scrollingElement.scrollTop'), 0, 'only the list scrolled');
    const heads = () => run("[...document.querySelectorAll('.dev-group h3')].map(h => h.textContent)");
    assert.deepEqual(await heads(), ['Esperando você (1)', 'Fazendo (1)', 'Na fila (2)', 'Feito (6)']);
    assert.equal(await run("[...document.querySelectorAll('.dev-group')].at(-1).querySelectorAll('.dev-card').length"), 0, 'what is done is folded');
    assert.equal(await run("[...document.querySelectorAll('.dev-detail')].filter(d => d.getClientRects().length).length"), 0, 'and so is every text');
    // Pressed beside its title, a card opens; on its text it stays open.
    await press('.dev-group:nth-child(2) .dev-meta');
    assert.equal(await run("document.querySelector('.dev-group:nth-child(2) .dev-detail').getClientRects().length"), 1);
    await press('.dev-group:nth-child(2) .dev-detail');
    assert.equal(await run("document.querySelector('.dev-group:nth-child(2) .dev-detail').getClientRects().length"), 1);
    await press('.dev-group:nth-child(2) .dev-fold');
    assert.equal(await run("document.querySelector('.dev-group:nth-child(2) .dev-detail').getClientRects().length"), 0);
    await shots(ctx.page, 'dev-cards-5-work.png');
    // A wide window has room for the four columns, once the panel is made wide.
    await windowIs(1600);
    await run("document.getElementById('devEdge').focus()");
    await ctx.page.press('End');
    await until("!!document.querySelector('.dev-board')");
    assert.deepEqual(await heads(), ['Na fila (2)', 'Fazendo (1)', 'Esperando você (1)', 'Feito (6)']);
    const lefts = await run("[...document.querySelectorAll('.dev-group')].map(g => { const r = g.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })");
    assert.equal(new Set(lefts.map(([, top]) => top)).size, 1, 'side by side');
    assert.ok(lefts.every(([left], i) => !i || left > lefts[i - 1][0]), 'in that order');
    assert.equal(await run("[...document.querySelectorAll('.dev-group')].at(-1).querySelectorAll('.dev-card').length"), 5, 'the last five done');
    assert.deepEqual(await run(OUT), []);
    await shots(ctx.page, 'dev-cards-5-work-wide.png');
    await windowIs(1280);
    await until("!document.querySelector('.dev-board')");
    await run("document.getElementById('devEdge').dispatchEvent(new MouseEvent('dblclick'))");
    await press('#devClose');
    assert.equal(await run("document.getElementById('devOpen').textContent"), 'Dev 5', 'the button says it too');
    await run("document.getElementById('devOpen').click()");
    await press('#devTab-voce');
    await until("document.querySelectorAll('.dev-ask').length === 4");
    await run("document.querySelector('.dev-ask').focus()");
  });

  it('by keyboard: a number chooses, Tab reaches Desfazer, and it takes the answer back', T, async () => {
    for (const type of ['keyDown', 'keyUp']) await ctx.page.cdp('Input.dispatchKeyEvent', { type, key: '1', code: 'Digit1', windowsVirtualKeyCode: 49 });
    assert.equal(await run("document.querySelector('.dev-pick').getAttribute('aria-pressed')"), 'true');
    await run("document.querySelector('.dev-ask:first-child .dev-opts li:last-child .dev-pick').focus()");
    await ctx.page.press('Tab');
    assert.equal(await focus(), 'cancel:q1');
    await shots(ctx.page, 'dev-cards-6-waiting.png');
    await ctx.page.press('Enter');
    assert.equal(await focus(), 'pick:0:q1');
    assert.equal(await run("document.querySelector('.dev-wait button').getBoundingClientRect().width"), 0);
    await new Promise(resolve => setTimeout(resolve, 4500));
    assert.deepEqual(ctx.answers, [], 'nothing was sent');
  });

  it('left alone it goes after four seconds, and the next card has the focus', T, async () => {
    const chosen = Date.now();
    await press('.dev-ask:first-child .dev-opts li:nth-child(2) .dev-pick');
    await until("document.querySelectorAll('.dev-ask').length === 3");
    assert.deepEqual(ctx.answers.map(({ at, ...a }) => a), [{ id: 'q1', answer: 'Fechada', if_match: '1' }]);
    assert.ok(ctx.answers[0].at - chosen >= 3900, `it waited ${ctx.answers[0].at - chosen} ms`);
    assert.equal(await focus(), 'card:q2');
    assert.equal(await run("document.querySelector('#devTab-voce .dev-tab-n').textContent"), '4');
  });

  it('a second answer chosen right after the first is sent too, with nothing more to press', T, async () => {
    ctx.reset();
    await open();
    await press('.dev-ask:nth-child(1) .dev-pick');
    await new Promise(resolve => setTimeout(resolve, 1500));
    await press('.dev-ask:nth-child(2) .dev-opts li:nth-child(2) .dev-pick');
    await until("document.querySelectorAll('.dev-ask').length === 3");
    assert.equal(await run("document.querySelector('.dev-wait').innerText.replace(/\\s+/g, ' ')"), 'Enviando “Linhas”… Desfazer');
    assert.equal(await run("document.querySelector('.dev-said').textContent"), '');
    await shots(ctx.page, 'dev-cards-9-second.png');
    await until("document.querySelectorAll('.dev-ask').length === 2");
    assert.deepEqual(ctx.answers.map(a => a.answer), ['Aberta', 'Linhas']);
  });

  it('closed, or scrolled away, before it goes: nothing is sent, the choice is there, and it goes when sent on purpose', T, async () => {
    ctx.reset();
    await open();
    await press('.dev-ask:first-child .dev-pick');
    await ctx.page.press('Escape');
    await until("document.getElementById('devPanel').hidden");
    await new Promise(resolve => setTimeout(resolve, 4300));
    await run("document.getElementById('devOpen').click()");
    await until("document.querySelectorAll('.dev-ask').length === 4");
    assert.equal(await run("document.querySelector('.dev-said').textContent"), '“Aberta” não foi enviada: o painel foi fechado antes.');
    assert.equal(await run("document.querySelector('.dev-pick').getAttribute('aria-pressed')"), 'true');
    await shots(ctx.page, 'dev-cards-8-not-sent.png');
    // The same with the card out of view: the list is longer than a low window.
    await press('.dev-ask:first-child .dev-opts li:nth-child(2) .dev-pick');
    await windowIs(1280, 420);
    await run("document.getElementById('devBody').scrollTop = 9999");
    await until("document.querySelector('.dev-said').textContent.includes('saiu da tela')");
    await windowIs(1280);
    assert.deepEqual(ctx.answers, []);
    await run("document.getElementById('devBody').scrollTop = 0");
    await press('.dev-ask:first-child .dev-wait button:last-child');
    await until("document.querySelectorAll('.dev-ask').length === 3");
    assert.deepEqual(ctx.answers.map(a => a.answer), ['Fechada']);
  });

  it('by keyboard it waits while the focus is in the card, and goes once the focus has left it', T, async () => {
    ctx.reset();
    await open();
    await run("document.querySelector('.dev-pick').focus()");
    await ctx.page.press('Tab');
    await ctx.page.press('Enter');
    assert.equal(await run("document.querySelector('.dev-wait span').textContent"), '“Fechada” será enviada quando você sair deste cartão.');
    for (let i = 0; i < 2; i++) await ctx.page.press('Tab');
    assert.equal(await focus(), 'cancel:q1');
    await new Promise(resolve => setTimeout(resolve, 4600));
    assert.deepEqual(ctx.answers, [], 'four seconds passed with the focus on Desfazer');
    for (let i = 0; i < 4; i++) await ctx.page.press('Tab');
    assert.equal(await run("document.querySelector('.dev-ask').contains(document.activeElement)"), false);
    const left = Date.now();
    await until("document.querySelectorAll('.dev-ask').length === 3");
    assert.ok(ctx.answers[0].at - left >= 3800, `it waited ${ctx.answers[0].at - left} ms more`);
  });

  it('the answer chosen has enough contrast, light and dark', T, async () => {
    for (const value of ['light', 'dark']) {
      ctx.reset();
      await scheme(value);
      await open();
      await press('.dev-pick');
      const ratio = await run(`(() => {
        const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const over = (...colours) => { for (const x of colours) { c.fillStyle = x; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = rgb => rgb.map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const s = getComputedStyle(document.querySelector('.dev-pick')), panel = getComputedStyle(document.getElementById('devPanel')).backgroundColor;
        const [a, b] = [light(over(panel, s.backgroundColor)), light(over(panel, s.backgroundColor, s.color))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      })()`);
      assert.ok(ratio >= 4.5, `${value}: ${ratio}`);
      await press('.dev-ask:first-child .dev-wait button');
    }
  });

  it('dark: the same cards on the Shell’s dark colours', T, async () => {
    ctx.reset();
    await scheme('dark');
    await open();
    assert.equal(await run("getComputedStyle(document.getElementById('devPanel')).backgroundColor"), 'rgb(36, 36, 35)');
    await shots(ctx.page, 'dev-cards-7-dark.png');
  });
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
  async function start(boot, { owner = null, dev = true, at = '/' } = {}) {
    ctx.calls = [];
    ctx.held = null;
    ctx.page = await ctx.browser.load(ctx.server.origin + at, { ready: "typeof useShell === 'function'", ignore: [/favicon\.ico/, /Failed to load resource/] });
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
    // The panes' own styles, without the utilities the build makes.
    const styles = `${read('ui/src/styles.css')}\n${read('ui/src/panel.css')}\n${read('shell/src/styles.css')}`.replace(/^@(import|source) .*$/gm, '');
    const styled = `${styles} * { box-sizing: border-box } #root { display: flex; justify-content: flex-end } button { font: inherit; border: 0 }`;
    // The Dev panel's parts, under the frame's stylesheet, to measure against.
    const parts = `<aside class="dev-panel" style="height:600px"><div class="dev-head"><h2>Dev</h2></div><p class="dev-note">x</p><div class="dev-body"><p class="dev-state">x</p><ol class="dev-list"><li class="dev-ask"><p class="dev-kind">x</p>x<div class="dev-answer"><textarea rows="1" placeholder="x"></textarea><button class="dev-send">x</button></div></li></ol></div></aside>`;
    ctx.server = await serve({ '/': page('', ''), '/styled': page(styled, ''), '/dev': ['text/html', `<!doctype html><meta charset="utf-8"><style>${frameStyles()}</style>${parts}`], '/app.js': ['text/javascript', app] }, async (pathname, body) => {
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

  /** What of an element makes the panels look alike. */
  const LOOK = "(sel => { const s = getComputedStyle(document.querySelector(sel)); return ['fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'minHeight', 'padding', 'gap', 'borderRadius', 'borderTopWidth', 'borderBottomWidth', 'borderBottomColor', 'boxSizing'].map(k => k + ': ' + s[k]).join('; '); })";
  /** Not from the shared sheet: the button's are the kit's utilities, and a flex item's least height is the page's doing. */
  const KITS = [['panel', 'minHeight'], ...['fontWeight', 'lineHeight', 'gap', 'borderRadius'].map(k => ['send', k])];
  const width = () => run("document.querySelector('aside').getBoundingClientRect().width");
  const REPLY = [{ text: 'Uma mensagem', at: '2026-01-01T00:00:00Z', delivery: 'delivered', settled: 'done', reply: 'Uma resposta', repliedAt: '2026-01-01T00:01:00Z' }];

  it('has the shape of the Dev panel: head, strip, cards, field, button and empty line measure the same, light and dark', T, async () => {
    const looks = {};
    const read = async (name, prefix) => {
      for (const scheme of ['light', 'dark']) {
        await ctx.page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        looks[name] = { ...looks[name], [scheme]: {} };
        for (const part of ['panel', 'head', 'head h2', 'note', 'body', 'list', 'kind', 'answer', 'answer textarea', 'send']) looks[name][scheme][part] = (await run(`${LOOK}('.${prefix}-${part}')`)).split('; ').filter((it) => !KITS.some(([of, k]) => of === part && it.startsWith(k + ':'))).join('; ');
      }
    };
    await start({}, { owner: OWNER, at: '/styled' });
    assert.equal(await run("document.querySelector('.chat-state').textContent"), 'No messages yet.');
    assert.equal(await run("document.querySelectorAll('aside ol > li').length"), 0, 'the empty line is no message');
    await ctx.page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    const empty = await run(`${LOOK}('.chat-state')`);
    await run(`(useShell.setState({ sent: ${JSON.stringify(REPLY)} }), document.activeElement.blur(), true)`);
    await until("document.querySelectorAll('.chat-card').length === 2 && !document.querySelector('.chat-state')");
    assert.deepEqual(await run("[...document.querySelectorAll('.chat-kind')].map(p => p.textContent.split(' · ')[0])"), ['You', 'Agent'], 'each card says whose it is');
    assert.equal(await run("document.querySelector('aside h2').textContent"), 'Chat');
    assert.equal(await run("document.querySelector('aside').getAttribute('aria-label')"), 'Chat with Agent');
    await until("(document.querySelector('.chat-send').disabled = false, true)");
    await read('chat', 'chat');
    const card = await run(`${LOOK}('.chat-card')`);
    ctx.page = await ctx.browser.load(`${ctx.server.origin}/dev`, { ready: "!!document.querySelector('.dev-send')", ignore: [/favicon\.ico/] });
    await read('dev', 'dev');
    assert.deepEqual(looks.chat, looks.dev);
    assert.equal(card, await run(`${LOOK}('.dev-ask')`));
    await ctx.page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    assert.equal(empty, await run(`${LOOK}('.dev-state')`));
  });

  it('its edge sets its width, by mouse and by keyboard, and the width is there when it opens again', T, async () => {
    await start({}, { owner: OWNER, at: '/styled' });
    const EDGE = "document.querySelector('[role=separator]')";
    const now = async () => [await width(), Number(await run(`${EDGE}.getAttribute('aria-valuenow')`))];
    assert.deepEqual(await now(), [420, 420]);
    assert.equal(await run(`${EDGE}.getAttribute('aria-label') + ' ' + (document.getElementById(${EDGE}.getAttribute('aria-controls')) === document.querySelector('aside'))`), 'Chat width true');
    const at = await run(`(() => { const r = ${EDGE}.getBoundingClientRect(); return [r.x + 4, r.y + 100]; })()`);
    await ctx.page.dragMouse(at, [at[0] - 100, at[1] + 20]);
    await until("document.querySelector('aside').getBoundingClientRect().width === 520");
    assert.equal(await run("!!document.querySelector('[data-drag-cover]')"), false, 'nothing is left over the page');
    await chat(false);
    await chat(true);
    assert.deepEqual(await now(), [520, 520]);
    await run(`(${EDGE}.focus(), true)`);
    for (const [key, to] of [['ArrowLeft', 544], ['ArrowRight', 520], ['Home', 320], ['End', Math.min(1200, Math.floor(await run('innerWidth') * 0.6))]]) {
      await ctx.page.press(key);
      await until(`document.querySelector('aside').getBoundingClientRect().width === ${to}`);
    }
    await run(`(${EDGE}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true)`);
    await until("document.querySelector('aside').getBoundingClientRect().width === 420");
    // On a narrow window it takes all of it, and there is no edge to move.
    await ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width: 600, height: 800, deviceScaleFactor: 1, mobile: false });
    await until(`document.querySelector('aside').getBoundingClientRect().width === 600 && !${EDGE}`);
  });

  it('nothing leaves it at its least width: a message, the longest send button, and the picker of who gets it', T, async () => {
    const OUT = "[...document.querySelectorAll('aside button, aside textarea, aside select, aside li, aside p')].filter(el => { const r = el.getBoundingClientRect(), p = document.querySelector('aside').getBoundingClientRect(); return r.width && (r.left < p.left - 0.5 || r.right > p.right + 0.5); }).map(el => el.outerHTML.slice(0, 120))";
    const least = async () => { await run("(document.querySelector('[role=separator]').focus(), true)"); await ctx.page.press('Home'); await until("document.querySelector('aside').getBoundingClientRect().width === 320"); };
    await start({}, { owner: { ...OWNER, wakeMode: 'draft' }, at: '/styled' });
    await run(`(useShell.setState({ sent: [{ ...${JSON.stringify(REPLY[0])}, text: 'UmaPalavraSemNenhumEspaço'.repeat(6) }] }), true)`);
    await least();
    await shots(ctx.page, 'chat-least-draft.png');
    assert.deepEqual(await run(OUT), []);
    await start({}, { at: '/styled' });
    await until("!!document.querySelector('[data-testid=assign-button]')");
    await least();
    await shots(ctx.page, 'chat-least-picker.png');
    assert.deepEqual(await run(OUT), []);
    await start({ cloud: { user: { id: 'u1', name: 'Ana' }, role: 'owner', appOrigin: '', signInUrl: '', signOutUrl: '' } }, { at: '/styled' });
    await click('Responder');
    await least();
    await shots(ctx.page, 'chat-least-directed.png');
    assert.deepEqual(await run(OUT), []);
  });
});

// Actual shell in Chrome, with synthetic identity/session responses only.
// This proves UI exclusion, not hosted ACL or token authorization.
describe('the draft preview control is absent outside a trusted local owner Page', { skip }, () => {
  let server, browser;
  let mode = 'hosted';
  before(async () => {
    const { outputFiles } = await build({ entryPoints: [path.join(repoRoot, 'packages/server-sdk/src/frame/client/shell.ts')], write: false, target: 'es2022', logLevel: 'silent' });
    const source = name => fs.readFileSync(path.join(repoRoot, 'packages/server-sdk/src/frame/client', name), 'utf8');
    const files = {
      '/f/art_x/': ['text/html', source('shell.html')], '/f/art_x/shell.css': ['text/css', source('shell.css')],
      '/f/art_x/shell.js': ['text/javascript', outputFiles[0].text], '/f/art_x/comments.css': ['text/css', ''], '/f/art_x/comments.js': ['text/javascript', ''],
      '/_f/v1/': ['text/html', '<!doctype html><p>Fixture</p>'],
    };
    server = await serve(files, async pathname => {
      const name = pathname.split('/api/frame/')[1];
      if (name === 'session') return { json: {
        id: 'art_x', title: 'Fixture', key: 'page', ver: 'v1', contract: '0.2.92',
        contentOrigin: server.origin, shellOrigin: mode === 'hosted-origin' ? 'https://site.example.invalid' : server.origin,
        brokerGen: 1, grants: [], stubs: {}, configs: {}, capabilities: {}, flags: {}, readyTimeoutS: 600,
        me: { id: mode === 'hosted' ? 'site-owner' : 'local', isOwner: mode !== 'viewer', canEdit: mode !== 'viewer', name: 'Fixture', avatarUrl: null, color: '#000' },
        comments: { available: false, count: 0 }, agent: { available: false, name: null }, dev: { duvidas: true },
        ...(mode === 'snapshot' ? { snapshot: true, events: false } : {}),
        ...(mode === 'restricted' ? { sandbox: 'allow-scripts allow-same-origin' } : {}),
      } };
      if (name === 'dev/duvidas') return { json: { items: [], total: 0, documents: 0 } };
      if (name === 'dev/andamento') return { json: { items: [], total: 0, counts: { voce: 0, fazendo: 0, fila: 0, feito: 0 }, documents: 0, read: null } };
      if (name === 'dev/notes') return { json: { open: [], history: [], total: { open: 0, history: 0 }, write: 'yes', photos: false } };
      return { status: 404, json: { error: { code: 'not_found', message: name } } };
    });
    browser = await launch({ width: 1280, height: 800 });
  });
  after(async () => { try { await browser?.close(); } finally { await server?.close(); } });
  for (const state of ['hosted', 'hosted-origin', 'snapshot', 'viewer', 'restricted']) {
    it(`does not expose a draft action for ${state}`, T, async () => {
      mode = state;
      const page = await browser.load(`${server.origin}/f/art_x/`, { ready: "window === top && !!document.querySelector('#stage iframe')", ignore: [/favicon\.ico/, /WebSocket/, /Failed to load resource/] });
      try {
        if (state !== 'snapshot') {
          assert.ok(await page.waitFor("window === top && !!document.getElementById('devDraft')", WAIT));
          assert.equal(await page.evaluate("document.getElementById('devDraft').hidden"), true);
        } else {
          assert.equal(await page.evaluate("!!document.getElementById('devDraft')"), false);
        }
        assert.equal(await page.evaluate("!!document.querySelector('dialog')"), false);
      } finally { await page.close(); }
    });
  }
});
