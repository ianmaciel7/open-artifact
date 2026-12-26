/**
 * `snapshot` with `board` on a hosted server: no browser runs there, so the page the owner (else an editor) has open
 * is asked to draw the artboard (`boardPicture` on its event stream) and sends the PNG back. Checked here with a
 * stand-in page: who is asked, who may answer, and what the agent hears when no page is open or the page fails.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { Viewer } from '@openartifactsai/runtime/capabilities';
import { createTypeServer, type TypeServer, type TypeServerHosting } from '../src/index.ts';

/** A valid 3 × 2 PNG header and one data chunk: enough for the server, which reads the signature and the size. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk('IEND', Buffer.alloc(0))]);
}

interface Asked { n: number; board: string }

describe('snapshot of one artboard, drawn by an open page (hosted)', () => {
  let dir: string;
  let server: TypeServer;
  let front: Server;
  let origin: string;
  let root: string;
  const viewers: Record<string, Viewer> = {
    'v1.owner': { id: 'owner', name: 'Ada', role: 'owner' },
    'v1.editor': { id: 'user:bo', name: 'Bo', role: 'editor' },
    'v1.viewer': { id: 'user:cy', name: 'Cy', role: 'viewer' },
  };

  /** A page: its event stream held open, and each `boardPicture` request it hears. */
  const page = async (token: string, client: string): Promise<{ next(): Promise<Asked>; close(): void }> => {
    const abort = new AbortController();
    const res = await fetch(`${origin}/design/${token}/_api/events?client=${client}`, { signal: abort.signal, headers: { accept: 'text/event-stream' } });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const waiting: ((asked: Asked) => void)[] = [];
    const heard: Asked[] = [];
    let text = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          text += Buffer.from(value).toString('utf8');
          for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
            const block = text.slice(0, end);
            text = text.slice(end + 2);
            if (!/^event: boardPicture$/m.test(block)) continue;
            const asked = JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Asked;
            const take = waiting.shift();
            if (take) take(asked);
            else heard.push(asked);
          }
        }
      } catch { /* closed */ }
    })();
    // The stream's first bytes say the server holds this client.
    await new Promise((done) => setTimeout(done, 100));
    return {
      next: () => (heard.length ? Promise.resolve(heard.shift()!) : new Promise<Asked>((done) => waiting.push(done))),
      close: () => abort.abort(),
    };
  };
  const answer = (token: string, client: string, n: number, body: Buffer | null, error?: string): Promise<Response> =>
    fetch(`${origin}/design/${token}/_api/design/board-picture?n=${n}&client=${client}${error ? `&error=${encodeURIComponent(error)}` : ''}`, {
      method: 'POST', headers: { origin, ...(body ? { 'content-type': 'image/png' } : {}) }, ...(body ? { body: new Uint8Array(body) } : {}),
    });
  const snapshot = async (args: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await fetch(new URL('/__open-artifacts/actions/snapshot', server.url), {
      method: 'POST', headers: { authorization: 'Bearer s', 'content-type': 'application/json' }, body: JSON.stringify({ id: 'art_d', root, args }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-page-picture-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'design'), { recursive: true });
    await writeFile(join(assets, 'editors', 'design', 'index.html'), '<!doctype html><title>Design</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '');
    root = join(dir, 'artifacts', 'art_d');
    front = createServer((req, res) => server.handle(req, res));
    await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
    const address = front.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const hosting: TypeServerHosting = {
      hostAllowed: () => true,
      resolve: async (token) => (viewers[token] ? { id: 'art_d', root, title: 'Hosted', viewer: viewers[token]! } : null),
      artifactOfHost: () => 'art_d',
      pageBase: () => `${origin}/`,
      shellUrl: (id) => `https://app.test/a/${id}`,
      ownerName: () => 'Ada',
    };
    server = createTypeServer({ assetsDir: assets, secret: 's', idleMs: 0, downloadsDir: join(dir, 'downloads'), lanAddresses: () => [], types: ['design'], hosting });
    await server.listen(0);
    await server.open({ id: 'art_d', root, type: 'design', title: 'Hosted' });
    const canvasFile = join(root, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(canvasFile, 'utf8')) as Record<string, unknown>;
    await writeFile(canvasFile, JSON.stringify({ ...canvas, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }));
  });

  after(async () => {
    front.closeAllConnections();
    await new Promise<void>((done) => front.close(() => done()));
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('tells a design page of the owner or an editor that it may be asked, and nobody else', async () => {
    const stores = async (token: string): Promise<Record<string, unknown>> =>
      ((await (await fetch(`${origin}/design/${token}/_api/session`)).json()) as { stores: Record<string, unknown> }).stores;
    assert.equal((await stores('v1.owner')).boardPicture, true);
    assert.equal((await stores('v1.editor')).boardPicture, true);
    assert.equal((await stores('v1.viewer')).boardPicture, undefined);
  });

  it('with no page of the owner or an editor open: refused, saying what to do; without board, unsupported as before', async () => {
    const watcher = await page('v1.viewer', 'cv');
    try {
      const refused = await snapshot({ board: 'Main' });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'not_open');
      assert.match(String(refused.body.message), /no page of the owner or an editor is open.*Ask the person to open the design/);
      assert.equal((await snapshot({})).body.code, 'unsupported');
      const unknown = await snapshot({ board: 'Nowhere' });
      assert.equal(unknown.status, 400);
      assert.match(String(unknown.body.message), /Its artboards: Main\.dc\.html\./);
    } finally { watcher.close(); }
  });

  it("asks the owner's page before an editor's, and returns the PNG it sends as an image", async () => {
    const editor = await page('v1.editor', 'ce');
    const owner = await page('v1.owner', 'co');
    try {
      const pending = snapshot({ board: 'Main.dc.html' });
      const asked = await owner.next();
      assert.equal(asked.board, 'Main.dc.html');
      const picture = png(300, 200);
      // Another page, another person's client, a wrong number, non-PNG, bad IHDR and zero dimensions are all refused.
      assert.equal((await answer('v1.editor', 'ce', asked.n, picture)).status, 404);
      assert.equal((await answer('v1.editor', 'co', asked.n, picture)).status, 404);
      assert.equal((await answer('v1.viewer', 'co', asked.n, picture)).status, 403);
      assert.equal((await answer('v1.owner', 'co', asked.n + 7, picture)).status, 404);
      assert.equal((await answer('v1.owner', 'co', asked.n, Buffer.from('not a png, but long enough to be read'))).status, 400);
      const badIhdr = Buffer.from(picture);
      badIhdr.write('XXXX', 12, 'latin1');
      assert.equal((await answer('v1.owner', 'co', asked.n, badIhdr)).status, 400);
      assert.equal((await answer('v1.owner', 'co', asked.n, png(0, 200))).status, 400);
      assert.equal((await answer('v1.owner', 'co', asked.n, png(300, 0))).status, 400);
      const taken = await answer('v1.owner', 'co', asked.n, picture);
      assert.equal(taken.status, 200, await taken.clone().text());
      const { status, body } = await pending;
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual([body.board, body.width, body.height, body.bytes, body.drawn_by], ['Main.dc.html', 300, 200, picture.length, 'page']);
      assert.deepEqual(body.image, { type: 'image/png', data: picture.toString('base64') });
      // Answered once: the same number is waited for no more.
      assert.equal((await answer('v1.owner', 'co', asked.n, picture)).status, 404);
    } finally {
      owner.close();
      editor.close();
    }
  });

  it('says why when the page could not draw it', async () => {
    const editor = await page('v1.editor', 'ce2');
    try {
      const pending = snapshot({ board: 'Main' });
      const asked = await editor.next();
      assert.equal((await answer('v1.editor', 'ce2', asked.n, null, 'The artboard took too long to render.')).status, 200);
      const { status, body } = await pending;
      assert.equal(status, 500);
      assert.match(String(body.message), /the open page could not draw Main\.dc\.html: The artboard took too long to render\./);
    } finally { editor.close(); }
  });

  it('fails fast when the asked page disconnects mid-request', async () => {
    const owner = await page('v1.owner', 'co-drop');
    const started = Date.now();
    try {
      const pending = snapshot({ board: 'Main' });
      await owner.next();
      owner.close();
      const { status, body } = await pending;
      assert.equal(status, 500);
      assert.match(String(body.message), /the page closed before sending the picture/);
      assert.ok(Date.now() - started < 5000, 'should fail promptly instead of waiting 20 s');
    } finally { owner.close(); }
  });

  it('resolves the open artifact by root when id is omitted or mismatched', async () => {
    const otherRoot = join(dir, 'artifacts', 'art_other');
    await server.open({ id: 'art_other', root: otherRoot, type: 'design', title: 'Other' });
    const otherCanvas = join(otherRoot, 'project', 'canvas.json');
    const parsed = JSON.parse(await readFile(otherCanvas, 'utf8')) as Record<string, unknown>;
    await writeFile(otherCanvas, JSON.stringify({ ...parsed, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }));

    const post = async (payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(new URL('/__open-artifacts/actions/snapshot', server.url), {
        method: 'POST', headers: { authorization: 'Bearer s', 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    const owner = await page('v1.owner', 'co-root');
    try {
      // Mismatched id (art_d is open with owner page; request asks for otherRoot with id=art_d): must NOT dispatch to art_d.
      const nextAsked = owner.next();
      let askedOther = false;
      void nextAsked.then(() => { askedOther = true; });
      const mismatched = await post({ id: 'art_d', root: otherRoot, args: { board: 'Main' } });
      assert.equal(mismatched.status, 409);
      assert.equal(mismatched.body.code, 'not_open');
      await new Promise((done) => setTimeout(done, 50));
      assert.equal(askedOther, false, 'must not ask a different artifact’s open page');

      // Omitted id with root=root: finds art_d by root and asks its open owner page.
      const pending = post({ root, args: { board: 'Main' } });
      const asked = await nextAsked;
      assert.equal(asked.board, 'Main.dc.html');
      const picture = png(300, 200);
      assert.equal((await answer('v1.owner', 'co-root', asked.n, picture)).status, 200);
      const ok = await pending;
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.drawn_by, 'page');
    } finally { owner.close(); }
  });
});
