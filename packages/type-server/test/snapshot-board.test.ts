/**
 * The `snapshot` action's `board`: one artboard of a design alone. The link the camera opens is checked against the
 * editor's own reading of it (place-link.ts); the arguments are checked before any browser; with a Chrome on this
 * computer, a stand-in editor page that draws the artboard only for that link shows the picture is its rect alone.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { normalizeCanvas } from '@openartifactsai/design-core';
import { placeFromHash } from '../../design-editor/src/lib/place-link.ts';
import { createTypeServer, type TypeServer } from '../src/index.ts';
import { boardShotOf } from '../src/snapshot-board.ts';
import { findChrome } from '../src/snapshot.ts';

const board = (x: number, page = 'p1') => ({ x, y: 0, w: 300, h: 200, page });
const CANVAS = {
  v: 3,
  pages: [{ id: 'p1', name: 'Page 1' }, { id: 'p2', name: 'Review' }],
  boards: { 'Main.dc.html': board(0), 'screens/Checkout.dc.html': board(400, 'p2'), 'Other.html': board(800) },
  order: ['Main.dc.html', 'screens/Checkout.dc.html', 'Other.html'],
};
const text = (canvas: unknown = CANVAS): string => JSON.stringify(canvas);

describe('snapshot board: the artboard and the link to it', () => {
  it('finds an artboard by its path under project/, without .dc.html, or with project/ in front', () => {
    for (const value of ['Main.dc.html', 'Main', 'project/Main.dc.html', './project/Main']) {
      assert.equal(boardShotOf(text(), value).board, 'Main.dc.html', value);
    }
    assert.equal(boardShotOf(text(), 'screens/Checkout.dc.html').board, 'screens/Checkout.dc.html');
    assert.equal(boardShotOf(text(), 'Other.html').board, 'Other.html');
  });

  it('gives the link the editor opens on that same artboard, on its own page', () => {
    const canvas = normalizeCanvas(CANVAS);
    for (const path of Object.keys(CANVAS.boards)) {
      const { hash, area } = boardShotOf(text(), path);
      assert.deepEqual(placeFromHash(hash, canvas), { kind: 'artboard', path }, hash);
      assert.ok(area.includes(JSON.stringify(path)), 'the area names the artboard');
    }
  });

  it('refuses an unknown artboard, naming the ones there are', () => {
    assert.throws(() => boardShotOf(text(), 'Nowhere.dc.html'), /no artboard "Nowhere\.dc\.html" in project\/canvas\.json\. Its artboards: Main\.dc\.html, screens\/Checkout\.dc\.html, Other\.html\./);
    assert.throws(() => boardShotOf(text({ v: 3, pages: [], boards: {}, order: [] }), 'Main.dc.html'), /has no artboards/);
    assert.throws(() => boardShotOf(null, 'Main.dc.html'), /no project\/canvas\.json yet/);
    assert.throws(() => boardShotOf('{ not json', 'Main.dc.html'), /does not parse/);
  });

  it('refuses a board that is not a path, and one whose link would fit another artboard too', () => {
    for (const value of [3, '', '   ', ['Main.dc.html'], 'x'.repeat(513)]) assert.throws(() => boardShotOf(text(), value), /board is the path of one artboard/, JSON.stringify(value).slice(0, 20));
    const twins = { ...CANVAS, boards: { 'Main.dc.html': board(0), 'main.dc.html': board(400) } };
    assert.throws(() => boardShotOf(text(twins), 'Main.dc.html'), /link name "main" also fits main\.dc\.html/);
    // The editor indeed opens nothing for it.
    assert.equal(placeFromHash('#artboard-main', normalizeCanvas(twins)), null);
  });
});

/** A stand-in Design editor: it draws the artboard (and a live board not yet placed) only for the link to Main. */
const EDITOR = `<!doctype html><title>Design</title><body style="margin:0;background:#fff">drawn
<script>
if (location.hash === '#artboard-main') {
  document.body.insertAdjacentHTML('beforeend',
    '<div data-board="Main.dc.html" data-live-board="" style="position:absolute;left:0;top:0;width:900px;height:900px;background:#00f"></div>' +
    '<div data-board="Main.dc.html" style="position:absolute;left:120px;top:60px;width:300px;height:200px;background:#f00"></div>');
}
</script></body>`;

