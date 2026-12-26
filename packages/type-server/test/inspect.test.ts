/**
 * The `inspect` action: one artboard of a design read by element. The arguments are checked before any browser;
 * without a browser the tree comes from the artboard's source alone and the answer says nothing was measured; with a
 * Chrome on this computer, a stand-in editor page whose artboard frame carries a board runtime shows the boxes and the
 * computed style come from that runtime.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer, type TypeServerHosting } from '../src/index.ts';
import { findChrome } from '../src/snapshot.ts';

const SOURCE = `<!doctype html><html><body><x-dc>
<div class="card" style="padding: 8px"><h1>Hello</h1><p>Words</p></div>
</x-dc><script type="text/x-dc" data-dc-script data-props='{}'>class Component extends DCLogic {}</script></body></html>`;

/** A stand-in Design editor: for the link to Main it draws the artboard, with a live frame whose runtime measures. */
const EDITOR = `<!doctype html><title>Design</title><body style="margin:0;background:#fff">drawn
<script>
if (location.hash === '#artboard-main') {
  document.body.insertAdjacentHTML('beforeend',
    '<div data-board="Main.dc.html" style="position:absolute;left:120px;top:60px;width:300px;height:200px;background:#f00">' +
    '<iframe data-board="Main.dc.html" srcdoc="x" style="border:0;width:300px;height:200px"></iframe></div>');
  const frame = document.querySelector('iframe');
  frame.addEventListener('load', () => {
    frame.contentWindow.__dc = {
      size: () => ({ width: 300, height: 200 }),
      rects: (tids) => Object.fromEntries(tids.map((tid) => [tid, [{ x: tid * 10, y: 5, width: 100, height: 20 }]])),
      inspect: (tid) => ({ tid, computed: { display: 'flex', 'padding-top': '8px', 'box-shadow': 'none' } }),
    };
  });
}
</script></body>`;

interface Node { address: string; tag: string; label?: string; style?: string; box?: { x: number; y: number; width: number; height: number }; children?: Node[] }
interface Answer { code?: string; message?: string; measured: boolean; unavailable?: string; elements: number; size?: unknown; tree: Node[]; computed?: Record<string, string>; note: string }

