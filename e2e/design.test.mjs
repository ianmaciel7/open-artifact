// End-to-end tests of the design type: the shared main path (lib/editor.mjs), plus what only a design has: boards
// in canvas.json, pages, image notes, the "Ask agent to fix" button on a board that throws, and an unreadable
// canvas.json the editor must leave alone.
//
import assert from 'node:assert/strict';
import { screenshots } from './lib/browser.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { buttonNamed, checkFoldCard, clickOn, editorSuite, middleOf, publish, safariPinch, startWait, textIn, typeInto } from './lib/editor.mjs';
import { blockFont } from './lib/font.mjs';
import { zipNames } from './lib/downloads.mjs';
import { png, until } from './lib/http.mjs';
import { copyFixture, fixtures, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
// The cases in Chrome run in three parts side by side: this file is part 1, and design-2.test.mjs and
// design-3.test.mjs import it as `design.test.mjs?part=2` and `?part=3` (see editorSuite in lib/editor.mjs).
const PART = { index: Number(new URL(import.meta.url).searchParams.get('part') ?? 1), of: 3 };
const BOARD = 'project/Main.dc.html';
const shots = screenshots();
const canvasOf = root => JSON.parse(fs.readFileSync(path.join(root, 'project', 'canvas.json'), 'utf8'));
/**
 * Ctrl+wheel from zoom `from` to `to` at (x, y): one wheel event zooms by exp(-deltaY × 0.01), at most 1.25× (zooming
 * out, its inverse), so a long way takes several.
 */
async function ctrlWheelZoom(page, from, to, x = 720, y = 450) {
  const total = Math.log(from / to) / 0.01;
  const steps = Math.max(1, Math.ceil(Math.abs(Math.log(from / to)) / Math.log(1.2)));
  for (let i = 0; i < steps; i++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: total / steps, modifiers: 2 });
}

/** An artboard title's control: problem, tweaks, expand, export or play (the PLAY menu, or EDIT / STOP while it plays). */
const titleAction = (file, action) => `document.querySelector('[data-board-title="${file}"] [data-board-action="${action}"]')`;
/** The artboard's EDIT (or STOP) control: shown while it plays. */
const playingShown = file => `(${titleAction(file, 'play')})?.textContent.trim().match(/^(Edit|Stop)$/) != null`;
/** Opens the artboard title's PLAY menu and picks `item` ('Play on canvas' or 'Play full screen'). */
async function playFromTitle(page, file, item = 'Play on canvas') {
  await page.evaluate(`${titleAction(file, 'play')}.click()`);
  const row = `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === ${JSON.stringify(item)})`;
  assert.ok(await page.waitFor(row), `the PLAY menu offers ${item}`);
  await page.evaluate(`${row}.click()`);
}

// In the page: `__record(w, h, name)` makes a one-second webm; `__clip` is a 160 × 90 one; `__drop(files, x, y)` drops
// files on the canvas (by default at a point outside the artboard, where a drop makes notes); `__paste(files)` pastes
// them; the next file picker gets `__pick`.
const VIDEO_KIT = `(async () => {
  window.__record = async (w, h, name) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = canvas.getContext('2d');
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(100);
    for (let i = 0; i < 30; i++) {
      g.fillStyle = 'hsl(' + i * 12 + ', 80%, 55%)';
      g.fillRect(0, 0, w, h);
      await new Promise(resolve => setTimeout(resolve, 33));
    }
    recorder.stop();
    await stopped;
    return new File(chunks, name, { type: 'video/webm' });
  };
  window.__clip = await window.__record(160, 90, 'Launch clip.webm');
  const open = () => {
    const surface = document.querySelector('[data-canvas-surface]').getBoundingClientRect();
    const board = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect();
    if (board.bottom + 60 < surface.bottom - 10) return [board.left + 40, board.bottom + 40];
    if (board.right + 60 < surface.right - 10) return [board.right + 40, board.top + 40];
    return [board.left - 40, board.top + 40];
  };
  window.__drop = (files, x = open()[0], y = open()[1]) => {
    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);
    document.querySelector('[data-canvas-surface]').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  window.__paste = files => {
    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  };
  HTMLInputElement.prototype.click = function () {
    if (this.type !== 'file' || !window.__pick) return;
    const dt = new DataTransfer();
    dt.items.add(window.__pick);
    this.files = dt.files;
    this.dispatchEvent(new Event('change'));
  };
})()`;

// Run the real frame shell and its daemon with the installed type under test.
async function withDesignShell(ctx, root, ready, check) {
  const home = tmpDir('design-frame-shell');
  const env = {
    ...process.env, HOME: ctx.userHome, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0',
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(home, 'type-server'),
    OPEN_ARTIFACTS_BUILTIN_TYPES: path.dirname(ctx.typeDir),
    OPEN_ARTIFACTS_SHELL_DIR: path.join(repoRoot, 'dist/daemon/shell'),
  };
  const bin = path.join(repoRoot, 'packages/daemon/src/bin/open-artifacts.ts');
  const run = (...args) => promisify(execFile)(process.execPath, [bin, ...args], { cwd: repoRoot, env, timeout: 30000 });
  try {
    const { stdout } = await run('artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/design', folder: root, title: 'Design test' }), '--workspace', path.dirname(root));
    const browser = await ctx.browser();
    await browser.downloadsTo(ctx.downloads);
    const page = await browser.load(JSON.parse(stdout).view_url, { ready });
    try {
      assert.ok(await page.waitFor(ready), 'Design loaded in the frame shell');
      await check(page);
    } finally { await page.close(); }
  } finally { await run('daemon', 'stop'); }
}

// An artboard whose first line, "....", is set in the block font (lib/font.mjs) from the project's own files, through an
// inline @font-face: a solid bar from (20, 20) to (180, 60) in INK. In a fallback font the dots sit at the foot of the
// line and the top of it stays PAPER. With `han`, the font also draws 2000 ideographs and the bar is "丂丂丂丂" (U+4E02,
// which no list counter makes), so a picture of it carries a subset of the font.
const INK = [200, 20, 50];
const PAPER = [255, 247, 214];
function webFontBoard(root, entry = {}, { han = false } = {}) {
  copyFixture('design', root);
  fs.mkdirSync(path.join(root, 'project/fonts'));
  fs.writeFileSync(path.join(root, 'project/fonts/Block.ttf'), blockFont('Block', { han }));
  const index = canvasOf(root);
  Object.assign(index.boards['Main.dc.html'], { title: 'Web font', ...entry });
  fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
  const template = `<x-dc><helmet><style>
    @font-face{font-family:"Block";src:url("fonts/Block.ttf") format("truetype")}
    body{margin:0}
  </style></helmet><div style="width:880px;height:560px;background:rgb(${PAPER});position:relative">
    <p id="block" style="position:absolute;left:20px;top:20px;margin:0;font:40px/40px Block,monospace;color:rgb(${INK})">${han ? '丂丂丂丂' : '....'}</p>
    <p style="position:absolute;left:20px;top:100px;margin:0;font:16px sans-serif">Set in a web font</p></div></x-dc>`;
  const file = path.join(root, BOARD);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
}
// The artboard's frame loaded the block font (so a picture without it lost it on the way).
const WEB_FONT_LOADED = `[...(document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.fonts ?? [])].some(face => face.family.replace(/["']/g, '') === 'Block' && face.status === 'loaded')`;
// Whether a pixel is nearly a colour (JPEG moves it a little).
const near = (pixel, colour) => pixel.every((value, i) => Math.abs(value - colour[i]) <= 24);
// Pixels of a picture (a `source` expression for an image: a URL in quotes, or an element), at points given at 1×.
const pixelsOf = (page, source, points, scale = 1) => page.evaluate(`(async () => {
  let image = ${source};
  if (typeof image === 'string') { const url = image; image = new Image(); image.src = url; }
  await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const g = canvas.getContext('2d'); g.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, pixels: ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(x * ${scale}, y * ${scale}, 1, 1).data].slice(0, 3)) };
})()`);
// The first page of an exported PDF: its picture is stored as the JPEG it was drawn as.
function pdfPagePicture(file) {
  const pdf = fs.readFileSync(file);
  const at = pdf.indexOf('/DCTDecode');
  assert.ok(at > 0, 'the PDF holds no JPEG page');
  const length = Number(/\/Length (\d+)/.exec(pdf.subarray(at, at + 200).toString('latin1'))?.[1]);
  const start = pdf.indexOf('stream\n', at) + 'stream\n'.length;
  return `'data:image/jpeg;base64,${pdf.subarray(start, start + length).toString('base64')}'`;
}

async function shellExport(page, label) {
  await clickOn(page, buttonNamed('Share'));
  // The cards start closed: this network's is opened by its row, and then shows its role links.
  assert.ok(await page.waitFor("document.querySelector('[data-share-card-toggle=local]')"), 'global Share panel has this network’s card');
  await clickOn(page, "document.querySelector('[data-share-card-toggle=local]')");
  assert.ok(await page.waitFor("document.querySelector('[data-share-link=viewer]')"), 'global Share panel has role links');
  await clickOn(page, buttonNamed('Export'));
  const row = `document.querySelector('[data-export-row="' + ${JSON.stringify(label)} + '"]:not(:disabled)')`;
  assert.ok(await page.waitFor(row), label);
  await page.evaluate(`(${row}).scrollIntoView({block: 'center'})`);
  await clickOn(page, row, label);
}

/**
 * The comment box stops at 4,096 characters (its maxLength), and a comment over 4,096 bytes of UTF-8 that fits it is
 * not sent: the page says so and keeps the draft, as claude.ai's comment boxes do. Leaves the box empty.
 */
async function refuseLongComment(shell, root) {
  // The comment layer is in a frame of the Shell: read the focused box in whichever frame has it.
  const value = async () => (await shell.evaluateAll("document.activeElement?.shadowRoot?.activeElement?.value")).find(v => typeof v === 'string');
  const clear = async () => {
    await shell.press('a', { meta: true, commands: ['selectAll'] });
    await shell.press('Backspace');
    assert.equal(await value(), '');
  };
  await shell.cdp('Input.insertText', { text: 'x'.repeat(4097) });
  assert.equal((await value())?.length, 4096, 'the comment box stops at its maxLength');
  await clear();
  // 1,366 CJK characters are 4,098 bytes, though under the maxLength: refused, the draft kept, nothing saved.
  const wide = '蓝'.repeat(1366);
  await shell.cdp('Input.insertText', { text: wide });
  await shell.press('Enter');
  const told = "[...document.querySelectorAll('[data-toast], [role=status], [role=alert], .toast')].some(el => el.textContent.includes('That comment is too long.'))";
  assert.ok(await shell.waitFor(told, 10000), 'the page says the comment is too long');
  assert.equal(await value(), wide, 'the draft stays in the box');
  const file = path.join(root, 'comments.json');
  assert.ok(!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes(wide), 'the long comment is not saved');
  await clear();
}

async function postShellComment(shell, root) {
  assert.ok(await shell.waitFor("document.querySelector('[data-comments-button]')"));
  await clickOn(shell, buttonNamed('Comments'));
  assert.ok(await shell.waitFor("document.querySelector('[data-comment-capture]')"));
  const point = await shell.evaluate(`(() => {
    const r = document.querySelector('iframe').getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  })()`);
  await shell.click(...point);
  assert.ok(await shell.waitFor("document.activeElement?.shadowRoot?.activeElement?.matches('textarea')"));
  await refuseLongComment(shell, root);
  await shell.type('Frame shell review');
  await shell.press('Enter');
  const file = path.join(root, 'comments.json');
  assert.ok(await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Frame shell review')), 'anchored comment saved');
  const pin = `document.querySelector('[data-comment-layer]')?.shadowRoot?.querySelector('[data-comment-pin]')`;
  assert.ok(await shell.waitFor(pin), 'the saved comment has a pin');
  const measurePin = `(() => {
    const pin = ${pin};
    if (!pin) return null;
    const { left, top, width, height } = pin.getBoundingClientRect();
    return { left, top, width, height };
  })()`;
  const before = (await shell.evaluateAll(measurePin)).find(Boolean);
  assert.ok(before);
  for (const deltaY of [-24, -24, 24, 24]) {
    await shell.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 120, y: 320, deltaX: 0, deltaY, modifiers: 2 });
    const after = (await shell.evaluateAll(`(${pin}) && new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(${measurePin}))))`)).find(Boolean);
    assert.ok(after);
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    if (deltaY === -24) assert.ok(Math.abs(after.left - before.left) > 0.5 || Math.abs(after.top - before.top) > 0.5, 'the pin follows the anchor during zoom');
  }
  await clickOn(shell, buttonNamed('Comment options'));
  await clickOn(shell, "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments'))");
  assert.ok(await shell.waitFor("document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')?.innerText.includes('Frame shell review')"));
}

editorSuite({
  type: 'design',
  part: PART,
  make: (ctx, root) => copyFixture('design', root),
  broken: (ctx, root) => {
    copyFixture('design', root);
    const board = path.join(root, BOARD);
    fs.writeFileSync(board, fs.readFileSync(board, 'utf8').replace('<script src="./support.js"></script>\n', ''));
  },
  pageText: 'Smoke canvas',
  save: { file: BOARD, edit: text => text.replace('An artboard the smoke test opens.', 'An artboard the page saved.') },
  diskEdit: {
    apply: ctx => {
      const board = path.join(ctx.root, BOARD);
      fs.writeFileSync(board, fs.readFileSync(board, 'utf8').replace('>Smoke canvas</h1>', '>Edited on disk</h1>'));
    },
    text: 'Edited on disk',
  },

  offline(ctx) {
    it('check names the support.js line a board leaves out', T, async () => {
      const bad = path.join(tmpDir('design-nosupport'), 'artifact');
      ctx.spec.broken(ctx, bad);
      const out = await ctx.cli.run(['check', bad, '--json']);
      assert.equal(out.code, 1);
      const error = out.json.findings.find(f => f.level === 'error' && f.file === 'Main.dc.html');
      assert.ok(error, out.stdout);
      assert.match(error.message, /<script src="\.\/support\.js"><\/script>/);
    });

    it('check takes a {{hole}} in a style-hover, and still flags a rule that breaks out', T, async () => {
      const root = path.join(tmpDir('design-hover-hole'), 'artifact');
      copyFixture('design', root);
      const file = path.join(root, BOARD);
      const source = fs.readFileSync(file, 'utf8');
      // Before, the braces of the hole read as a way out of the rule, and check failed.
      fs.writeFileSync(file, source.replace('<h1 style=', '<h1 style-hover="color: {{accent}}; border-color: {{ accent }}" style='));
      const ok = await ctx.cli.run(['check', root, '--json']);
      assert.equal(ok.code, 0, ok.stdout);
      fs.writeFileSync(file, source.replace('<h1 style=', '<h1 style-hover="color: {{accent}} } body {" style='));
      const bad = await ctx.cli.run(['check', root, '--json']);
      assert.equal(bad.code, 1, bad.stdout);
      assert.ok(bad.json.findings.some(f => f.level === 'error' && /style-hover/.test(f.message)), bad.stdout);
    });

    it('check flags a board that canvas.json does not place', T, async () => {
      const root = path.join(tmpDir('design-unplaced'), 'artifact');
      copyFixture('design', root);
      fs.copyFileSync(path.join(root, BOARD), path.join(root, 'project', 'Loose.dc.html'));
      const out = await ctx.cli.run(['check', root, '--json']);
      assert.equal(out.code, 1, out.stdout);
      assert.ok(out.json.findings.some(f => f.level === 'error' && /Loose\.dc\.html/.test(`${f.file} ${f.message}`)), out.stdout);
    });

    it('list finds the design systems under the folders given, and none where there are none', T, async () => {
      const shelf = tmpDir('design-shelf');
      copyFixture('design-system', path.join(shelf, 'Smoke System'));
      const found = await ctx.cli.json(['list', shelf]);
      assert.equal(found.systems.length, 1, JSON.stringify(found));
      const [system] = found.systems;
      assert.equal(system.title, 'Smoke System');
      assert.equal(system.namespace, 'SmokeSystem');
      assert.equal(system.root, path.join(shelf, 'Smoke System'));
      const none = await ctx.cli.json(['list', tmpDir('design-noshelf')]);
      assert.deepEqual(none.systems, []);
    });
  },

  chrome(ctx, it) {
    // 2026-11-27: what changed on disk while the page's event stream was down never reached the open design; only a
    // full reload showed it, and that lost the camera, the selection and an unsent Ask draft.
    it('catches up on what changed on disk while its event stream was down, keeping the camera, selection and Ask draft', T, async () => {
      const root = tmpDir('design-gap');
      copyFixture('design', root);
      const board = `document.querySelector('[data-board-title="Main.dc.html"]')`;
      // Keep each WebSocket, and while `__holdStream` is set send new ones to a port nobody listens on, so the page
      // keeps trying to reconnect and hears nothing.
      const watch = `(() => {
        const Native = window.WebSocket;
        window.__streams = [];
        window.__holdStream = false;
        window.WebSocket = class extends Native {
          constructor(url, protocols) {
            super(window.__holdStream ? 'ws://127.0.0.1:9/' : url, protocols);
            window.__streams.push(this);
          }
        };
      })()`;
      await withDesignShell(ctx, root, board, async page => {
        await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: watch });
        await page.cdp('Page.reload', {});
        // The board and the event stream may live in different frames of the Shell.
        assert.ok(await page.waitFor(board, 15000), 'Design loaded again');
        assert.ok(await page.waitFor('window.__streams?.some(s => s.readyState === 1)', 15000), 'its event stream is open');
        const bounds = async () => (await page.evaluateAll(`(() => {
          const rect = ${board}?.getBoundingClientRect();
          return rect && [rect.x, rect.y, rect.width];
        })()`)).find(Boolean);
        const [x, y, width] = await bounds();
        const top = await page.evaluate(`document.querySelector('iframe[name="open-artifacts-shell"]').getBoundingClientRect().top`);
        await page.click(x + 12, top + y + 8);
        assert.ok(await page.waitFor(`${board}?.querySelector('.text-accent')`), 'the board was selected');
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 400, deltaX: 36, deltaY: 62 });
        assert.ok(await until(async () => (await bounds())[1] !== y));
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: -80, modifiers: 2 });
        assert.ok(await until(async () => (await bounds())[2] !== width));
        await page.evaluateAll(`[...document.querySelectorAll('[aria-label="Canvas tools"] button')].find(b => /^Ask /i.test(b.textContent.trim()))?.click()`);
        const draft = `document.querySelector('textarea[placeholder]')`;
        assert.ok(await page.waitFor(`${draft} && document.activeElement === ${draft}`));
        await page.cdp('Input.insertText', { text: 'Keep this draft' });

        await page.evaluateAll('window.__holdStream = true; for (const s of window.__streams ?? []) s.close()');
        assert.ok(await until(async () => !(await page.evaluateAll('!!window.__streams?.some(s => s.readyState === 1)')).includes(true), 5000));
        // The agent renames the artboard and rewrites it while the page hears nothing.
        const canvas = canvasOf(root);
        canvas.boards['Main.dc.html'].title = 'Updated on disk';
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        const source = fs.readFileSync(path.join(root, BOARD), 'utf8');
        fs.writeFileSync(path.join(root, BOARD), source.replace('>Smoke canvas</h1>', '>Updated artboard</h1>'));
        await new Promise(resolve => setTimeout(resolve, 1500)); // the server's watcher has sent its event to no one
        assert.ok(!(await page.evaluateAll(`${board}?.textContent.includes('Updated on disk')`)).includes(true), 'nothing heard yet');

        const camera = await bounds();
        await page.evaluateAll('window.__holdStream = false');
        assert.ok(await page.waitFor(`${board}?.textContent.includes('Updated on disk')`, 15000), 'the reconnected editor read what it missed');
        assert.ok(await page.waitFor(textIn('Updated artboard')), 'and rendered the changed artboard');
        assert.ok((await page.evaluateAll(`${draft}?.value`)).includes('Keep this draft'), 'the draft stayed');
        assert.deepEqual(await bounds(), camera, 'the camera stayed in place');
        assert.ok(await page.waitFor(`${board}?.querySelector('.text-accent')`), 'the board stayed selected');
      });
    });

    for (const renderer of ['default', 'dom']) {
      it(`link cards and prototype navigation in the ${renderer} canvas`, T, async () => {
        const { root, url } = await ctx.openNew('prototype', (_ctx, root) => {
          copyFixture('design', root);
          const canvas = canvasOf(root);
          const entry = canvas.boards['Main.dc.html'];
          Object.assign(entry, { is_interactive: true, guides: [{ kind: 'columns', count: 3 }, { kind: 'rows', hidden: true }] });
          canvas.boards['Next.dc.html'] = { ...entry, title: 'Next', x: 960, guides: [] };
          canvas.order.push('Next.dc.html');
          canvas.notes.deck = { x: 0, y: 660, kind: 'link', title: 'Menu deck', href: 'https://example.com/menu' };
          fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
          const source = fs.readFileSync(path.join(root, BOARD), 'utf8');
          fs.writeFileSync(path.join(root, BOARD), source.replace('</p>', '</p><a href="Next.dc.html">Continue</a>'));
          fs.writeFileSync(path.join(root, 'project/Next.dc.html'), source.replace('>Smoke canvas</h1>', '>Next screen</h1><a href="#end">Jump down</a><div style="height:1500px"></div><p id="end">End</p>'));
        });
        const browser = await ctx.browser();
        const address = new URL('index.html', url);
        if (renderer === 'dom') address.searchParams.set('open_artifacts_engine', 'off');
        const page = await browser.load(address.href, { ready: textIn('Smoke canvas') });
        try {
          assert.ok(await page.waitFor(textIn('Menu deck')));
          assert.equal(await page.evaluate("document.querySelectorAll('[data-layout-guide]').length"), 1);
          await playFromTitle(page, 'Main.dc.html');
          assert.ok(await page.waitFor(`${playingShown('Main.dc.html')} && !document.querySelector('[data-layout-guide]')`));
          const at = await page.evaluate(`(() => {
            const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
            const rect = frame.getBoundingClientRect();
            const link = frame.contentDocument.querySelector('a[href="Next.dc.html"]').getBoundingClientRect();
            const zoom = rect.width / frame.offsetWidth;
            return { x: rect.left + (link.left + 10) * zoom, y: rect.top + (link.top + link.height / 2) * zoom };
          })()`);
          await page.click(at.x, at.y);
          assert.ok(await page.waitFor(playingShown('Next.dc.html')));
          await clickOn(page, titleAction('Next.dc.html', 'play'), 'Edit');
          assert.ok(await page.waitFor(`document.querySelector('[data-layout-guide="columns"]')`));
          await page.evaluate(`${titleAction('Main.dc.html', 'tweaks')}.click()`);
          await clickOn(page, buttonNamed('Properties'));
          await clickOn(page, buttonNamed('Hide guide'));
          assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].guides[0].hidden, 10000));
          await page.evaluate(`(${buttonNamed('Add guide')}).scrollIntoView({ block: 'center' })`);
          await clickOn(page, buttonNamed('Add guide'));
          assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].guides.length === 3, 10000));
          await clickOn(page, buttonNamed('Close panel'));
          if (renderer === 'dom') return;
          // Exports and comments are the Shell's; the foot toolbar's own Comment is the only one.
          assert.equal(await page.evaluate(`document.querySelector('[aria-label="Export"],[aria-label="Export canvas"]') !== null || [...document.querySelectorAll('[aria-label="Comment"]')].some((b) => !b.closest('[aria-label="Canvas tools"]'))`), false);
          await withDesignShell(ctx, root, textIn('Menu deck'), async shell => {
            const dir = ctx.downloads;
            await shellExport(shell, 'HTML · Standalone web page (all artboards on this page)');
            const file = path.join(dir, 'Smoke canvas.html');
            assert.ok(await until(() => fs.existsSync(file), 30000), 'the standalone export was not saved');
            const server = createServer((_req, res) => {
              res.setHeader('content-type', 'text/html');
              fs.createReadStream(file).pipe(res);
            });
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            try {
              for (const address of [pathToFileURL(file).href, `http://127.0.0.1:${server.address().port}/design.html`]) {
                const exported = await browser.load(address, { ready: textIn('Next screen') });
                try {
                  assert.equal(await exported.evaluate("document.querySelectorAll('iframe').length"), 2);
                  await exported.evaluateAll(`document.querySelector('a[href="Next.dc.html"]')?.click()`);
                  assert.ok(await exported.waitFor(`document.querySelector('iframe')?.srcdoc.includes('Jump down')`));
                  await exported.evaluateAll(`document.querySelector('a[href="#end"]')?.click()`);
                  assert.ok(await exported.waitFor('document.scrollingElement.scrollTop > 100'));
                  assert.deepEqual(exported.problems, []);
                } finally { await exported.close(); }
              }
            } finally {
              const closed = new Promise(resolve => server.close(resolve));
              // Chrome can leave a preconnected socket after its tab closes.
              server.closeAllConnections();
              await closed;
            }
            await shellExport(shell, 'HTML · All artboards on this page for Figma');
            const figma = path.join(dir, 'Smoke canvas.figma.html');
            assert.ok(await until(() => fs.existsSync(figma), 30000));
            const flat = fs.readFileSync(figma, 'utf8');
            assert.equal((flat.match(/<section class="artboard"/g) ?? []).length, 2);
            assert.doesNotMatch(flat, /<iframe|<script|data-layout-guide/i);
            assert.match(flat, /Next screen/);
            await postShellComment(shell, root);
          });
          assert.deepEqual(page.problems, []);
        } finally { await page.close(); }
      });
    }

    // 2026-11-28 (#56): playing a board again kept the state of the last run (a counter stayed at 3).
    it('Play on canvas starts a prototype over, also when a link comes back to it', T, async () => {
      const board = (title, other) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title><script src="./support.js"></script></head>
<body><x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<h1>${title}</h1><p id="count">Clicks: {{count}}</p><button id="bump" onClick="{{ bump }}">Add one</button><a id="go" href="${other}.dc.html">Go</a>
</div></x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":880,"height":560}}'>
class Component extends DCLogic {
state = { count: 0 };
renderVals() { return { count: this.state.count, bump: () => this.setState({ count: this.state.count + 1 }) }; }
}
</script></body></html>`;
      const { url } = await ctx.openNew('prototype-restart', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        const entry = { ...canvas.boards['Main.dc.html'], is_interactive: true };
        canvas.boards['Main.dc.html'] = { ...entry, title: 'Start' };
        canvas.boards['Next.dc.html'] = { ...entry, title: 'Next', x: 960 };
        canvas.order.push('Next.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        fs.writeFileSync(path.join(root, BOARD), board('Start', 'Next'));
        fs.writeFileSync(path.join(root, 'project/Next.dc.html'), board('Next', 'Main'));
      });
      const browser = await ctx.browser();
      const page = await browser.load(new URL('index.html', url).href, { ready: textIn('Clicks: 0') });
      try {
        const inFrame = (file, code) => `(() => { const doc = document.querySelector('iframe[data-board="${file}"]')?.contentDocument; return doc ? ${code} : undefined; })()`;
        const count = file => page.evaluate(inFrame(file, `doc.getElementById('count')?.textContent`));
        const play = file => playFromTitle(page, file);
        const stopShown = playingShown;

        await play('Main.dc.html');
        assert.ok(await page.waitFor(stopShown('Main.dc.html')));
        for (let i = 0; i < 3; i++) await page.evaluate(inFrame('Main.dc.html', `doc.getElementById('bump').click()`));
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `doc.getElementById('count').textContent === 'Clicks: 3'`)), 'the clicks count up while playing');

        await clickOn(page, titleAction('Main.dc.html', 'play'), 'Edit');
        assert.ok(await page.waitFor(`!(${stopShown('Main.dc.html')})`));
        assert.equal(await count('Main.dc.html'), 'Clicks: 3', 'stopping keeps how the run ended');
        await play('Main.dc.html');
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `doc.getElementById('count').textContent === 'Clicks: 0'`)), 'playing again starts over');

        // Follow the link to Next and back: Start begins from its first state again.
        await page.evaluate(inFrame('Main.dc.html', `doc.getElementById('bump').click()`));
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `doc.getElementById('count').textContent === 'Clicks: 1'`)));
        await page.evaluate(inFrame('Main.dc.html', `doc.getElementById('go').click()`));
        assert.ok(await page.waitFor(stopShown('Next.dc.html')), 'the link plays Next');
        await page.evaluate(inFrame('Next.dc.html', `doc.getElementById('go').click()`));
        assert.ok(await page.waitFor(stopShown('Main.dc.html')), 'the link back plays Start');
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `doc.getElementById('count').textContent === 'Clicks: 0'`)), 'Start begins over');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Prototype view shows one screen: it plays and follows links, fills the canvas, stops for the panel, and Canvas brings the page back', T, async () => {
      const board = (title, other) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title><script src="./support.js"></script></head>
<body><x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<h1>${title}</h1><p id="count">Clicks: {{count}}</p><button id="bump" onClick="{{ bump }}">Add one</button><a id="go" href="${other}.dc.html">Go</a>
</div></x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":880,"height":560}}'>
class Component extends DCLogic {
state = { count: 0 };
renderVals() { return { count: this.state.count, bump: () => this.setState({ count: this.state.count + 1 }) }; }
}
</script></body></html>`;
      const { url } = await ctx.openNew('prototype-view', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        const entry = canvas.boards['Main.dc.html'];
        canvas.boards['Main.dc.html'] = { ...entry, title: 'Start', is_interactive: true };
        canvas.boards['Next.dc.html'] = { ...entry, title: 'Next', x: 960, is_interactive: true };
        canvas.boards['Static.dc.html'] = { ...entry, title: 'Static', x: 1920 };
        canvas.order.push('Next.dc.html', 'Static.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        fs.writeFileSync(path.join(root, BOARD), board('Start', 'Next'));
        fs.writeFileSync(path.join(root, 'project/Next.dc.html'), board('Next', 'Main'));
        fs.writeFileSync(path.join(root, 'project/Static.dc.html'), board('Static', 'Main'));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Clicks: 0') });
      try {
        const inFrame = (file, code) => `(() => { const doc = document.querySelector('iframe[data-board="${file}"]')?.contentDocument; return doc ? ${code} : undefined; })()`;
        const shown = `[...document.querySelectorAll('[data-board-title]')].map((e) => e.getAttribute('data-board-title')).sort().join()`;
        const view = (value) => page.evaluate(`document.querySelector('[data-testid="dc-view"] [data-view="${value}"]').click()`);
        const screenIs = (title) => `!!document.querySelector('button[aria-label^="Screen: ${title}."]')`;
        const tools = `!!document.querySelector('[role=toolbar][aria-label="Canvas tools"]')`;
        const fit = (label) => page.evaluate(`[...document.querySelectorAll('[role=radiogroup][aria-label="Artboard size"] [role=radio]')].find((b) => b.textContent.trim() === '${label}').click()`);

        assert.ok(await page.waitFor(tools), 'the tools sit in the foot toolbar');
        assert.ok(await page.waitFor(`document.querySelector('[data-testid="dc-view"] [data-view="canvas"]').getAttribute('aria-checked') === 'true'`), 'the canvas view is on');
        await view('prototype');
        assert.ok(await page.waitFor(screenIs('Start')), 'Prototype view starts on the first screen');
        const toolbar = `document.querySelector('[data-testid="dc-prototype-toolbar"]')`;
        const grip = `document.querySelector('[aria-label="Move prototype toolbar"]')`;
        const at = (x, y) => `(${toolbar})?.offsetLeft === ${x} && (${toolbar})?.offsetTop === ${y}`;
        const centre = await page.evaluate(`(() => { const r = ${grip}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        await page.dragMouse(centre, [centre[0] + 120, centre[1] + 72]);
        assert.ok(await page.waitFor(at(132, 84)), 'the grip moves the screen switcher with a pointer');
        assert.equal(await page.evaluate(`${grip}.getAttribute('aria-pressed')`), 'false', 'drag release does not start keyboard move mode');

        await page.evaluate(`${grip}.focus()`);
        await page.press('Enter');
        assert.ok(await page.waitFor(`${grip}.getAttribute('aria-pressed') === 'true'`));
        await page.press('ArrowRight');
        assert.ok(await page.waitFor(at(144, 84)), 'the keyboard moves the toolbar');
        await page.press('Escape');
        assert.ok(await page.waitFor(at(132, 84)), 'Escape restores the last placement without leaving Prototype');
        assert.ok(await page.evaluate(screenIs('Start')));
        await page.press('Enter');
        await page.press('ArrowDown');
        await page.press('Enter');
        assert.ok(await page.waitFor(at(132, 96)), 'Enter keeps the new placement');
        await view('canvas');
        assert.ok(await page.waitFor(`!${toolbar}`), 'the Canvas toolbar stays fixed');
        await view('prototype');
        assert.ok(await page.waitFor(at(132, 96)), 'the same tab remembers the placement');
        await page.evaluate(`document.querySelector('[aria-label="Reset prototype toolbar position"]').click()`);
        assert.ok(await page.waitFor(at(12, 12)), 'a click restores the default corner');
        const touch = { x: centre[0], y: centre[1], id: 0 };
        await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
        await page.cdp('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...touch, x: touch.x + 80, y: touch.y + 65 }] });
        await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.ok(await page.waitFor(at(92, 77)), 'touch dragging works on the same dedicated grip');
        const viewport = await page.evaluate('({width: innerWidth, height: innerHeight})');
        const touchGrip = await page.evaluate(`(() => { const r = ${grip}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        await page.dragMouse(touchGrip, [viewport.width - 1, viewport.height - 1]);
        assert.ok(await page.waitFor(`(() => { const r = ${toolbar}.getBoundingClientRect(); return r.right >= innerWidth - 13 && r.right <= innerWidth - 11 && r.bottom >= innerHeight - 13 && r.bottom <= innerHeight - 11; })()`), 'dragging beyond the available space clamps the card to the viewport');
        await page.evaluate(`${grip}.focus()`);
        await page.press('Home');
        assert.ok(await page.waitFor(at(12, 12)), 'Home resets the toolbar from the keyboard');

        assert.ok(await page.waitFor(`${shown} === 'Main.dc.html'`), 'only the screen shows');
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `!!doc.getElementById('bump')`)), 'the screen runs');
        await page.evaluate(inFrame('Main.dc.html', `doc.getElementById('bump').click()`));
        assert.ok(await page.waitFor(inFrame('Main.dc.html', `doc.getElementById('count').textContent === 'Clicks: 1'`)), 'the screen plays');

        await page.evaluate(inFrame('Main.dc.html', `doc.getElementById('go').click()`));
        assert.ok(await page.waitFor(screenIs('Next')), 'a link shows the screen it goes to');
        assert.ok(await page.waitFor(`${shown} === 'Next.dc.html'`), 'and only that screen');

        await page.evaluate(`document.querySelector('button[aria-label^="Screen: Next."]').click()`);
        assert.ok(await page.waitFor(`document.querySelectorAll('[role=menuitemcheckbox], [role=menuitemradio], [role=menuitem]').length > 0`), 'the screens menu opened');
        const items = await page.evaluate(`[...document.querySelectorAll('[role=menuitemcheckbox], [role=menuitemradio], [role=menuitem]')].map((e) => e.textContent.trim())`);
        assert.deepEqual(items, ['Start', 'Next'], 'the menu lists the interactive artboards, not the static one');
        await page.press('Escape');

        await fit('Fill');
        assert.ok(await page.waitFor(`!!document.querySelector('[data-testid="dc-screen-fill"]')`), 'Fill gives the screen the whole canvas');
        assert.equal(await page.evaluate(tools), false, 'the foot toolbar steps aside while it fills');
        assert.ok(await page.waitFor(`!document.querySelector('button[aria-label^="Zoom "]')`), 'and the zoom menu');
        await fit('Fit');
        assert.ok(await page.waitFor(`!document.querySelector('[data-testid="dc-screen-fill"]') && ${tools}`), 'Fit brings the canvas back');

        await page.evaluate(`document.querySelector('button[aria-label="Show the properties panel"]').click()`);
        assert.ok(await page.waitFor(`!document.querySelector('[role=radiogroup][aria-label="Artboard size"]')`), 'opening the panel stops the screen to edit it');
        await view('canvas');
        assert.ok(await page.waitFor(`${shown} === 'Main.dc.html,Next.dc.html,Static.dc.html'`), 'Canvas shows every artboard of the page again');
        assert.ok(await page.waitFor(`!!document.querySelector('button[aria-label^="Pages:"]')`), 'with the page switcher');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // 2026-12-03: the title's Play did nothing you could see; it is now a PLAY menu, and EDIT while the artboard plays.
    it('an artboard title offers PLAY (on the canvas or full screen), EDIT while it plays, Open full window and Export', T, async () => {
      const { url } = await ctx.openNew('board-title-actions', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        const entry = canvas.boards['Main.dc.html'];
        canvas.boards['Main.dc.html'] = { ...entry, title: 'Start', is_interactive: true };
        canvas.boards['Static.dc.html'] = { ...entry, title: 'Static', x: 960 };
        canvas.order.push('Static.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        fs.copyFileSync(path.join(root, BOARD), path.join(root, 'project/Static.dc.html'));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: titleAction('Static.dc.html', 'export') });
      try {
        const actions = file => page.evaluate(`[...document.querySelectorAll('[data-board-title="${file}"] [data-board-action]')].map(b => b.dataset.boardAction).join()`);
        assert.equal(await actions('Main.dc.html'), 'tweaks,export,play', 'an interactive artboard offers Tweaks, Export and PLAY');
        assert.equal(await actions('Static.dc.html'), 'tweaks,expand,export', 'a still one opens full window instead of playing');
        assert.equal(await page.evaluate(`${titleAction('Main.dc.html', 'play')}.textContent.trim()`), 'Play');

        await page.evaluate(`${titleAction('Main.dc.html', 'play')}.click()`);
        const rows = `[...document.querySelectorAll('[role=menuitem]')].map(el => el.textContent.trim())`;
        assert.ok(await page.waitFor(`${rows}.length === 2`), 'the PLAY menu opened');
        assert.deepEqual(await page.evaluate(rows), ['Play on canvas', 'Play full screen']);
        await page.press('Escape');

        await playFromTitle(page, 'Main.dc.html');
        assert.ok(await page.waitFor(playingShown('Main.dc.html')), 'playing turns PLAY into EDIT');
        assert.equal(await actions('Static.dc.html'), 'tweaks,expand,export', 'the other artboard keeps its controls');
        await clickOn(page, titleAction('Main.dc.html', 'play'), 'Edit');
        assert.ok(await page.waitFor(`!(${playingShown('Main.dc.html')}) && !!document.querySelector('[data-board-title="Main.dc.html"]').closest('[data-gesture-bound]')`), 'EDIT stops it and selects the artboard');

        await page.evaluate(`${titleAction('Static.dc.html', 'export')}.click()`);
        assert.ok(await page.waitFor(`${rows}.length === 8`), 'the Export menu opened');
        assert.deepEqual((await page.evaluate(rows)).map(row => row.replace(/(\.\w+\))[\s\S]*$/, '$1').replace(/(PNG \d×)[\s\S]*$/, '$1')),
          ['PNG 1×', 'PNG 2×', 'PDF (.pdf)', 'HTML (.zip)', 'All artboards (.pdf)', 'All artboards (.png)', 'Selected artboards (.pdf)', 'Entire project (.zip)']);
        await page.press('Escape');

        await clickOn(page, titleAction('Static.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(buttonNamed('Back to canvas')), 'Open full window shows the focused view');
        await clickOn(page, buttonNamed('Back to canvas'));
        assert.ok(await page.waitFor(titleAction('Main.dc.html', 'play')));

        await playFromTitle(page, 'Main.dc.html', 'Play full screen');
        assert.ok(await page.waitFor(`document.querySelector('[data-testid="dc-view"] [data-view="prototype"]')?.getAttribute('aria-checked') === 'true'`), 'Play full screen opens Prototype view');
        assert.ok(await page.waitFor(`!!document.querySelector('button[aria-label^="Screen: Start."]')`), 'on this artboard');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('the CLI opens the global shell and copies a link to the selected design page', T, async () => {
      const { url } = await ctx.openNew('design-page-share', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
      });
      const browser = await ctx.browser();
      const pageButton = 'button[aria-label^="Pages:"]';
      const onPage = name => `document.querySelector('${pageButton}')?.innerText.includes(${JSON.stringify(name)})`;
      const shell = await browser.load(url + '#page=review', { ready: onPage('Review page') });
      try {
        assert.ok(await shell.waitFor(onPage('Review page')), 'opened the linked page');
        const clickEditorButton = async expression => {
          const point = await shell.evaluate(`(() => {
            const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
            const doc = frame.contentDocument;
            const button = ${expression};
            const bounds = button.getBoundingClientRect();
            const offset = frame.getBoundingClientRect();
            return [bounds.x + offset.x + bounds.width / 2, bounds.y + offset.y + bounds.height / 2];
          })()`);
          await shell.click(...point);
        };
        await clickEditorButton(`doc.querySelector('${pageButton}')`);
        const first = `[...doc.querySelectorAll('button')].find(el => el.textContent.trim() === 'First page')`;
        assert.ok(await shell.waitFor(buttonNamed('First page')));
        await clickEditorButton(first);
        assert.ok(await shell.waitFor("window === top && location.hash === '#page=first'"));
        await shell.cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        await clickOn(shell, buttonNamed('Share'));
        await clickOn(shell, buttonNamed('Copy link'));
        assert.ok(await shell.waitFor(buttonNamed('Copied')));
        const link = await shell.evaluate('navigator.clipboard.readText()');
        assert.equal(link, url + '#page=first');
        const reopened = await browser.load(link, { ready: onPage('First page') });
        try {
          assert.ok(await reopened.waitFor(onPage('First page')));
          assert.ok(await reopened.evaluate("Boolean(document.querySelector('header [data-comments-button]'))"));
        } finally { await reopened.close(); }
      } finally { await shell.close(); }
    });

    it('readable links open an artboard on its page, or run it, and settle on the page link', T, async () => {
      const { url } = await ctx.openNew('design-place-links', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
        index.boards['Main.dc.html'].page = 'review';
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
      });
      const browser = await ctx.browser();
      const onPage = name => `document.querySelector('button[aria-label^="Pages:"]')?.innerText.includes(${JSON.stringify(name)})`;
      // The Shell's page names no icon: the first page of a browser at this server asks /favicon.ico, which it lacks.
      const shell = await browser.load(url + '#artboard-main', { ready: onPage('Review page'), ignore: [/favicon\.ico/] });
      try {
        assert.ok(await shell.waitFor(onPage('Review page')), 'opened the artboard\'s page');
        assert.ok(await shell.waitFor("window === top && location.hash === '#page=review'"), 'the address names the page');
        assert.ok(await shell.waitFor(`document.querySelector('[data-board-title="Main.dc.html"] .text-accent')`), 'the artboard is selected');
        assert.deepEqual(shell.problems, []);
      } finally { await shell.close(); }
      const playing = await browser.load(url + '#play-main-dc-html', { ready: onPage('Review page') });
      try {
        assert.ok(await playing.waitFor(playingShown('Main.dc.html')), 'the artboard runs on the canvas');
      } finally { await playing.close(); }
      const unknown = await browser.load(url + '#artboard-nowhere', { ready: onPage('First page') });
      try {
        assert.ok(await unknown.waitFor(onPage('First page')), 'an unknown name opens the canvas as usual');
      } finally { await unknown.close(); }
    });

    // #121: the agent's snapshot of one artboard. The camera opens the editor on the artboard's place link (which turns
    // to its page and fits it) and takes the artboard's rect: the PNG has the artboard's proportions, not the view's.
    it('snapshot with board: the picture is that artboard alone, from another page too', T, async () => {
      const root = tmpDir('design-board-snapshot');
      copyFixture('design', root);
      const index = canvasOf(root);
      index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
      index.boards['Main.dc.html'].page = 'review';
      fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
      const server = createTypeServer({ assetsDir: path.join(ctx.typeDir, 'scripts'), idleMs: 0, secret: 'test-owner' });
      await server.listen();
      try {
        const opened = await server.open({ root, type: 'design' });
        const shot = async (args) => {
          const response = await fetch(new URL('/__open-artifacts/actions/snapshot', opened.url), { method: 'POST',
            headers: { authorization: 'Bearer test-owner', 'content-type': 'application/json' },
            body: JSON.stringify({ id: opened.id, root, args }) });
          return { status: response.status, body: await response.json() };
        };
        const one = await shot({ width: 1200, height: 800, board: 'Main' });
        assert.equal(one.status, 200, JSON.stringify(one.body));
        assert.equal(one.body.board, 'Main.dc.html');
        const image = fs.readFileSync(one.body.image);
        const [w, h] = [image.readUInt32BE(16), image.readUInt32BE(20)];
        assert.deepEqual([w, h], [one.body.width, one.body.height]);
        assert.ok(w < 1200 && h < 800, `the artboard alone, not the ${w} × ${h} view`);
        assert.ok(Math.abs(w / h - 880 / 560) < 0.03, `the artboard's proportions (880 × 560), not ${w} × ${h}`);
        const unknown = await shot({ board: 'Nowhere' });
        assert.equal(unknown.status, 400);
        assert.match(unknown.body.message, /Its artboards: Main\.dc\.html\./);
      } finally { await server.stop(); }
    });

    // #121: the agent reads one artboard by element. The tree is from the file; the real editor's board runtime gives
    // each element its box in artboard px, and the element asked for its computed style.
    it('inspect: an artboard by element, with boxes and the computed style from the editor', T, async () => {
      const root = tmpDir('design-inspect');
      copyFixture('design', root);
      const server = createTypeServer({ assetsDir: path.join(ctx.typeDir, 'scripts'), idleMs: 0, secret: 'test-owner' });
      await server.listen();
      try {
        const opened = await server.open({ root, type: 'design' });
        const inspect = async (args) => {
          const response = await fetch(new URL('/__open-artifacts/actions/inspect', opened.url), { method: 'POST',
            headers: { authorization: 'Bearer test-owner', 'content-type': 'application/json' },
            body: JSON.stringify({ id: opened.id, root, args }) });
          return { status: response.status, body: await response.json() };
        };
        const whole = await inspect({ board: 'Main' });
        assert.equal(whole.status, 200, JSON.stringify(whole.body));
        assert.equal(whole.body.measured, true, JSON.stringify(whole.body.unavailable));
        assert.deepEqual(whole.body.size, { width: 880, height: 560 });
        const flat = [];
        const walk = (nodes) => { for (const node of nodes) { flat.push(node); walk(node.children ?? []); } };
        walk(whole.body.tree);
        assert.ok(flat.length > 1, 'the artboard has elements');
        const measured = flat.filter((node) => node.box);
        assert.ok(measured.length > 0, 'elements have a box');
        for (const node of measured) {
          assert.ok(node.box.x >= -1 && node.box.y >= -1 && node.box.x + node.box.width <= 881 && node.box.y + node.box.height <= 561 + 2000, `${node.address} is placed in artboard px: ${JSON.stringify(node.box)}`);
        }
        const first = measured.find((node) => node.address && node.box.width > 0);
        const one = await inspect({ board: 'Main.dc.html', element: first.address, depth: 0 });
        assert.equal(one.status, 200, JSON.stringify(one.body));
        assert.equal(one.body.tree.length, 1);
        assert.deepEqual(one.body.tree[0].box, first.box, 'the same element measures the same');
        assert.equal(typeof one.body.computed.display, 'string');
        assert.ok(Object.keys(one.body.computed).length > 2, JSON.stringify(one.body.computed));
        const stale = await inspect({ board: 'Main', element: 'Main.dc.html#99:9/9' });
        assert.equal(stale.status, 400);
      } finally { await server.stop(); }
    });

    it('opens a canonical stable note link through the Shell after a reload', T, async () => {
      const noteId = 'n_3d4fdd5d011f430fb94aa05217e5acb9';
      const { url } = await ctx.openNew('stable-note-link', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
        index.notes = { [noteId]: { kind: 'sticky', text: 'Linked note', x: 200, y: 100, w: 180, h: 120, page: 'review' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
      });
      const browser = await ctx.browser();
      const linked = url + '#element=' + noteId;
      const selected = `document.querySelector('[aria-label="Note actions"]') && document.querySelector('[data-note="${noteId}"]')`;
      const shell = await browser.load(linked, { ready: selected, ignore: [/favicon\.ico/] });
      try {
        assert.ok(await shell.waitFor(selected), 'opened and selected the linked note');
        assert.ok(await shell.waitFor(`window === top && location.hash === '#element=${noteId}'`), 'kept the stable URL');
        await shell.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await shell.waitFor(selected), 'restored the same note selection after reloading');
        assert.deepEqual(shell.problems, []);
      } finally { await shell.close(); }
    });

    it('selects an explicitly identified authored element through the Shell', T, async () => {
      const id = 'e_4c3d36eab1ef4b0eb723f15fe425b2c5';
      const { url } = await ctx.openNew('authored-element-link', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<h1 ', `<h1 data-oa-selection-id="${id}" `));
      });
      const selected = `document.querySelector('[data-element-selection]')`;
      const browser = await ctx.browser();
      const shell = await browser.load(url + '#element=' + id, { ready: "document.querySelector('[data-canvas-surface]')", ignore: [/favicon\.ico/] });
      try {
        assert.ok(await shell.waitFor(selected, 10000), 'opened with an authored element highlighted');
        assert.ok(await shell.waitFor(`window === top && location.hash === '#element=${id}'`));
        assert.deepEqual(shell.problems, []);
      } finally { await shell.close(); }
    });

    it('copies the persisted authored element ID and link through the Shell', T, async () => {
      const id = 'e_4c3d36eab1ef4b0eb723f15fe425b2c5';
      const { url } = await ctx.openNew('authored-element-link', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<h1 ', `<h1 data-oa-selection-id="${id}" `));
      });
      const browser = await ctx.browser();
      const linkUrl = new URL(url);
      linkUrl.searchParams.set('open_artifacts_engine', 'off');

      const copy = async label => {
        const shell = await browser.load(linkUrl.href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')`, ignore: [/favicon\.ico/] });
        try {
          const clipboardOrigins = new Set((await shell.evaluateAll('location.origin')).filter(origin => /^https?:/.test(origin)));
          for (const origin of clipboardOrigins) {
            await shell.cdp('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
          }
          const point = (await shell.evaluateAll(`(() => {

            const board = document.querySelector('iframe[data-board="Main.dc.html"]');
            const surface = document.querySelector('[data-canvas-surface]');
            if (!board || !surface) return null;
            const r = board.getBoundingClientRect();
            const target = board.contentDocument?.querySelector('h1');
            const box = target?.getBoundingClientRect();
            const zoom = r.width / board.offsetWidth;
            let x = box ? r.left + (box.left + Math.min(box.width / 2, 150)) * zoom : r.left + r.width * .24;
            let y = box ? r.top + (box.top + box.height / 2) * zoom : r.top + r.height * .17;
            for (let w = window; w !== w.top && w.frameElement; w = w.parent) {
              const f = w.frameElement.getBoundingClientRect();
              x += f.left;
              y += f.top;
            }
            return [x, y];
          })()`)).find(Array.isArray);
          assert.ok(point, 'found the linked element on the canvas');
          const [x, y] = point;
          await shell.click(x, y);
          await shell.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
          await shell.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
          const row = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
          assert.ok(await shell.waitFor(row, 5000), 'the context menu offers ' + label);
          const button = (await shell.evaluateAll(`(() => {
            const r = (${row})?.getBoundingClientRect();
            if (!r?.width) return null;
            let x = r.left + r.width / 2, y = r.top + r.height / 2;
            for (let w = window; w !== w.top && w.frameElement; w = w.parent) {
              const f = w.frameElement.getBoundingClientRect();
              x += f.left;
              y += f.top;
            }
            return [x, y];
          })()`)).find(Array.isArray);
          assert.ok(button, label + ' has a rendered hit target');
          await shell.click(...button);
          const predicate = label === 'Copy ID' ? `text === '${id}'` : `text.endsWith('#element=${id}') && /^https?:/.test(text)`;
          assert.ok(await until(() => shell.evaluate(`navigator.clipboard.readText().then(text => ${predicate}, () => false)`).catch(() => false), 8000), label + ' updates the actual clipboard');
          const copied = await shell.evaluate('navigator.clipboard.readText()');
          assert.deepEqual(shell.problems, []);
          if (label === 'Copy link to selection') {
            await shell.press('Escape');
            const selected = "document.querySelector('[data-selection-bar]')";
            assert.ok(await until(async () => !(await shell.evaluateAll(selected)).some(Boolean), 5000), 'deselected before navigating');
            const nav = await shell.cdp('Page.navigate', { url: copied });
            assert.equal(nav.errorText, undefined);
            assert.ok(await shell.waitFor(`window === top && location.href === ${JSON.stringify(copied)}`), 'opened the exact clipboard URL');
            assert.ok(await shell.waitFor(selected, 10000), 'reselected in the same tab after full navigation');
            // Simulate following the same copied link again while the canvas is already running.
            await shell.press('Escape');
            assert.ok(await until(async () => !(await shell.evaluateAll(selected)).some(Boolean), 5000), 'deselected after opening');
            await shell.evaluate("history.replaceState(history.state, '', '#')");
            const sameDocument = await shell.cdp('Page.navigate', { url: copied });
            assert.equal(sameDocument.errorText, undefined);
            assert.equal(sameDocument.loaderId, undefined, 'fragment navigation did not reload the Shell');
            assert.ok(await shell.waitFor(selected, 10000), 'reselected after a fragment-only navigation');
            assert.deepEqual(shell.problems, []);
          }
          return copied;
        } finally { await shell.close(); }
      };
      assert.equal(await copy('Copy ID'), id);
      const link = await copy('Copy link to selection');
      assert.equal(link, url + '#element=' + id);
    });

    it('guest links open the global comment controls with the guest role', T, async () => {
      const root = tmpDir('design-guest-frame');
      copyFixture('design', root);
      const index = canvasOf(root);
      index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
      fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
      const server = createTypeServer({ assetsDir: path.join(ctx.typeDir, 'scripts'), idleMs: 0, secret: 'test-owner',
        lanAddresses: () => [], isLocal: req => req.headers['x-test-owner'] === 'yes' });
      await server.listen();
      try {
        const opened = await server.open({ root, type: 'design' });
        const response = await fetch(new URL('/__open-artifacts/share', opened.url), { method: 'POST',
          headers: { authorization: 'Bearer test-owner', 'content-type': 'application/json', 'x-test-owner': 'yes' },
          body: JSON.stringify({ id: opened.id, lan: true }) });
        assert.equal(response.status, 200);
        const { links } = await response.json();
        for (const role of ['commenter', 'viewer']) {
          const page = await (await ctx.browser()).load(links[role].url + '#page=review', { ready: "document.querySelector('input[name=name]')" });
          try {
            await typeInto(page, "document.querySelector('input[name=name]')", role);
            await page.press('Enter');
            assert.ok(await page.waitFor("document.querySelector('header [data-comments-button]')"));
            assert.ok(await page.waitFor("document.querySelector('button[aria-label^=Pages]')?.innerText.includes('Review page')"), 'invite retains the page through sign-in');
            await clickOn(page, buttonNamed('Share'));
            assert.ok(await page.waitFor(buttonNamed('Copy link')));
            assert.equal(await page.evaluate("Boolean(document.querySelector('[data-share-link=viewer]'))"), false);
            assert.equal(await page.evaluate(`Boolean(${buttonNamed('Export')})`), false);
            await page.press('Escape');
            if (role === 'commenter') await postShellComment(page, root);
            else {
              await clickOn(page, buttonNamed('Comments'));
              assert.ok(await page.waitFor("document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')?.innerText.includes('Frame shell review')"));
            }
          } finally { await page.close(); }
        }
      } finally { await server.stop(); }
    });

    it('a served board in a nested export folder follows a prototype link up one level', T, async () => {
      const source = fs.readFileSync(path.join(fixtures, 'design', BOARD), 'utf8');
      const runtime = fs.readFileSync(path.join(ctx.typeDir, 'scripts/support.js'));
      const server = createServer((req, res) => {
        const url = req.url;
        if (url === '/site/flow/support.js' || url === '/site/support.js') {
          res.setHeader('content-type', 'text/javascript');
          return res.end(runtime);
        }
        res.setHeader('content-type', 'text/html');
        if (url === '/site/flow/Start.dc.html') return res.end(source.replace('</p>', '</p><a href="../End.dc.html">Go up</a>'));
        if (url === '/site/End.dc.html') return res.end(source.replace('>Smoke canvas</h1>', '>End screen</h1>'));
        res.writeHead(404); res.end();
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const page = await (await ctx.browser()).load(`http://127.0.0.1:${server.address().port}/site/flow/Start.dc.html`, { ready: "document.querySelector('a[href]')" });
        try {
          await page.evaluate('document.querySelector("a[href]").click()');
          assert.ok(await page.waitFor("location.pathname === '/site/End.dc.html' && document.querySelector('h1')?.textContent === 'End screen'"));
        } finally { await page.close(); }
      } finally {
        const closed = new Promise(resolve => server.close(resolve));
        // Chrome can leave a preconnected socket after its tab closes.
        server.closeAllConnections();
        await closed;
      }
    });

    it('PNG and Figma exports preserve SVG use colours, CSS masks and label positions', T, async () => {
      const { root } = await ctx.openNew('design-icon-export', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        index.launch = { view: 'focused', file: 'Main.dc.html' };
        Object.assign(index.boards['Main.dc.html'], { title: 'Icon samples', w: 180, h: 60 });
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 40 40"><path fill-rule="evenodd" d="M0 0h40v40H0z M10 10v20h20V10z"/></svg>';
        const id = 'abcdeabcdeabcdeabcdeabcdeabcde12';
        fs.mkdirSync(path.join(root, 'project/assets'));
        fs.writeFileSync(path.join(root, 'project/assets', id + '.svg'), svg);
        const file = path.join(root, BOARD);
        const template = `<x-dc><helmet><style>
          body{margin:0}.icon{position:absolute;top:0;width:40px;height:40px}
          .outline{fill:none;stroke:currentColor;stroke-width:4}.disc path{fill:currentColor}
          .mask,.pseudo::before{background:#1674c8;mask:url("/_blob/${id}") center / contain no-repeat}
          .pseudo::before{content:"";position:absolute;inset:0}
        </style></helmet><div style="width:180px;height:60px;background:#fff7d6;color:#333;position:relative">
          <svg class="icon" viewBox="0 0 40 40"><defs><symbol id="outline" class="outline"><rect x="4" y="4" width="32" height="32"/></symbol></defs><use href="#outline" style="color:#c81432"/></svg>
          <div class="icon mask" style="left:40px"></div><div class="icon pseudo" style="left:80px"></div>
          <svg class="icon" style="left:120px" viewBox="0 0 40 40"><defs><symbol id="disc" class="disc"><path d="M0 0h40v40H0z"/></symbol></defs><use href="#disc" style="color:#1e8c3c"/></svg>
          <span id="caption" style="position:absolute;left:6px;top:40px">Icon labels</span></div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const browser = await ctx.browser();
      await withDesignShell(ctx, root, textIn('Icon labels'), async page => {
        const download = async (label, name) => {
          await shellExport(page, label);
          const file = path.join(ctx.downloads, name);
          assert.ok(await until(() => fs.existsSync(file), 30000), name);
          return file;
        };
        const file = await download('PNG · Selected artboard, 1×', 'Icon samples.png');
        const png = fs.readFileSync(file).toString('base64');
        const pixels = await page.evaluate(`(async () => {
          const image = new Image(); image.src = 'data:image/png;base64,${png}'; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
          const g = canvas.getContext('2d'); g.drawImage(image, 0, 0);
          return [4,20,45,60,85,100,140].map(x => [...g.getImageData(x,20,1,1).data].slice(0,3));
        })()`);
        const paper = [255,247,214], blue = [22,116,200];
        assert.deepEqual(pixels, [[200,20,50], paper, blue, paper, blue, paper, [30,140,60]]);
        await page.evaluateAll(`(${buttonNamed('Fill')})?.click()`);
        assert.ok(await page.waitFor(buttonNamed('Preview width')));
        const [width] = (await page.evaluateAll(`parseInt((${buttonNamed('Preview width')})?.textContent)`)).filter(Number.isFinite);
        assert.ok(width > 180);
        const preview = await download(`PNG · Preview width (${width} px), 2×`, `Icon samples ${width}w@2x.png`);
        assert.equal(fs.readFileSync(preview).readUInt32BE(16), 2 * width, 'PNG matches the focused viewport at 2×');
        const flat = await download('HTML · Selected artboard as one page for Figma’s capture extension', 'Icon samples.figma.html');
        assert.doesNotMatch(fs.readFileSync(flat, 'utf8'), /<iframe|<script|\/_blob\//i);
        const capture = await browser.load(pathToFileURL(flat).href, { ready: "document.querySelector('#caption')" });
        try {
          const state = await capture.evaluate(`(async () => {
            const section = document.querySelector('section.artboard'), r = section.getBoundingClientRect();
            const label = document.querySelector('#caption').getBoundingClientRect();
            const symbols = [...section.querySelectorAll('use')].map(use => document.querySelector(use.getAttribute('href')));
            const masks = [...section.querySelectorAll('div,span')].map(el => getComputedStyle(el).maskImage).filter(mask => mask.startsWith('url('));
            const sizes = await Promise.all(masks.map(async mask => {
              const url = mask.slice(5, -2);
              const svg = new DOMParser().parseFromString(await (await fetch(url)).text(), 'image/svg+xml').documentElement;
              return [svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')];
            }));
            return { label: [label.x-r.x, label.y-r.y], stroke: symbols[0].style.stroke, fill: symbols[1].querySelector('path').style.fill, sizes };
          })()`);
          assert.deepEqual(state, {
            label: [6, 40], stroke: 'rgb(200, 20, 50)', fill: 'rgb(30, 140, 60)',
            sizes: [['40', '40', '0 0 40 40'], ['40', '40', '0 0 40 40']],
          });
        } finally { await capture.close(); }
      });
    });
    
    it('PNG and PDF exports draw an artboard in its web font', T, async () => {
      const browser = await ctx.browser();
      fs.mkdirSync(ctx.downloads, { recursive: true });
      await browser.downloadsTo(ctx.downloads);
      const menuItem = text => `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.trim().endsWith(${JSON.stringify(text)}) && item.getAttribute('aria-disabled') !== 'true')`;
      // Inside the bar at both ends, and the paper under it.
      const points = [[30, 26], [170, 26], [30, 80]];
      const exported = async (page, item, name) => {
        const file = path.join(ctx.downloads, name);
        fs.rmSync(file, { force: true });
        await clickOn(page, buttonNamed('Export'));
        assert.ok(await page.waitFor(menuItem(item)), `the Export menu lists ${item}`);
        await clickOn(page, menuItem(item), item);
        assert.ok(await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 30000), `${name} was not saved: ${fs.readdirSync(ctx.downloads)}`);
        return file;
      };
      const focus = async url => {
        const page = await browser.load(new URL('index.html', url).href, { ready: `document.querySelector('[data-board-title="Main.dc.html"]')`, settle: 800 });
        assert.ok(await page.waitFor(WEB_FONT_LOADED, 20000), 'the artboard loaded its web font');
        await clickOn(page, titleAction('Main.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(buttonNamed('Back to canvas')), 'the focused view opened');
        return page;
      };

      const { url } = await ctx.openNew('web-font-export', (_ctx, root) => webFontBoard(root));
      const page = await focus(url);
      try {
        const png = await exported(page, 'Selected artboard, 1×', 'Web font.png');
        const image = await pixelsOf(page, `'data:image/png;base64,${fs.readFileSync(png).toString('base64')}'`, points);
        assert.deepEqual(image, { width: 880, height: 560, pixels: [INK, INK, PAPER] }, 'the PNG lost the web font');
        // A PDF page is the artboard at 2×.
        const pdf = await pixelsOf(page, pdfPagePicture(await exported(page, 'Selected artboard', 'Web font.pdf')), points, 2);
        assert.equal(pdf.width, 1760);
        assert.ok(near(pdf.pixels[0], INK) && near(pdf.pixels[1], INK) && near(pdf.pixels[2], PAPER), `the PDF lost the web font: ${JSON.stringify(pdf.pixels)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }

      // A Flow artboard is cut into paper pages, each rebuilt as SVG shapes: those carry the font too.
      const flow = await ctx.openNew('web-font-flow', (_ctx, root) => webFontBoard(root, { print: 'flow', paper: 'letter' }));
      const paged = await focus(flow.url);
      try {
        const pdf = await pixelsOf(paged, pdfPagePicture(await exported(paged, 'Selected artboard', 'Web font.pdf')), points, 2);
        assert.ok(near(pdf.pixels[0], INK) && near(pdf.pixels[1], INK) && near(pdf.pixels[2], PAPER), `the paged PDF lost the web font: ${JSON.stringify(pdf.pixels)}`);
        assert.deepEqual(paged.problems, []);
      } finally { await paged.close(); }
    });

    for (const renderer of ['webgl', 'dom']) {
      it(`keeps screen-space artboard controls anchored during ${renderer} zoom`, T, async () => {
        const { root, url } = await ctx.openNew('zoom-overlay', (_ctx, root) => {
          copyFixture('design', root);
          const canvas = canvasOf(root);
          canvas.boards['Main.dc.html'].guides = [{ kind: 'grid', size: 16 }];
          fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        });
        const address = new URL('index.html', url);
        if (renderer === 'dom') address.searchParams.set('open_artifacts_engine', 'off');
        const title = `document.querySelector('[data-board-title="Main.dc.html"]')`;
        const board = `document.querySelector('div[data-board="Main.dc.html"]')`;
        const surface = `document.querySelector('[data-canvas-surface]')`;
        const size = `document.querySelector('[data-board-size]')`;
        const camera = renderer === 'webgl' ? 'window.__openArtifactsCanvas()?.zoom' : 'window.__openArtifactsLive()?.camera.zoom';
        const page = await (await ctx.browser()).load(address.href, { ready: `${title} && ${camera}` });
        const point = () => page.evaluate(`(() => { const box = ${title}.getBoundingClientRect(); return [box.left + 12, box.top + 10]; })()`);
        const wheel = deltaY => page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY, modifiers: 2 });
        const zoomTo = async zoom => {
          await ctrlWheelZoom(page, await page.evaluate(camera), zoom);
          assert.ok(await page.waitFor(`Math.abs(${camera} - ${zoom}) < 0.001 && !${surface}.hasAttribute('data-moving')`), `canvas settles at ${zoom}`);
        };
        try {
          await zoomTo(0.43);
          assert.ok(await page.waitFor(`${board}?.offsetWidth === 880`));
          await page.click(...await point());
          assert.ok(await page.waitFor(`${title}.closest('[data-gesture-bound]') && ${size}`), 'clicking the title selects the board');
          await page.evaluate(`(() => {
            const probe = window.titleZoom = { active: true, frames: [] };
            const measure = () => {
              if (!probe.active) return;
              const title = ${title};
              const board = ${board}.getBoundingClientRect();
              const heading = title.getBoundingClientRect();
              const button = title.querySelector('[data-board-action="export"]').getBoundingClientRect();
              const size = ${size}.getBoundingClientRect();
              const guide = document.querySelector('[data-layout-guide="grid"]');
              const guideBox = guide.getBoundingClientRect();
              probe.frames.push({
                boardWidth: board.width, headingHeight: heading.height, font: getComputedStyle(title).fontSize,
                headingGap: board.top - heading.bottom, headingLeft: heading.left - board.left,
                headingWidth: heading.width - Math.max(60, board.width), buttonRight: button.right - board.right,
                buttonWidth: button.width, sizeHeight: size.height, sizeGap: size.top - board.bottom,
                guideLeft: guideBox.left - board.left, guideWidth: guideBox.width - board.width,
                grid: getComputedStyle(guide).backgroundImage,
              });
              requestAnimationFrame(measure);
            };
            requestAnimationFrame(measure);
          })()`);
          for (const delta of [-18, -18, -18, 18, 18, 18, -18, 18]) {
            await wheel(delta);
            await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          }
          const frames = await page.evaluate('window.titleZoom.active = false; window.titleZoom.frames');
          assert.ok(new Set(frames.map(frame => Math.round(frame.boardWidth))).size >= 4, 'sampled multiple projected widths');
          for (const frame of frames) {
            const { boardWidth, font, grid, ...actual } = frame;
            const expected = { headingHeight: 20, headingGap: 2, headingLeft: 0, headingWidth: 0, buttonRight: 0, buttonWidth: 16,
              sizeHeight: 16, sizeGap: 6, guideLeft: 0, guideWidth: 0 };
            assert.equal(font, '11px');
            assert.match(grid, /linear-gradient/);
            for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(actual[key] - value) < 0.15, `${key} at ${boardWidth}px: ${actual[key]}`);
          }

          await zoomTo(0.06);
          // At 60px the title's controls are left to a screen reader: each one is visually hidden.
          assert.ok(await page.waitFor(`${title}.getBoundingClientRect().width === 60 && [...${title}.querySelectorAll('[data-board-actions] > *')].every(el => el.getBoundingClientRect().width <= 1)`));
          await zoomTo(0.02);
          assert.ok(await page.waitFor(`${title}.getClientRects().length === 0`), 'titles below 24 CSS pixels are hidden');
          await zoomTo(0.43);
          if (renderer === 'webgl') {
            await page.evaluate(`(() => {
              const surface = ${surface};
              const observer = new MutationObserver(() => {
                if (surface.hasAttribute('data-gesture') && getComputedStyle(${title}).visibility === 'hidden') {
                  window.titleHiddenDuringDrag = true;
                  observer.disconnect();
                }
              });
              observer.observe(surface, { attributes: true, attributeFilter: ['data-gesture'] });
            })()`);
          }
          const [x, y] = await point();
          await page.dragMouse([x, y], [x + 40, y + 24]);
          assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].x !== 0), 'dragging the title moves the board');
          if (renderer === 'webgl') assert.equal(await page.evaluate('window.titleHiddenDuringDrag'), true);
          assert.ok(await page.waitFor(`getComputedStyle(${title}).visibility === 'visible'`));
          const [left, top] = await point();
          await page.clickTimes(left, top, 2);
          const input = `${title}.querySelector('input[aria-label="Artboard name"]')`;
          assert.ok(await page.waitFor(`${input} === document.activeElement`), 'double-click opens the title editor');
          await page.type('Renamed artboard');
          await page.press('Enter');
          assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].title === 'Renamed artboard'));
          assert.ok(await page.waitFor(`${title}.textContent.includes('Renamed artboard')`));
          await page.clickTimes(...await point(), 2);
          await page.type('Cancelled edit');
          await page.press('Escape');
          assert.ok(await page.waitFor(`!${input} && ${title}.textContent.includes('Renamed artboard')`));
          assert.deepEqual(page.problems, []);
        } finally { await page.close(); }
      });
    }

    // 2026-12-03: a design with several pages opened fitted to every page at once (a small launch page at a few
    // percent), and a `#play-` link fitted its artboard, then snapped back to that view.
    it('opens fitted to the launch page, and a link fitted to its artboard stays there', T, async () => {
      const { url } = await ctx.openNew('launch-fit', (_ctx, root) => {
        copyFixture('design', root);
        const main = fs.readFileSync(path.join(root, BOARD), 'utf8');
        fs.writeFileSync(path.join(root, 'project/Map.dc.html'), main.replaceAll('880', '6000').replaceAll('560', '4000').replaceAll('Smoke canvas', 'Map'));
        const canvas = canvasOf(root);
        canvas.launch = { view: 'canvas', page: 'start' };
        canvas.pages = [{ id: 'start', name: 'Start' }, { id: 'map', name: 'Map' }];
        canvas.boards['Main.dc.html'].page = 'start';
        canvas.boards['Map.dc.html'] = { x: 0, y: 0, w: 6000, h: 4000, page: 'map' };
        canvas.order.push('Map.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const zoom = 'window.__openArtifactsCanvas()?.zoom';
      const resting = `!document.querySelector('[data-canvas-surface]').hasAttribute('data-moving')`;
      const ready = `Boolean(window.__openArtifactsCanvas && document.querySelector('[data-board-title="Main.dc.html"]'))`;
      const steady = async (page) => {
        assert.ok(await page.waitFor(resting));
        const first = await page.evaluate(zoom);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal(await page.evaluate(zoom), first, 'the camera stays where it opened');
        return first;
      };

      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready });
      try {
        const opened = await steady(page);
        // ⇧1 fits the page shown: opening did the same.
        await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
        assert.ok(await page.waitFor(resting));
        assert.ok(Math.abs(await page.evaluate(zoom) - opened) < 0.001, `opened at ${opened}, not fitted to the launch page`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }

      const linked = await (await ctx.browser()).load(`${new URL('index.html', url).href}#play-main`, { ready });
      try {
        const opened = await steady(linked);
        const fitted = await linked.evaluate(`(() => { const s = document.querySelector('[data-canvas-surface]'); return Math.min(2, (s.clientWidth - 160) / 880, (s.clientHeight - 160) / 560); })()`);
        assert.ok(Math.abs(opened - fitted) < 0.001, `the link opened at ${opened}, not fitted to its artboard (${fitted})`);
        assert.deepEqual(linked.problems, []);
      } finally { await linked.close(); }
    });

    it('keeps the WebGL artboard frame through zoom, then rests and reuses it in the overview', T, async () => {
      const { url } = await ctx.openNew('webgl-zoom-artboard', (_ctx, root) => webFontBoard(root));
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: 'window.__openArtifactsCanvas', settle: 0 });
      const board = `document.querySelector('[data-live-board][data-board="Main.dc.html"]')`;
      const surface = `document.querySelector('[data-canvas-surface]')`;
      const camera = 'window.__openArtifactsCanvas()';
      const zoomTo = async (zoom) => {
        await ctrlWheelZoom(page, await page.evaluate(`${camera}.zoom`), zoom);
        assert.ok(await page.evaluate(`new Promise(resolve => {
          const until = performance.now() + 2000;
          const check = () => {
            if (Math.abs(${camera}.zoom - ${zoom}) < 0.001) resolve(true);
            else if (performance.now() > until) resolve(false);
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        })`), `camera reaches ${zoom}`);
      };
      const settled = (holes) => page.waitFor(`!${surface}.hasAttribute('data-moving') && ${camera}.stats.holes === ${holes}`);
      try {
        assert.ok(await page.waitFor(`(${camera}.snapshots === 1) && (${WEB_FONT_LOADED})`, 20000), 'the WebGL canvas has the loaded frame and its snapshot');
        await zoomTo(0.43);
        assert.ok(await settled(1));
        await page.evaluate(`(() => {
          const board = ${board};
          const frame = board.querySelector('iframe');
          const win = frame.contentWindow;
          const probe = window.zoomProbe = { frame, timeOrigin: win.performance.timeOrigin, resizes: 0, styles: [] };
          win.addEventListener('resize', () => probe.resizes++);
          probe.observer = new MutationObserver(() => {
            const { visibility, willChange } = getComputedStyle(board);
            probe.styles.push([visibility, willChange]);
          });
          probe.observer.observe(board, { attributes: true, attributeFilter: ['style', 'data-live-visible'] });
        })()`);
        for (const zoom of [0.5, 0.58, 0.43]) await zoomTo(zoom);
        assert.ok(await settled(1));
        const motion = await page.evaluate(`(() => {
          const { observer, styles, resizes } = window.zoomProbe;
          observer.disconnect();
          const board = ${board};
          const box = board.getBoundingClientRect();
          const viewport = ${surface}.getBoundingClientRect();
          const camera = window.__openArtifactsLive().camera;
          return { optimized: styles.some(([, willChange]) => willChange === 'transform'),
            hidden: styles.filter(([visibility]) => visibility === 'hidden').length, resizes,
            willChange: getComputedStyle(board).willChange, width: box.width, height: box.height,
            dx: box.left - viewport.left - camera.x, dy: box.top - viewport.top - camera.y };
        })()`);
        assert.ok(motion.optimized, 'observed composited transforms during the zoom');
        assert.equal(motion.hidden, 0, 'the frame did not switch to its uploaded texture during zoom');
        assert.equal(motion.resizes, 0, 'zoom did not resize the frame viewport');
        assert.equal(motion.willChange, 'auto');
        assert.ok(Math.abs(motion.width - 880 * 0.43) < 0.1 && Math.abs(motion.height - 560 * 0.43) < 0.1);
        assert.ok(Math.abs(motion.dx) < 0.1 && Math.abs(motion.dy) < 0.1);

        for (const [zoom, holes] of [[0.305, 1], [0.292, 0], [0.31, 0], [0.295, 0], [0.33, 1]]) {
          await zoomTo(zoom);
          assert.ok(await settled(holes), `the overview state at ${zoom} has ${holes} live holes`);
          assert.equal(await page.evaluate(`getComputedStyle(${board}).visibility`), holes ? 'visible' : 'hidden');
        }
        assert.ok(await page.evaluate(`(() => {
          const frame = ${board}.querySelector('iframe');
          return frame === window.zoomProbe.frame && frame.contentWindow.performance.timeOrigin === window.zoomProbe.timeOrigin;
        })()`), 'the overview reused the same booted frame');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // 2026-11-27: the one-file HTML export follows `@import` into stylesheets it inlines; a "fill" artboard much taller
    // than its content says the file ends in blank space; the entire project's zip carries canvas.json, no hidden files.
    it('one-file HTML embeds @imported styles, a fill artboard names its blank tail, the project zip skips hidden files', T, async () => {
      const browser = await ctx.browser();
      fs.mkdirSync(ctx.downloads, { recursive: true });
      await browser.downloadsTo(ctx.downloads);
      const menuItem = text => `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.trim().endsWith(${JSON.stringify(text)}) && item.getAttribute('aria-disabled') !== 'true')`;
      const toastText = page => page.evaluate("[...document.querySelectorAll('[data-toast]')].map(el => el.innerText).join(' | ')");
      const exported = async (page, item, match) => {
        const before = new Set(fs.readdirSync(ctx.downloads));
        await clickOn(page, buttonNamed('Export'));
        assert.ok(await page.waitFor(menuItem(item)), `the Export menu lists ${item}`);
        await page.evaluate(`(${menuItem(item)}).scrollIntoView({ block: 'center' })`);
        await clickOn(page, menuItem(item), item);
        let name;
        assert.ok(await until(() => (name = fs.readdirSync(ctx.downloads).find(file => !before.has(file) && match.test(file) && fs.statSync(path.join(ctx.downloads, file)).size > 0)), 30000), `${item} was not saved: ${await toastText(page)}`);
        return path.join(ctx.downloads, name);
      };
      const { url } = await ctx.openNew('export-extras', (_ctx, root) => {
        copyFixture('design', root);
        for (const dir of ['css', 'img', '.cache']) fs.mkdirSync(path.join(root, 'project', dir));
        fs.writeFileSync(path.join(root, 'project/img/dot.png'), png([20, 120, 220]));
        fs.writeFileSync(path.join(root, 'project/look.css'), '@import "css/hero.css";\n');
        fs.writeFileSync(path.join(root, 'project/css/hero.css'), '/* url(gone.png) */ #hero { background: url(../img/dot.png) 0 0 / 100% 100%; }\n');
        fs.writeFileSync(path.join(root, 'project/.cache/state.txt'), 'hidden');
        fs.writeFileSync(path.join(root, 'project/.notes'), 'hidden');
        const index = canvasOf(root);
        Object.assign(index.boards['Main.dc.html'], { title: 'Tall page', w: 600, h: 1080, expand: 'fill' });
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
        const file = path.join(root, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
          .replace('<script src="./support.js"></script>', '<script src="./support.js"></script>\n<link rel="stylesheet" href="look.css">')
          .replace(/<x-dc>[\s\S]*?<\/x-dc>/, '<x-dc><helmet><style>body{margin:0}</style></helmet><div id="hero" style="width:600px;height:300px"><p style="margin:0">Short content</p></div></x-dc>')
          .replace('"width":880,"height":560', '"width":600,"height":1080'));
      });
      const page = await browser.load(new URL('index.html', url).href, { ready: `document.querySelector('[data-board-title="Main.dc.html"]')`, settle: 800 });
      try {
        await clickOn(page, titleAction('Main.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(buttonNamed('Back to canvas')), 'the focused view opened');

        const single = await exported(page, 'Selected artboard as one file that works offline', /^Tall page.*\.html$/);
        const html = fs.readFileSync(single, 'utf8');
        assert.doesNotMatch(html, /@import "css\/hero\.css"/, 'the import is written in place');
        assert.match(html, /\/\* url\(gone\.png\) \*\//, 'a comment is left as it was');
        const offline = await browser.load(pathToFileURL(single).href, { ready: "document.querySelector('#hero')" });
        try {
          assert.match(await offline.evaluate("getComputedStyle(document.querySelector('#hero')).backgroundImage"), /^url\("data:image\/png;base64,/);
        } finally { await offline.close(); }

        await exported(page, 'Selected artboard', /^Tall page.*\.pdf$/);
        const notice = /“Tall page”’s frame is about (\d+) px taller than its content, so the file ends with that much blank space\./;
        assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-toast]')].some(el => el.innerText.includes('px taller than its content'))`, 10000), `no blank-space notice: ${await toastText(page)}`);
        const px = Number(notice.exec(await toastText(page))[1]);
        assert.ok(px % 10 === 0 && px >= 700 && px <= 800, `about 780 px of blank space, said ${px}`);

        const zip = await exported(page, 'Entire project (.zip)', /\.zip$/);
        const names = zipNames(fs.readFileSync(zip));
        for (const name of ['canvas.json', 'Main.dc.html', 'look.css', 'css/hero.css', 'img/dot.png', 'support.js', 'index.html', 'README.md']) assert.ok(names.includes(name), `the zip holds ${name}: ${names}`);
        assert.ok(!names.some(name => name.split('/').some(part => part.startsWith('.'))), `no hidden files: ${names}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('zoomed out, an artboard shows a sharp snapshot in its web font, and keeps its frame for zooming back in', T, async () => {
      const { url } = await ctx.openNew('web-font-snapshot', (_ctx, root) => webFontBoard(root));
      // The DOM canvas shows a snapshot as an image the test can read (the engine draws it into its own canvas).
      const page = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: 'window.__openArtifactsLive', settle: 0 });
      const live = expression => `(live => ${expression})(window.__openArtifactsLive())`;
      const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      const snapshot = `document.querySelector('[data-board="Main.dc.html"] img[data-board-snapshot]')`;
      const zoomUntil = async (deltaY, done) => {
        for (let i = 0; i < 120 && !(await page.evaluate(live(done))); i++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY, modifiers: 2 });
        assert.ok(await page.evaluate(live(done)), `the canvas did not zoom: ${JSON.stringify(await page.evaluate(live('live.camera')))}`);
      };
      try {
        assert.ok(await page.waitFor(WEB_FONT_LOADED, 20000), 'the artboard loaded its web font');
        assert.ok(await page.waitFor(live('live.snapshots === 1 && live.live.length === 1 && live.resting.length === 0'), 20000), 'the live artboard got its snapshot');
        const booted = await page.evaluate(`${frame}.contentWindow.performance.timeOrigin`);

        // Below 30 % the snapshot stands for the artboard; its frame rests behind it.
        await zoomUntil(12, 'live.camera.zoom < 0.25');
        assert.ok(await page.waitFor(`${live('live.resting.length === 1')} && ${snapshot}?.complete`, 10000), 'the artboard did not go to its snapshot');
        assert.equal(await page.evaluate(`getComputedStyle(${frame}).visibility`), 'hidden', 'the resting frame is hidden');
        // At the artboard's own size (880 × 560 is small enough), in the web font.
        assert.deepEqual((await pixelsOf(page, snapshot, [[30, 26], [170, 26], [30, 80]])).width, 880);
        const { pixels } = await pixelsOf(page, snapshot, [[30, 26], [170, 26], [30, 80]]);
        assert.ok(near(pixels[0], INK) && near(pixels[1], INK) && near(pixels[2], PAPER), `the snapshot lost the web font: ${JSON.stringify(pixels)}`);

        // Back in: the same frame shows again, nothing loaded a second time.
        await zoomUntil(-12, 'live.camera.zoom > 0.4');
        assert.ok(await page.waitFor(`${live('live.resting.length === 0 && live.live.length === 1')} && !${snapshot}`, 10000), 'the frame did not take over again');
        assert.equal(await page.evaluate(`getComputedStyle(${frame}).visibility`), 'visible');
        assert.equal(await page.evaluate(`${frame}.contentWindow.performance.timeOrigin`), booted, 'the artboard booted again');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // A component-only publish used to leave both its direct and nested importers showing old snapshots.
    for (const frames of ['resting', 'unmounted']) {
      it(`refreshes direct and nested component snapshots at overview zoom with ${frames} frames`, T, async () => {
        const names = ['Main', 'Wrapper', 'Page', 'Control'];
        const { url, root } = await ctx.openNew('overview-imports', (_ctx, root) => {
          copyFixture('design', root);
          const index = canvasOf(root);
          const original = fs.readFileSync(path.join(root, BOARD), 'utf8');
          const swatch = colour => `<div style="width:420px;height:240px;background:${colour}"></div>`;
          const imported = name => `<dc-import name="${name}" hint-size="420,240"></dc-import>`;
          const bodies = [swatch('#aa3300'), imported('Main'), imported('Wrapper'), swatch('#335588')];
          for (const [i, name] of names.entries()) {
            const file = name + '.dc.html';
            index.boards[file] = { x: (i % 2) * 480, y: Math.floor(i / 2) * 300, w: 420, h: 240 };
            fs.writeFileSync(path.join(root, 'project', file), original.replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc>${bodies[i]}</x-dc>`));
          }
          // Fitting a wide canvas starts below the live threshold, so even the first snapshots release their frames.
          if (frames === 'unmounted') index.boards['Control.dc.html'].x = 8000;
          index.order = Object.keys(index.boards);
          fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
        });
        const page = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: 'window.__openArtifactsLive', settle: 0 });
        const live = 'window.__openArtifactsLive()';
        const image = name => `document.querySelector('[data-board="${name}.dc.html"] img[data-board-snapshot]')`;
        const swatches = async () => {
          const colours = [];
          for (const name of names) colours.push((await pixelsOf(page, image(name), [[100, 100]])).pixels[0]);
          return colours;
        };
        try {
          assert.ok(await page.waitFor(`${live}.snapshots === 4`, 20000));
          const zoom = await page.evaluate(`${live}.camera.zoom`);
          await ctrlWheelZoom(page, zoom, 0.2);
          assert.ok(await page.waitFor(names.map(name => `${image(name)}?.complete`).join(' && ')));
          const settled = frames === 'unmounted' ? `${live}.live.length === 0` : `${live}.resting.length === 4`;
          assert.ok(await page.waitFor(settled));
          const before = await swatches();
          assert.ok(before.slice(0, 3).every(pixel => near(pixel, [170, 51, 0])), JSON.stringify(before));
          const urls = await page.evaluate(`[${names.map(name => image(name) + '.src').join(',')}]`);
          const source = fs.readFileSync(path.join(root, BOARD), 'utf8');
          assert.equal((await publish(url, { [BOARD]: source.replace('#aa3300', '#008844') })).status, 200);
          const refreshed = names.slice(0, 3).map((name, i) =>
            `(${image(name)}?.complete && ${image(name)}.src !== ${JSON.stringify(urls[i])})`);
          assert.ok(await page.waitFor([settled, ...refreshed].join(' && '), 10000), 'all three affected snapshots must refresh at 20%');
          const after = await swatches();
          assert.ok(after.slice(0, 3).every(pixel => near(pixel, [0, 136, 68])), JSON.stringify(after));
          assert.equal(await page.evaluate(`${image('Control')}.src`), urls[3], 'the unrelated snapshot was reused');
          assert.ok(Math.abs(await page.evaluate(`${live}.camera.zoom`) - 0.2) < 0.002);
          assert.deepEqual(page.problems, []);
        } finally { await page.close(); }
      });
    }

    it('zoomed out, an artboard set in a big CJK web font shows its snapshot in a subset of the font', T, async () => {
      const { url } = await ctx.openNew('web-font-subset', (_ctx, root) => webFontBoard(root, {}, { han: true }));
      const page = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: 'window.__openArtifactsLive', settle: 0 });
      const live = expression => `(live => ${expression})(window.__openArtifactsLive())`;
      const snapshot = `document.querySelector('[data-board="Main.dc.html"] img[data-board-snapshot]')`;
      try {
        assert.ok(await page.waitFor(WEB_FONT_LOADED, 20000), 'the artboard loaded its web font');
        assert.ok(await page.waitFor(live('live.snapshots === 1'), 20000), 'the artboard got its snapshot');
        for (let i = 0; i < 120 && !(await page.evaluate(live('live.camera.zoom < 0.25'))); i++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: 12, modifiers: 2 });
        assert.ok(await page.waitFor(`${live('live.resting.length === 1')} && ${snapshot}?.complete`, 10000), 'the artboard did not go to its snapshot');
        // The ideographs of the bar are in the subset: a solid bar, as on the page.
        const { pixels } = await pixelsOf(page, snapshot, [[30, 26], [170, 26], [30, 80]]);
        assert.ok(near(pixels[0], INK) && near(pixels[1], INK) && near(pixels[2], PAPER), `the snapshot lost the web font: ${JSON.stringify(pixels)}`);
        const fonts = await page.evaluate(live('live.fonts'));
        assert.ok(fonts.subsets >= 1, `the font was not inlined as a subset: ${JSON.stringify(fonts)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('brings a piece of text the agent shows into view, once', T, async () => {
      const { root, url } = await ctx.openNew('show-text', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.boards['Far.dc.html'] = { ...canvas.boards['Main.dc.html'], title: 'Far', x: 4000, y: 2400 };
        canvas.order.push('Far.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        const source = fs.readFileSync(path.join(root, BOARD), 'utf8');
        fs.writeFileSync(path.join(root, 'project/Far.dc.html'), source.replace('An artboard the smoke test opens.', 'Fresh <b>spring menu</b>, served all day.'));
      });
      const address = new URL('index.html', url);
      address.searchParams.set('open_artifacts_engine', 'off');
      const camera = 'window.__openArtifactsLive()?.camera';
      // Zoomed out, the canvas draws the artboards as pictures: the frame with the words is mounted once the view nears it.
      // Where the bold words are on screen, in px.
      const words = `(() => {
        const frame = document.querySelector('iframe[data-board="Far.dc.html"]');
        const bold = frame?.contentDocument?.querySelector('b');
        if (!bold) return null;
        const outer = frame.getBoundingClientRect();
        const inner = bold.getBoundingClientRect();
        const scale = outer.width / frame.offsetWidth;
        return { left: outer.left + inner.left * scale, top: outer.top + inner.top * scale, width: inner.width * scale, height: inner.height * scale };
      })()`;
      const browser = await ctx.browser();
      let page = await browser.load(address.href, { ready: `document.querySelector('[data-board-title="Far.dc.html"]') && ${camera}` });
      try {
        const before = await page.evaluate(`${camera}.zoom`);
        const shown = await ctx.cli.json(['show', root, 'Far.dc.html', '--text', 'spring menu']);
        assert.ok(shown.pages >= 1, 'the open page heard it');
        assert.deepEqual(shown.shows.text, ['spring menu']);
        assert.ok(await page.waitFor(`(() => {
          const box = ${words};
          return box && Math.abs(${camera}.zoom - 2) < 0.01 && box.left >= 0 && box.top >= 0 && box.left + box.width <= innerWidth && box.top + box.height <= innerHeight
            && Math.abs(box.left + box.width / 2 - innerWidth / 2) < 40;
        })()`, 8000), 'the view zooms in on the words, centred, no closer than 2×');
        const zoomed = await page.evaluate(`${camera}.zoom`);
        assert.ok(zoomed > before * 2);
        await page.close();
        // A page opened afterwards does not go there again.
        page = await browser.load(address.href, { ready: `document.querySelector('[data-board-title="Far.dc.html"]') && ${camera}` });
        await new Promise(done => setTimeout(done, 1500));
        assert.ok(await page.evaluate(`${camera}.zoom`) < zoomed / 2, 'a reload stays on the whole canvas');
        const done = await ctx.cli.json(['show', root, '--done']);
        assert.equal(done.shows, null);
        const refused = await ctx.cli.run(['show', root, '--text', 'spring menu']);
        assert.notEqual(refused.code, 0);
        assert.match(refused.stderr, /exactly one artboard/);
      } finally { await page.close(); }
    });

    it('pastes foreign artboards with their display names and connected imports', T, async () => {
      const { root, url } = await ctx.openNew('paste-artboards');
      const original = fs.readFileSync(path.join(root, BOARD), 'utf8');
      const wrap = original.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, '<dc-import name="Hero 2"></dc-import>');
      const boards = [{ stem: 'Hero 2', src: original, dx: 0 }, { stem: 'Wrap', src: wrap, dx: 960 }].map(b => ({ ...b, dy: 0, w: 880, h: 560 }));
      const encoded = Buffer.from(JSON.stringify({ appifact: 1, kind: 'design-artboards', data: { artboards: boards } })).toString('base64');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas') });
      try {
        await page.evaluate(`(() => { const data = new DataTransfer(); data.setData('text/html', '<span data-appifact-object="${encoded}">Boards</span>'); window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data })); })()`);
        await clickOn(page, buttonNamed('Paste with code'));
        assert.ok(await until(() => canvasOf(root).boards['Wrap.dc.html'], 10000));
        assert.equal(canvasOf(root).boards['Hero-2.dc.html'].title, 'Hero 2');
        assert.match(fs.readFileSync(path.join(root, 'project/Wrap.dc.html'), 'utf8'), /<dc-import name="Hero-2">/);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Send to agent: the composer’s request reaches wait', T, async () => {
      const { root, url } = await ctx.openNew('send');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const w = await startWait(ctx, root, 60);
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => /^Ask /.test(b.textContent.trim()))`, 'the Ask button');
        const area = `document.querySelector('textarea[placeholder^="Describe the change"]')`;
        assert.ok(await page.waitFor(area, 10000), 'the composer did not open, or does not see the waiting agent');
        await typeInto(page, area, 'Make the heading terracotta.');
        await clickOn(page, buttonNamed('Send'));
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /^\[Artifact edit request sent to agent\] /m);
        assert.match(stdout, /^Make the heading terracotta\.$/m);
        assert.ok(await page.waitFor(`!(${area})`, 5000), 'the composer stayed open after sending');
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('Send to agent with two elements selected: the request keeps the words as typed and the selection at Send', T, async () => {
      const { root, url } = await ctx.openNew('request-parts');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const pointAt = selector => page.evaluate(`(() => {
        const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
        const rect = frame.getBoundingClientRect();
        const box = frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        const zoom = rect.width / frame.offsetWidth;
        return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
      })()`);
      const w = await startWait(ctx, root, 60);
      try {
        await page.click(...await pointAt('h1'));
        await page.click(...await pointAt('p'), { shift: true });
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => /^Ask /.test(b.textContent.trim()))`, 'the Ask button');
        const area = `document.querySelector('textarea[placeholder^="Describe the change"]')`;
        assert.ok(await page.waitFor(area, 10000), 'the composer did not open');
        await typeInto(page, area, 'Make these terracotta');
        await page.press('Enter');
        await page.type('and a little larger');
        await clickOn(page, buttonNamed('Send'));
        // The selection changes right after Send: what was sent stays as it was.
        await page.press('Escape');
        await page.press('Escape');
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /^Make these terracotta\nand a little larger$/m);
        const takenDir = path.join(root, '_agent', 'taken');
        const sent = fs.readdirSync(takenDir).map(name => JSON.parse(fs.readFileSync(path.join(takenDir, name), 'utf8'))).find(r => r.title === 'Send to agent');
        assert.ok(sent, 'no request in _agent/taken');
        assert.equal(sent.userText, 'Make these terracotta\nand a little larger');
        assert.ok(sent.text.startsWith(sent.userText), 'the agent reads the words first');
        assert.equal(sent.selectionSnapshot?.kind, 'elements');
        assert.equal(sent.selectionSnapshot.count, 2);
        assert.equal(sent.selectionSnapshot.label, '2 selected elements');
        assert.equal(sent.selectionSnapshot.where, undefined, 'the fixture canvas names no page, so the snapshot says none');
        assert.equal(sent.selectionSnapshot.items.length, 2);
        assert.ok(sent.selectionSnapshot.items.some(item => /Smoke canvas/.test(item.label ?? '')), JSON.stringify(sent.selectionSnapshot));
        assert.deepEqual(page.problems, []);
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('Send to agent over 8000 UTF-8 bytes is refused: the composer stays open with the draft and nothing is queued', T, async () => {
      const { root, url } = await ctx.openNew('ask-too-long');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => /^Ask /.test(b.textContent.trim()))`, 'the Ask button');
        const area = `document.querySelector('textarea[placeholder]')`;
        assert.ok(await page.waitFor(area, 10000), 'the composer did not open');
        await page.evaluate(`(${area}).focus()`);
        // 2,667 CJK characters are 8,001 bytes, far under 8000 UTF-16 units.
        const wide = '蓝'.repeat(2667);
        await page.cdp('Input.insertText', { text: wide });
        await clickOn(page, buttonNamed('Send'));
        assert.ok(await page.waitFor("document.body.innerText.includes('That’s too long to send.')", 10000), 'the page does not say the request is too long');
        assert.equal(await page.evaluate(`(${area})?.value`), wide, 'the composer stays open with the draft');
        const inbox = path.join(root, '_agent', 'inbox');
        assert.ok(!fs.existsSync(inbox) || fs.readdirSync(inbox).length === 0, 'nothing was queued');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    const throwing = (ctx_, root) => {
      copyFixture('design', root);
      const board = path.join(root, BOARD);
      fs.writeFileSync(board, fs.readFileSync(board, 'utf8').replace("return { accent: this.props.accent ?? '#666666' };", "throw new Error('e2e board error');"));
    };

    it('a board that throws shows its error, and "Ask agent to fix" sends it', { timeout: 120000 }, async () => {
      const { root, url } = await ctx.openNew('throwing', throwing);
      const w = await startWait(ctx, root, 90);
      // A board that throws draws nothing: the page is ready once it shows the board's error.
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Ask agent to fix'), settle: 1000, ignore: [/e2e board error/] });
      try {
        assert.ok(await page.waitFor(textIn('Ask agent to fix'), 1000), 'the board shows no error, or no "Ask agent to fix"');
        await clickOn(page, buttonNamed('Ask agent to fix'));
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /^\[Artifact edit request sent to agent\] Ask agent to fix$/m);
        assert.match(stdout, /Fix the errors in Main\.dc\.html\./);
        assert.match(stdout, /e2e board error/);
        assert.deepEqual(page.problems, []);
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('"1 error" lists the artboards with errors and asks for all of them; a closed notice leaves a mark that brings it back', { timeout: 120000 }, async () => {
      const { root, url } = await ctx.openNew('throwing-list', throwing);
      const notice = `document.querySelector('[data-error-notice="Main.dc.html"]')`;
      const mark = `document.querySelector('[data-error-mark="Main.dc.html"]')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `Boolean(${notice})`, settle: 1000, ignore: [/e2e board error/] });
      let w = null;
      try {
        // The notice under the artboard, and the count at the top right.
        assert.match(await page.evaluate(`${notice}.textContent`), /1 error/);
        assert.ok(await page.evaluate(`Boolean(${buttonNamed('1 error on 1 artboard')})`), 'no "1 error" at the top right');

        // Closing the notice leaves a mark in the artboard's name strip; the mark brings it back.
        await clickOn(page, buttonNamed('Dismiss error notice on artboard Main'));
        assert.ok(await page.waitFor(`!${notice} && Boolean(${mark})`, 5000), 'the notice did not close into a mark');
        await clickOn(page, mark);
        assert.ok(await page.waitFor(`Boolean(${notice}) && !${mark}`, 5000), 'the mark did not bring the notice back');

        // The list names the artboard and its message, and asks for all of them.
        await clickOn(page, buttonNamed('1 error on 1 artboard'));
        assert.ok(await page.waitFor(`${textIn('Artboards with errors')} && [...document.querySelectorAll('[role="menu"]')].some(m => m.textContent.includes('e2e board error'))`, 5000), 'the list shows no error');
        w = await startWait(ctx, root, 90);
        await clickOn(page, `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(b => b.textContent.trim() === 'Ask agent to fix')`, 'the list\'s "Ask agent to fix"');
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /^\[Artifact edit request sent to agent\] Ask agent to fix$/m);
        assert.match(stdout, /Fix the errors in Main\.dc\.html\./);
        assert.match(stdout, /\[\w+\] e2e board error/, 'each message goes with its kind in brackets');
        assert.deepEqual(page.problems, []);
      } finally {
        w?.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('a pasted image becomes an image note, uploaded and saved in canvas.json', T, async () => {
      const { root, url } = await ctx.openNew('paste');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        const bytes = [...png([1, 2, 3])];
        await page.evaluate(`(() => {
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(${JSON.stringify(bytes)})], 'pasted.png', { type: 'image/png' }));
          document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        })()`);
        let note;
        assert.ok(
          await until(() => (note = Object.values(canvasOf(root).notes).find(n => n.kind === 'image' || n.type === 'image' || n.src)), 15000),
          `no image note in canvas.json: ${JSON.stringify(canvasOf(root).notes)}`,
        );
        assert.match(note.src, /^\/_blob\/[0-9a-f]{32}$/, JSON.stringify(note));
        const served = await fetch(new URL(note.src, url));
        assert.equal(served.status, 200);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('pastes a clipboard image at the clicked point inside an artboard', T, async () => {
      const { root, url } = await ctx.openNew('board-image-paste');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas') });
      try {
        await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          read: async () => [{ types: ['image/png'], getType: async () => new Blob([new Uint8Array(${JSON.stringify([...png([4, 5, 6])])})], {type:'image/png'}) }]
        } })`);
        const at = await page.evaluate(`(() => {
          const rect = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect();
          return { x: rect.x + rect.width * 0.4, y: rect.y + rect.height * 0.5 };
        })()`);
        await page.rightClick(at.x, at.y);
        await clickOn(page, `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim().startsWith('Paste⌘V'))`);
        assert.ok(await until(() => /<img src="\/_blob\//.test(fs.readFileSync(path.join(root, BOARD), 'utf8')), 10000));
        assert.equal(Object.keys(canvasOf(root).notes).length, 0);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('property fields: font search, Enter keeps focus, ⌘Z undoes; a linked element shows its link; menus fit a short window', T, async () => {
      const { root, url } = await ctx.openNew('fields', (_ctx, root) => {
        copyFixture('design', root);
        const board = path.join(root, BOARD);
        fs.writeFileSync(board, fs.readFileSync(board, 'utf8').replace('</p>', '</p><a href="https://example.com/docs?ref=1" style="font-size: 24px">Read the docs</a>'));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const pointAt = selector => page.evaluate(`(() => {
        const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
        const rect = frame.getBoundingClientRect();
        const box = frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        const zoom = rect.width / frame.offsetWidth;
        return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
      })()`);
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      try {
        // A linked element shows a card with its address; an unlinked one shows none.
        await page.hover(...await pointAt('a'));
        assert.ok(await page.waitFor(`document.querySelector('[data-hover-link]')?.innerText.includes('example.com/docs')`), 'the link card shows');
        assert.ok(await page.evaluate(`!!document.querySelector('[data-hover-link] [aria-label="Open https://example.com/docs?ref=1"]')`));
        await page.hover(...await pointAt('p'));
        assert.ok(await page.waitFor(`!document.querySelector('[data-hover-link]')`, 5000), 'the card goes once the pointer leaves the link');

        await page.click(...await pointAt('h1'));
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(buttonNamed('Font')), 'the properties panel shows the text fields');
        await clickOn(page, buttonNamed('Font'));
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Search fonts'`));
        await page.type('Helv');
        assert.ok(await page.waitFor(`(() => { const shown = [...document.querySelectorAll('[role=option]')]; return shown.length === 1 && /helv/i.test(shown[0].textContent); })()`), 'the search narrows the list');
        await page.press('Enter');
        assert.ok(await until(() => /<h1 style=.[^>]*font-family:[^;>]*Helvetica Neue/.test(boardText()), 10000), 'the font searched for is saved');

        const size = `document.querySelector('input[aria-label="Font size"]')`;
        await clickOn(page, size);
        await page.evaluate(`${size}.select()`);
        await page.type('40');
        await page.press('Enter');
        assert.ok(await until(() => /<h1 style=.[^>]*font-size: 40px/.test(boardText()), 10000), 'Enter commits the size');
        assert.ok(await page.waitFor(`document.activeElement === ${size}`), 'Enter keeps the field focused');
        await page.press('z', mod);
        assert.ok(await until(() => !/font-size: 40px/.test(boardText()), 10000), '⌘Z in the committed field undoes the edit');
        assert.ok(await until(() => /font-family:[^;>]*Helvetica Neue/.test(boardText()), 2000), 'only the last edit is undone');

        await page.press('Escape');
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 273, deviceScaleFactor: 1, mobile: false });
        await page.waitFor('innerHeight === 273');
        const inBoard = await page.evaluate(`(() => {
          const rect = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect();
          const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight);
          return [Math.max(rect.left, 0) + 40, (top + bottom) / 2];
        })()`);
        await page.rightClick(...inBoard);
        const menu = `document.querySelector('[role=menu]')`;
        assert.ok(await page.waitFor(menu));
        const fit = await page.evaluate(`(() => { const el = ${menu}; return { bottom: el.getBoundingClientRect().bottom, top: el.getBoundingClientRect().top, overflow: getComputedStyle(el).overflowY, scrolls: el.scrollHeight > el.clientHeight }; })()`);
        assert.ok(fit.top >= -1 && fit.bottom <= 274, JSON.stringify(fit));
        assert.equal(fit.overflow, 'auto');
        assert.ok(fit.scrolls, 'the long menu scrolls inside the short window');
        await page.cdp('Emulation.clearDeviceMetricsOverride', {});
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('number fields hold a value at their limits, refuse a minus sign, and say so', T, async () => {
      const { root, url } = await ctx.openNew('field-limits', (_ctx, root) => copyFixture('design', root));
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const status = phrase => `[...document.querySelectorAll('[role=status][aria-live]')].some(el => el.textContent.includes(${JSON.stringify(phrase)}))`;
      const field = label => `document.querySelector('input[aria-label="${label}"]')`;
      const reach = async label => {
        await page.evaluate(`${field(label)}.scrollIntoView({ block: 'center' })`);
        await clickOn(page, field(label));
      };
      const typeIn = async (label, text) => {
        await reach(label);
        await page.evaluate(`${field(label)}.select()`);
        await page.type(text);
        await page.press('Enter');
      };
      try {
        const h1 = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('h1').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        await page.click(...h1);
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(field('Opacity')), 'the properties panel shows');

        await typeIn('Opacity', '40');
        assert.ok(await until(() => /<h1 style=.[^>]*opacity: 0.4/.test(boardText()), 10000), 'a value inside the limits is kept');
        await typeIn('Opacity', '150');
        assert.ok(await page.waitFor(status('Changed to 100 %. Opacity can’t go higher.'), 5000), 'the limit is said');
        // 100 % is no inline opacity: the field shows it in grey.
        assert.ok(await page.waitFor(`(${field('Opacity')}.value || ${field('Opacity')}.placeholder) === '100'`, 5000), 'the field shows 100');
        assert.ok(await until(() => !/opacity:/.test(boardText()), 10000), 'the value is held at 100 %');

        await typeIn('Opacity', 'half');
        assert.ok(await page.waitFor(status('Nothing changed. Opacity takes a number in %.'), 5000), 'text that is no number is refused');
        assert.equal(await page.evaluate(`${field('Opacity')}.value`), '');

        // Pasted text that starts with a minus sign: the number is kept without it.
        await reach('Padding');
        await page.evaluate(`(() => {
          const input = ${field('Padding')};
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '−8');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.press('Enter');
        assert.ok(await page.waitFor(status('Minus sign ignored. Padding doesn’t take negative numbers.'), 5000), 'the minus sign is said');
        assert.ok(await until(() => /<h1 style=.[^>]*padding: 8px/.test(boardText()), 10000), 'the number is kept without its minus sign');
        await page.evaluate(`${field('Padding')}.setSelectionRange(0, 0)`);
        await page.type('-');
        assert.equal(await page.evaluate(`${field('Padding')}.value`), '8', 'the minus key types nothing');
        await page.press('Escape');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('the opacity slider: a cancelled drag ends and is one undo step; keys step it', T, async () => {
      const { root, url } = await ctx.openNew('opacity-slider', (_ctx, root) => copyFixture('design', root));
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const slider = `document.querySelector('[role=slider][aria-label="Opacity slider"], [aria-label="Opacity slider"] [role=slider], input[type=range][aria-label="Opacity slider"]')`;
      try {
        const h1 = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('h1').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        await page.click(...h1);
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(slider), 'the opacity slider shows');
        await page.evaluate(`${slider}.scrollIntoView({ block: 'center' })`);
        const track = await page.evaluate(`(() => {
          const control = ${slider}.closest('[data-orientation]')?.parentElement ?? ${slider}.parentElement;
          const box = control.getBoundingClientRect();
          return { left: box.left, width: box.width, y: box.top + box.height / 2 };
        })()`);
        const at = share => track.left + track.width * share;
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at(0.95), y: track.y });
        await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: at(0.95), y: track.y, button: 'left', buttons: 1, clickCount: 1 });
        for (const share of [0.8, 0.65, 0.5]) {
          await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at(share), y: track.y, button: 'left', buttons: 1 });
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        // The pointer is cancelled (a system gesture): the drag ends and is written.
        await page.evaluate(`${slider}.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))`);
        assert.ok(await until(() => /<h1 style=.[^>]*opacity: 0\.[3-6]/.test(boardText()), 10000), 'the drag is written');
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at(0.2), y: track.y, button: 'left', buttons: 0, clickCount: 1 });
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at(0.1), y: track.y });
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.ok(/<h1 style=.[^>]*opacity: 0\.[3-6]/.test(boardText()), 'moves after the cancel change nothing');
        await page.evaluate('document.activeElement?.blur()');
        await page.press('z', mod);
        assert.ok(await until(() => !/opacity:/.test(boardText()), 10000), 'one undo takes the whole drag back');

        // Keys: Home to 0, PageUp ten steps.
        await page.evaluate(`${slider}.focus()`);
        await page.press('Home');
        assert.ok(await until(() => /<h1 style=.[^>]*opacity: 0[;"']/.test(boardText()), 10000), 'Home goes to 0');
        await page.press('ArrowUp');
        // PageUp has no key code in the helper: press it raw.
        await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 });
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 });
        assert.ok(await until(() => /<h1 style=.[^>]*opacity: 0\.11/.test(boardText()), 10000), 'PageUp moves ten steps');
        assert.equal(await page.evaluate(`${slider}.getAttribute('aria-valuetext')`), '11%');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a shape note’s style: a border outside the edge is an outline, an oval has no radius, a new rectangle takes the last radius', T, async () => {
      const { root, url } = await ctx.openNew('note-style', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, 'project', 'canvas.json');
        const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
        canvas.notes = { r: { x: 0, y: 620, w: 160, h: 100, kind: 'rect', title: 'Box shape' }, o: { x: 240, y: 620, w: 160, h: 100, kind: 'oval', title: 'Round shape' } };
        fs.writeFileSync(file, JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const field = label => `document.querySelector('input[aria-label="${label}"]')`;
      const typeIn = async (label, text) => {
        await page.evaluate(`${field(label)}.scrollIntoView({ block: 'center' })`);
        await clickOn(page, field(label));
        await page.evaluate(`${field(label)}.select()`);
        await page.type(text);
        await page.press('Enter');
      };
      const pick = async (label, option) => {
        await page.evaluate(`document.querySelector('[aria-label="${label}"]').scrollIntoView({ block: 'center' })`);
        await clickOn(page, `document.querySelector('[aria-label="${label}"]')`);
        await clickOn(page, `[...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === ${JSON.stringify(option)})`);
      };
      const note = id => `document.querySelector('[data-note="${id}"]')`;
      const row = text => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      try {
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row('Box shape'), 5000), 'the layers list shows the rectangle');
        await clickOn(page, row('Box shape'), 'the rectangle’s row');
        assert.ok(await page.waitFor(field('Border width'), 5000), 'a rectangle shows its border rows');
        await typeIn('Border width', '2');
        await pick('Border style', 'Dashed');
        await pick('Border alignment', 'Outside');
        assert.ok(await until(() => {
          const css = canvasOf(root).notes.r?.css;
          return css?.['border-width'] === '2px' && css['border-style'] === 'dashed' && css['border-position'] === 'outside';
        }, 10000), `the css is written: ${JSON.stringify(canvasOf(root).notes.r)}`);
        assert.ok(await page.waitFor(`(() => { const body = ${note('r')}.querySelector('[data-note-look="dom"]') ?? ${note('r')}; const s = getComputedStyle(body); return s.outlineStyle === 'dashed' && s.outlineWidth === '2px' && s.borderTopStyle === 'none'; })()`, 5000), 'it is drawn as an outline');

        await typeIn('Object radius', '12');
        assert.ok(await until(() => canvasOf(root).notes.r?.css?.['border-radius'] === '12px', 10000), 'the radius is written');

        await clickOn(page, row('Round shape'), 'the oval’s row');
        assert.ok(await page.waitFor(`document.querySelector('[data-reason="radius"]')?.textContent === 'An oval is always round'`, 5000), 'an oval has no radius to set');

        // A new rectangle takes the radius set last.
        const box = await noteBox(page, 'o');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('r');
        const start = { x: box.x + box.w + 80, y: box.y };
        await pointer(page).drag(start, { x: start.x + 100, y: start.y + 60 });
        assert.ok(await until(() => Object.entries(canvasOf(root).notes).some(([id, n]) => id !== 'r' && n.kind === 'rect' && n.css?.['border-radius'] === '12px'), 10000), `the new rectangle has the radius: ${JSON.stringify(canvasOf(root).notes)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an artboard link selects the artboard, and Shift+Cmd+C copies it as a PNG', T, async () => {
      const { url } = await ctx.openNew('copy-png');
      const editor = new URL('index.html', url);
      const page = await (await ctx.browser()).load(editor.href + '#artboard-main', { ready: `document.querySelector('[data-board-title="Main.dc.html"] .text-accent')`, settle: 800 });
      try {
        assert.equal(await page.evaluate('location.hash'), '');
        await page.cdp('Browser.grantPermissions', { origin: editor.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        await page.press('c', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', shift: true });
        assert.ok(await page.waitFor(textIn('Copied as PNG'), 20000), 'the copy finished');
        const types = await page.evaluate('navigator.clipboard.read().then(items => items.flatMap(item => item.types))');
        assert.deepEqual(types, ['image/png']);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('without a Shell, the focused artboard has its own Export menu', T, async () => {
      const { url } = await ctx.openNew('focused-export');
      const browser = await ctx.browser();
      // The host saves exports to the Downloads folder; a browser download lands there too.
      const dir = ctx.downloads;
      fs.mkdirSync(dir, { recursive: true });
      await browser.downloadsTo(dir);
      const pngs = () => fs.readdirSync(dir).filter(name => name.endsWith('.png'));
      const before = pngs().length;
      const page = await browser.load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        await clickOn(page, titleAction('Main.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(buttonNamed('Back to canvas')), 'the focused view opened');
        await clickOn(page, buttonNamed('Export'));
        const item = `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.includes('Selected artboard, 1×') && item.getAttribute('aria-disabled') !== 'true')`;
        assert.ok(await page.waitFor(item), 'the menu lists the PNG of this artboard');
        await clickOn(page, item, 'PNG 1×');
        assert.ok(await until(() => pngs().length > before, 30000), `no PNG saved: ${fs.readdirSync(dir)}`);
        await clickOn(page, buttonNamed('Back to canvas'));
        assert.ok(await page.waitFor(`!(${buttonNamed('Export')})`), 'the canvas has no Export menu');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('where the browser keeps the clipboard from the framed editor, the Shell copies the PNG', T, async () => {
      const { url } = await ctx.openNew('copy-png-shell');
      const browser = await ctx.browser();
      const shell = await browser.load(url + '#artboard-main', { ready: `document.querySelector('[data-board-title="Main.dc.html"] .text-accent')` });
      const frame = `document.querySelector('iframe[name="open-artifacts-shell"]')`;
      try {
        assert.ok(await shell.waitFor(`document.querySelector('[data-board-title="Main.dc.html"] .text-accent')`), 'the artboard is selected');
        await shell.cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        // Act like a browser that refuses framed pages whatever the frame's allow says.
        await shell.evaluate(`(() => {
          const win = ${frame}.contentWindow;
          win.refused = 0;
          const refuse = async () => { win.refused++; throw new win.DOMException('Write permission denied.', 'NotAllowedError'); };
          win.navigator.clipboard.write = refuse;
          win.navigator.clipboard.writeText = refuse;
          win.focus();
        })()`);
        await shell.evaluate('navigator.clipboard.writeText("before")');
        await shell.press('c', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', shift: true });
        assert.ok(await shell.waitFor(textIn('Copied as PNG'), 20000), 'the copy finished');
        assert.equal(await shell.evaluate(`${frame}.contentWindow.refused`), 1, 'the editor tried the clipboard itself first');
        const types = await shell.evaluate('navigator.clipboard.read().then(items => items.flatMap(item => item.types))');
        assert.deepEqual(types, ['image/png']);
        const size = await shell.evaluate(`navigator.clipboard.read().then(items => items[0].getType('image/png')).then(blob => blob.size)`);
        assert.ok(size > 1000, `a real image (${size} bytes)`);
        // The standalone type server has no favicon. Chrome may request it when it opens the Shell.
        const missingIcon = `HTTP 404: ${new URL('/favicon.ico', url).href}`;
        assert.deepEqual(shell.problems.filter(problem => problem !== missingIcon), []);
      } finally { await shell.close(); }
    });

    it('Pages → Add page writes the page to canvas.json', T, async () => {
      const { root, url } = await ctx.openNew('pages');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Page 1')`, 'the Pages menu');
        await clickOn(page, buttonNamed('New page'), 'New page');
        assert.ok(await until(() => canvasOf(root).pages.length === 2, 10000), `canvas.json pages: ${JSON.stringify(canvasOf(root).pages)}`);
        assert.deepEqual(
          canvasOf(root).pages.map(p => p.name),
          ['Page 1', 'Page 2'],
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a sideways swipe in the focused view steps to the next and back to the previous artboard', T, async () => {
      const twoBoards = (ctx_, root) => {
        copyFixture('design', root);
        fs.copyFileSync(path.join(root, BOARD), path.join(root, 'project', 'Second.dc.html'));
        const file = path.join(root, 'project', 'canvas.json');
        const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
        canvas.boards['Second.dc.html'] = { x: 1000, y: 0, w: 880, h: 560 };
        canvas.order.push('Second.dc.html');
        fs.writeFileSync(file, JSON.stringify(canvas));
      };
      const { url } = await ctx.openNew('swipe', twoBoards);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const title = `document.querySelector('header h1')?.textContent.trim()`;
      const swipe = async (dx, frame) => {
        const at = await page.evaluate(`(() => {
          const r = document.querySelector(${JSON.stringify(frame ? 'iframe' : 'header + div')}).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: ${frame ? 'r.top + r.height / 2' : 'r.bottom - 12'} };
        })()`);
        await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
        for (let n = 1; n <= 5; n++) await page.cdp('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + (dx * n) / 5, y: at.y + n }] });
        await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      try {
        await clickOn(page, titleAction('Main.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(`${title} === 'Main'`), 'the focused view opened on Main');
        await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        assert.ok(await page.waitFor(`document.querySelector('iframe')?.contentDocument?.querySelector('h1')`), 'the artboard runs');
        await swipe(-160, true);
        assert.ok(await page.waitFor(`${title} === 'Second'`, 5000), `a swipe left in the artboard did not step on: ${await page.evaluate(title)}`);
        assert.ok(await page.waitFor(`document.querySelector('iframe')?.contentDocument?.querySelector('h1')`), 'the next artboard runs');
        await swipe(160, false);
        assert.ok(await page.waitFor(`${title} === 'Main'`, 5000), `a swipe right on the backdrop did not step back: ${await page.evaluate(title)}`);
        await swipe(-20, true);
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.equal(await page.evaluate(title), 'Main', 'a short move paged');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Pages: Move up and a dragged row reorder the pages, and what was on the first page stays there', T, async () => {
      const threePages = (ctx_, root) => {
        copyFixture('design', root);
        const file = path.join(root, 'project', 'canvas.json');
        const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
        canvas.pages = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }];
        fs.writeFileSync(file, JSON.stringify(canvas));
      };
      const { root, url } = await ctx.openNew('page-order', threePages);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const order = () => canvasOf(root).pages.map(p => p.id);
      const pill = `document.querySelector('button[aria-label^="Pages:"]')`;
      const row = name => `[...document.querySelectorAll('[data-page-row] > button')].find(b => b.getAttribute('aria-label')?.startsWith(${JSON.stringify(name + ',')}))`;
      try {
        await clickOn(page, pill, 'the Pages menu');
        assert.ok(await page.waitFor(`(${row('Two')})?.getAttribute('aria-label') === 'Two, artboards: 0'`), 'a page row says how many artboards it holds');
        await clickOn(page, buttonNamed('Actions for Two'), 'the page’s actions');
        await clickOn(page, buttonNamed('Move up'), 'Move up');
        assert.ok(await until(() => order().join() === 'two,one,three', 10000), `pages after Move up: ${order()}`);
        assert.equal(canvasOf(root).boards['Main.dc.html'].page, 'one', 'the artboard left on the old first page moved with the new one');

        if (!(await page.evaluate(`Boolean(${row('Three')})`))) await clickOn(page, pill, 'the Pages menu');
        const from = await middleOf(page, row('Three'));
        const top = await page.evaluate(`(${row('Two')}).getBoundingClientRect().top`);
        await page.dragMouse([from.x, from.y], [from.x, top + 2]);
        assert.ok(await until(() => order().join() === 'three,two,one', 10000), `pages after the drag: ${order()}`);
        assert.equal(canvasOf(root).boards['Main.dc.html'].page, 'one');
        assert.ok(await page.waitFor(`${pill}?.textContent.trim().endsWith('One')`, 3000), `the drop also switched pages: ${await page.evaluate(`${pill}?.textContent`)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('"Delete page “Two”?" ignores an Enter pressed as it opens, and takes one pressed later', T, async () => {
      const twoPages = (ctx_, root) => {
        copyFixture('design', root);
        const file = path.join(root, 'project', 'canvas.json');
        const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
        canvas.pages = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }];
        // Only a page with something on it asks first.
        canvas.boards['Main.dc.html'].page = 'two';
        canvas.notes = { ...canvas.notes, held: { x: 0, y: 0, text: 'Held', page: 'three' } };
        fs.writeFileSync(file, JSON.stringify(canvas));
      };
      const { root, url } = await ctx.openNew('page-delete', twoPages);
      // The first page is empty: wait for the Pages menu rather than the canvas.
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('button[aria-label^="Pages:"]')`, settle: 800 });
      const pages = () => canvasOf(root).pages.map(p => p.id).join();
      try {
        await clickOn(page, `document.querySelector('button[aria-label^="Pages:"]')`, 'the Pages menu');
        await clickOn(page, buttonNamed('Actions for Two'), 'the page’s actions');
        await clickOn(page, buttonNamed('Delete'), 'Delete');
        await page.press('Enter');
        assert.ok(await page.waitFor(textIn('Delete page “Two”?'), 3000), 'the dialog closed on the early Enter');
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.equal(pages(), 'one,two,three', 'the early Enter deleted the page');
        await page.evaluate(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Delete').focus()`);
        // Held down: the Enter's repeats after the dialog closes press nothing else.
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...enter });
        for (let i = 0; i < 6; i++) {
          await new Promise(resolve => setTimeout(resolve, 60));
          await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', autoRepeat: true, ...enter });
        }
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
        assert.ok(await until(() => pages() === 'one,three', 10000), `a later Enter did not delete: ${pages()}`);
        await new Promise(resolve => setTimeout(resolve, 800));
        assert.equal(pages(), 'one,three', 'the held Enter went on to delete more');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('answering the recovery banner from the keyboard leaves focus on the toolbar, not the page', T, async () => {
      const { root, url } = await ctx.openNew('recovery-focus');
      const browser = await ctx.browser();
      const first = await browser.load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        // A copy of unsaved work left by an earlier visit.
        const source = fs.readFileSync(path.join(root, BOARD), 'utf8').replace('</h1>', ' (edited)</h1>');
        await first.evaluate(`localStorage.setItem('open-artifacts-design:recovery:' + location.pathname, ${JSON.stringify(JSON.stringify({ v: 1, at: Date.now(), title: 'Smoke canvas', boards: { 'Main.dc.html': source } }))})`);
      } finally { await first.close(); }
      const page = await browser.load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        assert.ok(await page.waitFor(buttonNamed('Discard'), 10000), 'no recovery banner');
        await page.evaluate(`(${buttonNamed('Discard')}).focus()`);
        await page.press('Enter');
        assert.ok(await page.waitFor(`!(${buttonNamed('Discard')})`, 5000), 'Enter did not answer the banner');
        assert.ok(await page.waitFor(`document.activeElement?.hasAttribute('data-focus-landing')`, 3000), `focus went to ${await page.evaluate('document.activeElement?.tagName')}`);
        assert.ok(!fs.readFileSync(path.join(root, BOARD), 'utf8').includes('(edited)'), 'Discard restored the copy');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('pasted plain text off an artboard becomes a text note', T, async () => {
      const { root, url } = await ctx.openNew('paste-text');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        await page.evaluate(`(() => {
          const dt = new DataTransfer();
          dt.setData('text/plain', '\\n\\nFirst line\\r\\nSecond line  ');
          document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        })()`);
        let note;
        assert.ok(await until(() => (note = Object.values(canvasOf(root).notes)[0]), 10000), 'no note in canvas.json');
        assert.equal(note.kind, 'title1', JSON.stringify(note));
        assert.equal(note.size, 'm', JSON.stringify(note));
        assert.equal(note.text, 'First line\nSecond line');
        assert.ok(!fs.readFileSync(path.join(root, BOARD), 'utf8').includes('First line'), 'the text went into the artboard');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // The middle of an element of Main.dc.html in the editor's viewport.
    const elementAt = (page, selector) => page.evaluate(`(() => {
      const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
      const rect = frame.getBoundingClientRect();
      const box = frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      const zoom = rect.width / frame.offsetWidth;
      return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
    })()`);

    it('Enter on the Artboard tool places an artboard and puts the cursor in its name', T, async () => {
      const { root, url } = await ctx.openNew('board-enter');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        const before = Object.keys(canvasOf(root).boards).length;
        await page.evaluate(`(${buttonNamed('Artboard')}).focus()`);
        await page.press('Enter');
        assert.ok(await until(() => Object.keys(canvasOf(root).boards).length === before + 1, 10000), `no artboard added: ${JSON.stringify(canvasOf(root).boards)}`);
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Artboard name'`, 5000), `focus is on ${await page.evaluate(`document.activeElement?.outerHTML.slice(0, 120)`)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a ring marks the artboard under the mouse, and with Alt held the gap to the hovered element is measured', T, async () => {
      const { url } = await ctx.openNew('hover-measure');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      try {
        const heading = await elementAt(page, 'h1');
        const paragraph = await elementAt(page, 'p');
        await page.hover(...paragraph);
        assert.ok(await page.waitFor(`document.querySelector('[data-hover-ring]')`, 5000), 'no ring on the hovered artboard');
        await page.click(...heading);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected');
        assert.equal(await page.evaluate(`!!document.querySelector('[data-measure]')`), false, 'measured without Alt');
        for (const dy of [0, 1]) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: paragraph[0], y: paragraph[1] + dy, modifiers: 1 });
        assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-measure] div')].some(d => d.textContent.trim() === '24')`, 5000),
          `the 24px gap was not measured: ${await page.evaluate(`document.querySelector('[data-measure]')?.textContent ?? 'nothing'`)}`);
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: paragraph[0], y: paragraph[1] });
        assert.ok(await page.waitFor(`!document.querySelector('[data-measure]')`, 5000), 'the distances stayed after Alt came up');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('folds the selection bar into More tools in a narrow view: the keyboard opens the card, Escape closes it and keeps the selection', T, async () => {
      const { url } = await ctx.openNew('fold-strip');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const bar = `document.querySelector('[data-selection-bar] [role=toolbar]')`;
      try {
        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(bar, 5000), 'the heading is selected');
        // The view narrows under the selection: the bar measures again and folds.
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor('innerWidth === 360'));
        assert.ok(await page.waitFor(`${bar}?.hasAttribute('data-folded')`, 5000), 'the bar did not fold');
        await checkFoldCard(page, bar);
        assert.ok(await page.evaluate(`Boolean(${bar})`), 'Escape from the card kept the selection');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => {});
        await page.close();
      }
    });

    it('the selection bar stays inside the view on both sides when the view narrows', T, async () => {
      const { url } = await ctx.openNew('bar-inside', (_ctx, root) => {
        copyFixture('design', root);
        // A heading at the artboard's right side: the bar centred over it would run past the right edge.
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px"><h1 id="edge" style="position: absolute; right: 20px; top: 200px; margin: 0; font-size: 20px">Edge</h1></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#edge')`, settle: 800 });
      const bar = `document.querySelector('[data-selection-bar]')`;
      const inside = `(() => {
        const box = ${bar}?.getBoundingClientRect(), room = ${bar}?.offsetParent?.getBoundingClientRect();
        return box && room && box.width > 0 ? [Math.round(box.left), Math.round(box.right), Math.round(room.left), Math.round(room.right), innerWidth] : null;
      })()`;
      const fits = got => got && got[0] >= Math.max(0, got[2]) + 7 && got[1] <= Math.min(got[4], got[3]) - 7;
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#edge')));
        assert.ok(await page.waitFor(buttonNamed('Lock'), 5000), 'the heading is selected');
        assert.ok(await until(async () => fits(await page.evaluate(inside)), 5000), `the bar stays inside: ${await page.evaluate(inside)}`);
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor('innerWidth === 360'));
        assert.ok(await until(async () => fits(await page.evaluate(inside)), 5000), `in a narrow view the bar keeps clear of both edges: ${await page.evaluate(inside)}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => {});
        await page.close();
      }
    });

    it('More tools: a click leads into the card; Tab or F6 out of it, or another selection, closes it', T, async () => {
      const { url } = await ctx.openNew('fold-close');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const bar = `document.querySelector('[data-selection-bar] [role=toolbar]')`;
      const toggle = `(${bar})?.querySelector('[data-fold-toggle]')`;
      const card = `(${bar})?.querySelector('[data-fold-card]')`;
      const first = `[...(${card}).querySelectorAll('button')].find(b => !b.disabled && b.getAttribute('tabindex') !== '-1')`;
      const where = () => page.evaluate('document.activeElement?.outerHTML.slice(0, 120)');
      // A click of the main mouse button (detail 1), sent to the button.
      const open = async () => {
        await page.evaluate(`(${toggle}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, button: 0 })); 1`);
        assert.ok(await page.waitFor(`${card}?.hidden === false && document.activeElement === (${first})`, 3000), `a click on More tools left the focus on ${await where()}`);
      };
      try {
        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(bar, 5000), 'the heading is selected');
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor('innerWidth === 360'));
        assert.ok(await page.waitFor(`${bar}?.hasAttribute('data-folded')`, 5000), 'the bar did not fold');
        assert.ok(await page.waitFor(`${toggle}?.getClientRects().length > 0`, 5000), 'no More tools button');
        assert.equal(await page.evaluate(`${card}.getAttribute('role')`), 'group');
        assert.equal(await page.evaluate(`${toggle}.getAttribute('aria-controls') === ${card}.id`), true, 'More tools names its card');
        // The strip measures again for a moment after it folds; controls moving then would drop the focus.
        await new Promise(resolve => setTimeout(resolve, 400));
        await open();
        // Tab past the card's last control: the card closes.
        await page.evaluate(`(([...(${card}).querySelectorAll('button, input')].filter(b => !b.disabled && b.getAttribute('tabindex') !== '-1').at(-1))).focus(); 1`);
        await page.press('Tab');
        assert.ok(await page.waitFor(`${card}?.hidden === true`, 3000), `Tab out of the card left it open (focus on ${await where()})`);
        await open();
        await page.press('F6');
        assert.ok(await page.waitFor(`${card}?.hidden === true`, 3000), 'F6 out of the card left it open');
        await open();
        // ⌘A from the card selects everything: the card closes and the focus goes back to More tools.
        await page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
        assert.ok(await page.waitFor(`${card}?.hidden !== false`, 3000), 'another selection left the card open');
        assert.ok(await page.waitFor(`document.activeElement === ${toggle}`, 3000), `the focus went to ${await where()}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => {});
        await page.close();
      }
    });

    it('Enter and Space press the focused button of the selection bar and of its More tools card, leaving the selection where it is', T, async () => {
      const { url } = await ctx.openNew('bar-keys');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const bar = `document.querySelector('[data-selection-bar] [role=toolbar]')`;
      const italic = `[...(${bar}).querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Italic')`;
      const focusOn = async (button, what) => {
        await page.evaluate(`(${button}).focus(); 1`);
        assert.ok(await page.waitFor(`document.activeElement === (${button})`, 3000), `${what} did not take the focus`);
      };
      // A tap of Space, as a keyboard sends it: down with its character, then up.
      const space = async () => {
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      };
      const stayed = async (button, what) => {
        assert.ok(await page.evaluate(`Boolean(${bar})`), `${what} let the selection go`);
        assert.equal(await page.evaluate(`document.activeElement === (${button})`), true,
          `${what} moved the focus to ${await page.evaluate('document.activeElement?.outerHTML.slice(0, 80)')}`);
      };
      try {
        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(`${bar} && (${italic})`, 5000), 'the heading is selected');
        assert.equal(await page.evaluate(`(${italic}).getAttribute('aria-pressed')`), 'false');
        await focusOn(italic, 'Italic');
        await page.press('Enter');
        assert.ok(await page.waitFor(`(${italic})?.getAttribute('aria-pressed') === 'true'`, 3000), 'Enter on Italic did not press it');
        await stayed(italic, 'Enter on Italic');
        await space();
        assert.ok(await page.waitFor(`(${italic})?.getAttribute('aria-pressed') === 'false'`, 3000), 'Space on Italic did not press it');
        await stayed(italic, 'Space on Italic');
        // Narrowed, the bar folds: a button moved into the card answers the same keys.
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor('innerWidth === 360'));
        assert.ok(await page.waitFor(`${bar}?.hasAttribute('data-folded')`, 5000), 'the bar did not fold');
        const toggle = `(${bar}).querySelector('[data-fold-toggle]')`;
        const card = `(${bar}).querySelector('[data-fold-card]')`;
        await page.evaluate(`(${toggle}).click(); 1`);
        assert.ok(await page.waitFor(`${card}?.hidden === false`, 3000), 'More tools did not open');
        const pressed = `[...(${card}).querySelectorAll('button[aria-pressed]')].find(b => !b.disabled)`;
        assert.ok(await page.evaluate(`Boolean(${pressed})`), `no button to press in the card: ${await page.evaluate(`(${card}).innerHTML.slice(0, 200)`)}`);
        const name = await page.evaluate(`(${pressed}).getAttribute('aria-label')`);
        const inCard = `[...(${card}).querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(name)})`;
        const before = await page.evaluate(`(${inCard}).getAttribute('aria-pressed')`);
        await focusOn(inCard, name);
        await page.press('Enter');
        assert.ok(await page.waitFor(`(${inCard})?.getAttribute('aria-pressed') !== ${JSON.stringify(before)}`, 3000), `Enter on ${name} in the card did not press it`);
        await stayed(inCard, `Enter on ${name} in the card`);
        await space();
        assert.ok(await page.waitFor(`(${inCard})?.getAttribute('aria-pressed') === ${JSON.stringify(before)}`, 3000), `Space on ${name} in the card did not press it`);
        await stayed(inCard, `Space on ${name} in the card`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => {});
        await page.close();
      }
    });

    it('a right-button drag pans the canvas, keeping the selection and opening no menu; a right-click still opens the menu', T, async () => {
      const { url } = await ctx.openNew('right-drag-pan');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const camera = () => page.evaluate('window.__openArtifactsLive().camera');
      // Where the selection bar sits from the heading: it stands at the box of what is selected.
      const barFromHeading = `(() => {
        const bar = document.querySelector('[data-selection-bar]')?.getBoundingClientRect();
        const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
        const rect = frame.getBoundingClientRect(), zoom = rect.width / frame.offsetWidth;
        const heading = frame.contentDocument.querySelector('h1').getBoundingClientRect();
        return bar ? [Math.round(bar.left - (rect.left + heading.left * zoom)), Math.round(bar.top - (rect.top + heading.top * zoom))] : null;
      })()`;
      try {
        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(buttonNamed('Lock'), 5000), 'the heading is selected');
        const before = { camera: await camera(), bar: await page.evaluate(barFromHeading) };
        assert.ok(before.bar, 'no selection bar');
        // Pressed on another element of the artboard: a right-click there would select it for its menu.
        const from = await elementAt(page, 'p');
        await page.dragMouse(from, [from[0] + 120, from[1] + 60], { button: 'right' });
        assert.ok(await page.waitFor(`(c => Math.abs(c.x - ${before.camera.x + 120}) <= 2 && Math.abs(c.y - ${before.camera.y + 60}) <= 2)(window.__openArtifactsLive().camera)`, 5000),
          `the camera went from ${JSON.stringify(before.camera)} to ${JSON.stringify(await camera())}`);
        assert.equal((await camera()).zoom, before.camera.zoom);
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(await page.evaluate(`Boolean(document.querySelector('[role="menu"]'))`), false, 'a menu opened after the drag');
        assert.deepEqual(await page.evaluate(barFromHeading), before.bar, 'the drag changed the selection');
        assert.equal(await page.evaluate(`document.documentElement.hasAttribute('data-right-drag-pan')`), false, 'the canvas stayed grabbed');

        // Without travel, it is a right-click: the menu opens for what is under the pointer.
        await page.rightClick(...await elementAt(page, 'p'));
        assert.ok(await page.waitFor(`document.querySelector('[role="menu"] [role="menuitem"]')`, 5000), 'a right-click opened no menu');
        await page.press('Escape');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // 2026-12-01: "Scroll to zoom" (issue #83) makes a plain wheel zoom at the pointer; turned off, the wheel pans again.
    it('with Scroll to zoom on, a plain wheel zooms the canvas; off, it pans', T, async () => {
      const { url } = await ctx.openNew('wheel-zoom');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const camera = () => page.evaluate('window.__openArtifactsLive().camera');
      const wheel = async deltaY => {
        const { x, y } = await middleOf(page, "document.querySelector('[data-canvas-surface]')");
        await page.hover(x, y);
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
      };
      const item = `[...document.querySelectorAll('[role^=menuitem]')].find(e => e.textContent.trim().startsWith('Scroll to zoom'))`;
      const toggle = async () => {
        await clickOn(page, `document.querySelector('button[aria-label^="Zoom "]')`, 'Zoom');
        await clickOn(page, item, 'Scroll to zoom');
        // An artboard frame never has this menu. Wait for the canvas page itself to release it.
        assert.ok(await until(() => page.evaluate(`!document.querySelector('[role="menu"]')`), 3000), 'the zoom menu stayed open');
      };
      const pans = async () => {
        const before = await camera();
        await wheel(100);
        assert.ok(await page.waitFor(`(c => Math.abs(c.y - ${before.y}) > 1 && c.zoom === ${before.zoom})(window.__openArtifactsLive().camera)`, 5000),
          `the wheel did not pan: ${JSON.stringify(before)} to ${JSON.stringify(await camera())}`);
      };
      try {
        await pans();
        await toggle();
        assert.equal(await page.evaluate(`localStorage.getItem('open-artifacts-canvas-wheel-zoom')`), '1');
        const before = await camera();
        await wheel(-100);
        assert.ok(await page.waitFor(`window.__openArtifactsLive().camera.zoom > ${before.zoom} + 0.01`, 5000), `the wheel did not zoom in: ${JSON.stringify(await camera())}`);
        await toggle();
        await pans();
        assert.deepEqual(page.problems, []);
      } finally {
        await page.evaluate(`localStorage.removeItem('open-artifacts-canvas-wheel-zoom')`).catch(() => {});
        await page.close();
      }
    });

    // 2026-12-08 (issue #138): Chrome's trackpad pinch (Ctrl+wheel) zoomed 1.19× for fingers spread to twice their
    // width, and on an iPad Safari's pinch events zoomed along with the touches, which already pinch.
    it('a pinch zooms the canvas as far as the fingers spread: in Chrome, in Safari, and with fingers on an iPad', T, async () => {
      const { url } = await ctx.openNew('pinch-zoom');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const zoom = () => page.evaluate('window.__openArtifactsCanvas().zoom');
      const settled = () => page.evaluate(`new Promise(resolve => setTimeout(resolve, 300))`);
      try {
        assert.ok(await page.waitFor('Boolean(window.__openArtifactsCanvas?.())'), 'the canvas engine did not start');
        // A spot on the canvas itself, away from the artboard and the chrome.
        const spot = await page.evaluate(`(() => {
          for (const [fx, fy] of [[0.15, 0.8], [0.85, 0.8], [0.15, 0.25], [0.85, 0.3], [0.5, 0.85], [0.3, 0.5]]) {
            const x = Math.round(innerWidth * fx), y = Math.round(innerHeight * fy);
            if (document.elementFromPoint(x, y)?.tagName === 'CANVAS') return [x, y];
          }
          return null;
        })()`);
        assert.ok(spot, 'no spot on the canvas');
        const [x, y] = spot;
        const ratio = async (pinch) => {
          const before = await zoom();
          await pinch();
          await settled();
          return (await zoom()) / before;
        };
        const chrome = await ratio(async () => {
          for (let i = 0; i < 20; i++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: (-100 * Math.log(2)) / 20, modifiers: 2 });
        });
        assert.ok(Math.abs(chrome - 2) < 0.02, `Ctrl+wheel of a pinch to twice the width zoomed by ${chrome}`);
        const safari = await ratio(async () => assert.ok(await safariPinch(page, x, y, { to: 0.5 }), 'a gesture event was left to the browser'));
        assert.ok(Math.abs(safari - 0.5) < 0.01, `Safari's pinch to half the width zoomed by ${safari}`);
        await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        const ipad = await ratio(() => safariPinch(page, x, y, { touches: true }));
        assert.ok(Math.abs(ipad - 2) < 0.05, `fingers spread to twice their width zoomed by ${ipad}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
        await page.close();
      }
    });

    it('on a touch screen, Delete on the selection bar and the Undo or redo button work, and a locked element has no Delete', T, async () => {
      const { root, url } = await ctx.openNew('touch-delete');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const headings = () => [...fs.readFileSync(path.join(root, BOARD), 'utf8').matchAll(/<h1\b[^>]*>/g)].map(m => m[0]);
      const deleteButton = `document.querySelector('button[aria-label="Delete"]')`;
      try {
        assert.equal(await page.evaluate(`!!${deleteButton} || !!document.querySelector('button[aria-label="Undo or redo"]')`), false, 'touch buttons with a mouse');
        await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        assert.ok(await page.waitFor(`document.querySelector('button[aria-label="Undo or redo"]')`, 5000), 'no Undo or redo button on a touch screen');
        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(deleteButton, 5000), 'no Delete on the selection bar');
        await clickOn(page, deleteButton, 'Delete');
        assert.ok(await until(() => headings().length === 0, 10000), 'Delete left the heading');
        await clickOn(page, `document.querySelector('button[aria-label="Undo or redo"]')`, 'Undo or redo');
        await clickOn(page, `[...document.querySelectorAll('[role="menuitem"]')].find(m => m.textContent.trim().startsWith('Undo'))`, 'Undo');
        assert.ok(await until(() => headings().length === 1, 10000), 'Undo did not bring the heading back');

        await page.click(...await elementAt(page, 'h1'));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected again');
        await page.press('l', mod);
        assert.ok(await page.waitFor(`(${buttonNamed('Lock')})?.getAttribute('aria-pressed') === 'true'`, 5000), 'not locked');
        assert.ok(await page.waitFor(`!${deleteButton}`, 5000), 'a locked element still offers Delete');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌘L locks an element: saved as data-locked, Delete is refused, ⌘L unlocks it, a duplicate is unlocked', T, async () => {
      const { root, url } = await ctx.openNew('lock-element');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const headings = () => [...boardText().matchAll(/<h1\b[^>]*>/g)].map(m => m[0]);
      try {
        const at = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('h1').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        await page.click(...at);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the selection bar offers Lock');
        await page.press('l', mod);
        assert.ok(await until(() => /data-locked="true"/.test(headings()[0] ?? ''), 10000), `not locked: ${headings()}`);
        assert.ok(await page.waitFor(`(${buttonNamed('Lock')})?.getAttribute('aria-pressed') === 'true'`), 'the Lock button shows the lock');

        await page.press('Delete');
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'Delete says the element is locked');
        assert.equal(headings().length, 1, 'the locked heading was deleted');

        await page.press('l', mod);
        assert.ok(await until(() => !boardText().includes('data-locked'), 10000), '⌘L again removes data-locked');
        await page.press('l', mod);
        assert.ok(await until(() => /data-locked="true"/.test(headings()[0] ?? ''), 10000), 'locked again');
        await page.press('d', mod);
        assert.ok(await until(() => headings().length === 2, 10000), 'Duplicate made no copy');
        assert.deepEqual(headings().map(tag => tag.includes('data-locked')), [true, false], 'only the heading copied from keeps its lock');

        // A click on the locked heading goes through it to what is under it.
        const below = await page.evaluate(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect(); return [r.left + r.width / 2, Math.min(r.bottom + 40, innerHeight - 10)]; })()`);
        await page.click(...below);
        await page.click(...at);
        const pressed = `(${buttonNamed('Lock')})?.getAttribute('aria-pressed')`;
        assert.ok(await page.waitFor(`${pressed} === 'false'`, 5000), `the click selected the locked heading (Lock pressed: ${await page.evaluate(pressed)})`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('copying a locked element puts no data-locked on the clipboard', T, async () => {
      const { root, url } = await ctx.openNew('lock-copy');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      try {
        const at = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('h1').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        await page.click(...at);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the selection bar offers Lock');
        await page.press('l', mod);
        assert.ok(await until(() => /<h1\b[^>]*data-locked="true"/.test(fs.readFileSync(path.join(root, BOARD), 'utf8')), 10000), 'not locked');
        const copied = await page.evaluate(`(() => {
          const dt = new DataTransfer();
          document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
          return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
        })()`);
        assert.match(copied.html, /<h1\b/i, `nothing copied: ${copied.html.slice(0, 200)}`);
        assert.ok(!copied.html.includes('data-locked'), `the clipboard carries the lock: ${copied.html.slice(0, 400)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // An artboard of three blocks in a column: a heading, a paragraph and a red box with a blue border.
    const paintBoard = (_ctx, root) => {
      copyFixture('design', root);
      const file = path.join(root, BOARD);
      const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 24px">
<h1 style="margin: 0; font-size: 40px">Heading</h1>
<p style="margin: 0; font-size: 20px">Paragraph</p>
<div id="box" style="width: 160px; height: 80px; background-color: rgb(200, 0, 0); border: 4px solid rgb(0, 0, 200)"></div>
</div></x-dc>`;
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
    };
    // Where on the page an element of the artboard is (its middle).
    const boardMiddle = selector => `(() => {
      const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
      const rect = frame.getBoundingClientRect();
      const box = frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      const zoom = rect.width / frame.offsetWidth;
      return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
    })()`;

    it('Copy and Paste properties: a box’s fill and border land on a shape as fill and stroke, a component instance takes none, ⌘Z undoes a paste in one step', T, async () => {
      const { root, url } = await ctx.openNew('paste-properties', (_ctx, root) => {
        copyFixture('design', root);
        const main = fs.readFileSync(path.join(root, BOARD), 'utf8');
        fs.writeFileSync(path.join(root, 'project/Chip.dc.html'), main.replace(/<x-dc>[\s\S]*?<\/x-dc>/, '<x-dc><div style="width: 80px; height: 40px; background: #eee">Chip</div></x-dc>'));
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 24px">
<p id="para" style="margin: 0; font-size: 20px">Paragraph</p>
<div id="box" style="width: 160px; height: 80px; background-color: rgb(200, 0, 0); border: 4px solid rgb(0, 0, 200)"></div>
<svg id="art" viewBox="0 0 120 60" style="width: 120px; height: 60px"><rect x="0" y="0" width="120" height="60" fill="#888888"></rect></svg>
<dc-import name="Chip" style="display: block; width: 80px; height: 40px"></dc-import>
</div></x-dc>`;
        fs.writeFileSync(path.join(root, BOARD), main.replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#art rect')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const withAlt = { ...mod, alt: true };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const tagOf = id => boardText().match(id === 'shape' ? /<rect [^>]*>/ : new RegExp(`<[a-z]+ id="${id}"[^>]*>`))?.[0] ?? '';
      const say = async text => assert.ok(await page.waitFor(textIn(text), 5000), `it says “${text}”`);
      const chip = `[...document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelectorAll('*')].find(el => el.textContent === 'Chip' && !el.children.length)`;
      try {
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('c', withAlt);
        await say('Properties copied');

        await page.click(...await page.evaluate(boardMiddle('#art rect')));
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
        assert.ok(await until(() => /fill: #c80000/.test(tagOf('shape')) && /stroke: #0000c8/.test(tagOf('shape')) && /stroke-width: 4px/.test(tagOf('shape')), 10000), `the shape took a fill and a stroke: ${tagOf('shape')}`);
        await say('Properties pasted');

        // A component instance takes none of it.
        const [cx, cy] = await page.evaluate(`(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); const rect = frame.getBoundingClientRect(); const box = ${chip}.getBoundingClientRect(); const zoom = rect.width / frame.offsetWidth; return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom]; })()`);
        await page.click(cx, cy);
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
        await say('The copied properties can’t be pasted onto this element.');

        // Three selected, one can’t take them; one ⌘Z takes the paste back.
        const para = tagOf('para');
        await page.click(...await page.evaluate(boardMiddle('#para')));
        await page.click(...await page.evaluate(boardMiddle('#box')), { shift: true });
        await page.click(cx, cy, { shift: true });
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
        await say('Properties pasted. 1 element couldn’t take them.');
        assert.ok(await until(() => /background-color: rgb\(200, 0, 0\)/.test(tagOf('para')) && /border: 4px solid/.test(tagOf('para')), 10000), `the paragraph took the fill and border: ${tagOf('para')}`);
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => tagOf('para') === para, 10000), `one ⌘Z takes it back: ${tagOf('para')}`);
        assert.ok(/fill: #c80000/.test(tagOf('shape')), 'the earlier paste stays');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a block pasted next to words in a paragraph lands after the paragraph, a link pasted in a link after the link', T, async () => {
      const { root, url } = await ctx.openNew('paste-climb', (_ctx, root) => {
        copyFixture('design', root);
        const main = fs.readFileSync(path.join(root, BOARD), 'utf8');
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<p id="para" style="margin: 0; font-size: 32px">Hello <span id="word" style="display: inline-block; padding: 8px">world</span> again</p>
<a id="link" href="#top" style="display: block; margin-top: 40px; font-size: 32px"><span id="inlink" style="display: inline-block; padding: 8px">Linked</span></a>
</div></x-dc>`;
        fs.writeFileSync(path.join(root, BOARD), main.replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#inlink')`, settle: 800 });
      const deep = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const paste = text => page.evaluate(`(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', ${JSON.stringify(text)});
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
      try {
        await page.click(...await page.evaluate(boardMiddle('#word')), deep);
        await new Promise(resolve => setTimeout(resolve, 300));
        await paste('<div>Pasted block</div>');
        assert.ok(await until(() => boardText().includes('Pasted block'), 10000), 'the block was pasted');
        const text = boardText();
        assert.ok(text.indexOf('Pasted block') > text.indexOf('again</p>'), `the block went after the paragraph: ${text}`);

        await page.click(...await page.evaluate(boardMiddle('#inlink')), deep);
        await new Promise(resolve => setTimeout(resolve, 300));
        await paste('<a href="https://example.com/">Site</a>');
        assert.ok(await until(() => boardText().includes('>Site<'), 10000), 'the link was pasted');
        const after = boardText();
        const link = after.indexOf('id="link"');
        assert.ok(!after.slice(link, after.indexOf('</a>', link)).includes('Site'), `the link went after the link: ${after}`);
        assert.ok(after.indexOf('>Site<') > link, `the link went after the link: ${after}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('stacking keys move an element one step or to the end, ⌘Z undoes by the physical key, and a locked element stays', T, async () => {
      const { root, url } = await ctx.openNew('stacking', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      // Option on a Mac, Shift elsewhere, takes it to the end.
      const toEnd = process.platform === 'darwin' ? { ...mod, alt: true } : { ...mod, shift: true };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const order = () => ['<h1', '<p', '<div id="box"'].map(tag => boardText().indexOf(tag)).map((at, i, all) => all.filter(other => other < at).length).join('');
      try {
        await page.click(...await page.evaluate(boardMiddle('p')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the paragraph is selected');
        await page.press('[', mod);
        assert.ok(await until(() => order() === '102', 10000), `⌘[ moves the paragraph one earlier: ${order()}`);
        assert.ok(await page.waitFor(textIn('Sent backward'), 5000), 'the move is announced');
        await page.press(']', toEnd);
        assert.ok(await until(() => order() === '021', 10000), `to the end puts it last: ${order()}`);
        await page.press('z', mod);
        assert.ok(await until(() => order() === '102', 10000), `⌘Z undoes the move: ${order()}`);
        await page.press('z', { ...mod, shift: true });
        assert.ok(await until(() => order() === '021', 10000), `⇧⌘Z redoes it: ${order()}`);

        await page.press('l', mod);
        assert.ok(await until(() => /<p [^>]*data-locked="true"/.test(boardText()), 10000), 'the paragraph is locked');
        await page.press('[', mod);
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'stacking a locked element says why not');
        assert.equal(order(), '021', 'the locked paragraph moved');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌘] and ⌘[ step each run of selected elements past its own neighbour, as one undo step', T, async () => {
      const { root, url } = await ctx.openNew('stacking-runs', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const order = () => ['<h1', '<p', '<div id="box"'].map(tag => boardText().indexOf(tag)).map((at, i, all) => all.filter(other => other < at).length).join('');
      try {
        // The heading and the box, with the paragraph between them.
        await page.click(...await page.evaluate(boardMiddle('h1')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected');
        await page.click(...await page.evaluate(boardMiddle('#box')), { shift: true });
        // Before, the two moved as one block past the box's neighbour; the box has none, so nothing moved.
        await page.press(']', mod);
        assert.ok(await until(() => order() === '102', 10000), `⌘] moves the heading past the paragraph, the box is last already: ${order()}`);
        // Now side by side, they go together.
        await page.press('[', mod);
        assert.ok(await until(() => order() === '021', 10000), `⌘[ moves the two before the paragraph: ${order()}`);
        await page.press('z', mod);
        assert.ok(await until(() => order() === '102', 10000), `⌘Z undoes that step: ${order()}`);
        await page.press('z', { ...mod, shift: true });
        assert.ok(await until(() => order() === '021', 10000), `⇧⌘Z redoes it: ${order()}`);
        // Locked, the two are left where they are, and it says why.
        await clickOn(page, buttonNamed('Lock'), 'Lock');
        assert.ok(await until(() => (boardText().match(/data-locked/g) ?? []).length === 2, 10000), 'both are locked');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press(']', mod);
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'it says the selection is locked');
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(order(), '021', 'nothing moved');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('number fields: "8 16" in Padding and "1,5" in Line height change nothing and say what the field takes', T, async () => {
      const { root, url } = await ctx.openNew('number-fields', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const enter = async (label, typed) => {
        const field = `document.querySelector('[data-properties-panel] input[aria-label="${label}"]')`;
        assert.ok(await page.waitFor(field, 5000), `the panel has ${label}`);
        await clickOn(page, field);
        await page.evaluate(`${field}.select()`);
        await page.type(typed);
        await page.press('Enter');
      };
      try {
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('\\', mod);
        const before = boardText();
        await enter('Padding', '8 16');
        // Before, the space went and it was written as 816px.
        assert.ok(await page.waitFor(textIn('Nothing changed. Padding takes a number in px.'), 5000), 'it says what Padding takes');
        await page.click(...await page.evaluate(boardMiddle('p')));
        assert.ok(await page.waitFor(`document.querySelector('[data-properties-panel] input[aria-label="Line height"]')`, 5000), 'the paragraph is selected');
        await enter('Line height', '1,5');
        // Before, the comma went and it was 15.
        assert.ok(await page.waitFor(textIn('Nothing changed. Line height takes a number only.'), 5000), 'it says what Line height takes');
        await pause(600);
        assert.equal(boardText(), before, 'nothing was written');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('bare ] and [ take an element to the front or back, ⇧⌘] does nothing on a Mac, and Ctrl+Y redoes where ⌘Y does not', T, async () => {
      const { root, url } = await ctx.openNew('stacking-bare', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mac = process.platform === 'darwin';
      const mod = { meta: mac, ctrl: !mac };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const order = () => ['<h1', '<p', '<div id="box"'].map(tag => boardText().indexOf(tag)).map((at, i, all) => all.filter(other => other < at).length).join('');
      const still = async (want, why) => {
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(order(), want, why);
      };
      try {
        await page.click(...await page.evaluate(boardMiddle('p')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the paragraph is selected');
        await page.press(']');
        assert.ok(await until(() => order() === '021', 10000), `] brings it to the front: ${order()}`);
        assert.ok(await page.waitFor(textIn('Brought to the front'), 5000), 'the move is announced');
        await page.press('[');
        assert.ok(await until(() => order() === '102', 10000), `[ sends it to the back: ${order()}`);
        if (mac) {
          await page.press(']', { meta: true, shift: true });
          await still('102', '⇧⌘] moved the paragraph');
        }
        await page.press('z', mod);
        assert.ok(await until(() => order() === '021', 10000), `⌘Z undoes: ${order()}`);
        if (mac) {
          await page.press('y', { meta: true });
          await still('021', '⌘Y redid on a Mac');
        }
        await page.press('y', { ctrl: true });
        assert.ok(await until(() => order() === '102', 10000), `Ctrl+Y redoes: ${order()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('artboards stack: ⌘] brings the lower one over the other, saved as the order in canvas.json, and ⌘Z puts it back', T, async () => {
      const { root, url } = await ctx.openNew('board-stack', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        const entry = canvas.boards['Main.dc.html'];
        canvas.boards['Over.dc.html'] = { ...entry, title: 'Over', x: entry.x + 300, y: entry.y + 200 };
        canvas.order.push('Over.dc.html');
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        fs.copyFileSync(path.join(root, BOARD), path.join(root, 'project/Over.dc.html'));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-board-title="Over.dc.html"]')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const order = () => canvasOf(root).order.join();
      try {
        await clickOn(page, `document.querySelector('[data-board-title="Main.dc.html"]')`, 'the artboard title');
        await page.press(']', mod);
        assert.ok(await until(() => order() === 'Over.dc.html,Main.dc.html', 10000), `⌘] left the order: ${order()}`);
        assert.ok(await page.waitFor(textIn('Brought forward'), 5000), 'the move is announced');
        await page.press('z', mod);
        assert.ok(await until(() => order() === 'Main.dc.html,Over.dc.html', 10000), `⌘Z left the order: ${order()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a field committed with Enter hands ⇧X to the canvas and ⌘Z to the history; ⌘S saves at once', T, async () => {
      const { root, url } = await ctx.openNew('committed-field', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boxTag = () => /<div id="box"[^>]*>/.exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[0] ?? '';
      const width = `document.querySelector('input[aria-label="width"]')`;
      try {
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(width), 'the properties panel shows the width');
        await clickOn(page, width);
        await page.evaluate(`${width}.select()`);
        await page.type('200');
        await page.press('Enter');
        assert.ok(await until(() => /width:\s*200px/.test(boxTag()), 10000), `Enter commits the width: ${boxTag()}`);
        assert.ok(await page.waitFor(`document.activeElement === ${width}`), 'Enter keeps the field focused');
        await page.press('x', { shift: true });
        assert.ok(await until(() => /background-color:\s*rgb\(0, 0, 200\)/.test(boxTag()), 10000), `⇧X from the committed field swaps: ${boxTag()}`);
        assert.equal(await page.evaluate(`${width}.value`), '200', '⇧X typed into the field');
        await page.press('z', mod);
        assert.ok(await until(() => /background-color:\s*rgb\(200, 0, 0\)/.test(boxTag()), 10000), `⌘Z undoes the swap: ${boxTag()}`);
        await page.press('z', mod);
        assert.ok(await until(() => /width:\s*160px/.test(boxTag()), 10000), `a second ⌘Z undoes the width: ${boxTag()}`);
        // ⌘S in a field writes what was typed, and the browser does not offer to save the page.
        await clickOn(page, width);
        await page.evaluate(`${width}.select()`);
        await page.type('180');
        await page.press('s', mod);
        assert.ok(await until(() => /width:\s*180px/.test(boxTag()), 10000), `⌘S commits the field: ${boxTag()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('with an artboard’s text box open, ⌘D writes the words and then duplicates, and ⌘X only writes them', T, async () => {
      const { root, url } = await ctx.openNew('text-handoff', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const editing = `document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.activeElement?.isContentEditable`;
      try {
        await page.clickTimes(...await page.evaluate(boardMiddle('p')), 2);
        assert.ok(await page.waitFor(editing, 5000), 'double-click opens the text box');
        await page.press('End');
        await page.type(' more');
        // The selection bar takes the focus; the box stays open.
        await page.evaluate(`document.querySelector('[data-focus-region="selection"] button').focus()`);
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.ok(await page.evaluate(`!!document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"]')`), 'the text box closed when the bar took the focus');
        await page.press('x', mod);
        assert.ok(await until(() => /Paragraph more</.test(boardText()), 10000), '⌘X wrote the words');
        assert.ok(await page.waitFor(textIn('Text updated. Press'), 5000), '⌘X says to press it again');
        assert.ok(/<p /.test(boardText()), '⌘X cut the paragraph');
        await page.clickTimes(...await page.evaluate(boardMiddle('p')), 2);
        assert.ok(await page.waitFor(editing, 5000), 'the text box opens again');
        await page.press('End');
        await page.type('!');
        await page.evaluate(`document.querySelector('[data-focus-region="selection"] button').focus()`);
        await page.press('d', mod);
        assert.ok(await until(() => (boardText().match(/Paragraph more!</g) ?? []).length === 2, 10000), `⌘D wrote the words, then duplicated: ${boardText()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('F6 steps through the regions and wraps, Escape in the selection bar goes home, and F6 leaves an artboard’s text box', T, async () => {
      const { url } = await ctx.openNew('focus-regions', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const region = `(document.activeElement?.closest('[data-focus-region]')?.getAttribute('data-focus-region') ?? null)`;
      try {
        // A click on the canvas (left of the artboard, clear of the foot toolbar), then a key, shows no focus ring round it.
        await page.click(...await page.evaluate(`[40, innerHeight / 2]`));
        await page.press('ArrowLeft');
        const ringed = `getComputedStyle(document.querySelector('[data-canvas-surface]')).outlineStyle !== 'none'`;
        assert.equal(await page.evaluate(ringed), false, 'the canvas shows a focus ring after a click');
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('F6');
        assert.ok(await page.waitFor(`${region} === 'selection'`, 5000), `F6 from the canvas: ${await page.evaluate(region)}`);
        assert.ok(await page.evaluate(`document.activeElement === document.querySelector('[data-focus-region="selection"] button')`), 'the focus is on the bar’s first button');
        await page.press('Escape');
        assert.ok(await page.waitFor(`${region} === 'canvas'`, 5000), `Escape in the bar: ${await page.evaluate(region)}`);
        assert.ok(await page.evaluate(ringed), 'the canvas shows no ring when the focus comes home');
        assert.ok(await page.evaluate(`!!(${buttonNamed('Lock')})`), 'Escape in the bar kept the selection');
        const seen = [];
        for (let i = 0; i < 6; i++) {
          await page.press('F6');
          seen.push(await page.evaluate(region));
          if (seen.at(-1) === 'canvas') break;
        }
        assert.deepEqual(seen, ['selection', 'top', 'tools', 'canvas'], 'F6 goes round the regions and back home');
        await page.press('F6', { shift: true });
        assert.equal(await page.evaluate(region), 'tools', '⇧F6 steps back');
        assert.equal(await page.evaluate(`document.activeElement.getAttribute('aria-pressed')`), 'true', 'the tools land on the tool in use');
        await page.clickTimes(...await page.evaluate(boardMiddle('p')), 2);
        assert.ok(await page.waitFor(`document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.activeElement?.isContentEditable`, 5000), 'the text box opens');
        await page.press('F6');
        assert.ok(await page.waitFor(`${region} === 'selection'`, 5000), `F6 in the text box: ${await page.evaluate(region)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('on a touch screen, Delete on the selection bar writes an open text box first, then deletes', T, async () => {
      const { root, url } = await ctx.openNew('touch-delete-editing', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const deleteButton = `document.querySelector('button[aria-label="Delete"]')`;
      try {
        await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        assert.ok(await page.waitFor(`document.querySelector('button[aria-label="Undo or redo"]')`, 5000), 'the page knows it is a touch screen');
        await page.clickTimes(...await page.evaluate(boardMiddle('p')), 2);
        assert.ok(await page.waitFor(`document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.activeElement?.isContentEditable`, 5000), 'the text box opens');
        await page.press('End');
        await page.type(' kept');
        assert.ok(await page.waitFor(deleteButton, 5000), 'the bar offers Delete while the text is edited');
        await clickOn(page, deleteButton, 'Delete');
        assert.ok(await until(() => !/<p /.test(boardText()), 10000), 'Delete left the paragraph');
        await page.press('z', mod);
        assert.ok(await until(() => /Paragraph kept</.test(boardText()), 10000), `⌘Z brings back the paragraph with the words typed: ${boardText()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Delete on objects partly locked removes only the unlocked ones, and none when all are locked', T, async () => {
      const { root, url } = await ctx.openNew('delete-partly-locked', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.notes = { ...canvas.notes, free: { x: 0, y: 640, text: 'Free note' }, held: { x: 400, y: 640, text: 'Held note', locked: true } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const notes = () => Object.keys(canvasOf(root).notes).sort().join();
      const row = text => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
      try {
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row('Held note'), 5000), 'the layers list shows the notes');
        await clickOn(page, row('Free note'), 'the free note’s row');
        const held = await middleOf(page, row('Held note'));
        await page.click(held.x, held.y, { shift: true });
        assert.ok(await page.waitFor(`${row('Held note')}.getAttribute('aria-selected') === 'true' && ${row('Free note')}.getAttribute('aria-selected') === 'true'`, 5000), 'both notes are selected');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('Delete');
        assert.ok(await until(() => notes() === 'held', 10000), `Delete left: ${notes()}`);
        await page.press('Delete');
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'Delete on the locked note alone says why not');
        assert.equal(notes(), 'held', 'the locked note was deleted');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Where on the page an element of any artboard is (its middle), and its box on the page.
    const middleIn = (board, selector) => `(() => {
      const frame = document.querySelector('iframe[data-board=${JSON.stringify(board)}]');
      const rect = frame.getBoundingClientRect();
      const box = frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      const zoom = rect.width / frame.offsetWidth;
      return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
    })()`;
    const boxIn = (board, selector) => `(() => {
      const box = document.querySelector('iframe[data-board=${JSON.stringify(board)}]').contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [box.left, box.top, box.width, box.height];
    })()`;
    const withBoard = (root, name, template, dx = 1100) => {
      const canvas = canvasOf(root);
      const entry = canvas.boards['Main.dc.html'];
      canvas.boards[name] = { ...entry, title: name.replace('.dc.html', ''), x: entry.x + dx };
      canvas.order.push(name);
      fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      const main = fs.readFileSync(path.join(root, BOARD), 'utf8');
      fs.writeFileSync(path.join(root, 'project', name), main.replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
    };

    it('elements of two artboards and a note: the bar offers Duplicate and Delete for all, the panel shows Mixed, and one ⌘Z brings everything back', T, async () => {
      const { root, url } = await ctx.openNew('mixed-selection', (_ctx, root) => {
        paintBoard(_ctx, root);
        withBoard(root, 'Second.dc.html', `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box"><div id="box" style="width: 160px; height: 80px; background-color: rgb(0, 0, 200)"></div></div></x-dc>`);
        const canvas = canvasOf(root);
        canvas.notes = { ...canvas.notes, memo: { kind: 'rect', x: 0, y: 700, w: 160, h: 100, title: 'Mixed note' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const ready = `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#box') && document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mac = process.platform === 'darwin';
      const mod = { meta: mac, ctrl: !mac };
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const row = label => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(label)}))`;
      const duplicate = `Duplicate 2 elements on 2 artboards and 1 canvas object (${mac ? '⌘' : 'Ctrl+'}D)`;
      const remove = 'Delete 2 elements on 2 artboards and 1 canvas object';
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box of the first artboard is selected');
        const [x, y] = await page.evaluate(middleIn('Second.dc.html', '#box'));
        await page.click(x, y, { shift: true });
        assert.ok(await page.waitFor(buttonNamed('Delete 2 elements on 2 artboards'), 5000), 'Shift adds the box of the other artboard');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row('Mixed note'), 5000), 'the layers list shows the note');
        const note = await middleOf(page, row('Mixed note'));
        await page.click(note.x, note.y, { shift: true });
        // Different fills read Mixed; the bar, and its Properties button, stay away while the panel is open.
        assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Fill"]')?.placeholder === 'Mixed'`, 5000), 'the fill row reads Mixed');
        assert.ok(await page.waitFor(textIn('2 elements on 2 artboards and 1 note'), 5000), 'the panel names what is selected');
        assert.equal(await page.evaluate(`document.querySelector('[data-properties-panel] [aria-label="Position"]')?.hasAttribute('data-disabled')`), true, 'Position is off with a canvas object in the selection');
        assert.equal(await page.evaluate(`document.querySelector('[data-properties-panel] [aria-label="Position"]')?.closest('div')?.parentElement?.querySelector('[title]')?.title`), 'Canvas objects are placed freely on the canvas', 'it says why');
        assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-properties-panel] button')].some(b => b.textContent.trim() === 'Delete')`), false, 'the panel has no Delete of its own');
        assert.ok(await page.waitFor(buttonNamed(duplicate), 5000), `with the panel open the bar still offers “${duplicate}”`);
        assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-selection-bar] [aria-label="Properties"]'))`), false, 'no Properties button while the panel is open');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`document.querySelector('[data-selection-bar] [aria-label="Properties"]')`, 5000), 'with the panel closed the bar offers Properties');
        assert.ok(await page.evaluate(`Boolean(${buttonNamed(remove)})`), `the bar offers “${remove}”`);
        await clickOn(page, buttonNamed(remove), 'Delete');
        assert.ok(await until(() => !text('Main.dc.html').includes('id="box"') && !text('Second.dc.html').includes('id="box"') && !canvasOf(root).notes.memo, 10000), 'both boxes and the note are gone');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => text('Main.dc.html').includes('id="box"') && text('Second.dc.html').includes('id="box"') && canvasOf(root).notes.memo, 10000), 'one ⌘Z brings back both boxes and the note');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('dragging one member of a selection across files moves all of it, as one undo step', T, async () => {
      const positioned = id => `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px"><div id="${id}" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 80px; background-color: rgb(200, 0, 0)"></div></div></x-dc>`;
      const { root, url } = await ctx.openNew('mixed-drag', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, positioned('a')));
        withBoard(root, 'Second.dc.html', positioned('c'));
        const canvas = canvasOf(root);
        canvas.notes = { ...canvas.notes, memo: { x: 0, y: 700, text: 'Moving note' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const ready = `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#c') && document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#a')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const at = (name, id) => {
        const style = new RegExp(`id="${id}" style="([^"]*)"`).exec(text(name))?.[1] ?? '';
        return [Number(/left: (-?[\d.]+)px/.exec(style)?.[1]), Number(/top: (-?[\d.]+)px/.exec(style)?.[1])];
      };
      const row = label => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(label)}))`;
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#a')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the first box is selected');
        const [x, y] = await page.evaluate(middleIn('Second.dc.html', '#c'));
        await page.click(x, y, { shift: true });
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row('Moving note'), 5000), 'the layers list shows the note');
        const note = await middleOf(page, row('Moving note'));
        await page.click(note.x, note.y, { shift: true });
        assert.ok(await page.waitFor(buttonNamed('Delete 2 elements on 2 artboards and 1 canvas object'), 5000), 'both boxes and the note are selected');
        await page.press('\\', mod);
        const zoom = await page.evaluate(`(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); return frame.getBoundingClientRect().width / frame.offsetWidth; })()`);
        const [fromX, fromY] = await page.evaluate(middleIn('Main.dc.html', '#a'));
        await page.dragMouse([fromX, fromY], [fromX + 60, fromY + 30]);
        const dx = 60 / zoom;
        const dy = 30 / zoom;
        const near = (value, want) => Math.abs(value - want) <= 2;
        assert.ok(await until(() => near(at('Main.dc.html', 'a')[0], 100 + dx) && near(at('Second.dc.html', 'c')[0], 100 + dx), 10000), `both boxes moved: ${at('Main.dc.html', 'a')} ${at('Second.dc.html', 'c')} (want ${100 + dx}, ${100 + dy})`);
        assert.ok(near(at('Main.dc.html', 'a')[1], 100 + dy) && near(at('Second.dc.html', 'c')[1], 100 + dy), `both boxes moved down: ${at('Main.dc.html', 'a')} ${at('Second.dc.html', 'c')}`);
        const memo = canvasOf(root).notes.memo;
        assert.ok(near(memo.x, dx) && near(memo.y, 700 + dy), `the note moved with them: ${memo.x}, ${memo.y}`);
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => at('Main.dc.html', 'a').join() === '100,100' && at('Second.dc.html', 'c').join() === '100,100' && canvasOf(root).notes.memo.x === 0 && canvasOf(root).notes.memo.y === 700, 10000), `one ⌘Z put everything back: ${at('Main.dc.html', 'a')} ${at('Second.dc.html', 'c')} ${JSON.stringify(canvasOf(root).notes.memo)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('dragging a box placed in % and rem moves it from where it is drawn, with no jump', T, async () => {
      // 2026-11-27: `left: 50%` read as 50px and `top: 2rem` as 2px, so the first step of a drag threw the box across the artboard.
      const { root, url } = await ctx.openNew('unit-drag', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>html{font-size:16px}body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px"><div id="u" style="position: absolute; left: 50%; top: 2rem; width: 120px; height: 80px; background-color: rgb(0, 0, 200)"></div></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#u')`, settle: 800 });
      const style = () => new RegExp('id="u" style="([^"]*)"').exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[1] ?? '';
      const px = side => Number(new RegExp(`${side}: (-?[\\d.]+)px`).exec(style())?.[1]);
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#u')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        const zoom = await page.evaluate(`(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); return frame.getBoundingClientRect().width / frame.offsetWidth; })()`);
        const [fromX, fromY] = await page.evaluate(middleIn('Main.dc.html', '#u'));
        await page.dragMouse([fromX, fromY], [fromX + 60, fromY + 30]);
        const want = [440 + 60 / zoom, 32 + 30 / zoom];
        const near = (value, to) => Math.abs(value - to) <= 2;
        assert.ok(await until(() => near(px('left'), want[0]) && near(px('top'), want[1]), 10000), `the box moved by the drag from where it was drawn: ${style()} (want left ${want[0]}, top ${want[1]})`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Two artboards with a box each and a rectangle note: the start of the tests of a selection across files.
    const positionedBox = (color, extra = '') => `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px"><div id="box" style="position: absolute; left: 100px; top: 100px; width: 160px; height: 80px; background-color: ${color}${extra}"></div></div></x-dc>`;
    const acrossFiles = (change = () => {}) => (_ctx, root) => {
      copyFixture('design', root);
      fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, positionedBox('rgb(200, 0, 0)', '; border: 4px solid rgb(0, 0, 200)')));
      withBoard(root, 'Second.dc.html', positionedBox('rgb(0, 0, 200)'));
      const canvas = canvasOf(root);
      canvas.notes = { ...canvas.notes, memo: { kind: 'rect', x: 0, y: 700, w: 160, h: 100, title: 'Across note', css: { 'background-color': 'rgb(0, 160, 0)' } } };
      change(canvas, root);
      fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
    };
    const ACROSS_READY = `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#box') && document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`;
    const ACROSS_ALL = 'Delete 2 elements on 2 artboards and 1 canvas object';
    /** Selects both boxes and the note (the note through the layers list, which is closed again, with the focus back on the canvas). */
    const selectAcross = async (page, all = ACROSS_ALL) => {
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const row = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes('Across note'))`;
      await page.click(...await page.evaluate(middleIn('Main.dc.html', '#box')));
      assert.ok(await page.waitFor(buttonNamed('Lock')), 'the first box is selected');
      await page.click(...await page.evaluate(middleIn('Second.dc.html', '#box')), { shift: true });
      assert.ok(await page.waitFor(buttonNamed('Delete 2 elements on 2 artboards'), 5000), 'Shift adds the other box');
      await page.press('\\', mod);
      assert.ok(await page.waitFor(row, 5000), 'the layers list shows the note');
      const note = await middleOf(page, row);
      await page.click(note.x, note.y, { shift: true });
      await page.evaluate(`document.querySelector('[data-canvas-surface]').focus(); 1`);
      await page.press('\\', mod);
      assert.ok(await page.waitFor(buttonNamed(all), 5000), `${all} is offered`);
      return mod;
    };
    const fileText = (root, name) => fs.readFileSync(path.join(root, 'project', name), 'utf8');
    const boxStyle = (root, name) => /id="box" style="([^"]*)"/.exec(fileText(root, name))?.[1] ?? '';

    it('a selection across files: ⌘C copies its elements, ⌘X takes them away and keeps the note selected, ⌘V puts each back in its own artboard', T, async () => {
      const { root, url } = await ctx.openNew('across-clipboard', acrossFiles());
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      const noteRow = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes('Across note'))`;
      try {
        const mod = await selectAcross(page);
        const copied = await copyEvent(page);
        const payload = Buffer.from(/data-open-artifacts-design="([^"]+)"/.exec(copied)?.[1] ?? '', 'base64').toString('utf8');
        assert.ok(payload.includes('rgb(200, 0, 0)') && payload.includes('rgb(0, 0, 200)'), `the copy holds both boxes: ${payload.slice(0, 300)}`);
        assert.ok(!payload.includes('Across note'), 'the copy leaves the note out');
        await page.evaluate(`(() => { const dt = new DataTransfer(); document.querySelector('[data-canvas-surface]').dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="box"') && !fileText(root, 'Second.dc.html').includes('id="box"'), 10000), 'the cut took both boxes');
        assert.ok(canvasOf(root).notes.memo && Object.keys(canvasOf(root).boards).length === 2, 'the note and the artboards stayed');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`${noteRow}?.getAttribute('aria-selected') === 'true'`, 5000), 'the note stays selected');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus(); 1`);
        await page.press('\\', mod);
        // One undo brings back the elements of both files.
        await page.press('z', mod);
        assert.ok(await until(() => fileText(root, 'Main.dc.html').includes('id="box"') && fileText(root, 'Second.dc.html').includes('id="box"'), 10000), 'one ⌘Z put both boxes back');
        await page.press('z', { ...mod, shift: true });
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="box"') && !fileText(root, 'Second.dc.html').includes('id="box"'), 10000), 'redo took them again');
        const notes = Object.keys(canvasOf(root).notes).length;
        await pasteEvent(page, copied);
        assert.ok(await until(() => fileText(root, 'Main.dc.html').includes('rgb(200, 0, 0)') && fileText(root, 'Second.dc.html').includes('rgb(0, 0, 200)'), 10000), `each box went back to its artboard: ${fileText(root, 'Second.dc.html')}`);
        assert.ok(await page.waitFor(buttonNamed('Delete 2 elements on 2 artboards'), 5000), 'what was pasted is selected');
        assert.equal(Object.keys(canvasOf(root).notes).length, notes, 'the paste added no note');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a cut across files with a locked element in it is refused, and nothing changes', T, async () => {
      const { root, url } = await ctx.openNew('across-locked', acrossFiles((_canvas, root) => {
        fs.writeFileSync(path.join(root, 'project/Second.dc.html'), fileText(root, 'Second.dc.html').replace('<div id="box"', '<div id="box" data-label="Locked box" data-locked="true"'));
      }));
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      const cut = `(() => { const dt = new DataTransfer(); document.querySelector('[data-canvas-surface]').dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true })); return dt.getData('text/html'); })()`;
      try {
        // Locked layers let clicks through on the canvas: they are added from the layers list.
        const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
        const row = words => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(words)}))`;
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the free box is selected');
        await page.press('\\', mod);
        // The other artboard's rows open one level at a time.
        for (let n = 0; n < 4 && !(await page.evaluate(`Boolean(${row('Locked box')})`)); n++) {
          await clickOn(page, `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem][aria-expanded="false"]')].at(-1)?.querySelector('[aria-label="Expand"]')`, 'Expand');
          await pause(150);
        }
        for (const words of ['Locked box', 'Across note']) {
          assert.ok(await page.waitFor(row(words), 5000), `the layers list shows ${words}: ${await page.evaluate(`[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].map(el => el.getAttribute('aria-label') + '|' + el.textContent + '|' + el.getAttribute('aria-expanded')).join(' ; ')`)}`);
          const at = await middleOf(page, row(words));
          await page.click(at.x, at.y, { shift: true });
        }
        assert.ok(await page.waitFor(buttonNamed(ACROSS_ALL), 5000), 'both boxes and the note are selected');
        const before = { main: fileText(root, 'Main.dc.html'), second: fileText(root, 'Second.dc.html'), notes: JSON.stringify(canvasOf(root).notes) };
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus(); 1`);
        const written = await page.evaluate(cut);
        assert.ok(await page.waitFor(textIn('Locked: unlock first'), 5000), 'the cut says why it was refused');
        assert.equal(written, '', 'nothing was copied');
        await pause(400);
        assert.deepEqual({ main: fileText(root, 'Main.dc.html'), second: fileText(root, 'Second.dc.html'), notes: JSON.stringify(canvasOf(root).notes) }, before, 'nothing changed');
        assert.ok(await page.waitFor(buttonNamed(ACROSS_ALL), 5000), 'the selection stays');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⇧X and X across files swap and take away the fills of each part, one undo step each', T, async () => {
      const { root, url } = await ctx.openNew('across-paint', acrossFiles());
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      try {
        const mod = await selectAcross(page);
        await page.press('x', { shift: true });
        assert.ok(await until(() => /background-color: rgb\(0, 0, 200\)/.test(boxStyle(root, 'Main.dc.html')) && canvasOf(root).notes.memo.css?.['background-color'] !== 'rgb(0, 160, 0)', 10000), `⇧X swapped the box’s and the note’s fills: ${boxStyle(root, 'Main.dc.html')} ${JSON.stringify(canvasOf(root).notes.memo)}`);
        await page.press('z', mod);
        assert.ok(await until(() => /background-color: rgb\(200, 0, 0\)/.test(boxStyle(root, 'Main.dc.html')) && canvasOf(root).notes.memo.css?.['background-color'] === 'rgb(0, 160, 0)', 10000), 'one ⌘Z undid the swap everywhere');
        await page.press('x');
        assert.ok(await until(() => /background-color: transparent/.test(boxStyle(root, 'Main.dc.html')) && /background-color: transparent/.test(boxStyle(root, 'Second.dc.html')) && !canvasOf(root).notes.memo.css?.['background-color'], 10000), `X took every fill away: ${boxStyle(root, 'Second.dc.html')} ${JSON.stringify(canvasOf(root).notes.memo)}`);
        await page.press('z', mod);
        assert.ok(await until(() => /rgb\(0, 0, 200\)/.test(boxStyle(root, 'Second.dc.html')) && canvasOf(root).notes.memo.css?.['background-color'] === 'rgb(0, 160, 0)', 10000), 'one ⌘Z gave every fill back');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('the panel’s Fill across files paints the boxes and the shape note as one undo step', T, async () => {
      const { root, url } = await ctx.openNew('across-fill', acrossFiles());
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      const fill = `document.querySelector('[data-properties-panel] input[aria-label="Fill"]')`;
      try {
        const mod = await selectAcross(page);
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`${fill}?.placeholder === 'Mixed'`, 5000), 'the Fill row reads Mixed');
        assert.equal(await page.evaluate(`document.querySelector('[data-properties-panel] input[aria-label="Stroke"]')`), null, 'a shape note has no Stroke row of the element kind, so the row goes');
        await typeInto(page, fill, '#123456');
        await page.press('Enter');
        assert.ok(await until(() => /background-color: #123456/.test(boxStyle(root, 'Main.dc.html')) && /background-color: #123456/.test(boxStyle(root, 'Second.dc.html')) && canvasOf(root).notes.memo.css?.['background-color'] === '#123456', 10000), `every part took the fill: ${boxStyle(root, 'Main.dc.html')} ${JSON.stringify(canvasOf(root).notes.memo.css)}`);
        await page.press('z', mod);
        assert.ok(await until(() => /rgb\(200, 0, 0\)/.test(boxStyle(root, 'Main.dc.html')) && /rgb\(0, 0, 200\)/.test(boxStyle(root, 'Second.dc.html')) && canvasOf(root).notes.memo.css?.['background-color'] === 'rgb(0, 160, 0)', 10000), `one ⌘Z undid it everywhere: ${boxStyle(root, 'Main.dc.html')} | ${boxStyle(root, 'Second.dc.html')} | ${JSON.stringify(canvasOf(root).notes.memo)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('across files: ⌘D duplicates every part, the arrows move them all as one step, ⌘A selects the canvas objects and Escape lets go', T, async () => {
      const { root, url } = await ctx.openNew('across-keys', acrossFiles());
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      const count = (name) => (fileText(root, name).match(/id="box/g) ?? []).length;
      const left = (name) => Number(/left: (-?[\d.]+)px/.exec(boxStyle(root, name))?.[1]);
      try {
        const mod = await selectAcross(page);
        await page.press('ArrowRight', { shift: true });
        assert.ok(await until(() => left('Main.dc.html') === 110 && left('Second.dc.html') === 110 && canvasOf(root).notes.memo.x === 10, 10000), `⇧→ moved each part 10px: ${left('Main.dc.html')} ${left('Second.dc.html')} ${canvasOf(root).notes.memo.x}`);
        await page.press('z', mod);
        assert.ok(await until(() => left('Main.dc.html') === 100 && left('Second.dc.html') === 100 && canvasOf(root).notes.memo.x === 0, 10000), 'one ⌘Z moved them all back');
        await page.press('d', mod);
        assert.ok(await until(() => count('Main.dc.html') === 2 && count('Second.dc.html') === 2 && Object.keys(canvasOf(root).notes).length === 2, 10000), '⌘D duplicated both boxes and the note');
        const picked = `['Main.dc.html', 'Second.dc.html'].filter(name => document.querySelector('[data-board-title="' + name + '"] .text-accent')).length`;
        await page.press('a', mod);
        assert.ok(await page.waitFor(`${picked} === 2 && !(${buttonNamed('Delete 4 elements on 2 artboards and 2 canvas objects')})`, 5000), '⌘A selects the canvas objects of the page, the artboards among them');
        await page.press('Escape');
        assert.ok(await page.waitFor(`${picked} === 0`, 5000), 'Escape let the selection go');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a right click on a selection across files offers what each file does for its part', T, async () => {
      const { root, url } = await ctx.openNew('across-menu', acrossFiles());
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: ACROSS_READY, settle: 800 });
      try {
        await selectAcross(page);
        await page.rightClick(...await page.evaluate(middleIn('Main.dc.html', '#box')));
        assert.ok(await page.waitFor(`[...document.querySelectorAll('[role=menuitem]')].some(item => item.textContent.includes('Flip horizontal'))`, 5000), 'the menu opened');
        const items = await page.evaluate(`[...document.querySelectorAll('[role=menuitem]')].map(item => item.textContent.replace(/[⌘⌥⇧⌫].*$/, '').trim())`);
        for (const want of ['Paste', 'Duplicate', 'Lock', 'Flip horizontal', 'Delete']) assert.ok(items.some(item => item.startsWith(want)), `the menu offers ${want}: ${items}`);
        assert.ok(!items.some(item => item.startsWith('Group')), `no element-only item: ${items}`);
        await clickOn(page, `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.startsWith('Delete'))`, 'Delete');
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="box"') && !fileText(root, 'Second.dc.html').includes('id="box"') && !canvasOf(root).notes.memo, 10000), 'Delete from the menu took every part');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('several artboards in the panel: values they differ in read Mixed, Position is off, a signed radius changes each one, different guides say so', T, async () => {
      const { root, url } = await ctx.openNew('boards-panel', (_ctx, root) => {
        copyFixture('design', root);
        withBoard(root, 'Second.dc.html', positionedBox('rgb(0, 0, 200)'));
        const canvas = canvasOf(root);
        canvas.boards['Main.dc.html'].radius = 2;
        canvas.boards['Second.dc.html'].radius = 6;
        canvas.boards['Second.dc.html'].w = canvas.boards['Main.dc.html'].w + 40;
        canvas.boards['Main.dc.html'].guides = [{ kind: 'grid', size: 8 }];
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const field = label => `document.querySelector('[data-properties-panel] input[aria-label="${label}"]')`;
      try {
        await page.click(...await titleOf(page, 'Main.dc.html'));
        await page.click(...await titleOf(page, 'Second.dc.html'), { shift: true });
        const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
        await page.press('\\', mod);
        assert.ok(await page.waitFor(textIn('2 artboards'), 5000), 'the panel shows the two artboards');
        assert.equal(await page.evaluate(`${field('W')}.placeholder`), 'Mixed', 'their widths differ');
        assert.equal(await page.evaluate(`${field('H')}.value`), String(canvasOf(root).boards['Main.dc.html'].h), 'their heights are the same');
        assert.equal(await page.evaluate(`${field('X')}.disabled && ${field('Y')}.disabled`), true, 'Position is off');
        assert.ok(await page.evaluate(textIn('The selected artboards have different guides—select one artboard to edit its guides')), 'different guides say so');
        assert.equal(await page.evaluate(`${field('Corner radius')}.placeholder`), 'Mixed');
        await typeInto(page, field('Corner radius'), '+4');
        await page.press('Enter');
        assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].radius === 6 && canvasOf(root).boards['Second.dc.html'].radius === 10, 10000), `each radius grew by 4: ${canvasOf(root).boards['Main.dc.html'].radius} ${canvasOf(root).boards['Second.dc.html'].radius}`);
        assert.ok(await page.waitFor(textIn('Corner radius changed on 2 artboards'), 5000), 'the change is said');
        await clickOn(page, `document.querySelector('[data-properties-panel] [aria-label="Interactive"]')`, 'Interactive');
        assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].is_interactive === true && canvasOf(root).boards['Second.dc.html'].is_interactive === true, 10000), 'Interactive turns on for both');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('ungrouping writes on each positioned child the text and container styles it had from the group', T, async () => {
      const { root, url } = await ctx.openNew('ungroup-carry', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0} .wrap { position: absolute; left: 40px; top: 40px; width: 400px; height: 200px; color: rgb(200, 0, 0); font-size: 30px } .wrap > .tile { background-color: rgb(0, 128, 0); border-radius: 12px }</style></helmet><div style="position: relative; width: 880px; height: 560px"><div class="wrap" id="wrap"><div class="tile" id="t1" style="position: absolute; left: 20px; top: 20px; width: 120px; height: 60px">One</div><div class="tile" id="t2" style="position: absolute; left: 160px; top: 20px; width: 120px; height: 60px">Two</div></div></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#t2')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const t1 = () => /id="t1" style="([^"]*)"/.exec(fileText(root, 'Main.dc.html'))?.[1] ?? '';
      try {
        // The group's own padding: a click there selects it.
        await page.click(...await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('#wrap').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + 6) * zoom, rect.top + (box.top + 6) * zoom];
        })()`));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the group is selected');
        await page.press('g', { ...mod, shift: true });
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="wrap"'), 10000), `the group was taken apart: ${fileText(root, 'Main.dc.html')}`);
        const style = t1();
        for (const want of [/(^|; )color: rgb\(200, 0, 0\)/, /font-size: 30px/, /background-color: rgb\(0, 128, 0\)/, /border-top-left-radius: 12px/, /border-bottom-right-radius: 12px/, /left: 60px/, /top: 60px/]) assert.match(style, want, `the first child kept ${want}: ${style}`);
        assert.ok(await page.waitFor(`getComputedStyle(document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#t1')).backgroundColor === 'rgb(0, 128, 0)'`, 5000), 'the child still shows its background');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a group holding a locked child ungroups, and the child stays locked where it was', T, async () => {
      const { root, url } = await ctx.openNew('ungroup-locked', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px"><div id="wrap" style="position: absolute; left: 40px; top: 40px; width: 400px; height: 200px; padding: 20px; display: flex; gap: 20px"><div id="t1" data-locked="true" style="width: 120px; height: 60px; background-color: rgb(0, 128, 0)">One</div><div id="t2" style="width: 120px; height: 60px; background-color: rgb(0, 0, 200)">Two</div></div></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#t2')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      try {
        const before = await page.evaluate(boxIn('Main.dc.html', '#t1'));
        await page.click(...await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('#wrap').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + 6) * zoom, rect.top + (box.top + 6) * zoom];
        })()`));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the group is selected');
        await page.press('g', { ...mod, shift: true });
        // The lock pins the child, not its group: before this went back and forth.
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="wrap"'), 10000), `the group went: ${fileText(root, 'Main.dc.html')}`);
        assert.match(fileText(root, 'Main.dc.html'), /<div id="t1" data-locked="true" style="[^"]*position: absolute/, 'the locked child stays locked, placed where it was');
        assert.ok(await page.waitFor(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#t1').getBoundingClientRect(); return Math.abs(r.left - ${before[0]}) < 1 && Math.abs(r.top - ${before[1]}) < 1; })()`, 5000), 'it shows where it was');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('ungrouping a positioned group lifts its flowing children out where they were, with the styles the group gave them', T, async () => {
      const { root, url } = await ctx.openNew('ungroup-flow', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0} .wrap { position: absolute; left: 40px; top: 40px; padding: 20px; display: flex; gap: 10px; color: rgb(200, 0, 0); font-size: 30px } .wrap > .tile { background-color: rgb(0, 128, 0); border-radius: 12px }</style></helmet><div style="position: relative; width: 880px; height: 560px"><div class="wrap" id="wrap"><div class="tile" id="t1" style="width: 120px; height: 60px">One</div><div class="tile" id="t2" style="width: 120px; height: 60px">Two</div></div></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#t2')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const styleOf = id => new RegExp(`id="${id}" style="([^"]*)"`).exec(fileText(root, 'Main.dc.html'))?.[1] ?? '';
      try {
        const before = await page.evaluate(boxIn('Main.dc.html', '#t2'));
        await page.click(...await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('#wrap').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + 6) * zoom, rect.top + (box.top + 6) * zoom];
        })()`));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the group is selected');
        await page.press('g', { ...mod, shift: true });
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="wrap"'), 10000), `the group was taken apart: ${fileText(root, 'Main.dc.html')}`);
        const style = styleOf('t2');
        for (const want of [/position: absolute/, /(^|; )color: rgb\(200, 0, 0\)/, /font-size: 30px/, /background-color: rgb\(0, 128, 0\)/, /border-top-left-radius: 12px/]) assert.match(style, want, `the second child kept ${want}: ${style}`);
        assert.ok(await page.waitFor(`(b => Math.abs(b[0] - ${before[0]}) <= 1 && Math.abs(b[1] - ${before[1]}) <= 1)(${boxIn('Main.dc.html', '#t2')})`, 5000), `the child stays where it was: ${before} ${await page.evaluate(boxIn('Main.dc.html', '#t2'))}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('ungrouping an absolute group beside flowing siblings lifts its flowing children out where they were, and the siblings stay put', T, async () => {
      const { root, url } = await ctx.openNew('ungroup-beside-flow', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px; padding: 30px; box-sizing: border-box"><p id="intro" style="margin: 0; height: 40px">Intro</p><div id="wrap" style="position: absolute; left: 300px; top: 150px; padding: 20px; color: rgb(200, 0, 0)"><h2 id="head" style="margin: 0; font-size: 24px">Head</h2><p id="body" style="margin: 0">Body text</p></div><p id="after" style="margin: 0">After</p></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#body')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const styleOf = id => new RegExp(`id="${id}" style="([^"]*)"`).exec(fileText(root, 'Main.dc.html'))?.[1] ?? '';
      const boxes = () => page.evaluate(`[${['#head', '#body', '#intro', '#after'].map(sel => boxIn('Main.dc.html', sel)).join(', ')}]`);
      try {
        const before = await boxes();
        await page.click(...await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = frame.contentDocument.querySelector('#wrap').getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + 6) * zoom, rect.top + (box.top + 6) * zoom];
        })()`));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the group is selected');
        await page.press('g', { ...mod, shift: true });
        assert.ok(await until(() => !fileText(root, 'Main.dc.html').includes('id="wrap"'), 10000), `the group was taken apart: ${fileText(root, 'Main.dc.html')}`);
        for (const id of ['head', 'body']) assert.match(styleOf(id), /position: absolute/, `#${id} was lifted out: ${styleOf(id)}`);
        assert.match(styleOf('head'), /(^|; )color: rgb\(200, 0, 0\)/, `the heading kept the group's colour: ${styleOf('head')}`);
        assert.doesNotMatch(styleOf('after'), /position/, 'the sibling stays in the flow');
        const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= 1);
        assert.ok(await until(async () => (await boxes()).every((box, i) => near(box, before[i])), 5000), `everything stays where it was: ${JSON.stringify(before)} ${JSON.stringify(await boxes())}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a layer dragged in the layers list out of a grid into a free box stays where it was, with its size and the look the grid gave it', T, async () => {
      const { root, url } = await ctx.openNew('outline-out-of-grid', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0} .grid { display: grid; grid-template-columns: 200px 200px; gap: 8px } .grid > .cell { background-color: rgb(0, 128, 0); height: 50px }</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box"><div class="grid" id="grid"><div class="cell" id="c1">Cell one</div><div class="cell" id="c2">Cell two</div></div><div id="free" data-label="Free area" style="position: absolute; left: 500px; top: 200px; width: 300px; height: 200px"></div></div></x-dc>`));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#c2')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const mouse = pointer(page);
      const rowOf = words => `[...document.querySelectorAll('[data-outline-row="Main.dc.html"]')].find(row => row.textContent.includes(${JSON.stringify(words)}))`;
      const c1 = () => /id="c1" style="([^"]*)"/.exec(fileText(root, 'Main.dc.html'))?.[1] ?? '';
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#c1')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the cell is selected');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`${rowOf('Cell one')} && ${rowOf('Free area')}`, 5000), 'the layers list shows the cell and the free box');
        const before = await page.evaluate(boxIn('Main.dc.html', '#c1'));
        const from = await middleOf(page, rowOf('Cell one'));
        const to = await middleOf(page, rowOf('Free area'));
        await mouse.move(from.x, from.y);
        await mouse.down(from.x, from.y);
        for (let n = 1; n <= 8; n++) await mouse.move(from.x + ((to.x - from.x) * n) / 8, from.y + ((to.y - from.y) * n) / 8, 0, 1);
        await mouse.up(to.x, to.y);
        assert.ok(await until(() => /id="free"[^>]*>\s*<div class="cell" id="c1"/.test(fileText(root, 'Main.dc.html')), 10000), `the cell moved into the free box: ${fileText(root, 'Main.dc.html')}`);
        const style = c1();
        for (const want of [/position: absolute/, /width: 200px/, /background-color: rgb\(0, 128, 0\)/]) assert.match(style, want, `the cell kept ${want}: ${style}`);
        assert.ok(await page.waitFor(`(b => Math.abs(b[0] - ${before[0]}) <= 1 && Math.abs(b[1] - ${before[1]}) <= 1)(${boxIn('Main.dc.html', '#c1')})`, 5000), `the cell stays where it was on screen: ${JSON.stringify(before)} ${JSON.stringify(await page.evaluate(boxIn('Main.dc.html', '#c1')))}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('the layers list takes the keyboard: one tab stop, arrows walk and open rows, the focused row rings its layer, Enter selects, F2 renames and gives the focus back', T, async () => {
      const { root, url } = await ctx.openNew('outline-keys', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const rows = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')]`;
      const focused = `document.activeElement?.getAttribute('role') === 'treeitem' ? document.activeElement.textContent.trim() : null`;
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', 'h1')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`${rows}.some(row => row.getAttribute('aria-selected') === 'true')`, 5000), 'the layers list shows the heading');
        assert.equal(await page.evaluate(`${rows}.filter(row => row.tabIndex === 0).length`), 1, 'one row is the tab stop');
        assert.equal(await page.evaluate(`${rows}.find(row => row.tabIndex === 0).getAttribute('aria-selected')`), 'true', 'the selected row is the tab stop');
        await page.evaluate(`${rows}.find(row => row.tabIndex === 0).focus(); 1`);
        await page.press('ArrowDown');
        assert.ok(await page.waitFor(`(${focused})?.startsWith('Paragraph') || (${focused})?.includes('Paragraph')`, 3000), `↓ went to the paragraph’s row: ${await page.evaluate(focused)}`);
        assert.ok(await page.waitFor(`document.querySelector('[data-hover-box]')`, 3000), 'the focused element row marks its element on the canvas');
        assert.ok(await page.evaluate(`Boolean(document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('h1'))`), 'the arrows moved nothing on the canvas');
        await page.press('Enter');
        assert.ok(await page.waitFor(`${rows}.find(row => row.textContent.includes('Paragraph'))?.getAttribute('aria-selected') === 'true'`, 3000), 'Enter selected the paragraph');
        await page.press('Home');
        assert.ok(await page.waitFor(`document.activeElement === ${rows}[0]`, 3000), 'Home went to the first row');
        assert.ok(await page.waitFor(`document.querySelector('[data-hover-ring]')`, 3000), 'the focused artboard row rings its artboard on the canvas');
        await page.press('ArrowLeft');
        assert.ok(await page.waitFor(`${rows}[0].getAttribute('aria-expanded') === 'false'`, 3000), '← closed the artboard’s row');
        await page.press('ArrowRight');
        assert.ok(await page.waitFor(`${rows}[0].getAttribute('aria-expanded') === 'true'`, 3000), '→ opened it again');
        await page.press('End');
        await page.press('F2');
        assert.ok(await page.waitFor(`document.activeElement?.matches('input[aria-label^="Rename"]')`, 3000), 'F2 opened the rename field');
        await page.press('Escape');
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('role') === 'treeitem'`, 3000), `Escape gave the focus back to the row: ${await page.evaluate('document.activeElement?.outerHTML.slice(0, 80)')}`);
        await page.press('Delete');
        assert.ok(await until(() => !fs.readFileSync(path.join(root, BOARD), 'utf8').includes('Paragraph'), 10000), 'Delete from a focused row still deletes the selection');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Mouse steps sent by hand, so a drag can hold Alt or Shift (`modifiers`: 1 Alt, 8 Shift) and change them on the way.
    const pointer = page => ({
      move: (x, y, modifiers = 0, buttons = 0) => page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers, ...(buttons ? { button: 'left', buttons } : {}) }),
      down: (x, y, modifiers = 0) => page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers }),
      up: (x, y, modifiers = 0) => page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers }),
      async drag(from, to, { modifiers = 0, release = modifiers, before } = {}) {
        await this.move(from.x, from.y, modifiers);
        await this.down(from.x, from.y, modifiers);
        for (let n = 1; n <= 10; n++) await this.move(from.x + ((to.x - from.x) * n) / 10, from.y + ((to.y - from.y) * n) / 10, modifiers, 1);
        if (before) await before();
        if (release !== modifiers) await this.move(to.x, to.y, release, 1);
        await this.up(to.x, to.y, release);
      },
    });
    const noteBox = (page, id) => page.evaluate(`(() => { const r = document.querySelector('[data-note=${JSON.stringify(id)}]')?.getBoundingClientRect(); return r?.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })()`);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

    it('Alt-dragging a note leaves it and copies it as one undo step; Alt let go first moves it, Escape drops it, a locked note copies unlocked', T, async () => {
      const { root, url } = await ctx.openNew('alt-drag-copy', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.notes = { ...canvas.notes, memo: { x: 0, y: 700, w: 240, text: 'Copy me' }, held: { x: 400, y: 700, w: 240, text: 'Held note', locked: true } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="memo"]') && document.querySelector('[data-note="held"]')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const mouse = pointer(page);
      const notes = () => canvasOf(root).notes;
      const others = () => Object.keys(notes()).filter(id => id !== 'memo' && id !== 'held');
      try {
        const box = await noteBox(page, 'memo');
        const zoom = box.w / 240;
        const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
        // 100px: clear of the snap lines (the artboard's centre and edges, the other note).
        await mouse.drag(middle, { x: middle.x + 100, y: middle.y }, { modifiers: 1 });
        assert.ok(await until(() => others().length === 1, 10000), `Alt-drag made one copy: ${JSON.stringify(notes())}`);
        const copy = notes()[others()[0]];
        assert.ok(Math.abs(copy.x - 100 / zoom) <= 2 && copy.y === 700 && copy.text === 'Copy me', `the copy is where it was dropped: ${JSON.stringify(copy)}`);
        assert.deepEqual([notes().memo.x, notes().memo.y], [0, 700], 'the original stayed');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => others().length === 0, 10000), `one ⌘Z took the copy away: ${JSON.stringify(notes())}`);

        // Alt let go before the release: a plain move.
        await mouse.drag(middle, { x: middle.x + 100, y: middle.y }, { modifiers: 1, release: 0 });
        assert.ok(await until(() => Math.abs(notes().memo.x - 100 / zoom) <= 2, 10000), `letting go of Alt moved the note: ${JSON.stringify(notes().memo)}`);
        assert.equal(others().length, 0, 'and made no copy');
        await page.press('z', mod);
        assert.ok(await until(() => notes().memo.x === 0, 10000), 'the move is undone');

        // Escape during the drag: nothing happens.
        await mouse.drag(middle, { x: middle.x + 100, y: middle.y }, { modifiers: 1, before: () => page.press('Escape', { alt: true }) });
        await pause(800);
        assert.equal(others().length, 0, `Escape left no copy: ${JSON.stringify(notes())}`);
        assert.deepEqual([notes().memo.x, notes().memo.y], [0, 700], 'Escape left the note where it was');

        // A locked note can't move, but copies, and its copy is not locked.
        const held = await noteBox(page, 'held');
        const from = { x: held.x + held.w / 2, y: held.y + held.h / 2 };
        await mouse.drag(from, { x: from.x, y: from.y + 120 }, { modifiers: 1 });
        assert.ok(await until(() => others().length === 1, 10000), `the locked note was copied: ${JSON.stringify(notes())}`);
        const heldCopy = notes()[others()[0]];
        assert.ok(!heldCopy.locked && Math.abs(heldCopy.y - (700 + 120 / zoom)) <= 2, `the copy is unlocked and below: ${JSON.stringify(heldCopy)}`);
        assert.deepEqual([notes().held.x, notes().held.y, notes().held.locked], [400, 700, true], 'the locked note stayed');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Copy and paste through the page's own clipboard events, as ⌘C and ⌘V do.
    const copyEvent = page => page.evaluate(`(() => {
      const dt = new DataTransfer();
      document.querySelector('[data-canvas-surface]').dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return dt.getData('text/html');
    })()`);
    const pasteEvent = (page, html) => page.evaluate(`(() => {
      const dt = new DataTransfer();
      dt.setData('text/html', ${JSON.stringify(html)});
      document.querySelector('[data-canvas-surface]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    const titleOf = (page, board) => page.evaluate(`(() => { const r = document.querySelector('[data-board-title="${board}"]').getBoundingClientRect(); return [r.left + 6, r.top + r.height / 2]; })()`);

    it('copied grouped notes pasted on a selected artboard become positioned layers in a group box; pasting again goes into it too; an artboard of two roots lands on the canvas', T, async () => {
      const { root, url } = await ctx.openNew('paste-into-board', (_ctx, root) => {
        copyFixture('design', root);
        const main = fs.readFileSync(path.join(root, BOARD), 'utf8');
        fs.writeFileSync(path.join(root, 'project/Two.dc.html'), main.replace(/<x-dc>[\s\S]*?<\/x-dc>/, '<x-dc><div style="width: 200px; height: 80px">One</div><div style="width: 200px; height: 80px">Two</div></x-dc>'));
        const canvas = canvasOf(root);
        canvas.boards['Two.dc.html'] = { x: 1000, y: 0, w: 200, h: 160 };
        canvas.order.push('Two.dc.html');
        canvas.notes = { a: { x: 0, y: 700, w: 200, text: 'Alpha', groups: ['g1'] }, b: { x: 260, y: 760, w: 200, text: 'Beta', groups: ['g1'] } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="a"]') && document.querySelector('iframe[data-board="Two.dc.html"]')?.contentDocument?.body?.textContent.includes('Two')`, settle: 800 });
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const groups = () => (boardText().match(/data-dc-group/g) ?? []).length;
      try {
        const a = await noteBox(page, 'a');
        await page.click(a.x + a.w / 2, a.y + a.h / 2);
        await pause(300);
        const copied = await copyEvent(page);
        assert.ok(copied.includes('data-open-artifacts-design'), 'the notes were copied');

        await page.click(...await titleOf(page, 'Main.dc.html'));
        await pause(300);
        await pasteEvent(page, copied);
        assert.ok(await until(() => groups() === 1, 10000), `a group box was written: ${boardText()}`);
        const text = boardText();
        assert.match(text, /<div data-dc-group style="box-sizing: border-box; position: absolute; margin: 0px; left: [\d.]+px; top: [\d.]+px; width: [\d.]+px; height: [\d.]+px">/);
        assert.ok(text.includes('Alpha') && text.includes('Beta'), 'both notes went in');
        assert.match(text, /position: relative/, 'the root anchors the layers');
        assert.ok(await page.waitFor(textIn('Pasted into Main'), 5000), 'it says where it pasted');
        assert.equal(Object.keys(canvasOf(root).notes).length, 2, 'the notes stay on the canvas');

        // The pasted layers are selected: pasting the same again goes into the same artboard.
        await pasteEvent(page, copied);
        assert.ok(await until(() => groups() === 2, 10000), `the second paste went in too: ${boardText()}`);

        // An artboard with two roots can't be one layer: its copy goes on the canvas.
        await page.click(...await titleOf(page, 'Two.dc.html'));
        await pause(300);
        const two = await copyEvent(page);
        await page.click(...await titleOf(page, 'Main.dc.html'));
        await pause(300);
        await pasteEvent(page, two);
        assert.ok(await until(() => Object.keys(canvasOf(root).boards).length === 3, 10000), `the copy went on the canvas: ${JSON.stringify(canvasOf(root).boards)}`);
        assert.equal(groups(), 2, 'nothing more went into the artboard');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a note dragged onto an artboard glows it and joins it in flow as one undo step; Ctrl keeps it in place; a link card is refused', T, async () => {
      const { root, url } = await ctx.openNew('join-board', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.notes = {
          memo: { x: 0, y: 700, w: 240, text: 'Join me' },
          kept: { x: 300, y: 700, w: 240, text: 'Stay here' },
          card: { kind: 'link', x: 600, y: 700, w: 240, h: 80, href: 'https://example.com', text: 'Example' },
        };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="memo"]') && document.querySelector('[data-note="card"]') && document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('p')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const mouse = pointer(page);
      const notes = () => canvasOf(root).notes;
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const middleOf = async id => {
        const box = await noteBox(page, id);
        return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      };
      try {
        const [px, py] = await page.evaluate(boardMiddle('p'));
        let glowed = false;
        await mouse.drag(await middleOf('memo'), { x: px, y: py + 4 }, { before: async () => { glowed = await page.evaluate(`Boolean(document.querySelector('[data-join-target="Main.dc.html"]'))`); } });
        assert.ok(glowed, 'the artboard glowed while the note hovered it');
        assert.ok(await until(() => !('memo' in notes()) && boardText().includes('Join me'), 10000), `the note went into the artboard: ${JSON.stringify(notes())}`);
        const joined = boardText().slice(boardText().indexOf('An artboard the smoke test opens.'));
        assert.ok(joined.includes('Join me') && !/position: absolute[^>]*>[^<]*Join me/.test(boardText()), `it went in the flow after the paragraph: ${boardText()}`);
        assert.ok(await page.waitFor(textIn('Moved into Main'), 5000), 'it says where it went');
        assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-join-target]'))`), false, 'the glow is gone');

        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => 'memo' in notes() && !boardText().includes('Join me'), 10000), `one ⌘Z put the note back and took it out of the artboard: ${JSON.stringify(notes())}`);
        assert.deepEqual([notes().memo.x, notes().memo.y], [0, 700], 'the note is where it was');

        // Ctrl held on the way: the note stays where it is dropped, as a positioned layer.
        const from = await middleOf('kept');
        await mouse.move(from.x, from.y);
        await mouse.down(from.x, from.y);
        for (let n = 1; n <= 10; n++) await mouse.move(from.x + ((px - from.x) * n) / 10, from.y + ((py - 60 - from.y) * n) / 10, 2, 1);
        await mouse.up(px, py - 60, 2);
        assert.ok(await until(() => !('kept' in notes()) && boardText().includes('Stay here'), 10000), `the note joined: ${JSON.stringify(notes())}`);
        assert.match(boardText(), /<div[^>]*position: absolute[^>]*>[\s\S]{0,200}Stay here/, 'kept in place as a positioned layer');

        // A link card has no artboard form: nothing moves.
        const card = { ...notes().card };
        await mouse.drag(await middleOf('card'), { x: px, y: py });
        assert.ok(await page.waitFor(textIn('Nothing moved. This note has nothing that can go into an artboard.'), 5000), 'it says why');
        await pause(600);
        assert.deepEqual(notes().card, card, 'the card stayed on the canvas');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a paragraph dragged off its artboard becomes a frameless piece in one undo step, and dragged back it joins the artboard', T, async () => {
      const { root, url } = await ctx.openNew('make-piece', (_ctx, root) => copyFixture('design', root));
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('p')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const piecePath = path.join(root, 'project/Piece.dc.html');
      const words = 'An artboard the smoke test opens.';
      const toScreen = (x, y) => page.evaluate(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect(); const zoom = r.width / 880; return [r.left + ${x} * zoom, r.top + ${y} * zoom]; })()`);
      try {
        // Zoomed out, so there is empty canvas in view below the artboard.
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        for (let n = 0; n < 3; n++) {
          await page.evaluate(`document.querySelector('[data-canvas-surface]').dispatchEvent(new KeyboardEvent('keydown', { key: '-', code: 'Minus', metaKey: ${mod.meta}, ctrlKey: ${mod.ctrl}, bubbles: true, cancelable: true }))`);
          await pause(300);
        }
        await pause(400);
        const [px, py] = await page.evaluate(boardMiddle('p'));
        await page.click(px, py);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the paragraph is selected');
        const [, below] = await toScreen(0, 640);
        await page.dragMouse([px, py], [px, below]);
        assert.ok(await until(() => canvasOf(root).boards['Piece.dc.html'] && fs.existsSync(piecePath) && !boardText().includes(words), 10000), `the paragraph became a piece: ${JSON.stringify(canvasOf(root).boards)}`);
        assert.ok(await page.waitFor(textIn('Moved onto the canvas'), 5000), 'it says where it went');
        const entry = canvasOf(root).boards['Piece.dc.html'];
        assert.equal(entry.frameless, true, 'the piece has no frame');
        assert.equal(entry.title, 'P', 'it is named for its tag');
        assert.ok(entry.y > 560, `it sits where it was dropped: ${JSON.stringify(entry)}`);
        assert.ok(fs.readFileSync(piecePath, 'utf8').includes(words), 'its file holds the paragraph');
        assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-board-title="Piece.dc.html"]'))`), false, 'a piece has no label');

        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => !canvasOf(root).boards['Piece.dc.html'] && !fs.existsSync(piecePath) && boardText().includes(words), 10000), 'one ⌘Z put the paragraph back and deleted the piece’s file');
        await page.press('z', { ...mod, shift: true });
        assert.ok(await until(() => canvasOf(root).boards['Piece.dc.html'] && fs.existsSync(piecePath) && !boardText().includes(words), 10000), 'redo made the piece again');

        // The piece dragged back over the artboard joins it.
        const piece = canvasOf(root).boards['Piece.dc.html'];
        const [fromX, fromY] = await toScreen(piece.x + piece.w / 2, piece.y + piece.h / 2);
        // Its menu keeps Rename, off, and says where to rename it: a piece shows no title.
        await page.click(fromX, fromY);
        await pause(300);
        await page.rightClick(fromX, fromY);
        const rename = `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.trim() === 'Rename')`;
        assert.ok(await page.waitFor(rename, 5000), 'the piece’s menu shows Rename');
        assert.equal(await page.evaluate(`${rename}.getAttribute('aria-disabled') === 'true' || ${rename}.hasAttribute('data-disabled') || ${rename}.disabled === true`), true, 'Rename is off for a piece');
        assert.equal(await page.evaluate(`${rename}.title || ${rename}.closest('[title]')?.title`), 'A loose piece shows no title on the canvas. Rename it in Layers.');
        await page.press('Escape');
        assert.ok(await page.waitFor(`!document.querySelector('[role=menuitem]')`, 5000), 'Escape closed the menu');
        await page.dragMouse([fromX, fromY], [px, py]);
        assert.ok(await until(() => !canvasOf(root).boards['Piece.dc.html'] && !fs.existsSync(piecePath) && boardText().includes(words), 10000), `the piece joined the artboard: ${JSON.stringify(canvasOf(root).boards)}`);
        assert.ok(await page.waitFor(textIn('Moved into Main'), 5000), 'it says where it went');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an element dragged onto another artboard moves into it with the locked layer inside it, Alt-dragged onto the empty canvas it becomes a copied piece, and a locked element stays in its artboard', T, async () => {
      const { root, url } = await ctx.openNew('drag-into-board', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; position: relative"><div id="a" style="position: absolute; left: 40px; top: 40px; width: 160px; height: 80px; background-color: rgb(0, 0, 200)"><span id="lk" data-locked="true">Held</span></div><div id="b" data-locked="true" style="position: absolute; left: 400px; top: 40px; width: 100px; height: 60px; background-color: rgb(200, 0, 0)"></div></div></x-dc>`));
        withBoard(root, 'Second.dc.html', `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px"><p>Other</p></div></x-dc>`);
      });
      const ready = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#a') && document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('p')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const mouse = pointer(page);
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const pieces = () => Object.keys(canvasOf(root).boards).filter(name => name.startsWith('Piece'));
      const toScreen = (x, y) => page.evaluate(`(() => { const f = document.querySelector('iframe[data-board="Main.dc.html"]'); const r = f.getBoundingClientRect(); const zoom = r.width / f.offsetWidth; return { x: r.left + ${x} * zoom, y: r.top + ${y} * zoom }; })()`);
      const at = async (board, selector) => { const [x, y] = await page.evaluate(middleIn(board, selector)); return { x, y }; };
      try {
        // Zoomed out, so there is empty canvas in view below the artboards.
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        for (let n = 0; n < 2; n++) {
          await page.evaluate(`document.querySelector('[data-canvas-surface]').dispatchEvent(new KeyboardEvent('keydown', { key: '-', code: 'Minus', metaKey: ${mod.meta}, ctrlKey: ${mod.ctrl}, bubbles: true, cancelable: true }))`);
          await pause(300);
        }
        await pause(400);
        const box = await at('Main.dc.html', '#a');
        await page.click(box.x, box.y);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        // Before, it stayed in its own artboard, moved off its edge and cut off.
        await mouse.drag(box, await at('Second.dc.html', 'p'));
        assert.ok(await until(() => !text('Main.dc.html').includes('id="a"') && /id="a"[^>]*position: absolute/.test(text('Second.dc.html')), 10000), `the box moved into the other artboard: ${text('Second.dc.html')}`);
        assert.match(text('Second.dc.html'), /<span id="lk" data-locked="true">Held<\/span>/, 'the locked layer inside it stays locked');
        assert.ok(await page.waitFor(textIn('Moved to Second'), 5000), 'it says where it went');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => text('Main.dc.html').includes('id="a"') && !text('Second.dc.html').includes('id="a"'), 10000), 'one ⌘Z puts it back');

        // Alt onto the empty canvas: a piece, and the box stays. Before, the copy stayed in the artboard, cut off.
        const again = await at('Main.dc.html', '#a');
        await page.click(again.x, again.y);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected again');
        await mouse.drag(again, await toScreen(120, 700), { modifiers: 1 });
        assert.ok(await until(() => pieces().length === 1 && fs.existsSync(path.join(root, 'project', pieces()[0])), 10000), `Alt made a piece: ${JSON.stringify(canvasOf(root).boards)}`);
        assert.ok(text('Main.dc.html').includes('id="a"'), 'the box stays in its artboard');
        assert.ok(text(pieces()[0]).includes('Held') && !text(pieces()[0]).includes('data-locked'), 'the piece is a copy, without the lock');
        assert.ok(await page.waitFor(textIn('Copied onto the canvas'), 5000), 'it says it copied');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => pieces().length === 0, 10000), 'one ⌘Z takes the piece away');

        // A locked element selected from the layers list stays in its artboard when dragged onto another.
        // A selection in Main opens its rows in the layers list.
        const first = await at('Main.dc.html', '#a');
        await page.click(first.x, first.y);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the blue box is selected');
        await page.press('\\', mod);
        const lockedRow = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => /Locked/.test(el.getAttribute('aria-label') ?? '') && !el.textContent.includes('Held'))`;
        assert.ok(await page.waitFor(lockedRow, 5000), 'the layers list shows the locked box');
        const row = await middleOf(page, lockedRow);
        await page.click(row.x, row.y);
        await page.press('\\', mod);
        const held = await at('Main.dc.html', '#b');
        await mouse.drag(held, await at('Second.dc.html', 'p'));
        await pause(800);
        assert.ok(text('Main.dc.html').includes('id="b"') && !text('Second.dc.html').includes('id="b"'), `the locked box stayed: ${text('Second.dc.html')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a copied artboard pasted while it is selected lands on the canvas, a deleted artboard stays deleted when the next change is saved, and a click on a note of a mixed selection selects just it', T, async () => {
      const { root, url } = await ctx.openNew('board-paste-delete', (_ctx, root) => {
        copyFixture('design', root);
        withBoard(root, 'Second.dc.html', `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px"><p>Other</p></div></x-dc>`);
        const canvas = canvasOf(root);
        canvas.notes = { memo: { kind: 'rect', x: 0, y: 700, w: 160, h: 100, title: 'Mixed note' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const ready = `document.querySelector('[data-board-title="Second.dc.html"]') && document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('p')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const boards = () => Object.keys(canvasOf(root).boards);
      const secondFile = path.join(root, 'project/Second.dc.html');
      try {
        await page.click(...await titleOf(page, 'Second.dc.html'));
        await pause(300);
        const copied = await copyEvent(page);
        await pasteEvent(page, copied);
        // Before, the copy went inside the artboard as a layer of itself.
        assert.ok(await until(() => boards().length === 3, 10000), `the copy is a new artboard: ${boards()}`);
        assert.equal((text('Second.dc.html').match(/<p>Other<\/p>/g) ?? []).length, 1, 'the artboard holds itself once');

        await page.click(...await titleOf(page, 'Second.dc.html'));
        await pause(300);
        await page.press('Delete');
        assert.ok(await until(() => !boards().includes('Second.dc.html') && !fs.existsSync(secondFile), 10000), 'the artboard and its file are gone');
        // Another change, saved: before, it wrote the deleted file back and check failed.
        // The canvas draws the note itself once it settles: find it from Main's place (Main is at 0, 0; the note at 0, 700, 160 × 100).
        const noteAt = `(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); const r = frame.getBoundingClientRect(); const zoom = r.width / frame.offsetWidth; return { x: r.left + 80 * zoom, y: r.top + 750 * zoom, zoom }; })()`;
        const memo = await page.evaluate(noteAt);
        await page.click(memo.x, memo.y);
        await page.press('ArrowRight');
        assert.ok(await until(() => canvasOf(root).notes.memo.x !== 0, 10000), 'the note moved and was saved');
        await pause(1500);
        assert.equal(fs.existsSync(secondFile), false, 'the deleted artboard’s file stays deleted');
        const out = await ctx.cli.run(['check', root, '--json']);
        assert.equal(out.code, 0, out.stdout);

        // An element and the note; a click on the note alone narrows to it, so Delete takes only the note.
        const [px, py] = await page.evaluate(middleIn('Main.dc.html', 'p'));
        await page.click(px, py);
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the paragraph is selected');
        const moved = await page.evaluate(noteAt);
        await page.click(moved.x, moved.y, { shift: true });
        assert.ok(await page.waitFor(buttonNamed('Delete 1 element and 1 canvas object'), 5000), 'Shift adds the note');
        await page.click(moved.x, moved.y);
        await page.press('Delete');
        assert.ok(await until(() => !canvasOf(root).notes.memo, 10000), 'the note is deleted');
        await pause(600);
        assert.ok(text('Main.dc.html').includes('An artboard the smoke test opens.'), 'the paragraph stays');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a layers-list row dropped on another artboard’s row moves the element there as one undo step, a note’s row joins it; a locked artboard’s row takes nothing', T, async () => {
      const { root, url } = await ctx.openNew('outline-into', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box"><div id="a" style="width: 160px; height: 80px; background-color: rgb(0, 0, 200)"></div><p>Stays</p></div></x-dc>`));
        const plain = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px"><p>Other</p></div></x-dc>`;
        withBoard(root, 'Second.dc.html', plain);
        withBoard(root, 'Shut.dc.html', plain, 2200);
        const canvas = canvasOf(root);
        canvas.boards['Shut.dc.html'].locked = true;
        canvas.notes = { memo: { x: 0, y: 700, w: 240, text: 'Row note' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const ready = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#a') && document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('p')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const mouse = pointer(page);
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const boardRow = name => `document.querySelector('[data-outline-board="${name}"]')`;
      const into = name => `Boolean(document.querySelector('[data-outline-board="${name}"][data-drop-into]'))`;
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#a')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('\\', mod);
        const selectedRow = `document.querySelector('[data-outline-row="Main.dc.html"][aria-selected="true"]')`;
        assert.ok(await page.waitFor(`${selectedRow} && ${boardRow('Second.dc.html')} && ${boardRow('Shut.dc.html')}`, 5000), 'the layers list shows the box’s row and the other artboards');
        const from = await middleOf(page, selectedRow);
        const shut = await middleOf(page, boardRow('Shut.dc.html'));
        const second = await middleOf(page, boardRow('Second.dc.html'));
        await mouse.move(from.x, from.y);
        await mouse.down(from.x, from.y);
        for (let n = 1; n <= 8; n++) await mouse.move(from.x + ((shut.x - from.x) * n) / 8, from.y + ((shut.y - from.y) * n) / 8, 0, 1);
        assert.equal(await page.evaluate(into('Shut.dc.html')), false, 'the locked artboard’s row does not offer to take it');
        for (let n = 1; n <= 8; n++) await mouse.move(shut.x + ((second.x - shut.x) * n) / 8, shut.y + ((second.y - shut.y) * n) / 8, 0, 1);
        assert.equal(await page.evaluate(into('Second.dc.html')), true, 'the other artboard’s row shows it would take it');
        await mouse.up(second.x, second.y);
        assert.ok(await until(() => !text('Main.dc.html').includes('id="a"') && /id="a"[^>]*position: absolute/.test(text('Second.dc.html')), 10000), `the box moved into the other artboard as a positioned layer: ${text('Second.dc.html')}`);
        assert.ok(await page.waitFor(textIn('Moved to Second'), 5000), 'it says where it went');
        assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-drop-into]'))`), false, 'no row stays marked');
        assert.ok(text('Main.dc.html').includes('Stays'), 'the rest of the first artboard stays');

        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => text('Main.dc.html').includes('id="a"') && !text('Second.dc.html').includes('id="a"'), 10000), 'one ⌘Z puts the box back and takes it out of the other artboard');

        // A note's row dropped on an artboard's row: the note joins it as a positioned layer.
        const noteRow = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes('Row note'))`;
        assert.ok(await page.waitFor(noteRow, 5000), 'the layers list shows the note');
        const note = await middleOf(page, noteRow);
        const target = await middleOf(page, boardRow('Second.dc.html'));
        await mouse.drag(note, target);
        assert.ok(await until(() => !canvasOf(root).notes.memo && /position: absolute[^>]*>[\s\S]{0,200}Row note/.test(text('Second.dc.html')), 10000), `the note joined the artboard: ${text('Second.dc.html')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('double-clicking an artboard path with an arrow head edits its points; a rectangle and a path drawn from values don’t', T, async () => {
      const { root, url } = await ctx.openNew('path-points', (_ctx, root) => {
        copyFixture('design', root);
        const drawing = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px">
<svg id="arrow" width="400" height="200" viewBox="0 0 200 100" style="position: absolute; left: 100px; top: 60px"><defs><marker id="head" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z"></path></marker></defs><path d="M10 50 L190 50" fill="none" stroke="black" stroke-width="4" marker-end="url(#head)"></path></svg>
<svg id="box" width="200" height="100" style="position: absolute; left: 100px; top: 300px"><rect x="10" y="10" width="180" height="80" fill="blue"></rect></svg>
<svg id="held" width="200" height="100" style="position: absolute; left: 400px; top: 300px"><path d="M10 50 L{{end}} 50" fill="none" stroke="black" stroke-width="4"></path></svg>
</div></x-dc>`;
        const file = path.join(root, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, drawing).replace(/return \{ accent:[^\n]*/, "return { accent: '#666666', end: 190 };"));
      });
      const ready = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#held path')?.getAttribute('d') === 'M10 50 L190 50'`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const text = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const points = `document.querySelector('[data-path-points]')`;
      const point = n => `document.querySelector('[data-path-points] [aria-label="Point ${n}"]')`;
      try {
        // A rectangle has no points to edit here.
        await page.clickTimes(...await page.evaluate(middleIn('Main.dc.html', '#box rect')), 2);
        await pause(400);
        assert.equal(await page.evaluate(`Boolean(${points})`), false, 'a double-clicked rectangle shows no points');

        // A path drawn from the page's values is refused, with why.
        await page.clickTimes(...await page.evaluate(middleIn('Main.dc.html', '#held path')), 2);
        assert.ok(await page.waitFor(textIn('This path can’t be edited point by point'), 5000), 'it says the path can’t be edited point by point');
        assert.equal(await page.evaluate(`Boolean(${points})`), false, 'no points show for it');

        // The arrow: its points show, and dragging the end writes the path data.
        await page.clickTimes(...await page.evaluate(middleIn('Main.dc.html', '#arrow > path')), 2);
        assert.ok(await page.waitFor(`${point(1)} && ${point(2)}`, 5000), 'the arrow’s two points show');
        const end = await middleOf(page, point(2));
        await page.dragMouse([end.x, end.y], [end.x, end.y + 60]);
        assert.ok(await until(() => /<path d="M10 50L190 (\d+(\.\d+)?)" fill="none" stroke="black" stroke-width="4" marker-end="url\(#head\)">/.test(text()) && !text().includes('L190 50"'), 10000), `the end point moved and the arrow head stayed: ${text().slice(text().indexOf('<svg id="arrow"'), text().indexOf('<svg id="box"'))}`);
        const moved = Number(/M10 50L190 (\d+(?:\.\d+)?)"/.exec(text())[1]);
        assert.ok(moved > 60, `it moved down in the drawing’s units: ${moved}`);
        assert.ok(await page.evaluate(`Boolean(${points})`), 'the points stay while editing');

        await page.press('Escape');
        assert.ok(await page.waitFor(`!${points}`, 5000), 'Escape ends the edit');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => text().includes('d="M10 50 L190 50"'), 10000), 'one ⌘Z puts the path back');
        // The browser reads the template before its values fill the hole.
        assert.deepEqual(page.problems.filter(problem => !problem.includes('{{end}}')), []);
      } finally { await page.close(); }
    });

    it('a selected line note shows its points, and dragging one moves that end', T, async () => {
      const { root, url } = await ctx.openNew('note-points', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.notes = { wire: { kind: 'line', x: 0, y: 700, points: [[0, 0], [300, 0]] } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('p')`, settle: 800 });
      const point = n => `document.querySelector('[role=group][aria-label="Path points"] [aria-label="Point ${n}"]')`;
      const row = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.trim() === 'line')`;
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      try {
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row, 5000), 'the layers list shows the line');
        await clickOn(page, row, 'the line’s row');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`${point(1)} && ${point(2)}`, 5000), 'the line’s two points show');
        const end = await middleOf(page, point(2));
        await page.dragMouse([end.x, end.y], [end.x, end.y + 50]);
        assert.ok(await until(() => (canvasOf(root).notes.wire?.y2 ?? 700) > 720, 10000), `the end moved down: ${JSON.stringify(canvasOf(root).notes.wire)}`);
        assert.deepEqual([canvasOf(root).notes.wire.x, canvasOf(root).notes.wire.y], [0, 700], 'the start stayed');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌥A lines two positioned elements up on the left as one undo step; elements in the flow are refused', T, async () => {
      const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px">
        <div id="a" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 80px; background-color: rgb(200, 0, 0)"></div>
        <div id="b" style="position: absolute; left: 300px; top: 260px; width: 60px; height: 40px; background-color: rgb(0, 0, 200)"></div>
        <div style="padding-top: 400px"><p id="p1" style="margin: 0; width: 200px">First line</p><p id="p2" style="margin: 0; width: 200px">Second line</p></div>
      </div></x-dc>`;
      const { root, url } = await ctx.openNew('align-each-other', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const ready = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#p2')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const text = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const left = id => Number(new RegExp(`id="${id}" style="[^"]*left: (-?[\\d.]+)px`).exec(text())?.[1]);
      const status = phrase => `window === top && [...document.querySelectorAll('[role=status][aria-live]')].some(el => el.textContent.includes(${JSON.stringify(phrase)}))`;
      try {
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#a')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the first box is selected');
        await page.press('\\', mod);
        // One box aligns in its parent (placed from the left: Align left reads pressed); two line up with each other (nothing pressed).
        const alignButton = name => `document.querySelector('[role=group][aria-label="Align items"] [aria-label="${name}"]')`;
        const alignLeft = alignButton('Align left');
        assert.ok(await page.waitFor(`window === top && ${alignLeft}?.getAttribute('aria-pressed') === 'true'`, 5000), 'the panel shows the first box placed from the left');
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#b')), { shift: true });
        assert.ok(await page.waitFor(`window === top && ${alignLeft}?.getAttribute('aria-pressed') === 'false' && !${alignLeft}.disabled`, 5000), 'with both boxes selected the row lines them up with each other');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('a', { alt: true });
        assert.ok(await until(() => left('b') === 100, 10000), `⌥A moved the second box to the left edge: ${left('a')} ${left('b')}`);
        assert.equal(left('a'), 100, 'the first box stayed');
        assert.ok(await page.waitFor(status('Aligned left'), 5000), 'the alignment is announced');
        await page.press('z', mod);
        assert.ok(await until(() => left('b') === 300, 10000), `one ⌘Z put it back: ${left('b')}`);

        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#p1')));
        assert.ok(await page.waitFor(`window === top && ${alignButton('Align top')}?.disabled === true && !${alignLeft}.disabled`, 5000), 'one line alone aligns in its parent, sideways only');
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#p2')), { shift: true });
        assert.ok(await page.waitFor(`window === top && ${alignLeft}?.disabled === true`, 5000), 'with both lines selected the row turns off');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        const before = text();
        await page.press('a', { alt: true });
        assert.ok(await page.waitFor(textIn('Nothing moved. Set Position to Absolute on these elements to line them up.'), 5000), 'elements in the flow are refused');
        assert.equal(text(), before, 'and nothing changed');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌥A and ⌥W move an element placed from the right or the bottom without stretching it', T, async () => {
      const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px">
        <div id="a" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 80px; background-color: rgb(200, 0, 0)"></div>
        <div id="r" style="position: absolute; right: 100px; bottom: 60px; padding: 8px; background-color: rgb(0, 0, 200)">Placed from the corner</div>
      </div></x-dc>`;
      const { root, url } = await ctx.openNew('align-right-placed', (_ctx, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, BOARD), fs.readFileSync(path.join(root, BOARD), 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#r')`, settle: 800 });
      const size = () => page.evaluate(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#r').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })()`);
      try {
        const [, , width, height] = await size();
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#a')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the first box is selected');
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#r')), { shift: true });
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('a', { alt: true });
        // Before, left was written beside right and it stretched to the far edge.
        assert.ok(await until(async () => (await size())[0] === 100, 10000), `⌥A moved it to the left edge: ${await size()}`);
        assert.equal((await size())[2], width, 'it kept its width');
        await page.press('w', { alt: true });
        assert.ok(await until(async () => (await size())[1] === 100, 10000), `⌥W moved it to the top edge: ${await size()}`);
        assert.equal((await size())[3], height, 'it kept its height');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('drawing snaps: a rectangle starts on a note’s edge, Shift keeps a line on 45°, and the Rectangle tool shows the guide before the press', T, async () => {
      const { root, url } = await ctx.openNew('draw-snap', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.notes = { ...canvas.notes, memo: { x: 0, y: 700, w: 240, text: 'Snap to me' } };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="memo"]')`, settle: 800 });
      const mouse = pointer(page);
      const added = kind => Object.entries(canvasOf(root).notes).filter(([id, note]) => id !== 'memo' && note.kind === kind).map(([, note]) => note);
      try {
        const box = await noteBox(page, 'memo');
        const zoom = box.w / 240;
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('r');
        // 3 screen pixels right of the note's right edge, above it: the press snaps onto x = 240.
        const start = { x: box.x + box.w + 3, y: box.y - 60 };
        await mouse.drag(start, { x: start.x + 120, y: start.y - 80 });
        assert.ok(await until(() => added('rect').length === 1, 10000), `a rectangle was drawn: ${JSON.stringify(canvasOf(root).notes)}`);
        assert.equal(added('rect')[0].x, 240, `the rectangle starts on the note’s edge: ${JSON.stringify(added('rect')[0])}`);

        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('l');
        // Left of the artboard (a line pressed on it would go into its page).
        const board = await page.evaluate(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
        const from = { x: board.x - 150, y: board.y + 40 };
        await mouse.drag(from, { x: from.x + 100, y: from.y + 80 }, { modifiers: 8 });
        assert.ok(await until(() => added('line').length === 1, 10000), `a line was drawn: ${JSON.stringify(canvasOf(root).notes)}`);
        const line = added('line')[0];
        const [dx, dy] = [line.x2 - line.x, line.y2 - line.y];
        const length = Math.hypot(100, 80) / zoom;
        assert.ok(Math.abs(dx - dy) <= 1 && Math.abs(Math.hypot(dx, dy) - length) <= 2, `Shift kept the line on 45° and its length: ${dx}, ${dy} (length ${length})`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }

      // The guides are DOM lines on the DOM canvas (the engine draws its own into its canvas).
      const dom = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: `document.querySelector('[data-note="memo"]')`, settle: 800 });
      try {
        const box = await noteBox(dom, 'memo');
        await dom.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await dom.press('r');
        const hover = pointer(dom);
        await hover.move(box.x + box.w + 3, box.y - 60);
        await hover.move(box.x + box.w + 2, box.y - 60);
        assert.ok(await dom.waitFor(`window === top && [...document.querySelectorAll('[data-snap-guide]')].some(line => line.dataset.at === '240')`, 5000), 'hovering by the note’s edge shows its guide');
        await hover.move(box.x + box.w + 200, box.y - 200);
        assert.ok(await dom.waitFor(`window === top && !document.querySelector('[data-snap-guide]')`, 5000), 'away from every line the guide goes');
        assert.deepEqual(dom.problems, []);
      } finally { await dom.close(); }
    });

    it('drawing on an artboard writes into its page: R places a selected box that one ⌘Z takes back, a drag snaps to its centre line unless ⌘ is held, T edits new text and emptied text goes away', T, async () => {
      const { root, url } = await ctx.openNew('board-draw', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mouse = pointer(page);
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      // Where a point of the artboard (in its pixels) is on the page.
      const onBoard = (x, y) => page.evaluate(`(() => { const rect = ${frame}.getBoundingClientRect(); const zoom = rect.width / ${frame}.offsetWidth; return { x: rect.left + ${x} * zoom, y: rect.top + ${y} * zoom }; })()`);
      const placed = () => [...boardText().matchAll(/position: absolute; left: (-?\d+)px; top: (-?\d+)px/g)].map(m => [Number(m[1]), Number(m[2])]);
      const status = phrase => `[...document.querySelectorAll('[role=status][aria-live]')].some(el => el.textContent.includes(${JSON.stringify(phrase)}))`;
      const tool = async key => {
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press(key);
      };
      // A click on the canvas left of the artboard leaves it.
      const leave = async () => {
        const away = await onBoard(-80, 280);
        assert.ok(await page.evaluate(`(() => { const hit = document.elementFromPoint(${away.x}, ${away.y}); return !!hit?.closest('[data-canvas-surface]') && hit.tagName !== 'IFRAME'; })()`), 'the canvas is left of the artboard');
        await page.click(away.x, away.y);
        assert.ok(await page.waitFor(`!${buttonNamed('Lock')}`, 5000), 'nothing is selected');
      };
      const before = boardText();
      try {
        await tool('r');
        const at = await onBoard(620, 200);
        await page.click(at.x, at.y);
        assert.ok(await until(() => placed().length === 1, 10000), `a box was written: ${boardText()}`);
        const [[x, y]] = placed();
        assert.ok(Math.abs(x - 620) <= 1 && Math.abs(y - 200) <= 1, `it sits at the click: ${x}, ${y}`);
        assert.match(boardText(), /background-color: #b6b0a7; border-radius: 8px; position: absolute; left: -?\d+px; top: -?\d+px; width: 120px; height: 120px"><\/div>\s*<\/x-dc>/, 'a 120px grey box at the end of the page');
        assert.ok(await page.waitFor(buttonNamed('Lock'), 5000), 'the box is selected');
        await clickOn(page, buttonNamed('Show the properties panel'));
        assert.ok(await page.waitFor(`!!document.querySelector('input[aria-label="width"]')`, 5000), 'the panel shows the box');
        await page.press('z', mod);
        assert.ok(await until(() => boardText() === before, 10000), `one ⌘Z takes it back: ${boardText()}`);
        // The box is gone and so is its selection. Before, the box stayed selected and the panel said it was not found.
        assert.ok(await page.waitFor(`!${buttonNamed('Lock')} && !document.querySelector('input[aria-label="width"]') && !${textIn('The element was not found')}`, 5000), 'the undone box is no longer selected');
        await page.press('z', { ...mod, shift: true });
        assert.ok(await until(() => placed().length === 1, 10000), 'redo puts the box back');
        await page.press('z', mod);
        assert.ok(await until(() => boardText() === before, 10000), 'and ⌘Z takes it away again');
        await clickOn(page, buttonNamed('Hide the properties panel'));
        await leave();

        // 3 screen pixels right of the centre line: the press snaps onto it.
        await tool('r');
        const centre = await onBoard(440, 300);
        await mouse.drag({ x: centre.x + 3, y: centre.y }, { x: centre.x + 103, y: centre.y + 60 });
        assert.ok(await until(() => placed().length === 1, 10000), `a box was drawn: ${boardText()}`);
        assert.equal(placed()[0][0], 440, 'it starts on the centre line');
        // The dragged size replaces the template's: a second `width` would win over later edits of the first.
        const drawnStyle = /<div style="([^"]*position: absolute[^"]*)"><\/div>/.exec(boardText())?.[1] ?? '';
        assert.equal((drawnStyle.match(/(?:^|; )width:/g) ?? []).length, 1, `the box names its width once: ${drawnStyle}`);
        assert.equal((drawnStyle.match(/(?:^|; )height:/g) ?? []).length, 1, `the box names its height once: ${drawnStyle}`);
        await page.press('z', mod);
        assert.ok(await until(() => boardText() === before, 10000), 'undone');
        await leave();

        await tool('r');
        await mouse.drag({ x: centre.x + 3, y: centre.y }, { x: centre.x + 103, y: centre.y + 60 }, { modifiers: mod.meta ? 4 : 2 });
        assert.ok(await until(() => placed().length === 1, 10000), `a box was drawn with ⌘: ${boardText()}`);
        assert.notEqual(placed()[0][0], 440, 'with ⌘ held it does not snap');
        await page.press('z', mod);
        assert.ok(await until(() => boardText() === before, 10000), 'undone');
        await leave();

        // Escape during the drag: nothing is drawn.
        await tool('r');
        await mouse.drag({ x: centre.x, y: centre.y }, { x: centre.x + 100, y: centre.y + 60 }, { before: () => page.press('Escape') });
        await pause(500);
        assert.equal(boardText(), before, 'Escape dropped the drawing');

        // Text: edited at once with its words selected; Escape keeps them.
        await tool('t');
        const word = await onBoard(600, 420);
        await page.click(word.x, word.y);
        assert.ok(await page.waitFor(`${frame}.contentDocument.activeElement?.isContentEditable && ${frame}.contentDocument.getSelection().toString() === 'Your text here'`, 5000), 'the new text is edited, all of it selected');
        await page.press('Escape');
        assert.ok(await until(() => (boardText().match(/>Your text here</g) ?? []).length === 1, 10000), `Escape keeps the text: ${boardText()}`);

        // The artboard is being edited now: new text goes into the block under the press, which becomes relative.
        await tool('t');
        const more = await onBoard(600, 480);
        await page.click(more.x, more.y);
        assert.ok(await page.waitFor(`${frame}.contentDocument.activeElement?.isContentEditable && ${frame}.contentDocument.getSelection().toString() === 'Your text here'`, 5000), 'the second text is edited');
        assert.ok(await until(() => /gap: 24px; position: relative"/.test(boardText()) && (boardText().match(/>Your text here</g) ?? []).length === 2, 10000), `the column became relative and holds the text: ${boardText()}`);
        await page.press('Backspace');
        await page.press('Escape');
        assert.ok(await until(() => (boardText().match(/>Your text here</g) ?? []).length === 1, 10000), `emptied text goes away: ${boardText()}`);
        assert.ok(await page.waitFor(status('Empty text box removed'), 5000), 'it says so');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a rectangle drawn over a repeated row goes outside the repeat, so it shows once, and a Shift-drawn square at a fractional zoom is square', T, async () => {
      const { root, url } = await ctx.openNew('draw-repeat', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        const rows = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<h1 id="head" style="margin: 0 0 16px; font-size: 40px">Rows</h1>
<sc-for list="{{rows}}" as="row"><div class="item" style="height: 60px; margin-bottom: 8px; background-color: rgb(230, 230, 230)"><span>{{row}}</span></div></sc-for>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
          .replace(/<x-dc>[\s\S]*?<\/x-dc>/, rows)
          .replace(/return \{ accent:[^\n]*/, "return { accent: '#666666', rows: ['Alpha', 'Beta', 'Gamma'] };"));
      });
      const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `${frame}?.contentDocument?.querySelectorAll('.item').length === 3`, settle: 800 });
      const mouse = pointer(page);
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const onBoard = (x, y) => page.evaluate(`(() => { const rect = ${frame}.getBoundingClientRect(); const zoom = rect.width / ${frame}.offsetWidth; return { x: rect.left + ${x} * zoom, y: rect.top + ${y} * zoom }; })()`);
      const repeat = () => /<sc-for[\s\S]*?<\/sc-for>/.exec(boardText())?.[0] ?? '';
      const drawn = () => page.evaluate(`[...${frame}.contentDocument.querySelectorAll('div')].filter(el => el.style.position === 'absolute').length`);
      try {
        // Editing inside: the heading is selected, so a drawing goes into the page under the press.
        await page.click(...await page.evaluate(middleIn('Main.dc.html', '#head')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('r');
        const from = await onBoard(500, 140);
        const to = await onBoard(600, 170);
        await mouse.drag(from, to);
        assert.ok(await until(() => /position: absolute/.test(boardText()), 10000), `a rectangle was written: ${boardText()}`);
        // Before, it went into the row's template and showed in every row.
        assert.equal(/position: absolute/.test(repeat()), false, `the repeat holds no drawing: ${repeat()}`);
        assert.ok(await until(async () => (await drawn()) === 1, 5000), `the rectangle shows once: ${await drawn()}`);
        await page.press('z', mod);
        assert.ok(await until(() => !/position: absolute/.test(boardText()), 10000), 'one ⌘Z takes it back');

        // Zoomed out to a fractional zoom, a Shift-drawn rectangle on the canvas comes out square.
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        for (let n = 0; n < 3; n++) {
          await page.evaluate(`document.querySelector('[data-canvas-surface]').dispatchEvent(new KeyboardEvent('keydown', { key: '-', code: 'Minus', metaKey: ${mod.meta}, ctrlKey: ${mod.ctrl}, bubbles: true, cancelable: true }))`);
          await pause(300);
        }
        await pause(400);
        const zoom = await page.evaluate(`${frame}.getBoundingClientRect().width / ${frame}.offsetWidth`);
        const squares = [];
        const rects = () => Object.values(canvasOf(root).notes ?? {}).filter(note => note.kind === 'rect');
        for (const [x0, length] of [[0, 83.3], [200, 97.7], [400, 61.1]]) {
          const before = rects().length;
          await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
          await page.press('r');
          const start = await onBoard(x0, 720);
          // Shift for a square, ⌘ (Ctrl) so nothing snaps.
          const keys = 8 | (mod.meta ? 4 : 2);
          await mouse.drag(start, { x: start.x + length, y: start.y + length * 1.3 }, { modifiers: keys });
          assert.ok(await until(() => rects().length === before + 1, 10000), `a rectangle was drawn from x ${x0}`);
          squares.push(rects()[before]);
        }
        assert.ok(squares.every(note => note && note.w === note.h), `each is square at zoom ${zoom}: ${JSON.stringify(squares)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an arrow, a Pencil stroke and a frame drawn on an artboard are written into its page', T, async () => {
      const { root, url } = await ctx.openNew('board-draw-more', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mouse = pointer(page);
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      const onBoard = (x, y) => page.evaluate(`(() => { const rect = ${frame}.getBoundingClientRect(); const zoom = rect.width / ${frame}.offsetWidth; return { x: rect.left + ${x} * zoom, y: rect.top + ${y} * zoom }; })()`);
      const focusCanvas = () => page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
      const count = pattern => (boardText().match(pattern) ?? []).length;
      try {
        await focusCanvas();
        await page.press('l', { shift: true });
        const from = await onBoard(500, 120);
        await mouse.drag(from, { x: from.x + 160, y: from.y + 40 });
        assert.ok(await until(() => /marker-end="url\(#arrow-head-\d+\)"/.test(boardText()), 10000), `an arrow with its head was written: ${boardText()}`);
        assert.match(boardText(), /<marker id="arrow-head-\d+"[^>]*><path d="M0 0 L4 2 L0 4 Z" fill="#8a8378"/);

        // The Pencil stays picked after a stroke.
        await focusCanvas();
        await page.press('p');
        const pen = await onBoard(520, 300);
        await mouse.drag(pen, { x: pen.x + 80, y: pen.y + 30 });
        // The arrow is selected, so the stroke went into the column, which became relative: one ⌘Z takes back both.
        assert.ok(await until(() => count(/stroke: #2b2b2b/g) === 1 && /gap: 24px; position: relative"/.test(boardText()), 10000), `the stroke was written into the column: ${boardText()}`);
        await page.press('z', mod);
        assert.ok(await until(() => count(/stroke: #2b2b2b/g) === 0 && !/position: relative/.test(boardText()), 10000), `one ⌘Z took back the stroke and the relative position: ${boardText()}`);
        await mouse.drag(pen, { x: pen.x + 80, y: pen.y + 30 });
        assert.ok(await until(() => count(/stroke: #2b2b2b/g) === 1, 10000), `the Pencil still draws: ${boardText()}`);
        await mouse.drag({ x: pen.x, y: pen.y + 60 }, { x: pen.x + 80, y: pen.y + 90 });
        assert.ok(await until(() => count(/stroke: #2b2b2b/g) === 2, 10000), 'a second stroke with the Pencil still picked');
        await focusCanvas();
        await page.press('Escape');

        // The artboard holds the selection, so the frame goes into the column under the press, which becomes relative.
        await focusCanvas();
        await page.press('b');
        const corner = await onBoard(560, 380);
        await mouse.drag(corner, { x: corner.x + 120, y: corner.y + 80 });
        assert.ok(await until(() => /gap: 12px; padding: 16px; background-color: #ffffff;[^"]*position: absolute; left: 560px; top: 380px; width: \d+px; height: \d+px/.test(boardText()), 10000), `a frame was written inside the column: ${boardText()}`);
        assert.match(boardText(), /gap: 24px; position: relative"/);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌘G on elements in a flex column makes a group laid out like it', T, async () => {
      const { root, url } = await ctx.openNew('group-flex', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      try {
        await page.click(...await page.evaluate(boardMiddle('h1')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the heading is selected');
        const [x, y] = await page.evaluate(boardMiddle('p'));
        await page.click(x, y, { shift: true });
        await page.press('g', mod);
        const grouped = /<div data-dc-group(?:="")? style="[^"]*display: flex; flex-direction: column; gap: 24px[^"]*">\s*<h1[\s\S]*<p[\s\S]*?<\/p>\s*<\/div>/;
        assert.ok(await until(() => grouped.test(boardText()), 10000), `the heading and paragraph sit in a flex column group: ${boardText()}`);
        assert.ok(await page.waitFor(textIn('Grouped'), 5000), 'grouping is announced');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('⌘G and ⇧⌘G keep positioned elements where they are', T, async () => {
      const { root, url } = await ctx.openNew('group-positioned', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="position: relative; width: 880px; height: 560px">
<div id="a" style="position: absolute; left: 40px; top: 50px; width: 120px; height: 60px; background-color: rgb(200, 0, 0)"></div>
<div id="b" style="position: absolute; left: 300px; top: 210px; width: 90px; height: 90px; background-color: rgb(0, 0, 200)"></div>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#b')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const boxes = async () => [await page.evaluate(boxIn('Main.dc.html', '#a')), await page.evaluate(boxIn('Main.dc.html', '#b'))];
      const same = (a, b) => a.every((box, i) => box.every((value, j) => Math.abs(value - b[i][j]) <= 1));
      try {
        const before = await boxes();
        await page.click(...await page.evaluate(boardMiddle('#a')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the first box is selected');
        const [x, y] = await page.evaluate(boardMiddle('#b'));
        await page.click(x, y, { shift: true });
        await page.press('g', mod);
        assert.ok(await until(() => /data-dc-group[^>]*position: absolute/.test(boardText()), 10000), `a positioned group was made: ${boardText()}`);
        let after = null;
        assert.ok(await page.waitFor(`document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('[data-dc-group] #a')`, 10000), 'the artboard shows the group');
        after = await boxes();
        assert.ok(same(before, after), `grouping kept the boxes: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
        await page.press('g', { ...mod, shift: true });
        assert.ok(await until(() => !boardText().includes('data-dc-group'), 10000), `the group was taken apart: ${boardText()}`);
        assert.ok(await page.waitFor(`!document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('[data-dc-group]')`, 10000), 'the artboard shows no group');
        after = await boxes();
        assert.ok(same(before, after), `ungrouping kept the boxes: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('the pointer over an artboard’s row in the layers list rings the artboard on the canvas', T, async () => {
      const { root, url } = await ctx.openNew('outline-hover');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const title = canvasOf(root).boards['Main.dc.html'].title || 'Main';
      const boardRow = `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.trim() === ${JSON.stringify(title)})`;
      try {
        await page.press('\\', mod);
        assert.ok(await page.waitFor(boardRow, 5000), 'the layers list is open');
        assert.equal(await page.evaluate(`!!document.querySelector('[data-hover-ring]')`), false, 'a ring before any hover');
        const over = await middleOf(page, boardRow);
        await page.hover(over.x, over.y);
        assert.ok(await page.waitFor(`document.querySelector('[data-hover-ring]')`, 5000), 'no ring for the hovered row');
        await page.hover(...await page.evaluate(`[innerWidth - 20, innerHeight - 20]`));
        assert.ok(await page.waitFor(`window === top && !document.querySelector('[data-hover-ring]')`, 5000), 'the ring stayed after the pointer left the list');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Escape in a page’s actions menu closes just the menu, and the next closes the Pages list', T, async () => {
      const { url } = await ctx.openNew('pages-escape', (_ctx, root) => {
        copyFixture('design', root);
        const canvas = canvasOf(root);
        canvas.pages = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }];
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('button[aria-label^="Pages:"]')`, settle: 800 });
      const actions = buttonNamed('Actions for Two');
      try {
        await clickOn(page, `document.querySelector('button[aria-label^="Pages:"]')`, 'the Pages menu');
        await clickOn(page, actions, 'the page’s actions');
        assert.ok(await page.waitFor(`document.querySelector('[role=menu]')`, 5000), 'the actions menu is open');
        await page.press('Escape');
        assert.ok(await page.waitFor(`window === top && !document.querySelector('[role=menu]')`, 5000), 'Escape left the actions menu open');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.ok(await page.evaluate(`!!(${actions})`), 'Escape in the actions menu closed the Pages list too');
        await page.press('Escape');
        assert.ok(await page.waitFor(`window === top && !(${actions})`, 5000), 'a second Escape left the Pages list open');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('V leaves comment mode, and a comment on a repeated row stays pinned to that row', T, async () => {
      const { root, url } = await ctx.openNew('comment-row', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        const rows = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<h1 style="margin: 0 0 16px; font-size: 40px">Smoke canvas</h1>
<sc-for list="{{rows}}" as="row"><p style="margin: 0; height: 60px; font-size: 24px">{{row}}</p></sc-for>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
          .replace(/<x-dc>[\s\S]*?<\/x-dc>/, rows)
          .replace(/return \{ accent:[^\n]*/, "return { accent: '#666666', rows: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'] };"));
      });
      const editor = `document.querySelector('iframe[name="open-artifacts-shell"]')`;
      const board = `${editor}?.contentDocument?.querySelector('iframe[data-board="Main.dc.html"]')`;
      const shell = await (await ctx.browser()).load(url, { ready: `${board}?.contentDocument?.querySelectorAll('p').length === 5` });
      const file = path.join(root, 'comments.json');
      try {
        assert.ok(await shell.waitFor("document.querySelector('[data-comments-button]')"));
        await clickOn(shell, buttonNamed('Comments'));
        assert.ok(await shell.waitFor("document.querySelector('[data-comment-capture]')"), 'comment mode is on');
        await shell.evaluate(`${editor}.contentWindow.focus(), ${editor}.contentDocument.querySelector('[data-canvas-surface]').focus()`);
        await shell.press('v');
        assert.ok(await shell.waitFor("!document.querySelector('[data-comment-capture]')", 5000), 'V left comment mode on');
        await clickOn(shell, buttonNamed('Comments'));
        assert.ok(await shell.waitFor("document.querySelector('[data-comment-capture]')"), 'comment mode is on again');
        const secondRow = `(() => {
          const frame = ${board};
          const bounds = frame.getBoundingClientRect();
          const zoom = bounds.width / frame.offsetWidth;
          const row = frame.contentDocument.querySelectorAll('p')[1].getBoundingClientRect();
          return { x: bounds.x + row.x * zoom, y: bounds.y + row.y * zoom, w: row.width * zoom, h: row.height * zoom };
        })()`;
        const row = await shell.evaluate(secondRow);
        const outer = await shell.evaluate(`${editor}.getBoundingClientRect().toJSON()`);
        await shell.click(outer.x + row.x + row.w / 2, outer.y + row.y + row.h / 2);
        assert.ok(await shell.waitFor("document.activeElement?.shadowRoot?.activeElement?.matches('textarea')"), 'the comment box opens');
        await shell.type('Second row');
        await shell.press('Enter');
        assert.ok(await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Second row'), 10000), 'the comment is saved');
        const saved = fs.readFileSync(file, 'utf8');
        assert.match(saved, /row 2 of 5/, `the comment names no row: ${saved}`);
        assert.match(saved, /Beta/, `the comment names no row text: ${saved}`);

        // Resize the rows before reopening: even the correctly saved rectangle is now out of date.
        const boardFile = path.join(root, BOARD);
        fs.writeFileSync(boardFile, fs.readFileSync(boardFile, 'utf8').replace('height: 60px', 'height: 80px'));
        await shell.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await shell.waitFor(`${board}?.contentDocument?.querySelectorAll('p')[1]?.getBoundingClientRect().height === 80`));
        const inside = `${editor}.contentDocument`;
        const pin = `${inside}.querySelector('[data-comment-layer]')?.shadowRoot?.querySelector('[data-comment-pin]')`;
        if (!await shell.evaluate(`Boolean(${pin})`)) await clickOn(shell, buttonNamed('Comments'));
        assert.ok(await shell.waitFor(pin));
        await shell.evaluate(`(${pin}).click()`);
        const highlight = `${inside}.querySelector('[data-comment-target]')`;
        assert.ok(await shell.waitFor(highlight));
        const expected = await shell.evaluate(secondRow);
        const box = await shell.evaluate(`(${highlight}).getBoundingClientRect().toJSON()`);
        const badge = await shell.evaluate(`(${pin}).getBoundingClientRect().toJSON()`);
        const near = (a, b) => Math.abs(a - b) < 2;
        assert.deepEqual({
          highlight: near(box.x, expected.x) && near(box.y, expected.y) && near(box.width, expected.w) && near(box.height, expected.h),
          pin: near(badge.x, expected.x + expected.w / 2) && near(badge.y, expected.y + expected.h / 2 + 4),
        }, { highlight: true, pin: true }, 'the highlight outlines the second row and the pin sits just below its midpoint');
        const anchor = JSON.parse(JSON.parse(saved).threads[0].anchor);
        assert.ok(Math.abs(anchor.fy - 0.5) < 0.02, 'saved the click relative to the second row');

        assert.deepEqual(shell.problems.filter(problem => !problem.includes('favicon.ico')), []);
      } finally { await shell.close(); }
    });

    it('⇧X swaps the fill and the border colour, X takes the fill away, and the border can sit centred on the edge', T, async () => {
      const { root, url } = await ctx.openNew('paint-keys', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const boxTag = () => /<div id="box"[^>]*>/.exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[0] ?? '';
      const painted = `(() => { const box = document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#box'); const s = getComputedStyle(box); return [s.backgroundColor, s.borderTopColor, s.outlineStyle, s.outlineColor, s.outlineOffset].join(' | '); })()`;
      try {
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('x', { shift: true });
        assert.ok(await page.waitFor(`${painted}.startsWith('rgb(0, 0, 200) | rgb(200, 0, 0)')`, 10000), `⇧X swapped: ${await page.evaluate(painted)}`);
        assert.ok(await page.waitFor(textIn('Fill and stroke swapped'), 5000), 'the swap is announced');

        await page.click(...await page.evaluate(`[innerWidth / 2, innerHeight - 40]`));
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Border')), 'the box is selected again');
        await clickOn(page, buttonNamed('Border'));
        const align = buttonNamed('Border alignment: Inside');
        assert.ok(await page.waitFor(align), 'the border panel offers its alignment');
        await clickOn(page, align);
        assert.ok(await page.waitFor(`${painted} === 'rgb(0, 0, 200) | rgba(0, 0, 0, 0) | solid | rgb(200, 0, 0) | -2px'`, 10000), `centred: ${await page.evaluate(painted)}`);
        assert.ok(await until(() => /outline-offset:\s*-2px/.test(boxTag()), 10000), `the file keeps the centred border: ${boxTag()}`);
        await page.press('Escape');

        await page.press('x');
        assert.ok(await page.waitFor(`${painted}.startsWith('rgba(0, 0, 0, 0)')`, 10000), `X took the fill away: ${await page.evaluate(painted)}`);
        assert.ok(await until(() => /background-color:\s*transparent/.test(boxTag()), 10000), `the file has no fill: ${boxTag()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // An image's content fills its border box: a border aligned outside goes away (no gap), the image keeps its size.
    it('an image\u2019s border aligned outside leaves no gap: the border goes, the outline draws it, the box keeps its size', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='16' height='10'><rect width='16' height='10' fill='green'/></svg>")}`;
      const { root, url } = await ctx.openNew('image-border', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box">
<img id="pic" alt="Picture" src="${picture}" style="display: block; width: 160px; height: 100px; border: 4px solid rgb(0, 0, 200)">
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#pic')`, settle: 800 });
      const picTag = () => /<img id="pic"[^>]*>/.exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[0] ?? '';
      const drawn = `(() => { const pic = document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#pic'); const s = getComputedStyle(pic); return [s.borderTopStyle, s.borderTopWidth, s.outlineStyle, s.outlineStyle === 'none' ? '-' : s.outlineWidth, s.outlineOffset, pic.offsetWidth, pic.offsetHeight].join(' | '); })()`;
      try {
        assert.equal(await page.evaluate(drawn), 'solid | 4px | none | - | 0px | 168 | 108');
        await page.click(...await page.evaluate(boardMiddle('#pic')));
        assert.ok(await page.waitFor(buttonNamed('Properties')), 'the image is selected');
        await clickOn(page, buttonNamed('Properties'));
        const align = name => `[...document.querySelectorAll('button[aria-label="Border alignment: ${name}"]')].find((b) => b.offsetParent)`;
        // The alignment sits on the border's style row, below the fold of a short panel.
        const press = async name => {
          await page.evaluate(`${align(name)}?.scrollIntoView({ block: 'center' })`);
          await clickOn(page, align(name));
        };
        assert.ok(await page.waitFor(align('Inside'), 5000), 'the panel offers the border alignment');
        await press('Inside');
        assert.ok(await page.waitFor(align('Center'), 10000), 'the border is centred');
        await press('Center');
        assert.ok(await page.waitFor(`${drawn} === 'none | 0px | solid | 4px | 0px | 168 | 108'`, 10000), `outside, same size: ${await page.evaluate(drawn)}`);
        assert.ok(await until(() => !/border-style/.test(picTag()) && !/outline-offset/.test(picTag()) && /outline-color:\s*rgb\(0, 0, 200\)/.test(picTag()) && /width:\s*168px/.test(picTag()) && !/border:/.test(picTag()), 10000), `the file has the outline and no border: ${picTag()}`);
        assert.ok(await page.waitFor(align('Outside'), 5000), 'the alignment reads Outside');
        await press('Outside');
        assert.ok(await page.waitFor(`${drawn} === 'solid | 4px | none | - | 0px | 168 | 108'`, 10000), `inside again: ${await page.evaluate(drawn)}`);
        assert.ok(await until(() => /border:\s*4px solid rgb\(0, 0, 200\)/.test(picTag()) && /width:\s*160px/.test(picTag()) && !/outline/.test(picTag()), 10000), `the file has the plain border back: ${picTag()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Fields of the element panel: a column count, the border style and each side's width, Mixed opacity, gradient text.
    it('the panel writes a column count as equal tracks, a border style and one side’s width, reads Mixed opacity, and paints text with a gradient and back', T, async () => {
      const { root, url } = await ctx.openNew('panel-fields', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 24px">
<h1 id="title" style="margin: 0; font-size: 40px; color: rgb(200, 0, 0)">Heading</h1>
<div id="grid" style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 16px; background: #eee"><span>One</span><span>Two</span></div>
<div id="box" style="width: 160px; height: 60px; border: 2px solid rgb(0, 0, 200); justify-self: end"></div>
<div id="a" style="width: 80px; height: 30px; background: #ccc; opacity: 0.5"></div>
<div id="b" style="width: 80px; height: 30px; background: #ccc"></div>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const tag = id => new RegExp(`<\\w+ id="${id}"[^>]*>`).exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[0] ?? '';
      const input = name => `[...document.querySelectorAll('input[aria-label=${JSON.stringify(name)}]')].find((i) => i.offsetParent)`;
      const commit = async (name, text) => {
        await clickOn(page, input(name));
        await page.evaluate(`${input(name)}.select()`);
        await page.type(text);
        await page.press('Enter');
      };
      // The grid's padding, away from its cells.
      const gridEdge = `(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); const rect = frame.getBoundingClientRect(); const box = frame.contentDocument.querySelector('#grid').getBoundingClientRect(); const zoom = rect.width / frame.offsetWidth; return [rect.left + (box.left + 6) * zoom, rect.top + (box.top + 6) * zoom]; })()`;
      try {
        await page.click(...await page.evaluate(gridEdge));
        assert.ok(await page.waitFor(buttonNamed('Properties')), 'the grid is selected');
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(`${input('Grid columns')}?.value === '2'`, 5000), `two equal columns read as 2: ${await page.evaluate(`${input('Grid columns')}?.value`)}`);
        await commit('Grid columns', '3');
        assert.ok(await until(() => /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/.test(tag('grid')), 10000), `a count makes equal tracks: ${tag('grid')}`);

        await page.press('Escape');
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Dashed'), 5000), 'the border style shows as segments');
        // Self alignment shows only once the style sets it.
        assert.ok(await page.waitFor(`document.querySelector('[aria-label="Justify self"]')?.textContent.includes('End') && !document.querySelector('[aria-label="Align self"]')`, 5000), 'the set self alignment shows, the unset one doesn’t');
        await clickOn(page, buttonNamed('Dashed'));
        assert.ok(await until(() => /border:\s*2px dashed rgb\(0, 0, 200\)/.test(tag('box')), 10000), `the style changes in the shorthand: ${tag('box')}`);
        await page.evaluate(`${buttonNamed('Edit width per side')}?.scrollIntoView({ block: 'center' })`);
        await clickOn(page, buttonNamed('Edit width per side'));
        assert.ok(await page.waitFor(input('Width left'), 5000), 'each side gets a field');
        await page.evaluate(`${input('Width left')}.scrollIntoView({ block: 'center' })`);
        await commit('Width left', '6');
        assert.ok(await until(() => /border-left-width:\s*6px/.test(tag('box')) && /border:\s*dashed rgb\(0, 0, 200\)/.test(tag('box')), 10000), `one side’s width, the rest from the shorthand gone: ${tag('box')}`);

        await page.press('Escape');
        await page.click(...await page.evaluate(boardMiddle('#a')));
        await page.click(...await page.evaluate(boardMiddle('#b')), { shift: true });
        assert.ok(await page.waitFor(`${input('Opacity')}?.placeholder === 'Mixed' && ${input('Opacity')}.value === '' && !!document.querySelector('[data-mixed]')`, 5000), 'different opacities read Mixed');
        await commit('Opacity', '30');
        assert.ok(await until(() => /opacity:\s*0\.3\b/.test(tag('a')) && /opacity:\s*0\.3\b/.test(tag('b')), 10000), `one value for both: ${tag('a')} | ${tag('b')}`);
        await page.evaluate('document.activeElement?.blur()');
        await page.press('z', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
        assert.ok(await until(() => /opacity:\s*0\.5\b/.test(tag('a')) && !/opacity/.test(tag('b')), 10000), `one ⌘Z brings both back: ${tag('a')} | ${tag('b')}`);

        await page.press('Escape');
        await page.click(...await page.evaluate(boardMiddle('#title')));
        assert.ok(await page.waitFor(buttonNamed('Gradient'), 5000), 'the text color offers a gradient');
        await clickOn(page, buttonNamed('Gradient'));
        assert.ok(await until(() => /background:\s*linear-gradient\(180deg, #c80000 0%/.test(tag('title')) && /(^|[^-])background-clip:\s*text/.test(tag('title')) && /-webkit-background-clip:\s*text/.test(tag('title')) && /-webkit-text-fill-color:\s*transparent/.test(tag('title')), 10000), `the four declarations: ${tag('title')}`);
        assert.ok(await page.waitFor(`${input('Fill')}?.disabled === true && !!document.querySelector('[data-reason="fill"]') && document.body.innerText.includes('This background fills the text — change it under Text › Color')`, 5000), 'the Fill row is off and says why');
        assert.ok(await page.waitFor(`!!document.querySelector('[role="group"][aria-label="Text gradient"]')`, 5000), 'the gradient editor shows');
        await clickOn(page, buttonNamed('Solid color'));
        assert.ok(await until(() => !/background/.test(tag('title')) && !/-webkit-text-fill-color/.test(tag('title')) && /color:\s*rgb\(200, 0, 0\)/.test(tag('title')), 10000), `back to a solid color: ${tag('title')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // A border moved outside where a child touches the edge: that side's border stays inside (none), the other side takes its space.
    it('a border aligned outside beside a child on the edge keeps the child in place, and a button gets a focus ring that clears the border', T, async () => {
      const { root, url } = await ctx.openNew('border-pinned', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 24px; align-items: flex-start">
<div id="frame" style="width: 200px; padding-bottom: 20px; border: 2px solid rgb(0, 0, 200)"><div id="kid" style="width: 60px; height: 40px; background: rgb(0, 160, 0)"></div></div>
<button id="go" style="padding: 8px 16px; border: 3px solid rgb(200, 0, 0); background: white">Go</button>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#go')`, settle: 800 });
      const tag = id => new RegExp(`<\\w+ id="${id}"[^>]*>`).exec(fs.readFileSync(path.join(root, BOARD), 'utf8'))?.[0] ?? '';
      const align = name => `[...document.querySelectorAll('button[aria-label="Border alignment: ${name}"]')].find((b) => b.offsetParent)`;
      const frameEdge = `(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); const rect = frame.getBoundingClientRect(); const box = frame.contentDocument.querySelector('#frame').getBoundingClientRect(); const zoom = rect.width / frame.offsetWidth; return [rect.left + (box.right - 20) * zoom, rect.top + (box.top + 10) * zoom]; })()`;
      try {
        await page.click(...await page.evaluate(frameEdge));
        assert.ok(await page.waitFor(buttonNamed('Properties')), 'the frame is selected');
        await clickOn(page, buttonNamed('Properties'));
        const press = async name => {
          assert.ok(await page.waitFor(align(name), 10000), `the alignment reads ${name}`);
          await page.evaluate(`${align(name)}.scrollIntoView({ block: 'center' })`);
          await clickOn(page, align(name));
        };
        await press('Inside');
        await press('Center');
        assert.ok(await until(() => /border-left-width:\s*0px/.test(tag('frame')) && /border-right-width:\s*4px/.test(tag('frame')), 10000), `the touched side gives its space to the other: ${tag('frame')}`);

        await page.press('Escape');
        await page.click(...await page.evaluate(boardMiddle('#go')));
        await press('Inside');
        await press('Center');
        assert.ok(await until(() => /style-focus-visible="[^"]*box-shadow:\s*0 0 0 calc\(/.test(tag('go')), 10000), `the button gets a focus ring outside its border: ${tag('go')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // Words of a component instance that can't be retyped (a quoted hole): the toast says where they come from.
    it('double-clicking words of an instance that can’t be retyped says whether a prop or the component sets them, once each', T, async () => {
      const { root, url } = await ctx.openNew('instance-words', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div id="page" style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; font-size: 32px">
<x-import component-from-global-scope="Kit.Badge" label="{{ 'Hello' }}"></x-import>
</div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#page')`, settle: 800 });
      const board = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
      // The component comes from the page's globals; drawing again picks it up.
      const words = text => `(() => { const frame = ${board}; const doc = frame.contentDocument; const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT); let node; while ((node = walk.nextNode())) if (node.nodeValue.includes(${JSON.stringify(text)})) break; if (!node) return null; const range = doc.createRange(); range.selectNodeContents(node); const box = range.getBoundingClientRect(); const rect = frame.getBoundingClientRect(); const zoom = rect.width / frame.offsetWidth; return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom]; })()`;
      const toasts = text => `[...document.querySelectorAll('[data-toast]')].filter((t) => t.textContent.includes(${JSON.stringify(text)})).length`;
      try {
        await page.evaluate(`(() => { const win = ${board}.contentWindow; win.Kit = { Badge: (props) => ['Built in · ', props.label] }; })()`);
        const file = path.join(root, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('font-size: 32px', 'font-size: 33px'));
        assert.ok(await page.waitFor(`${words('Hello')} !== null`, 10000), 'the instance draws its words');
        await page.clickTimes(...await page.evaluate(words('Hello')), 2);
        assert.ok(await page.waitFor(`${toasts('This text is set per instance — edit it under Badge props.')} === 1`, 5000), 'a prop’s words say so');
        assert.ok(await page.waitFor(buttonNamed('Show Badge props'), 5000), 'with a button to the props');
        await page.clickTimes(...await page.evaluate(words('Hello')), 2);
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.equal(await page.evaluate(toasts('This text is set per instance')), 1, 'the same toast is not shown twice');
        await clickOn(page, buttonNamed('Show Badge props'));
        assert.ok(await page.waitFor(`!!document.querySelector('textarea[aria-label="Inline CSS and attributes"]')?.value.includes('@label:')`, 5000), 'the button opens the instance’s attributes in Code');
        await page.clickTimes(...await page.evaluate(words('Built in')), 2);
        assert.ok(await page.waitFor(`${toasts('This text sits directly in the Badge component and can’t be edited on the canvas — ask the agent in chat to change it.')} === 1`, 5000), 'the component’s own words say so');
      } finally { await page.close(); }
    });

    // An element's fill pasted on an artboard paints its page; an artboard's look pasted on another brings its background and corners.
    it('properties pasted on an artboard: an element’s fill paints the page and one ⌘Z takes it back, another artboard’s background and radius come along, and clearing it says so', T, async () => {
      const { root, url } = await ctx.openNew('paste-on-board', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0; background-color: rgb(250, 240, 200)}</style></helmet><div style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box"><div id="box" style="width: 160px; height: 80px; background-color: rgb(200, 0, 0)"></div></div></x-dc>`));
        withBoard(dir, 'Second.dc.html', `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px"><p id="words" style="margin: 0">Second</p></div></x-dc>`);
        const canvas = canvasOf(dir);
        canvas.boards['Main.dc.html'].radius = 12;
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#words')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const withAlt = { ...mod, alt: true };
      const second = () => fs.readFileSync(path.join(root, 'project/Second.dc.html'), 'utf8');
      const bodyRule = () => /body\s*\{[^}]*\}/.exec(second())?.[0] ?? '';
      const pageColor = `getComputedStyle(document.querySelector('iframe[data-board="Second.dc.html"]').contentDocument.body).backgroundColor`;
      const say = async text => assert.ok(await page.waitFor(textIn(text), 5000), `it says “${text}”`);
      const paste = async () => {
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
      };
      try {
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('c', withAlt);
        await say('Properties copied');
        await page.click(...await titleOf(page, 'Second.dc.html'));
        await paste();
        assert.ok(await until(() => /background-color:\s*rgb\(200, 0, 0\)/.test(bodyRule()), 10000), `the page takes the fill: ${bodyRule()}`);
        assert.ok(await page.waitFor(`${pageColor} === 'rgb(200, 0, 0)'`, 10000), 'the artboard shows it');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => !/background/.test(bodyRule()), 10000), `one ⌘Z takes it back: ${bodyRule()}`);

        await page.click(...await titleOf(page, 'Main.dc.html'));
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('c', withAlt);
        await say('Properties copied');
        await page.click(...await titleOf(page, 'Second.dc.html'));
        await paste();
        assert.ok(await until(() => /background-color:\s*rgb\(250, 240, 200\)/.test(bodyRule()) && canvasOf(root).boards['Second.dc.html'].radius === 12, 10000), `the background and the corners come along: ${bodyRule()} ${canvasOf(root).boards['Second.dc.html'].radius}`);

        await page.press('\\', mod);
        const field = `document.querySelector('[data-properties-panel] input[aria-label="Background"]')`;
        assert.ok(await page.waitFor(`${field}?.value === 'rgb(250, 240, 200)'`, 5000), `the artboard’s Background reads it: ${await page.evaluate(`${field}?.value`)}`);
        await clickOn(page, field);
        await page.evaluate(`${field}.select()`);
        await page.press('Backspace');
        await page.press('Enter');
        await say('Background reset');
        assert.ok(await until(() => !/background/.test(bodyRule()), 10000), `the page background is gone: ${bodyRule()}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an artboard whose root element paints the page: its background is read and pasted from the root, and a fill pasted on it goes into the root', T, async () => {
      const { root, url } = await ctx.openNew('paste-on-root-fill', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, `<x-dc><helmet><style>body{margin:0}</style></helmet><div id="page" style="width: 880px; height: 560px; padding: 40px; box-sizing: border-box; background: rgb(30, 60, 90)"><div id="box" style="width: 160px; height: 80px; background-color: rgb(200, 0, 0)"></div></div></x-dc>`));
        withBoard(dir, 'Second.dc.html', `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width: 880px; height: 560px"><p id="words" style="margin: 0">Second</p></div></x-dc>`);
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Second.dc.html"]')?.contentDocument?.querySelector('#words')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const withAlt = { ...mod, alt: true };
      const text = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
      const rootStyle = () => /id="page" style="([^"]*)"/.exec(text('Main.dc.html'))?.[1] ?? '';
      const say = async words => assert.ok(await page.waitFor(textIn(words), 5000), `it says “${words}”`);
      const paste = async () => {
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
      };
      try {
        await page.click(...await titleOf(page, 'Main.dc.html'));
        await page.press('\\', mod);
        const field = `document.querySelector('[data-properties-panel] input[aria-label="Background"]')`;
        // Before, it read the body under the root: white.
        assert.ok(await page.waitFor(`${field}?.value === 'rgb(30, 60, 90)'`, 5000), `the Background row reads the root’s: ${await page.evaluate(`${field}?.value`)}`);
        await page.press('\\', mod);
        assert.ok(await page.waitFor(`!document.querySelector('[data-properties-panel]')`, 5000), 'the panel closed');
        // A press inside a selected artboard takes the artboard, so Escape lets the box be picked.
        await page.press('Escape');
        await new Promise(resolve => setTimeout(resolve, 300));

        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Lock')), 'the box is selected');
        await page.press('c', withAlt);
        await say('Properties copied');
        // The box's bar covers the artboard's title: Escape first.
        await page.press('Escape');
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.click(...await titleOf(page, 'Main.dc.html'));
        await paste();
        // Before, it went into the body rule, under the root, and nothing showed.
        assert.ok(await until(() => /background-color: rgb\(200, 0, 0\)/.test(rootStyle()) && !/rgb\(30, 60, 90\)/.test(rootStyle()), 10000), `the root takes the fill: ${rootStyle()}`);
        assert.ok(await page.waitFor(`getComputedStyle(document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('#page')).backgroundColor === 'rgb(200, 0, 0)'`, 10000), 'the artboard shows it');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', mod);
        assert.ok(await until(() => /background: rgb\(30, 60, 90\)/.test(rootStyle()), 10000), `one ⌘Z takes it back: ${rootStyle()}`);

        await page.click(...await titleOf(page, 'Main.dc.html'));
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('c', withAlt);
        await say('Properties copied');
        await page.click(...await titleOf(page, 'Second.dc.html'));
        await paste();
        assert.ok(await until(() => /body\s*\{[^}]*background-color:\s*rgb\(30, 60, 90\)/.test(text('Second.dc.html')), 10000), `the other artboard takes the root’s background: ${text('Second.dc.html')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // An image note's corners and shadow are drawn on the page, and a shape's border pasted on it adds a border only.
    it('an image note with a radius and a shadow is drawn on the page and still selectable; a rectangle’s border pasted on it adds the border and leaves its background', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='16' height='10'><rect width='16' height='10' fill='green'/></svg>")}`;
      const { root, url } = await ctx.openNew('image-note-look', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = {
          ...canvas.notes,
          pic: { kind: 'image', x: 0, y: 700, w: 160, h: 100, title: 'Picture', src: picture, css: { 'border-radius': '4px', 'box-shadow': '0 2px 6px rgba(0, 0, 0, 0.3)' } },
          frame: { kind: 'rect', x: 300, y: 700, w: 160, h: 100, title: 'Border source', css: { 'background-color': 'rgb(0, 160, 0)', 'border-style': 'solid', 'border-width': '3px', 'border-color': 'rgb(0, 0, 200)' } },
        };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="pic"][data-note-look="dom"] img')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const withAlt = { ...mod, alt: true };
      const pictureNote = `document.querySelector('[data-note="pic"]')`;
      const row = label => `[...document.querySelectorAll('[role=tree][aria-label="Layers"] [role=treeitem]')].find(el => el.textContent.includes(${JSON.stringify(label)}))`;
      try {
        assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('[data-note="pic"] img')).borderRadius`), '4px', 'the page draws the corners');
        await page.press('\\', mod);
        assert.ok(await page.waitFor(row('Border source'), 5000), 'the layers list shows the rectangle');
        const frame = await middleOf(page, row('Border source'));
        await page.click(frame.x, frame.y);
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('c', withAlt);
        assert.ok(await page.waitFor(textIn('Properties copied'), 5000), 'the rectangle’s properties are copied');
        // The picture drawn on the page still takes the click.
        const pic = await middleOf(page, pictureNote);
        await page.click(pic.x, pic.y);
        assert.ok(await page.waitFor(`!!document.querySelector('[data-properties-panel] input[aria-label="Image source"]')`, 5000), 'the image note is selected');
        await new Promise(resolve => setTimeout(resolve, 300));
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('v', withAlt);
        assert.ok(await until(() => {
          const css = canvasOf(root).notes.pic.css ?? {};
          return css['border-width'] === '3px' && css['border-color'] === 'rgb(0, 0, 200)' && css['background-color'] === undefined;
        }, 10000), `the border lands, the background doesn’t: ${JSON.stringify(canvasOf(root).notes.pic.css)}`);
        assert.ok(await page.waitFor(`getComputedStyle(document.querySelector('[data-note="pic"] img')).borderTopWidth === '3px'`, 5000), 'the page draws the border');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an image note is cropped by double-click, keys and an edge handle, drawn clipped with its radius; ⌘Z undoes the crop and cancels cropping', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'><rect width='100' height='100' fill='green'/><rect x='100' width='100' height='100' fill='blue'/></svg>")}`;
      const { root, url } = await ctx.openNew('note-crop', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = { ...canvas.notes, pic: { kind: 'image', x: 0, y: 700, w: 200, h: 100, title: 'Picture', src: picture, css: { 'border-radius': '12px' } } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="pic"] img')`, settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const status = phrase => `[...document.querySelectorAll('[role=status][aria-live]')].some(el => el.textContent.includes(${JSON.stringify(phrase)}))`;
      const pic = () => canvasOf(root).notes.pic;
      const cropAt = async () => {
        const at = await middleOf(page, `document.querySelector('[data-note="pic"]')`);
        await page.clickTimes(at.x, at.y, 2);
        assert.ok(await page.waitFor(`!!document.querySelector('[role=group][aria-label="Crop"][data-note-crop="pic"]')`, 5000), 'double-click starts cropping');
      };
      try {
        await cropAt();
        assert.ok(await page.waitFor(status('Cropping. Press Enter when done.'), 5000), 'cropping is announced');
        await page.type('+');
        await page.type('+');
        await page.press('ArrowRight');
        await page.press('Enter');
        assert.ok(await until(() => Math.abs((pic().crop?.zoom ?? 0) - 1.21) < 0.001, 10000), `two zoom steps: ${JSON.stringify(pic())}`);
        assert.equal(pic().css['object-fit'], 'cover');
        assert.equal(pic().css['border-radius'], '12px');
        assert.ok(pic().crop.x < 0.5, 'the arrow moved the picture right, so the frame shows more of its left');
        assert.ok(await page.waitFor(`(() => {
          const frame = document.querySelector('[data-note="pic"] img')?.parentElement;
          const style = frame && getComputedStyle(frame);
          return style?.overflow === 'hidden' && style.borderTopLeftRadius === '12px' && document.querySelector('[data-note="pic"] img').style.width === '121%';
        })()`, 5000), 'the page clips the zoomed picture in a rounded frame');
        await page.press('z', mod);
        assert.ok(await page.waitFor(status('Crop undone.'), 5000), 'the undo is named');
        assert.ok(await until(() => pic().crop === undefined, 5000), 'the crop is gone again');
        // An edge handle drag, then Escape: Escape keeps the crop.
        await cropAt();
        const edge = await middleOf(page, `document.querySelector('[data-crop-edge="e"]')`);
        await page.dragMouse([edge.x, edge.y], [edge.x - 50, edge.y]);
        await page.press('Escape');
        assert.ok(await until(() => pic().w < 200 && pic().w > 120, 10000), `the frame narrowed the note: ${JSON.stringify(pic())}`);
        assert.ok(await page.waitFor(`!document.querySelector('[data-note-crop]')`, 5000), 'Escape ended cropping');
        // ⌘Z while cropping drops the draft and changes nothing.
        const before = JSON.stringify(pic());
        await cropAt();
        await page.type('+');
        await page.press('z', mod);
        assert.ok(await page.waitFor(status('Cropping cancelled.'), 5000), 'cancelling is announced');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(JSON.stringify(pic()), before, 'nothing was written');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a dropped video becomes a video note: cover and play button, a click plays and pauses it; Media toggles, cover and replace write canvas.json', T, async () => {
      const { root, url } = await ctx.openNew('video-note');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const notes = () => Object.entries(canvasOf(root).notes).filter(([, n]) => n.video);
      const switchOf = label => `document.querySelector('[data-properties-panel] [role=switch][aria-label="${label}"]')`;
      try {
        // A one-second webm made in the page; then one file over the 200 MB a design on this computer takes, and five at once.
        await page.evaluate(VIDEO_KIT);
        await page.evaluate(`window.__drop([new File([new Uint8Array(201 * 1024 * 1024)], 'big.mp4', { type: 'video/mp4' })])`);
        assert.ok(await page.waitFor(textIn('Videos over 200 MB can’t be added. Trim or compress it first.'), 15000), 'a file over 200 MB is refused');
        await page.evaluate(`window.__drop([window.__clip])`);
        assert.ok(await until(() => notes().length === 1, 30000), `a video note: ${JSON.stringify(canvasOf(root).notes)}`);
        const [id, note] = notes()[0];
        assert.match(note.src, /^\/_blob\/[0-9a-f]{32}$/);
        assert.match(note.video, /^\/_blob\/[0-9a-f]{32}$/);
        assert.equal(note.alt, 'Launch clip');
        assert.equal(note.w / note.h, 16 / 9, `the note takes the video's shape: ${note.w} × ${note.h}`);
        const box = `document.querySelector('[data-note="${id}"]')`;
        assert.ok(await page.waitFor(`!!${box}?.querySelector('img[src="${note.src}"]') && !!${box}.querySelector('[data-note-play]')`, 10000), 'the cover shows with a play button');
        const bar = `document.querySelector('[data-note-bar="${id}"]')`;
        assert.ok(await page.waitFor(`['Play video', 'Set cover image', 'Crop', 'Corner radius', 'Lock', 'Properties'].every(name => ${bar}?.querySelector('button[aria-label="' + name + '"]'))`, 5000), 'the new note is selected and its quick bar shows');
        assert.equal(await page.evaluate(`!!${bar}.querySelector('button[aria-label="Delete"]')`), false, 'Delete is on the bar only on touch screens');
        // Click the selected note: it plays, muted (autoplay is on); again: it pauses.
        const middle = await middleOf(page, box);
        await page.click(middle.x, middle.y);
        assert.ok(await page.waitFor(`(() => { const v = ${box}.querySelector('video[data-note-video]'); return v && !v.paused && v.muted; })()`, 10000), 'a click plays it, muted');
        await new Promise(resolve => setTimeout(resolve, 600));
        await page.click(middle.x, middle.y);
        assert.ok(await page.waitFor(`${box}.querySelector('video[data-note-video]')?.paused === true`, 5000), 'a second click pauses it');
        await clickOn(page, `${bar}.querySelector('button[aria-label="Properties"]')`);
        assert.ok(await page.waitFor(`!!${switchOf('Autoplay')} && ${textIn('Launch clip')}`, 5000), 'the Media section shows the video by name');
        // Properties stays on the strip with the panel open, and takes the panel back to its Properties tab.
        const tab = name => `[...document.querySelectorAll('[role=tab]')].find(t => t.textContent.trim() === ${JSON.stringify(name)})`;
        await clickOn(page, tab('Code'), 'the Code tab');
        assert.ok(await page.waitFor(`${tab('Code')}?.getAttribute('aria-selected') === 'true'`, 5000), 'the Code tab is open');
        await clickOn(page, `${bar}.querySelector('button[aria-label="Properties"]')`, 'Properties with the panel open');
        assert.ok(await page.waitFor(`${tab('Properties')}?.getAttribute('aria-selected') === 'true' && !!${switchOf('Autoplay')}`, 5000), 'Properties goes back to the Properties tab');
        // Autoplay off writes videoStart; Sound is then free; Autoplay on again drops both.
        assert.equal(await page.evaluate(`${switchOf('Autoplay')}.getAttribute('aria-checked')`), 'true');
        assert.equal(await page.evaluate(`${switchOf('Sound')}.hasAttribute('data-disabled')`), true, 'Sound waits for Autoplay to be off');
        await clickOn(page, switchOf('Autoplay'));
        assert.ok(await until(() => canvasOf(root).notes[id].videoStart === 'click', 5000), 'Autoplay off is stored');
        assert.ok(await page.waitFor(`!${switchOf('Sound')}.hasAttribute('data-disabled')`, 5000), 'Sound can be turned on');
        await clickOn(page, switchOf('Sound'));
        assert.ok(await until(() => canvasOf(root).notes[id].videoSound === 'on', 5000), 'Sound on is stored');
        await clickOn(page, switchOf('Autoplay'));
        assert.ok(await until(() => !('videoStart' in canvasOf(root).notes[id]) && !('videoSound' in canvasOf(root).notes[id]), 5000), `Autoplay on goes back to the default and turns Sound off: ${JSON.stringify(canvasOf(root).notes[id])}`);
        // A cover image from a file; Reset takes a frame from the video again.
        await page.evaluate(`window.__pick = new File([new Uint8Array(${JSON.stringify([...png([9, 9, 9])])})], 'cover.png', { type: 'image/png' })`);
        await clickOn(page, `document.querySelector('[data-properties-panel] button[title="Set cover image"]')`);
        assert.ok(await until(() => canvasOf(root).notes[id].videoCover === 'custom' && canvasOf(root).notes[id].src !== note.src, 10000), 'the cover is set');
        assert.ok(await page.waitFor(textIn('Custom cover image'), 5000));
        await clickOn(page, buttonNamed('Reset cover image'));
        assert.ok(await until(() => !('videoCover' in canvasOf(root).notes[id]), 15000), 'the cover is reset');
        // The Video row takes videos only; another video keeps the width, and the height follows it.
        const replace = `document.querySelector('[data-properties-panel] button[title="Replace video"]')`;
        await page.evaluate(`window.__pick = new File([\`<svg xmlns='http://www.w3.org/2000/svg' width='40' height='10'/>\`], 'wide.svg', { type: 'image/svg+xml' })`);
        await clickOn(page, replace);
        assert.ok(await page.waitFor(textIn('Pick a video file here. To set a cover image, use Cover image in Properties.'), 5000), 'a picture is refused on the Video row');
        assert.equal(canvasOf(root).notes[id].video, note.video, 'the video stays');
        await page.evaluate(`(async () => { window.__pick = await window.__record(90, 90, 'Square clip.webm'); })()`);
        await clickOn(page, replace);
        assert.ok(await until(() => canvasOf(root).notes[id].video !== note.video, 15000), 'the video is replaced');
        const now = canvasOf(root).notes[id];
        assert.equal(now.alt, 'Square clip');
        assert.equal(now.w, note.w, 'the width stays');
        assert.equal(now.h, now.w, `the height follows the square video: ${JSON.stringify(now)}`);
        // Five at once: four are added, next to the first one.
        await page.evaluate(`window.__drop([1, 2, 3, 4, 5].map(n => new File([window.__clip], 'clip ' + n + '.webm', { type: 'video/webm' })))`);
        assert.ok(await page.waitFor(textIn('Adding the first 4 videos. Add the rest separately.'), 5000), 'the rest are refused');
        assert.ok(await until(() => notes().length === 5, 60000), `four more video notes: ${notes().length}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a pasted video becomes a video note; a video dropped on an artboard is written into it as a <video>', T, async () => {
      const { root, url } = await ctx.openNew('video-paste');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const notes = () => Object.values(canvasOf(root).notes).filter(n => n.video);
      try {
        await page.evaluate(VIDEO_KIT);
        await page.evaluate(`window.__paste([window.__clip])`);
        assert.ok(await until(() => notes().length === 1, 30000), `a video note: ${JSON.stringify(canvasOf(root).notes)}`);
        const [note] = notes();
        assert.match(note.video, /^\/_blob\/[0-9a-f]{32}$/);
        assert.equal(note.alt, 'Launch clip');
        assert.equal(note.w / note.h, 16 / 9, `the note takes the video's shape: ${note.w} × ${note.h}`);
        const board = await middleOf(page, `document.querySelector('iframe[data-board="Main.dc.html"]')`);
        await page.evaluate(`window.__drop([window.__clip], ${board.x}, ${board.y})`);
        const written = () => /<video src="\/_blob\/[0-9a-f]{32}" poster="\/_blob\/[0-9a-f]{32}" aria-label="Launch clip" autoplay loop muted playsinline style="position:absolute;[^"]*object-fit:contain"><\/video>/.test(fs.readFileSync(path.join(root, BOARD), 'utf8'));
        assert.ok(await until(written, 30000), 'the artboard file has the video');
        assert.ok(await page.waitFor(`!!document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument.querySelector('video[aria-label="Launch clip"]')`, 10000), 'the artboard shows it');
        assert.equal(notes().length, 1, 'no note for the dropped video');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a plain picture note drawn by the GPU scene can be cropped, and its Crop turns on once a new picture has loaded', T, async () => {
      const first = 'abcdefabcdefabcdefabcdefabcdef01';
      const second = 'abcdefabcdefabcdefabcdefabcdef02';
      const { root, url } = await ctx.openNew('note-crop-gpu', (_ctx, dir) => {
        copyFixture('design', dir);
        fs.mkdirSync(path.join(dir, 'project/assets'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'project/assets', first + '.png'), png([20, 160, 60]));
        fs.writeFileSync(path.join(dir, 'project/assets', second + '.png'), png([30, 60, 200]));
        const canvas = canvasOf(dir);
        canvas.notes = { ...canvas.notes, pic: { kind: 'image', x: 0, y: 620, w: 200, h: 100, src: `/_blob/${first}` } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const pic = () => canvasOf(root).notes.pic;
      const crop = `document.querySelector('[data-note-bar="pic"] button[aria-label="Crop"]')`;
      // Where a point of the canvas is on the page, from the artboard at 0,0.
      const at = (x, y) => page.evaluate(`(() => { const frame = document.querySelector('iframe[data-board="Main.dc.html"]'); const r = frame.getBoundingClientRect(); const zoom = r.width / 880; return [r.left + ${x} * zoom, r.top + ${y} * zoom]; })()`);
      try {
        assert.equal(await page.evaluate(`!!document.querySelector('[data-note="pic"]')`), false, 'the note has no DOM picture: the GPU scene draws it');
        await page.click(...await at(100, 670));
        assert.ok(await page.waitFor(`${crop}?.disabled === false`, 10000), 'Crop is on once the scene has the picture');
        // A new picture written on disk (with a new artboard title, to see when the editor has it): the note stays
        // selected, and its Crop turns on once that picture has loaded.
        const canvas = canvasOf(root);
        canvas.notes.pic.src = `/_blob/${second}`;
        canvas.boards['Main.dc.html'].title = 'Swapped on disk';
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
        assert.ok(await page.waitFor(textIn('Swapped on disk'), 15000), 'the editor read the change');
        assert.ok(await page.waitFor(`${crop}?.disabled === false`, 15000), 'Crop is on for the new picture without selecting the note again');
        await page.clickTimes(...await at(100, 670), 2);
        assert.ok(await page.waitFor(`!!document.querySelector('[role=group][aria-label="Crop"][data-note-crop="pic"]')`, 5000), 'double-click starts cropping');
        const edge = await middleOf(page, `document.querySelector('[data-crop-edge="e"]')`);
        await page.dragMouse([edge.x, edge.y], [edge.x - 50, edge.y]);
        await page.press('Enter');
        assert.ok(await until(() => pic().crop && pic().w < 200, 10000), `the crop is saved: ${JSON.stringify(pic())}`);
        assert.equal(pic().css?.['object-fit'], 'cover');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a locked picture note is not cropped: a double-click says to unlock it, and Crop is off', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'><rect width='200' height='100' fill='green'/></svg>")}`;
      const { root, url } = await ctx.openNew('note-crop-locked', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = { ...canvas.notes, pic: { kind: 'image', x: 0, y: 700, w: 200, h: 100, title: 'Picture', src: picture, locked: true, css: { 'border-radius': '12px' } } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="pic"] img')`, settle: 800 });
      try {
        const at = await middleOf(page, `document.querySelector('[data-note="pic"]')`);
        await page.clickTimes(at.x, at.y, 2);
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'the double-click says why');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(await page.evaluate(`!!document.querySelector('[data-note-crop]')`), false, 'no cropping');
        const crop = `document.querySelector('[data-note-bar="pic"] button[aria-label="Crop"]')`;
        assert.ok(await page.waitFor(`${crop}?.disabled === true`, 5000), 'the strip’s Crop is off');
        await page.hover(...Object.values(await middleOf(page, crop)));
        assert.ok(await page.waitFor(`[...document.querySelectorAll('[role=tooltip], [data-side]')].some(el => el.textContent.includes('Locked: unlock first.'))`, 5000), 'its tip says why');
        assert.equal(canvasOf(root).notes.pic.crop, undefined);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a cropped picture note keeps its crop when resized', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'><rect width='100' height='100' fill='green'/><rect x='100' width='100' height='100' fill='blue'/></svg>")}`;
      const crop = { zoom: 2, x: 0.25, y: 0.5 };
      const { root, url } = await ctx.openNew('note-crop-resize', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = { ...canvas.notes, pic: { kind: 'image', x: 0, y: 700, w: 200, h: 100, title: 'Picture', src: picture, crop, css: { 'object-fit': 'cover' } } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      // On the DOM canvas, whose resize handles are elements.
      const page = await (await ctx.browser()).load(new URL('index.html?open_artifacts_engine=off', url).href, { ready: `document.querySelector('[data-note="pic"] img')?.style.width === '200%'`, settle: 800 });
      const pic = () => canvasOf(root).notes.pic;
      try {
        const at = await middleOf(page, `document.querySelector('[data-note="pic"]')`);
        await page.click(at.x, at.y);
        const handle = `document.querySelector('[data-handle="se"][data-handle-note="pic"]')`;
        assert.ok(await page.waitFor(`!!${handle}`, 5000), 'the note is selected');
        const from = await middleOf(page, handle);
        await page.dragMouse([from.x, from.y], [from.x + 80, from.y + 40]);
        assert.ok(await until(() => pic().w > 200, 10000), `the note grew: ${JSON.stringify(pic())}`);
        assert.deepEqual(pic().crop, crop, 'the crop stays');
        assert.ok(await page.waitFor(`(() => {
          const img = document.querySelector('[data-note="pic"] img');
          const frame = img?.parentElement;
          if (!img || getComputedStyle(frame).overflow !== 'hidden' || img.style.width !== '200%') return false;
          return Math.abs(img.getBoundingClientRect().width - 2 * frame.getBoundingClientRect().width) < 1;
        })()`, 5000), 'the page still draws it zoomed in its frame');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a note’s strip styles it: a size and an ink on a sticky, a fill on a rectangle, a dash on a line, each written to canvas.json', T, async () => {
      const { root, url } = await ctx.openNew('note-strip-style', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = {
          memo: { x: 0, y: 700, w: 240, text: 'Style me' },
          box: { kind: 'rect', x: 320, y: 700, w: 160, h: 100 },
          wire: { kind: 'line', x: 560, y: 750, points: [[0, 0], [200, 0]] },
        };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="memo"]')`, settle: 800 });
      const notes = () => canvasOf(root).notes;
      // Where a point of the canvas is on the page, from the artboard at 0,0 (a shape without words and a line have no DOM box).
      const middles = { memo: [120, 720], box: [400, 750], wire: [660, 750] };
      const select = async id => {
        const at = await page.evaluate(`(() => { const r = document.querySelector('iframe[data-board="Main.dc.html"]').getBoundingClientRect(); const zoom = r.width / 880; return { x: r.left + ${middles[id][0]} * zoom, y: r.top + ${middles[id][1]} * zoom }; })()`);
        await page.click(at.x, at.y);
        assert.ok(await page.waitFor(`!!document.querySelector('[data-note-bar="${id}"]')`, 5000), `${id}: its strip shows`);
      };
      const onBar = (id, label) => `document.querySelector('[data-note-bar="${id}"] button[aria-label="${label}"]')`;
      const swatch = value => `document.querySelector('[data-swatch="${value}"]')`;
      try {
        await select('memo');
        assert.equal(await page.evaluate(`${onBar('memo', 'Text style')}.textContent.trim()`), 'Small');
        await clickOn(page, onBar('memo', 'Text style'), 'Text style');
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Large'))`, 'Large');
        assert.ok(await until(() => notes().memo.size === 'l', 5000), `a preset writes its name: ${JSON.stringify(notes().memo)}`);
        assert.ok(await page.waitFor(`${onBar('memo', 'Text style')}?.textContent.trim() === 'Large'`, 5000), 'the strip shows the new size');
        await clickOn(page, onBar('memo', 'Ink'), 'Ink');
        await clickOn(page, swatch('blue'), 'the blue ink');
        assert.ok(await until(() => notes().memo.color === 'blue', 5000), `the ink is the sticky's color: ${JSON.stringify(notes().memo)}`);
        await clickOn(page, onBar('memo', 'Bold'), 'Bold');
        assert.ok(await until(() => notes().memo.bold === true, 5000), 'Bold is written');
        assert.ok(await page.waitFor(`${onBar('memo', 'Bold')}?.getAttribute('aria-pressed') === 'true'`, 5000), 'Bold shows pressed');
        await clickOn(page, onBar('memo', 'Fill color'), 'Fill color');
        await clickOn(page, swatch('teal'), 'the teal paper');
        assert.ok(await until(() => notes().memo.fill === 'teal', 5000), `the paper is the sticky's fill: ${JSON.stringify(notes().memo)}`);
        await select('box');
        await clickOn(page, onBar('box', 'Fill color'), 'the rectangle’s Fill color');
        await clickOn(page, swatch('green'), 'green');
        assert.ok(await until(() => notes().box.fill === 'green', 5000), `the rectangle is filled: ${JSON.stringify(notes().box)}`);
        await select('wire');
        await clickOn(page, onBar('wire', 'Line style'), 'Line style');
        await clickOn(page, `document.querySelector('[role=group][aria-label="Line style"] button[aria-label="Dashed"]')`, 'Dashed');
        assert.ok(await until(() => notes().wire.dash === 'dashed', 5000), `the line is dashed: ${JSON.stringify(notes().wire)}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a sticky being typed has the typing strip: Bold marks the selected words in the draft, Escape writes the draft and the strip goes; a title has none', T, async () => {
      const { root, url } = await ctx.openNew('note-typing-strip', (_ctx, dir) => {
        copyFixture('design', dir);
        const canvas = canvasOf(dir);
        canvas.notes = { memo: { x: 0, y: 700, w: 240, text: 'make it bold' }, head: { kind: 'title1', x: 0, y: 900, text: 'Heading', maxW: 600 } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('[data-note="memo"]')`, settle: 800 });
      const strip = `document.querySelector('[data-note-typing-strip]')`;
      const typing = `document.activeElement?.tagName === 'TEXTAREA'`;
      try {
        const at = await middleOf(page, `document.querySelector('[data-note="memo"]')`);
        await page.clickTimes(at.x, at.y, 2);
        assert.ok(await page.waitFor(`${typing} && !!${strip}`, 5000), 'typing shows the typing strip');
        assert.ok(await page.evaluate(`['Text style', 'Bold', 'Italic', 'Fill color', 'Comment'].every(name => ${strip}.querySelector('button[aria-label="' + name + '"]'))`), 'with its controls');
        // Select "bold" and make it bold from the strip: the box keeps the typing.
        await page.evaluate(`(() => { const area = document.activeElement; area.setSelectionRange(8, 12); area.dispatchEvent(new Event('select', { bubbles: true })); })()`);
        await clickOn(page, `${strip}.querySelector('button[aria-label="Bold"]')`, 'Bold');
        assert.ok(await page.waitFor(`${typing} && document.activeElement.value === 'make it **bold**'`, 5000), `Bold marks the words: ${await page.evaluate('document.activeElement?.value')}`);
        assert.equal(canvasOf(root).notes.memo.text, 'make it bold', 'the draft is not written yet');
        await page.press('Escape');
        assert.ok(await page.waitFor(`!${strip} && !(${typing})`, 5000), 'Escape ends the typing and the strip goes');
        assert.ok(await until(() => canvasOf(root).notes.memo.text === 'make it **bold**', 5000), `the draft is written: ${JSON.stringify(canvasOf(root).notes.memo)}`);
        const head = await middleOf(page, `document.querySelector('[data-note="head"]')`);
        await page.clickTimes(head.x, head.y, 2);
        assert.ok(await page.waitFor(typing, 5000), 'the title is typed');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(await page.evaluate(`!!document.querySelector('[data-note-bar]')`), false, 'a title being typed has no strip');
        await page.press('Escape');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a read-only canvas shows no strip on a selected note, for a viewer or a commenter', T, async () => {
      const root = tmpDir('design-readonly-strip');
      copyFixture('design', root);
      const canvas = canvasOf(root);
      canvas.notes = { memo: { x: 0, y: 700, w: 240, text: 'Read me' }, box: { kind: 'rect', x: 320, y: 700, w: 160, h: 100, text: 'Box' } };
      fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(canvas));
      const server = createTypeServer({ assetsDir: path.join(ctx.typeDir, 'scripts'), idleMs: 0, secret: 'test-owner',
        lanAddresses: () => [], isLocal: req => req.headers['x-test-owner'] === 'yes' });
      await server.listen();
      try {
        const opened = await server.open({ root, type: 'design' });
        const response = await fetch(new URL('/__open-artifacts/share', opened.url), { method: 'POST',
          headers: { authorization: 'Bearer test-owner', 'content-type': 'application/json', 'x-test-owner': 'yes' },
          body: JSON.stringify({ id: opened.id, lan: true }) });
        assert.equal(response.status, 200);
        const { links } = await response.json();
        const editor = `document.querySelector('iframe[name="open-artifacts-shell"]')`;
        const inside = `${editor}?.contentDocument`;
        for (const role of ['viewer', 'commenter']) {
          const page = await (await ctx.browser()).load(links[role].url, { ready: "document.querySelector('input[name=name]')" });
          try {
            await typeInto(page, "document.querySelector('input[name=name]')", role);
            await page.press('Enter');
            assert.ok(await page.waitFor(`!!${inside}?.querySelector('[data-note="memo"]')`, 15000), `${role}: the canvas shows the notes`);
            for (const id of ['memo', 'box']) {
              const at = await page.evaluate(`(() => {
                const outer = ${editor}.getBoundingClientRect();
                const r = ${inside}.querySelector('[data-note="${id}"]').getBoundingClientRect();
                return [outer.left + r.left + r.width / 2, outer.top + r.top + r.height / 2];
              })()`);
              await page.click(...at);
              // The second time the item opens right under the resting pointer: a click that soon after opening is ignored.
          await new Promise(resolve => setTimeout(resolve, 400));
              assert.equal(await page.evaluate(`!!${inside}.querySelector('[data-note-bar], [data-selection-bar]')`), false, `${role}: no strip on ${id}`);
            }
          } finally { await page.close(); }
        }
      } finally { await server.stop(); }
    });

    it('Comment on a selected note’s strip and on a selected element’s strip starts a comment there', T, async () => {
      const picture = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'><rect width='200' height='100' fill='green'/></svg>")}`;
      const { root, url } = await ctx.openNew('comment-strips', (_ctx, dir) => {
        copyFixture('design', dir);
        const file = path.join(dir, BOARD);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
          .replace(/<h1[\s\S]*?<\/h1>/, '<sc-for list="{{groups}}" as="group"><section><sc-for list="{{group.items}}" as="item"><h1 style="height:40px;margin:0">{{item}}</h1></sc-for></section></sc-for>')
          .replace(/return \{ accent:[^\n]*/, "return { groups: [{items: ['Same', 'Same']}, {items: ['Same', 'Same']}] };"));
        const canvas = canvasOf(dir);
        canvas.notes = { ...canvas.notes, pic: { kind: 'image', x: 0, y: 620, w: 200, h: 100, title: 'Picture', src: picture, css: { 'border-radius': '12px' } } };
        fs.writeFileSync(path.join(dir, 'project/canvas.json'), JSON.stringify(canvas));
      });
      const editor = `document.querySelector('iframe[name="open-artifacts-shell"]')`;
      const inside = `${editor}?.contentDocument`;
      const board = `${inside}?.querySelector('iframe[data-board="Main.dc.html"]')`;
      const shell = await (await ctx.browser()).load(url, { ready: `!!${board}?.contentDocument?.querySelector('h1') && !!${inside}.querySelector('[data-note="pic"] img')` });
      const file = path.join(root, 'comments.json');
      const anchors = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).threads : []).map(t => ({ anchor: JSON.parse(t.anchor), text: t.messages?.[0]?.text }));
      // The middle of an element of the editor, in the shell's viewport.
      const middleIn = element => shell.evaluate(`(() => {
        const outer = ${editor}.getBoundingClientRect();
        const r = (${element})?.getBoundingClientRect();
        return r?.width ? [outer.left + r.left + r.width / 2, outer.top + r.top + r.height / 2] : null;
      })()`);
      const typing = "document.activeElement?.shadowRoot?.activeElement?.matches('textarea') === true";
      const comment = async (button, title, text) => {
        assert.ok(await shell.waitFor(`!!(${button})`, 5000), `the strip has Comment: ${button}`);
        await shell.click(...await middleIn(button));
        assert.ok(await until(async () => (await shell.evaluateAll(typing)).some(Boolean), 10000), `${title}: the comment box opens`);
        await shell.type(text);
        await shell.press('Enter');
        assert.ok(await until(() => anchors().some(t => t.text === text), 10000), `${title}: the comment is saved`);
        return anchors().find(t => t.text === text).anchor;
      };
      try {
        await shell.click(...await middleIn(`${inside}.querySelector('[data-note="pic"]')`));
        const onNote = `${inside}.querySelector('[data-note-bar="pic"] button[aria-label="Comment"]')`;
        const noted = await comment(onNote, 'note', 'On the picture');
        assert.equal(noted.kind, 'note');
        assert.equal(noted.note, 'pic');
        // Out of comment mode, then an element of the artboard.
        await shell.evaluate(`${editor}.contentWindow.focus(), ${inside}.querySelector('[data-canvas-surface]').focus()`);
        await shell.press('v');
        assert.ok(await shell.waitFor("!document.querySelector('[data-comment-capture]')", 5000), 'comment mode is off');
        const heading = await shell.evaluate(`(() => {
          const outer = ${editor}.getBoundingClientRect();
          const frame = ${board};
          const rect = frame.getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          const h1 = frame.contentDocument.querySelectorAll('h1')[3].getBoundingClientRect();
          return [outer.left + rect.left + (h1.left + 20) * zoom, outer.top + rect.top + (h1.top + h1.height / 2) * zoom];
        })()`);
        await shell.click(...heading, { meta: true });
        const onElement = `[...${inside}.querySelectorAll('button[aria-label="Comment"]')].find(b => !b.closest('[data-note-bar]'))`;
        const element = await comment(onElement, 'element', 'On the heading');
        assert.equal(element.kind, 'element');
        assert.equal(element.board, 'Main.dc.html');
        assert.deepEqual(element.row.layers.map(({ at }) => at), [2, 2]);
        const rowY = await shell.evaluate(`${board}.contentDocument.querySelectorAll('h1')[3].getBoundingClientRect().y`);
        assert.ok(Math.abs(element.rect.y - rowY) < 1, 'a comment from the selection saves the selected nested row’s box');
        const locateRow = (layers) => shell.evaluate(`${board}.contentWindow.__dc.rectInRow(${element.tid}, ${JSON.stringify(layers)})`);
        assert.equal((await locateRow(element.row.layers)).y, rowY, 'both positions distinguish the identically named headings');
        const [group, item] = element.row.layers;
        assert.equal(await locateRow([group, { ...item, at: 3 }]), null, 'a missing nested item has no live box');
        assert.deepEqual(shell.problems.filter(problem => !problem.includes('favicon.ico')), []);
      } finally { await shell.close(); }
    });

    it('a 200 MB video uploads to the type server, alone and under the daemon, and the page knows that limit', T, async () => {
      // Sent from here: the browser under test reports each request body to the harness, and 200 MB is more than that link carries.
      const limit = 200 * 1024 * 1024;
      const post = async (page, bytes) => (await fetch(new URL('_api/assets?name=big.mp4', page), { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: new Uint8Array(bytes) })).status;
      const { url, root } = await ctx.openNew('video-upload-size');
      assert.equal(await post(new URL('index.html', url), limit), 200, 'the type server takes it');
      assert.equal(await post(new URL('index.html', url), limit + 1), 413, 'one byte more is refused');
      const editor = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 300 });
      try {
        assert.equal(await editor.evaluate(`window.openartifacts.use('assets').then((assets) => assets?.maxBytes)`), limit, 'the page is told the limit');
      } finally { await editor.close(); }
      await withDesignShell(ctx, root, `document.querySelector('[data-board-title="Main.dc.html"]')`, async shell => {
        const pages = (await shell.evaluateAll(`document.querySelector('[data-canvas-surface]') ? location.href : null`)).filter(Boolean);
        assert.equal(pages.length, 1, 'the editor runs in one frame of the shell');
        // The editor posts its uploads next to its own page: under the daemon, that is the type server it started.
        assert.equal(await post(new URL(pages[0]), limit), 200, 'the type server the daemon started takes it');
        // Through the Shell's broker too, the grant carries the limit.
        const limits = (await shell.evaluateAll(`document.querySelector('[data-canvas-surface]') ? window.openartifacts.use('assets').then((assets) => assets?.maxBytes) : null`)).filter((value) => value !== null);
        assert.deepEqual(limits, [limit], 'the framed page is told the limit');
      });
    });

    it('moves the canvas toolbar to the bottom and back from the artifact menu', T, async () => {
      const root = tmpDir('design-toolbar-menu');
      copyFixture('design', root);
      await withDesignShell(ctx, root, `document.querySelector('[data-board-title="Main.dc.html"]')`, async shell => {
        // The editor runs in a frame of the Shell: read where its tools sit there, and the choice it keeps.
        const tools = async () => (await shell.evaluateAll(`(() => {
          const bar = document.querySelector('[role=toolbar][aria-label="Canvas tools"]');
          return bar ? { top: bar.getBoundingClientRect().top < innerHeight / 2, kept: localStorage.getItem('mc-toolbar/top') } : null;
        })()`)).find(Boolean);
        assert.ok(await until(async () => (await tools())?.top === false), 'the toolbar starts at the bottom');
        assert.equal((await tools()).kept, null, 'nothing is kept until a choice is made');
        for (const [label, top] of [['Move toolbar to top', true], ['Move toolbar to bottom', false]]) {
          await clickOn(shell, buttonNamed('Artifact options'));
          await new Promise(resolve => setTimeout(resolve, 400));
          await clickOn(shell, buttonNamed(label), label);
          assert.ok(await until(async () => (await tools())?.top === top), `${label}: the toolbar moved`);
          assert.equal((await tools()).kept, top ? '1' : '0', `${label}: the choice is kept`);
          // The menu closes after the choice; open it again only once it has.
          assert.ok(await shell.waitFor(`!document.querySelector('[role=menuitem], button[aria-label="Artifact options"][data-popup-open]')`), `${label}: the menu closed`);
        }
      });
    });

    it('the toolbar at the bottom has Comment, which turns comment mode on and off', T, async () => {
      const root = tmpDir('design-toolbar-comment');
      copyFixture('design', root);
      await withDesignShell(ctx, root, `document.querySelector('[data-board-title="Main.dc.html"]')`, async shell => {
        // The editor runs in a cross-origin frame of the Shell: its Comment button, and where it sits on the Shell's page.
        const comment = async () => (await shell.evaluateAll(`(() => {
          const bar = document.querySelector('[role=toolbar][aria-label="Canvas tools"]');
          if (!bar) return null;
          const button = bar.querySelector('button[aria-label="Comment"]');
          const r = button?.getBoundingClientRect();
          return { button: Boolean(button), pressed: button?.getAttribute('aria-pressed') ?? null, at: r ? [r.x + r.width / 2, r.y + r.height / 2] : null };
        })()`)).find(Boolean);
        assert.ok(await until(async () => (await comment())?.button), 'the toolbar starts at the bottom, with Comment');
        const frame = await shell.evaluate(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()`);
        const press = async () => {
          const { at } = await comment();
          await shell.click(frame[0] + at[0], frame[1] + at[1]);
        };
        await press();
        assert.ok(await shell.waitFor("document.querySelector('[data-comment-capture]')", 5000), 'Comment turned comment mode on');
        assert.ok(await until(async () => (await comment()).pressed === 'true'), 'Comment shows comment mode is on');
        await press();
        assert.ok(await shell.waitFor("!document.querySelector('[data-comment-capture]')", 5000), 'Comment again turned it off');
        assert.ok(await until(async () => (await comment()).pressed === 'false'), 'Comment shows comment mode is off');
        await clickOn(shell, buttonNamed('Artifact options'));
        await clickOn(shell, buttonNamed('Move toolbar to top'));
        assert.ok(await until(async () => (await comment())?.button === false), 'at the top the Shell has the Comments button, the toolbar none');
      });
    });

    it('closing the link address with Escape or Tab says the address was dropped, and the next Delete only says to press it again', T, async () => {
      const { root, url } = await ctx.openNew('link-card', paintBoard);
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('#box')`, settle: 800 });
      const boardText = () => fs.readFileSync(path.join(root, BOARD), 'utf8');
      const grip = `document.querySelector('[role=separator][aria-label="Resize panel"]')`;
      try {
        await page.click(...await page.evaluate(boardMiddle('h1')));
        const link = buttonNamed('Link the whole text');
        assert.ok(await page.waitFor(link), 'the heading offers a link');
        await clickOn(page, link);
        assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Link"]')`, 5000), 'the address field is there');
        await page.evaluate(`document.querySelector('input[aria-label="Link"]').focus()`);
        await page.type('https://example.com');
        await page.press('Escape');
        assert.ok(await page.waitFor(textIn('Address field closed. The address was not saved'), 5000), 'closing says the address was dropped');
        assert.ok(!boardText().includes('example.com'), 'the dropped address was saved');
        // Tab past the card's last control closes it the same way.
        await clickOn(page, link);
        assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Link"]')`, 5000), 'the address field is back');
        await page.evaluate(`document.querySelector('input[aria-label="Link"]').focus()`);
        await page.type('https://example.org');
        await page.press('Tab');
        // Right away, while the card is still animating out with the focus in it.
        await page.press('Delete');
        assert.ok(await page.waitFor(textIn('again to delete'), 5000), 'the first Delete says to press it again');
        assert.ok(await page.waitFor(`window === top && !document.querySelector('input[aria-label="Link"]')`, 5000), 'Tab past the end closed the card');
        assert.ok(!boardText().includes('example.org'), 'the address left by Tab was saved');
        assert.ok(boardText().includes('<h1'), 'the first Delete deleted the heading');
        await page.press('Delete');
        assert.ok(await until(() => !boardText().includes('<h1'), 10000), 'the second Delete deletes the heading');

        // The panel's resize grip takes the keyboard: Enter steps through the preset widths.
        await page.click(...await page.evaluate(boardMiddle('#box')));
        assert.ok(await page.waitFor(buttonNamed('Properties')), 'the box is selected');
        await clickOn(page, buttonNamed('Properties'));
        assert.ok(await page.waitFor(grip, 5000), 'the side panel is open');
        {
          const width = `Math.round(${grip}.parentElement.getBoundingClientRect().width)`;
          const before = await page.evaluate(width);
          await page.evaluate(`${grip}.focus()`);
          await page.press('Enter');
          assert.ok(await page.waitFor(`${width} !== ${before}`, 5000), `Enter left the panel at ${before}px`);
          assert.ok(await page.evaluate(`${grip}.getAttribute('aria-valuenow') === String(${width})`), 'the grip reports the width');
        }
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Rename in the artboard menu brings its title into view at the same zoom and edits it there', T, async () => {
      const { root, url } = await ctx.openNew('menu-rename-board');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const title = `document.querySelector('[data-board-title="Main.dc.html"]')`;
      const input = `${title}.querySelector('input[aria-label="Artboard name"]')`;
      const renameItem = `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.trim() === 'Rename')`;
      try {
        assert.ok(await page.waitFor('window.__openArtifactsCanvas?.()', 10000), 'the canvas camera is not exposed');
        await clickOn(page, title, 'the artboard title');
        // Zoom in low on the canvas, above the foot toolbar, so the title goes up off the screen.
        const low = await page.evaluate('innerHeight - 100');
        for (let i = 0; i < 6; i++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: low, deltaX: 0, deltaY: -60, modifiers: 2 });
        assert.ok(await page.waitFor(`${title}.getBoundingClientRect().bottom < 0`, 5000), 'the title scrolled off the top');
        const zoom = await page.evaluate('window.__openArtifactsCanvas().zoom');
        await page.rightClick(720, 600);
        assert.ok(await page.waitFor(renameItem, 5000), 'the artboard menu offers Rename');
        await clickOn(page, renameItem, 'Rename');
        assert.ok(await page.waitFor(`${input} === document.activeElement && ${title}.getBoundingClientRect().top > 56`, 5000), 'the title came into view with its name field focused');
        // The glide frames the rect the camera shows and takes its zoom back from that rect: the last digit may round.
        const revealed = await page.evaluate('window.__openArtifactsCanvas().zoom');
        assert.ok(Math.abs(revealed - zoom) < 1e-9 * zoom, `revealing the title changed the zoom from ${zoom} to ${revealed}`);
        await page.type('Home screen');
        await page.press('Enter');
        assert.ok(await until(() => canvasOf(root).boards['Main.dc.html'].title === 'Home screen'), 'the new name was not saved');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a locked artboard: locked: true in canvas.json, the arrows and Delete leave it, the outline unlocks it', T, async () => {
      const { root, url } = await ctx.openNew('lock-board');
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: textIn('Smoke canvas'), settle: 800 });
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      const main = () => canvasOf(root).boards['Main.dc.html'];
      try {
        await clickOn(page, `document.querySelector('[data-board-title="Main.dc.html"]')`, 'the artboard title');
        await page.press('l', mod);
        assert.ok(await until(() => main()?.locked === true, 10000), `canvas.json board: ${JSON.stringify(main())}`);
        assert.ok(await page.waitFor(`document.querySelector('[data-board-title="Main.dc.html"] [data-board-locked]')`), 'the title shows the lock');

        await page.press('ArrowRight');
        await page.press('Delete');
        assert.ok(await page.waitFor(textIn('Locked: unlock first.'), 5000), 'the artboard says it is locked');
        assert.deepEqual([main()?.x, main()?.y], [0, 0], 'the locked artboard moved or went away');

        await page.rightClick(...await page.evaluate(`(() => { const r = document.querySelector('[data-board-title="Main.dc.html"]').getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; })()`));
        assert.ok(await page.waitFor(`[...document.querySelectorAll('[role=menuitem]')].some(item => item.textContent.trim().startsWith('Unlock'))`), 'the menu offers Unlock');
        await page.press('Escape');

        await clickOn(page, buttonNamed('Show the properties panel'));
        await clickOn(page, buttonNamed('Unlock Main'), 'the outline’s unlock button');
        assert.ok(await until(() => main() && !('locked' in main()), 10000), `unlocking left the key: ${JSON.stringify(main())}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('an unreadable canvas.json is shown as such, and left as it is', T, async () => {
      const broken = (ctx_, root) => {
        copyFixture('design', root);
        fs.writeFileSync(path.join(root, 'project', 'canvas.json'), '{"v":3, "boards": {');
      };
      const root = path.join(tmpDir('design-unreadable'), 'artifact');
      fs.mkdirSync(root);
      broken(ctx, root);
      const out = await ctx.cli.json(['open', root, '--type', 'design', '--json']);
      const page = await (await ctx.browser()).load(new URL('index.html', out.url).href, { ready: textIn('could not be read'), settle: 1500, ignore: [/canvas\.json/i] });
      try {
        assert.ok(await page.waitFor(textIn('The editor will not change it until it is fixed.'), 5000), 'no banner for the unreadable canvas.json');
        const waiting = await startWait(ctx, root, 45);
        try {
          await clickOn(page, buttonNamed('Ask agent to fix'));
          const answer = await waiting.done;
          assert.equal(answer.code, 0);
          assert.match(answer.stdout, /Fix project\/canvas\.json/);
        } finally { waiting.child.kill('SIGTERM'); }
        assert.equal(fs.readFileSync(path.join(root, 'project', 'canvas.json'), 'utf8'), '{"v":3, "boards": {', 'the editor rewrote a canvas.json it could not read');
      } finally {
        await page.close();
      }
    });

    it('⇧G and Show grids in the zoom menu show the grid of every artboard at once, and write nothing', T, async () => {
      const { root, url } = await ctx.openNew('show-grids', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        const main = index.boards['Main.dc.html'];
        // One with a grid of its own that is turned off, and two with none.
        Object.assign(main, { x: 0, y: 0, w: 1280, h: 800, guides: [{ kind: 'rows', count: 6, gutter: 16, hidden: true }] });
        const html = fs.readFileSync(path.join(root, BOARD), 'utf8');
        for (const [name, w, x] of [['Tablet', 768, 1360], ['Phone', 390, 2210]]) {
          fs.writeFileSync(path.join(root, 'project', `${name}.dc.html`), html);
          index.boards[`${name}.dc.html`] = { x, y: 0, w, h: 800, title: name };
          index.order?.push(`${name}.dc.html`);
        }
        fs.writeFileSync(path.join(root, 'project', 'canvas.json'), JSON.stringify(index, null, 2));
      });
      const page = await (await ctx.browser()).load(new URL('index.html', url).href, { ready: `document.querySelectorAll('[data-board-title]').length >= 3`, settle: 1200 });
      const file = () => fs.readFileSync(path.join(root, 'project', 'canvas.json'), 'utf8');
      const drawn = board => `document.querySelector('[data-board-chrome="${board}.dc.html"] [data-layout-guide]')?.dataset.layoutGuide ?? ''`;
      const all = `[${['Main', 'Tablet', 'Phone'].map(drawn).join()}].join()`;
      try {
        const before = file();
        assert.equal(await page.evaluate(all), ',,');
        await shots(page, 'grids-before.png');
        await page.press('g', { shift: true });
        assert.ok(await page.waitFor(`${all} === 'rows,columns,columns'`, 5000), await page.evaluate(all));
        // Each over its own artboard and no further, at this zoom and at the next.
        const over = `[...document.querySelectorAll('[data-board-chrome]')].map(el => { const a = el.getBoundingClientRect(), b = el.querySelector('[data-layout-guide]').parentElement.getBoundingClientRect(); return Math.max(Math.abs(a.left - b.left), Math.abs(a.right - b.right), Math.abs(a.bottom - b.bottom)) < 1.5; }).join()`;
        assert.equal(await page.evaluate(over), 'true,true,true');
        await shots(page, 'grids-after.png');
        await page.press('g', { shift: true });
        assert.ok(await page.waitFor(`${all} === ',,'`, 5000));
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => /^Zoom \\d+%$/.test(b.getAttribute('aria-label') ?? ''))`, 'the zoom menu');
        const item = `[...document.querySelectorAll('[role^=menuitem]')].find(el => el.textContent.includes('Show grids'))`;
        assert.ok(await page.waitFor(item, 5000));
        await new Promise(done => setTimeout(done, 400));
        await shots(page, 'grids-menu.png');
        await clickOn(page, item, 'Show grids');
        assert.ok(await page.waitFor(`${all} === 'rows,columns,columns'`, 5000));
        await new Promise(done => setTimeout(done, 1500));
        assert.equal(file(), before, 'the canvas file is as it was');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Copy as SVG and Copy as PNG draw an element’s outline, and leave the page as it was', T, async () => {
      const { root, url } = await ctx.openNew('copy-outline', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width:400px;height:300px;background:#fff7d6;position:relative">
          <div class="ring" style="position:absolute;left:100px;top:100px;width:100px;height:60px;background:#ffffff;outline:4px dashed rgb(200, 20, 50);outline-offset:2px"></div></div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const editor = new URL('index.html', url);
      const ring = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('.ring')`;
      const page = await (await ctx.browser()).load(editor.href, { ready: ring, settle: 800 });
      const source = fs.readFileSync(path.join(root, BOARD), 'utf8');
      const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
      // The copied PNG's size, and whether the outline's band above the box (at 1×, y 0 to 4) has red in it.
      const copiedPng = () => page.evaluate(`(async () => {
        const [item] = await navigator.clipboard.read();
        const image = await createImageBitmap(await item.getType('image/png'));
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
        g.drawImage(image, 0, 0);
        const band = g.getImageData(0, 2, image.width, 4).data;
        let red = false;
        for (let i = 0; i < band.length; i += 4) if (band[i] > 150 && band[i + 1] < 90 && band[i + 2] < 110 && band[i + 3] > 200) red = true;
        const middle = [...g.getImageData(image.width / 2, image.height / 2, 1, 1).data].slice(0, 3);
        return { width: image.width, height: image.height, red, middle };
      })()`);
      try {
        await page.cdp('Browser.grantPermissions', { origin: editor.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        const at = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect();
          const box = ${ring}.getBoundingClientRect();
          const zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        await page.click(...at);
        await page.rightClick(...at);
        await clickOn(page, `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.startsWith('Copy as SVG') && item.getAttribute('aria-disabled') !== 'true')`, 'Copy as SVG');
        assert.ok(await page.waitFor(textIn('Copied as SVG'), 20000), 'the SVG copy finished');
        const svg = await page.evaluate('navigator.clipboard.readText()');
        // The box is 100 × 60; the outline reaches 4 + 2 px past it on each side, and is drawn centred 4 px out.
        assert.match(svg, /^<svg[^>]* width="112" height="72"/, svg.slice(0, 300));
        const rect = /<rect[^>]*stroke="rgb\(200, 20, 50\)"[^>]*>/.exec(svg)?.[0];
        assert.ok(rect, `no outline rect in ${svg.slice(0, 2000)}`);
        assert.match(rect, /width="108"/);
        assert.match(rect, /height="68"/);
        assert.match(rect, /stroke-width="4"/);
        assert.match(rect, /stroke-dasharray="8 4"/);
        assert.doesNotMatch(svg, /oa-capture-outline-/, 'the outline’s lent id stays out of the copy');
        assert.equal(await page.evaluate(`${ring}.hasAttribute('id')`), false, 'the lent id is taken back from the page');

        await page.press('c', { ...mod, shift: true });
        assert.ok(await page.waitFor(textIn('Copied as PNG'), 20000), 'the PNG copy finished');
        const drawn = await copiedPng();
        assert.deepEqual(drawn, { width: 224, height: 144, red: true, middle: [255, 255, 255] }, 'shapes drawing: the PNG holds the outline');

        // A page with a CSS mask is drawn by the browser instead; that drawing makes room for the outline too.
        await page.evaluate(`(() => {
          const doc = document.querySelector('iframe[data-board="Main.dc.html"]').contentDocument;
          doc.head.append(Object.assign(doc.createElement('style'), { textContent: '.unused { mask: none }' }));
          // Note whether a picture drawn by the browser (a <foreignObject>) is loaded.
          const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
          window.paintedByBrowser = false;
          Object.defineProperty(HTMLImageElement.prototype, 'src', {
            ...src,
            set(value) { if (String(value).includes('foreignObject')) window.paintedByBrowser = true; src.set.call(this, value); },
          });
        })()`);
        await page.evaluate('navigator.clipboard.writeText("before")');
        await page.press('c', { ...mod, shift: true });
        assert.ok(await until(async () => (await page.evaluate('navigator.clipboard.read().then(items => items[0].types.join())')) === 'image/png', 20000), 'the second PNG copy finished');
        const painted = await copiedPng();
        assert.equal(await page.evaluate('window.paintedByBrowser'), true, 'the browser drew the second copy');
        assert.deepEqual(painted, { width: 224, height: 144, red: true, middle: [255, 255, 255] }, 'browser drawing: the PNG holds the outline');
        assert.equal(fs.readFileSync(path.join(root, BOARD), 'utf8'), source, 'copying left the artboard file alone');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Download as SVG: the whole artboard at its size, an element as it stands, and a copy meanwhile leaves the page as it was', T, async () => {
      const { root, url } = await ctx.openNew('download-svg', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        fs.writeFileSync(path.join(root, 'project', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle fill="rgb(0, 200, 0)" cx="10" cy="10" r="10"/></svg>');
        // All of it is out of the page's flow, so its body has no height; the ground is the page's.
        const template = `<x-dc><helmet><style>@font-face{font-family:Block;src:url(fonts/Block.ttf)}html{background:rgb(255, 247, 214)}body{margin:8px}</style></helmet>
          <div class="tilted" data-label="Tilted card" style="position:absolute;left:100px;top:100px;width:200px;height:120px;transform:rotate(10deg);background:rgb(200, 20, 50);font-family:Block">
          <img src="dot.svg" alt="" style="width:20px;height:20px"></div></x-dc>`;
        const source = fs.readFileSync(file, 'utf8');
        const written = template => source.replace(/<x-dc>[\s\S]*?<\/x-dc>/, template);
        fs.writeFileSync(file, written(template));
        // One whose ground is the body's, with little in it, and a picture named inside a drawing of its own.
        const index = canvasOf(root);
        const { x, y, w, h } = index.boards['Main.dc.html'];
        index.boards['Short.dc.html'] = { x: x + w + 80, y, w, h, title: 'Short' };
        index.order?.push('Short.dc.html');
        fs.writeFileSync(path.join(root, 'project', 'canvas.json'), JSON.stringify(index, null, 2));
        fs.writeFileSync(path.join(root, 'project', 'Short.dc.html'), written('<x-dc><helmet><style>body{margin:0;overflow:hidden;background:linear-gradient(rgb(1, 2, 3) 50%, rgb(4, 50, 6) 50%)}</style></helmet><div style="position:absolute;left:0;top:0"><div style="position:absolute;left:300px;top:300px;width:50px;height:50px;background:rgb(200, 0, 200)"></div></div><svg width="40" height="40" style="display:block"><image href="dot.svg" width="40" height="40"></image></svg></x-dc>'));
      });
      const board = JSON.parse(fs.readFileSync(path.join(root, 'project', 'canvas.json'), 'utf8')).boards['Main.dc.html'];
      const editor = new URL('index.html', url);
      const card = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument?.querySelector('.tilted')`;
      const browser = await ctx.browser();
      const page = await browser.load(editor.href, { ready: card, settle: 800, ignore: [/Block\.ttf/] });
      const item = words => `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.startsWith(${JSON.stringify(words)}) && el.getAttribute('aria-disabled') !== 'true')`;
      const saved = async name => {
        const file = path.join(ctx.downloads, name);
        assert.ok(await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 20000), `${name} is saved: ${fs.existsSync(ctx.downloads) && fs.readdirSync(ctx.downloads)}`);
        return fs.readFileSync(file, 'utf8');
      };
      try {
        await page.cdp('Browser.grantPermissions', { origin: editor.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        const at = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[data-board="Main.dc.html"]');
          const rect = frame.getBoundingClientRect(), box = ${card}.getBoundingClientRect(), zoom = rect.width / frame.offsetWidth;
          return [rect.left + (box.left + box.width / 2) * zoom, rect.top + (box.top + box.height / 2) * zoom];
        })()`);
        // Reading the picture takes a while, so the copy is still drawing when the download is asked for.
        await page.evaluate(`(() => { const real = window.fetch; window.fetch = async (...args) => { if (String(args[0]?.url ?? args[0]).includes('dot.svg')) await new Promise(done => setTimeout(done, 1500)); return real(...args); }; })()`);
        const style = await page.evaluate(`${card}.getAttribute('style')`);
        await page.click(...at);
        for (const words of ['Copy as SVG', 'Download as SVG']) {
          await page.rightClick(...at);
          await clickOn(page, item(words), words);
        }
        const element = await saved('Tilted card.svg');
        assert.match(element, /^<svg[^>]* width="200" height="120"/, element.slice(0, 300));
        assert.match(element, /href="data:image\/svg/, 'its picture is in the file');
        assert.doesNotMatch(element, /127\.0\.0\.1|localhost/, 'no address of this computer');
        assert.ok(await page.waitFor(textIn('Copied as SVG'), 20000));
        assert.equal(await page.evaluate(`${card}.getAttribute('style')`), style, 'the page is as it was');

        /** The colours of a saved artboard at some points, as a browser shows the file. */
        const colours = (text, points) => page.evaluate(`(async () => {
          const image = new Image();
          image.src = URL.createObjectURL(new Blob([${JSON.stringify(text)}], { type: 'image/svg+xml' }));
          await image.decode();
          const g = new OffscreenCanvas(${board.w}, ${board.h}).getContext('2d');
          g.drawImage(image, 0, 0);
          return ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].join());
        })()`);
        const download = async (name, title) => {
          await clickOn(page, `document.querySelector('[data-board-title="${name}.dc.html"]')`, 'the artboard');
          await page.rightClick(...await page.evaluate(`(() => { const r = document.querySelector('[data-board-title="${name}.dc.html"]').getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; })()`));
          await clickOn(page, item('Download as SVG'), 'Download as SVG');
          const text = await saved(`${title}.svg`);
          assert.ok(text.startsWith('<svg') && text.slice(0, 400).includes(` width="${board.w}" height="${board.h}"`), text.slice(0, 400));
          assert.doesNotMatch(text, /127\.0\.0\.1|localhost/);
          return text;
        };
        const styles = () => page.evaluate(`[...document.querySelectorAll('iframe[data-board]')].map(f => [f.contentDocument.documentElement, f.contentDocument.body].map(el => el.getAttribute('style'))).join('|')`);
        const was = await styles();
        assert.deepEqual(await colours(await download('Main', board.title || 'Main'), [[board.w - 3, board.h - 3], [200, 200]]), ['255,247,214,255', '200,20,50,255'], 'the page’s ground to its last corner, and the card on it');
        assert.deepEqual(await colours(await download('Short', 'Short'), [[board.w - 3, 3], [board.w - 3, board.h - 3], [20, 20], [320, 320]]), ['1,2,3,255', '4,50,6,255', '0,200,0,255', '200,0,200,255'], 'the body’s ground too, a gradient down the artboard, the picture of a drawing and a layer the body does not clip');
        assert.equal(await styles(), was, 'the artboards are as they were');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('Copy as SVG says when a picture is left out, and keeps what the page styled while it was drawn', T, async () => {
      const { root, url } = await ctx.openNew('copy-lost-picture', (_ctx, root) => {
        copyFixture('design', root);
        const file = path.join(root, BOARD);
        fs.writeFileSync(path.join(root, 'project', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle fill="rgb(0, 200, 0)" cx="10" cy="10" r="10"/></svg>');
        const template = `<x-dc><helmet><style>body{margin:0;background:rgb(255, 247, 214)}</style></helmet>
          <div class="card" style="width:200px;height:120px;background:rgb(200, 20, 50)"><img src="dot.svg" alt="" style="width:20px;height:20px"></div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const editor = new URL('index.html', url);
      const doc = `document.querySelector('iframe[data-board="Main.dc.html"]')?.contentDocument`;
      const page = await (await ctx.browser()).load(editor.href, { ready: `${doc}?.querySelector('.card')`, settle: 800 });
      const title = `document.querySelector('[data-board-title="Main.dc.html"]')`;
      const copy = async () => {
        await clickOn(page, title, 'the artboard');
        await page.rightClick(...await page.evaluate(`(() => { const r = ${title}.getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; })()`));
        await clickOn(page, `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.startsWith('Copy as SVG') && el.getAttribute('aria-disabled') !== 'true')`, 'Copy as SVG');
      };
      const styles = () => page.evaluate(`[${doc}.documentElement, ${doc}.body].map(el => el.getAttribute('style'))`);
      const leftOut = textIn('A picture could not be read and is left out.');
      try {
        await page.cdp('Browser.grantPermissions', { origin: editor.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        // The page's own reads of the picture wait for `window.answer`, then give it or fail.
        await page.evaluate(`(() => {
          const real = window.fetch;
          window.asked = 0;
          window.fetch = async (...args) => {
            if (!String(args[0]?.url ?? args[0]).includes('dot.svg')) return real(...args);
            window.asked++;
            const readable = await new Promise(answer => { window.answer = answer; });
            return readable ? real(...args) : new Response('', { status: 404 });
          };
          const { documentElement: root, body } = ${doc};
          root.style.cssText = 'min-height: 10px; color: rgb(1, 1, 1)';
          body.style.cssText = 'overflow: hidden';
        })()`);
        const was = await styles();

        await copy();
        assert.ok(await page.waitFor('window.asked === 1', 20000), 'the picture is being read');
        assert.notDeepEqual(await styles(), was, 'the page is styled for the drawing meanwhile');
        await page.evaluate('window.answer(true)');
        assert.ok(await page.waitFor(textIn('Copied as SVG'), 20000), 'the whole copy finished');
        assert.equal(await page.evaluate(leftOut), false, 'nothing is missing from it');
        assert.deepEqual(await styles(), was, 'the page is as it was');
        assert.ok(await page.waitFor(`!${textIn('Copied as SVG')}`, 20000), 'the notice went');

        await copy();
        assert.ok(await page.waitFor('window.asked === 2', 20000), 'the picture is being read again');
        // The page restyles itself while the drawing waits: things the drawing leaves alone, and one it sets.
        await page.evaluate(`(() => {
          const { documentElement: root, body } = ${doc};
          root.style.setProperty('--accent', 'red');
          root.style.color = 'rgb(2, 2, 2)';
          body.style.background = 'rgb(9, 9, 9)';
          window.answer(false);
        })()`);
        assert.ok(await page.waitFor(textIn('Copied as SVG'), 20000), 'the second copy finished');
        assert.equal(await page.evaluate(leftOut), true, 'the notice says a picture is missing');
        assert.match(await page.evaluate('navigator.clipboard.readText()'), /^<svg[\s\S]*rgb\(200, 20, 50\)/, 'the rest is on the clipboard');
        assert.deepEqual(await page.evaluate(`(() => {
          const { documentElement: { style: root }, body: { style: body } } = ${doc};
          return { accent: root.getPropertyValue('--accent'), color: root.color, minHeight: root.minHeight, rootGround: root.backgroundColor, rootOverflow: root.overflow, ground: body.backgroundColor, overflow: body.overflow };
        })()`), { accent: 'red', color: 'rgb(2, 2, 2)', minHeight: '10px', rootGround: '', rootOverflow: '', ground: 'rgb(9, 9, 9)', overflow: 'hidden' }, 'the page keeps its own style and what it changed, and none of the drawing’s');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    // The width and height of the JPEG that starts at `at`, from its start-of-frame marker.
    const jpegSize = (bytes, at) => {
      at += 2;
      while (at < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2)) at += bytes[at] === 0xff ? 2 + bytes.readUInt16BE(at + 2) : 1;
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    };
    const tooLarge = [
      { label: 'JPEG 2×', file: 'Huge@2x.jpg', item: `[...document.querySelectorAll('[role=menuitem]')].filter(item => item.textContent.includes('Selected artboard, 2×'))[1]`, size: bytes => jpegSize(bytes, 0) },
      {
        label: 'PDF', file: 'Huge.pdf', item: `[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent === 'Selected artboard')`,
        // The page picture's size as the PDF states it must be the size of the JPEG it holds.
        size: bytes => {
          const text = bytes.toString('latin1');
          const stated = [Number(/\/Width (\d+)/.exec(text)?.[1]), Number(/\/Height (\d+)/.exec(text)?.[1])];
          const drawn = jpegSize(bytes, text.indexOf('\xff\xd8\xff'));
          assert.deepEqual(stated, drawn, 'the PDF states the size its picture was drawn at');
          return drawn;
        },
      },
    ];
    for (const format of tooLarge) it(`a ${format.label} export larger than the browser will draw is saved smaller, and says so`, T, async () => {
      const { url } = await ctx.openNew('export-smaller', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        Object.assign(index.boards['Main.dc.html'], { title: 'Huge', w: 4200, h: 4200 });
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
        const file = path.join(root, BOARD);
        const template = '<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width:4200px;height:4200px;background:rgb(30, 140, 60)"></div></x-dc>';
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const browser = await ctx.browser();
      const dir = ctx.downloads;
      fs.mkdirSync(dir, { recursive: true });
      await browser.downloadsTo(dir);
      const file = path.join(dir, format.file);
      fs.rmSync(file, { force: true });
      const page = await browser.load(new URL('index.html', url).href, { ready: `document.querySelector('[data-board-title="Main.dc.html"]')`, settle: 800 });
      try {
        // A browser that will not make a canvas past 8192 × 8192: its canvas comes back empty.
        await page.evaluate(`(() => {
          const toBlob = HTMLCanvasElement.prototype.toBlob;
          window.refusedCanvases = 0;
          HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
            if (this.width * this.height <= 8192 * 8192) return toBlob.call(this, callback, ...rest);
            window.refusedCanvases++;
            setTimeout(() => callback(null));
          };
        })()`);
        await clickOn(page, titleAction('Main.dc.html', 'expand'), 'Open full window');
        assert.ok(await page.waitFor(buttonNamed('Back to canvas')), 'the focused view opened');
        await clickOn(page, buttonNamed('Export'));
        assert.ok(await page.waitFor(`${format.item} && ${format.item}.getAttribute('aria-disabled') !== 'true'`), `${format.label} is offered`);
        await clickOn(page, format.item, format.label);
        assert.ok(await page.waitFor(textIn(`Saved “${format.file}” smaller than the size asked for: this browser can’t draw it that large.`), 60000), 'the export says it came out smaller');
        assert.ok(await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 30000), `the ${format.label} was saved`);
        assert.equal(await page.evaluate('window.refusedCanvases'), 1, 'one empty canvas, then a smaller one');
        const size = format.size(fs.readFileSync(file));
        assert.ok(size[0] < 8400 && size[0] > 8000 && size[0] * size[1] <= 8192 * 8192, `drawn at ${size.join(' × ')}`);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('keeps a dragged comment on its container and records which elements it covered', T, async () => {
      const source = fs.readFileSync(path.join(fixtures, 'design', BOARD), 'utf8').replace(/<div style="[\s\S]*?<\/div>/, `
        <section id="card" style="position:absolute;left:80px;top:110px;width:330px;height:210px;background:#e7eef8">
          <h2 style="position:absolute;left:22px;top:18px;margin:0">Quarterly plan</h2>
          <p style="position:absolute;left:22px;top:65px;margin:0">Review the milestones</p>
        </section>`);
      const { root, url } = await ctx.openNew('comment-area', (_ctx, dir) => {
        copyFixture('design', dir);
        fs.writeFileSync(path.join(dir, BOARD), source);
      });
      const editor = 'document.querySelector(\'iframe[name="open-artifacts-shell"]\')';
      const board = `${editor}?.contentDocument?.querySelector('iframe[data-board="Main.dc.html"]')`;
      const layer = `${editor}.contentDocument.querySelector('[data-comment-layer]')?.shadowRoot`;
      const page = await (await ctx.browser()).load(url, { ready: `${board}?.contentDocument?.querySelector('#card')` });
      // Both measurements use the artboard's pixels, independent of the canvas camera.
      const geometry = `(() => {
        const f = ${board}, outer = ${editor}.getBoundingClientRect(), frame = f.getBoundingClientRect();
        const box = f.contentDocument.querySelector('#card').getBoundingClientRect(), z = frame.width / f.offsetWidth;
        const target = ${editor}.contentDocument.querySelector('[data-comment-target]')?.getBoundingClientRect();
        return { start: [outer.x + frame.x + (box.x + 8) * z, outer.y + frame.y + (box.y + 8) * z],
          end: [outer.x + frame.x + (box.x + 210) * z, outer.y + frame.y + (box.y + 108) * z],
          dx: target ? (target.x - frame.x) / z - box.x : null, width: target ? target.width / z : null, cardWidth: box.width };
      })()`;
      try {
        await page.evaluate("document.querySelector('button[aria-label=Comments]').click()");
        assert.ok(await page.waitFor(`${editor}.contentDocument.querySelector('[data-comment-capture]')`));
        const { start, end } = await page.evaluate(geometry);
        await page.dragMouse(start, end);
        assert.ok(await page.waitFor(`${layer}?.querySelector('textarea')`));
        await page.type('Review the heading and the milestones');
        await page.press('Enter');
        const file = path.join(root, 'comments.json');
        assert.ok(await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Review the heading'), 10000));
        const thread = JSON.parse(fs.readFileSync(file, 'utf8')).threads[0];
        assert.match(thread.detail ?? '', /Quarterly plan/);
        assert.match(thread.detail ?? '', /Review the milestones/);
        const listed = await ctx.cli.json(['comments', root, '--json']);
        assert.equal(listed.threads[0].detail, thread.detail, 'the agent can read the same snapshot');
        assert.match(thread.detail, /Main\.dc\.html#\d+:/);
        assert.ok(await page.waitFor(`${geometry}.width > 195`));
        fs.writeFileSync(path.join(root, BOARD), source.replace('left:80px', 'left:250px').replace('width:330px', 'width:495px').replace('Quarterly plan', 'Updated plan'));
        assert.ok(await page.waitFor(`${geometry}.cardWidth === 495`, 10000), 'the artboard applied the new layout');
        const followsCard = `Math.abs(${geometry}.dx - 12) < 3 && Math.abs(${geometry}.width - 303) < 4`;
        assert.ok(await page.waitFor(followsCard), 'the open region follows the moved and resized container');
        // The page before the reload already shows the new heading (it applied the write): wait for the new page's.
        await page.evaluate('window.beforeReload = true');
        await page.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await page.waitFor(`!window.beforeReload && ${board}?.contentDocument?.querySelector('h2')?.textContent === 'Updated plan'`));
        const pin = `${layer}?.querySelector('[data-comment-pin]')`;
        if (!await page.evaluate(`Boolean(${pin})`)) await page.evaluate("document.querySelector('button[aria-label=Comments]').click()");
        assert.ok(await page.waitFor(pin));
        await page.evaluate(`(${pin}).click()`);
        assert.ok(await page.waitFor(followsCard), 'reopening the saved thread restores the live region');
        assert.equal((await ctx.cli.json(['comments', root, '--json'])).threads[0].detail, thread.detail);
      } finally { await page.close(); }
    });

    it('lazily assigns and copies element IDs and standalone links, handles reload with #page=, duplicate, HTML embed notes, multi-selection, and invalid hashes', T, async () => {
      const embedId = 'n_html01embed0000000000000000001';
      const { root, url } = await ctx.openNew('design-lazy-copy-id', (_ctx, root) => {
        copyFixture('design', root);
        const index = canvasOf(root);
        index.pages = [{ id: 'first', name: 'First page' }, { id: 'review', name: 'Review page' }];
        index.boards['Main.dc.html'].page = 'review';
        index.notes[embedId] = { x: 40, y: 620, w: 320, h: 140, kind: 'html', page: 'review', html: '<p>Embed note</p>' };
        fs.writeFileSync(path.join(root, 'project/canvas.json'), JSON.stringify(index));
        const file = path.join(root, BOARD);
        const template = `<x-dc><helmet><style>body{margin:0}</style></helmet><div style="width:880px;height:560px;position:relative;padding:40px"><h1 style="margin:0">Smoke canvas</h1><div id="box" style="position:absolute;left:40px;top:140px;width:120px;height:60px;background:#3b82f6">Card</div></div></x-dc>`;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<x-dc>[\s\S]*?<\/x-dc>/, template));
      });
      const browser = await ctx.browser();
      const standalone = new URL('index.html', url);
      standalone.searchParams.set('open_artifacts_engine', 'off');
      const menuRow = label => `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
      const elementPoint = (page, selector) => page.evaluate(`(() => {
        const board = document.querySelector('iframe[data-board="Main.dc.html"]');
        const target = board?.contentDocument?.querySelector(${JSON.stringify(selector)});
        if (!board || !target) return null;
        const r = board.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        const zoom = r.width / board.offsetWidth;
        return [r.left + (box.left + Math.min(box.width / 2, 100)) * zoom, r.top + (box.top + box.height / 2) * zoom];
      })()`);

      // Switch to Review page and lazily copy link + ID on static <h1> without pre-authored data-oa-selection-id.
      const page = await browser.load(`${standalone.href}#page=review`, { ready: textIn('Smoke canvas'), settle: 800 });
      let copiedUrl = '';
      let elementId = '';
      try {
        await page.cdp('Browser.grantPermissions', { origin: standalone.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        const pt = await elementPoint(page, 'h1');
        assert.ok(pt, 'found static heading');
        await page.click(...pt);
        assert.ok(await page.waitFor("document.querySelector('[data-element-selection]')", 5000));
        await page.rightClick(...pt);
        assert.ok(await page.waitFor(menuRow('Copy link to selection'), 5000), 'standalone menu offers Copy link to selection');
        assert.ok(await page.waitFor(menuRow('Copy ID'), 5000), 'standalone menu offers Copy ID');
        await clickOn(page, menuRow('Copy link to selection'), 'Copy link to selection');
        assert.ok(await until(() => page.evaluate(`navigator.clipboard.readText().then(t => /#element=e_[0-9a-f]{32}$/.test(t), () => false)`).catch(() => false), 5000));
        copiedUrl = await page.evaluate('navigator.clipboard.readText()');
        elementId = new URL(copiedUrl).hash.slice('#element='.length);
        assert.ok(await until(() => fs.readFileSync(path.join(root, BOARD), 'utf8').includes(`data-oa-selection-id="${elementId}"`), 8000), 'persisted lazy data-oa-selection-id to disk');

        await page.rightClick(...pt);
        await clickOn(page, menuRow('Copy ID'), 'Copy ID');
        assert.ok(await until(() => page.evaluate(`navigator.clipboard.readText().then(t => t === ${JSON.stringify(elementId)}, () => false)`).catch(() => false), 5000));

        // Duplicate gets a distinct ID when copied.
        await page.rightClick(...pt);
        await clickOn(page, `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim().startsWith('Duplicate'))`, 'Duplicate');
        assert.ok(await until(() => (fs.readFileSync(path.join(root, BOARD), 'utf8').match(/<h1/g) ?? []).length === 2, 8000));
        assert.equal((fs.readFileSync(path.join(root, BOARD), 'utf8').match(/data-oa-selection-id=/g) ?? []).length, 1, 'duplicate strips original data-oa-selection-id');
        const h1Points = await page.evaluate(`(() => {
          const board = document.querySelector('iframe[data-board="Main.dc.html"]');
          const r = board.getBoundingClientRect();
          const zoom = r.width / board.offsetWidth;
          return [...board.contentDocument.querySelectorAll('h1')].map(el => {
            const box = el.getBoundingClientRect();
            return [r.left + (box.left + 40) * zoom, r.top + (box.top + box.height / 2) * zoom];
          });
        })()`);
        assert.equal(h1Points.length, 2);
        await page.click(...h1Points[1]);
        await page.rightClick(...h1Points[1]);
        await clickOn(page, menuRow('Copy ID'), 'Copy ID on duplicate');
        assert.ok(await until(() => page.evaluate(`navigator.clipboard.readText().then(t => /^e_[0-9a-f]{32}$/.test(t) && t !== ${JSON.stringify(elementId)}, () => false)`).catch(() => false), 5000));

        // Multi-selection hides Copy ID and Copy link to selection.
        const mod = { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' };
        await page.press('a', mod);
        assert.ok(await page.waitFor("document.querySelectorAll('[data-element-selection]').length >= 2", 5000));
        await page.rightClick(...pt);
        assert.ok(await page.waitFor(`document.querySelector('[role="menu"]')`, 5000));
        assert.equal(await page.evaluate(`Boolean(${menuRow('Copy ID')}) || Boolean(${menuRow('Copy link to selection')})`), false, 'multi-selection hides Copy ID and Copy link to selection');
        await page.press('Escape');

        // HTML embed note supports Copy ID and Copy link to selection.
        const embedPt = await page.evaluate(`(() => { const r = document.querySelector('[data-note="${embedId}"]').getBoundingClientRect(); return [r.left + 16, r.top + 16]; })()`);
        await page.click(...embedPt);
        await page.rightClick(...embedPt);
        assert.ok(await page.waitFor(menuRow('Copy ID'), 5000));
        await clickOn(page, menuRow('Copy ID'), 'Copy ID on HTML embed');
        assert.ok(await until(() => page.evaluate(`navigator.clipboard.readText().then(t => t === ${JSON.stringify(embedId)}, () => false)`).catch(() => false), 5000));
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }

      // Cold load the copied #element= URL (which coexists with &page=review) and reload.
      const linked = await browser.load(`${standalone.href}#element=${elementId}`, { ready: "document.querySelector('[data-element-selection]')", settle: 800 });
      try {
        assert.ok(await linked.waitFor(`location.hash.includes('element=${elementId}') && location.hash.includes('page=review')`, 5000), 'preserves #element= alongside #page=');
        await linked.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await linked.waitFor("document.querySelector('[data-element-selection]')", 8000), 'reselects element after reload with combined hash');
        assert.deepEqual(linked.problems, []);
      } finally { await linked.close(); }

      // Invalid/deleted #element= hash fails gracefully without mutating content.
      const beforeBoard = fs.readFileSync(path.join(root, BOARD), 'utf8');
      const invalid = await browser.load(`${standalone.href}#element=e_00000000000000000000000000000000&page=review`, { ready: textIn('Smoke canvas'), settle: 600 });
      try {
        assert.equal(await invalid.evaluate("document.querySelectorAll('[data-element-selection]').length"), 0);
        assert.equal(fs.readFileSync(path.join(root, BOARD), 'utf8'), beforeBoard);
        assert.deepEqual(invalid.problems, []);
      } finally { await invalid.close(); }
    });
  },
});