describe('snapshot board: the action', () => {
  let dir: string;
  let server: TypeServer;
  let design: string;
  let page: string;
  let whiteboard: string;
  const secret = 'test-secret';
  const call = (root: string, args: Record<string, unknown>): Promise<Response> =>
    fetch(new URL('/__open-artifacts/actions/snapshot', page), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'x', root, args }),
    });

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-snapshot-board-'));
    const assets = join(dir, 'assets');
    for (const type of ['design', 'whiteboard']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), type === 'design' ? EDITOR : '<!doctype html><title>Board</title>');
    }
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, downloadsDir: join(dir, 'downloads'), types: ['design', 'whiteboard'] });
    await server.listen();
    design = join(dir, 'Shots');
    page = (await server.open({ root: design, type: 'design', title: 'Shots' })).url;
    const canvasFile = join(design, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(canvasFile, 'utf8')) as Record<string, unknown>;
    await writeFile(canvasFile, JSON.stringify({ ...canvas, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }));
    whiteboard = join(dir, 'Board');
    await server.open({ root: whiteboard, type: 'whiteboard', title: 'Board' });
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('lists board among the arguments, for a design', async () => {
    const listed = (await (await fetch(new URL('/__open-artifacts/actions', page), { headers: { authorization: `Bearer ${secret}` } })).json()) as {
      actions: { name: string; schema: { properties: Record<string, { type: string }> } }[];
    };
    const snapshot = listed.actions.find((action) => action.name === 'snapshot')!;
    assert.deepEqual(Object.keys(snapshot.schema.properties), ['width', 'height', 'board']);
    assert.equal(snapshot.schema.properties.board!.type, 'string');
  });

  it('refuses an unknown artboard, and board on another type, before looking for a browser', async () => {
    const before = process.env.OPEN_ARTIFACTS_CHROME;
    // No browser at all: what is refused is refused for its arguments, not for want of Chrome.
    process.env.OPEN_ARTIFACTS_CHROME = join(dir, 'no-such-chrome');
    try {
      const unknown = await call(design, { board: 'Nowhere.dc.html' });
      assert.equal(unknown.status, 400);
      const body = (await unknown.json()) as { code: string; message: string };
      assert.equal(body.code, 'invalid_argument');
      assert.equal(body.message, 'snapshot: no artboard "Nowhere.dc.html" in project/canvas.json. Its artboards: Main.dc.html.');
      const notPath = (await (await call(design, { board: 7 })).json()) as { code: string; message: string };
      assert.equal(notPath.code, 'invalid_argument');
      assert.match(notPath.message, /board is the path of one artboard/);
      const other = await call(whiteboard, { board: 'Main.dc.html' });
      assert.equal(other.status, 400);
      const refused = (await other.json()) as { code: string; message: string };
      assert.equal(refused.code, 'invalid_argument');
      assert.match(refused.message, /board names an artboard of a design, and .* is a whiteboard\. Leave board out\./);
      // A known artboard passes its check: then the missing browser is what stops it, as without board.
      const known = (await (await call(design, { board: 'Main' })).json()) as { code: string };
      assert.equal(known.code, 'unsupported');
    } finally {
      if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
      else process.env.OPEN_ARTIFACTS_CHROME = before;
    }
  });

  it('takes the artboard alone, at its drawn size; without board, the whole viewport as before', { skip: findChrome() ? false : 'no Chrome, Chromium or Edge on this computer' }, async () => {
    const res = await call(design, { width: 800, height: 600, board: 'Main.dc.html' });
    const shot = (await res.json()) as {
      image: string;
      board: string;
      width: number;
      height: number;
      clip: { x: number; y: number; width: number; height: number };
      viewport: { width: number; height: number };
    };
    assert.equal(res.status, 200, JSON.stringify(shot));
    assert.equal(shot.board, 'Main.dc.html');
    assert.deepEqual([shot.width, shot.height], [300, 200]);
    assert.deepEqual([shot.clip.width, shot.clip.height], [300, 200], 'the clip the picture was cut to');
    assert.deepEqual(shot.viewport, { width: 800, height: 600 });
    const png = await readFile(shot.image);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [300, 200], 'the PNG is the artboard’s rect');
    const whole = (await (await call(design, { width: 800, height: 600 })).json()) as { width: number; height: number; image: string; board?: string };
    assert.equal(whole.board, undefined);
    const wholePng = await readFile(whole.image);
    assert.deepEqual([wholePng.readUInt32BE(16), wholePng.readUInt32BE(20)], [800, 600]);
  });
});