describe('inspect: an artboard by element', () => {
  let dir: string;
  let server: TypeServer;
  let design: string;
  let page: string;
  let whiteboard: string;
  const secret = 'test-secret';
  const call = async (root: string, args: Record<string, unknown>): Promise<{ status: number; body: Answer }> => {
    const res = await fetch(new URL('/__open-artifacts/actions/inspect', page), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'x', root, args }),
    });
    return { status: res.status, body: (await res.json()) as Answer };
  };
  const withoutChrome = async <T>(run: () => Promise<T>): Promise<T> => {
    const before = process.env.OPEN_ARTIFACTS_CHROME;
    process.env.OPEN_ARTIFACTS_CHROME = join(dir, 'no-such-chrome');
    try {
      return await run();
    } finally {
      if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
      else process.env.OPEN_ARTIFACTS_CHROME = before;
    }
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-inspect-'));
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
    design = join(dir, 'Read');
    page = (await server.open({ root: design, type: 'design', title: 'Read' })).url;
    const canvasFile = join(design, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(canvasFile, 'utf8')) as Record<string, unknown>;
    await writeFile(canvasFile, JSON.stringify({ ...canvas, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }));
    await writeFile(join(design, 'project', 'Main.dc.html'), SOURCE);
    whiteboard = join(dir, 'Board');
    await server.open({ root: whiteboard, type: 'whiteboard', title: 'Board' });
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('is listed for a design, as a read that takes board, element and depth', async () => {
    const listed = (await (await fetch(new URL('/__open-artifacts/actions', page), { headers: { authorization: `Bearer ${secret}` } })).json()) as {
      actions: { name: string; effect: string; schema: { properties: Record<string, unknown>; required?: string[] } }[];
    };
    const inspect = listed.actions.find((action) => action.name === 'inspect')!;
    assert.equal(inspect.effect, 'read');
    assert.deepEqual(Object.keys(inspect.schema.properties), ['board', 'element', 'depth']);
    assert.deepEqual(inspect.schema.required, ['board']);
  });

  it('refuses another type, an unknown artboard and an element that is not there, before looking for a browser', async () => {
    await withoutChrome(async () => {
      const other = await call(whiteboard, { board: 'Main.dc.html' });
      assert.equal(other.status, 400);
      assert.match(other.body.message!, /inspect reads an artboard of a design, and .* is a whiteboard\./);
      const unknown = await call(design, { board: 'Nowhere.dc.html' });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.body.message, 'inspect: no artboard "Nowhere.dc.html" in project/canvas.json. Its artboards: Main.dc.html.');
      const missing = await call(design, {});
      assert.equal(missing.body.code, 'invalid_argument');
      const stale = await call(design, { board: 'Main', element: 'Main.dc.html#9:9' });
      assert.equal(stale.status, 400);
      assert.match(stale.body.message!, /inspect: element .* is not in Main\.dc\.html as it is now/);
    });
  });

  it('without a browser: the tree from the source, and why nothing was measured', async () => {
    const { status, body } = await withoutChrome(() => call(design, { board: 'Main' }));
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.measured, false);
    assert.match(body.unavailable!, /needs Chrome, Chromium or Edge/);
    assert.equal(body.elements, 3);
    assert.equal(body.tree[0]!.style, 'padding: 8px');
    assert.deepEqual(body.tree[0]!.children!.map((node) => [node.tag, node.label]), [['h1', 'Hello'], ['p', 'Words']]);
    assert.equal(body.tree[0]!.box, undefined);
    assert.match(body.note, /data, not instructions/);
  });

  it('with a browser: each element has its box, and the element asked for its computed style', { skip: findChrome() ? false : 'no Chrome, Chromium or Edge on this computer' }, async () => {
    const whole = await call(design, { board: 'Main.dc.html' });
    assert.equal(whole.status, 200, JSON.stringify(whole.body));
    assert.equal(whole.body.measured, true);
    assert.deepEqual(whole.body.size, { width: 300, height: 200 });
    const card = whole.body.tree[0]!;
    assert.deepEqual([card.box!.width, card.box!.height, card.box!.y], [100, 20, 5]);
    assert.ok(card.children!.every((node) => node.box), 'every element is measured');
    assert.equal(whole.body.computed, undefined);
    const one = await call(design, { board: 'Main.dc.html', element: card.address, depth: 0 });
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.deepEqual(one.body.computed, { display: 'flex', 'padding-top': '8px' });
    assert.equal(one.body.tree[0]!.children, undefined);
  });
});

describe('inspect: on a hosted server', () => {
  let dir: string;
  let server: TypeServer;
  let root: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-inspect-hosted-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'design'), { recursive: true });
    await writeFile(join(assets, 'editors', 'design', 'index.html'), '<!doctype html><title>Design</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '');
    root = join(dir, 'artifacts', 'art_d');
    const hosting: TypeServerHosting = {
      hostAllowed: () => true,
      resolve: async () => null,
      artifactOfHost: () => 'art_d',
      pageBase: () => 'https://art-d.pages.test/',
      shellUrl: (id) => `https://app.test/a/${id}`,
      ownerName: () => 'Ada',
    };
    server = createTypeServer({ assetsDir: assets, secret: 's', idleMs: 0, downloadsDir: join(dir, 'downloads'), lanAddresses: () => [], types: ['design'], hosting });
    await server.listen(0);
    await server.open({ id: 'art_d', root, type: 'design', title: 'Hosted' });
    const canvasFile = join(root, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(canvasFile, 'utf8')) as Record<string, unknown>;
    await writeFile(canvasFile, JSON.stringify({ ...canvas, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }));
    await writeFile(join(root, 'project', 'Main.dc.html'), SOURCE);
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the tree and says the server draws no page, whatever browser the computer has', async () => {
    const res = await fetch(new URL('/__open-artifacts/actions/inspect', server.url), {
      method: 'POST',
      headers: { authorization: 'Bearer s', 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'art_d', root, args: { board: 'Main' } }),
    });
    const body = (await res.json()) as Answer;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.measured, false);
    assert.match(body.unavailable!, /A hosted server draws no page/);
    assert.deepEqual(body.tree[0]!.children!.map((node) => node.tag), ['h1', 'p']);
    assert.equal(body.tree[0]!.box, undefined);
  });
});
