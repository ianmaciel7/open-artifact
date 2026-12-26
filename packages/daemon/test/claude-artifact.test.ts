import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { LIBRARY_ROUTES, type DaemonState, type ToolCallResult } from '@openartifactsai/protocol';
import { readZip } from '@openartifactsai/server-sdk/zip';
import { CLAUDE_PAGE_CAPABILITIES_NOTE, claudeKindOf, fetchClaudeCopy, parseClaudeArtifactLink, skillNameOf, withoutClaudeRuntime } from '../src/claude-artifact.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { importLinkOf } from '../src/import-link.ts';
import { files as paths } from '../src/paths.ts';

/**
 * A local copy of a design canvas, a slide deck, a design system or a page shared on claude.ai, from its link: the
 * link's forms, the page naming its content origin, `/_f/current/` and `_files.json`, what is copied (the `project/`
 * files and the uploads they name by `/_blob/<id>` or a `"blob"` field, an upload without an id of this computer's
 * renamed and its references rewritten, one the origin no longer has left out and named; a page of one file, whose
 * listing refuses, without claude.ai's runtime, and a page whose listing can be read; a note when a page asks for
 * capabilities), what is refused (a Claude doc, spreadsheet, whiteboard or dashboard, each with how to bring it over;
 * another kind; not shared publicly, a redirect elsewhere, another content origin, a size or sha256 the listing does
 * not give, the limits), and the import route's `{ url }` and `Artifact {action: "import"}` making an artifact of the
 * right type of it.
 */

const workspace = tempDir('open-artifacts-claude-ws-');

let daemon: Daemon;
let state: DaemonState;

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// ---- claude.ai and its content origins, on this computer -----------------------------------------------------------

interface FakeArtifact {
  /** The page id: `/artifact/<id>`. */
  id: string;
  version: string;
  /** Files of the version, by path. */
  files: Record<string, Buffer>;
  /** Uploads at `/_blob/<id>`: their bytes and media type. */
  blobs?: Record<string, { bytes: Buffer; type: string }>;
  /** `_files.json` lists each file's size and sha256 (as for a signed-in viewer), not paths alone. */
  detailed?: boolean;
  /** Changes `_files.json`'s answer. */
  listing?: (body: Record<string, unknown>) => Record<string, unknown>;
  /** What the version's files are served as instead (a different size or bytes than listed). */
  served?: Record<string, Buffer>;
  /** `/_f/current/` answers this status instead of its redirect (not shared publicly: 403). */
  current?: number;
  /** `/_f/current/` redirects here instead. */
  currentTo?: string;
  /** The page's `data-frame-uchost`, instead of the content origin's. */
  uchost?: string;
  /** A file of the version answered with a redirect. */
  redirectFile?: string;
  /** The page answers with Cloudflare's check for a browser (403, `cf-mitigated: challenge`). */
  challenge?: boolean;
  /**
   * A page of one file, as claude.ai serves one: `_files.json` refuses (403, its "Unavailable" page) and `/_f/<ver>/`
   * serves this document, as `documentType` (default `text/html; charset=utf-8`).
   */
  document?: Buffer;
  documentType?: string;
}

const servers: Server[] = [];
const seen: string[] = [];
const artifacts = new Map<string, { artifact: FakeArtifact; frame: string }>();
let site = '';
let counter = 0;

const listen = (server: Server): Promise<string> =>
  new Promise((done) => {
    servers.push(server);
    server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
  });

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
  res.end(body);
};

/** What claude.ai's content origin answers `_files.json` with for a page of one file (403). */
const UNAVAILABLE = '<!doctype html><html lang="en"><meta charset=utf-8><title>Unavailable</title><p>Couldn’t load this artifact.</p><script>parent.postMessage({__frame_denied:true},"*")</script>';

/** One artifact's content origin: `/_f/current/`, `/_f/<ver>/_files.json`, `/_f/<ver>/<path>`, `/_blob/<id>`. */
async function contentOrigin(artifact: FakeArtifact): Promise<string> {
  const server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0]!;
    seen.push(url);
    if (url === '/_f/current/') {
      if (artifact.current) return send(res, artifact.current, 'text/plain', 'Forbidden');
      return send(res, 302, 'text/html', 'Found', { location: artifact.currentTo ?? `/_f/${artifact.version}/` });
    }
    if (url === `/_f/${artifact.version}/_files.json`) {
      if (artifact.document) return send(res, 403, 'text/html; charset=utf-8', UNAVAILABLE);
      const paths = Object.keys(artifact.files);
      const files = artifact.detailed ? Object.fromEntries(paths.map((p) => [p, { size: artifact.files[p]!.byteLength, sha256: sha(artifact.files[p]!) }])) : paths;
      let body: Record<string, unknown> = { ver: artifact.version, files, ...(artifact.detailed ? {} : { narrowed: true }) };
      if (artifact.listing) body = artifact.listing(body);
      return send(res, 200, 'application/json', JSON.stringify(body));
    }
    const prefix = `/_f/${artifact.version}/`;
    if (url === prefix && artifact.document) return send(res, 200, artifact.documentType ?? 'text/html; charset=utf-8', artifact.document);
    if (url.startsWith(prefix)) {
      const path = url.slice(prefix.length).split('/').map(decodeURIComponent).join('/');
      if (path === artifact.redirectFile) return send(res, 302, 'text/plain', 'Found', { location: '/elsewhere' });
      const bytes = artifact.served?.[path] ?? artifact.files[path];
      return bytes ? send(res, 200, 'application/octet-stream', bytes) : send(res, 403, 'text/plain', 'Forbidden');
    }
    const blob = /^\/_blob\/([^/]+)$/.exec(url)?.[1];
    const upload = blob ? artifact.blobs?.[decodeURIComponent(blob)] : undefined;
    if (upload) return send(res, 200, upload.type, upload.bytes);
    send(res, 404, 'text/plain', 'Not found');
  });
  return listen(server);
}

/** claude.ai's artifact pages: `/artifact/<id>` and `/code/artifact/<id>`, naming the artifact's content origin. */
async function claudeSite(): Promise<void> {
  site = await listen(
    createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0]!;
      seen.push(url);
      const id = /^\/(?:code\/)?artifact\/([^/]+)\/?$/.exec(url)?.[1];
      const found = id ? artifacts.get(id) : undefined;
      // claude.ai answers every id with a page; an artifact nobody shares is refused by its content origin.
      if (found?.artifact.challenge) return send(res, 403, 'text/html', 'Just a moment...', { 'cf-mitigated': 'challenge' });
      const uchost = found ? (found.artifact.uchost ?? new URL(found.frame).host) : '127.0.0.1:9';
      const html = `<!doctype html><html lang="en" data-frame-uuid="693e2d4e-459c-4f63-9946-2860cf8628cb" data-frame-uchost="${uchost}"><head><title>Claude Artifact</title></head><body></body></html>`;
      send(res, 200, 'text/html; charset=utf-8', html);
    }),
  );
}

/** Serves an artifact; its link. */
async function serve(artifact: FakeArtifact): Promise<string> {
  const frame = await contentOrigin(artifact);
  artifacts.set(artifact.id, { artifact, frame });
  return `${site}/artifact/${artifact.id}#page-dcb81aee8d83`;
}

const OWN_BLOB = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);

/** A canvas as claude.ai serves it: Claude's editor beside the project, two artboards, three uploads named. */
const canvas = (extra: Partial<FakeArtifact> = {}): FakeArtifact => {
  const index = {
    v: 3,
    createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
    title: 'Spring Menu Poster',
    launch: { view: 'canvas' },
    pages: [],
    boards: { 'Main.dc.html': { x: 0, y: 0, w: 880, h: 560 }, 'flows/Checkout.dc.html': { x: 960, y: 0, w: 400, h: 560 } },
    order: ['Main.dc.html', 'flows/Checkout.dc.html'],
    notes: { photo: { x: 0, y: -300, kind: 'image', src: '/_blob/upl_Photo-1' } },
    designSystems: [],
  };
  return {
    id: `Dzm1D2F2hB1Eg4wwG${String(counter++).padStart(5, '0')}`,
    version: '1796447988-6798',
    files: {
      'SKILL.md': Buffer.from('# Claude design\n'),
      'index.html': Buffer.from('<!doctype html><title>editor</title>\n'),
      'artifact-type/app.js': Buffer.from('console.log("editor");\n'),
      'project/canvas.json': Buffer.from(JSON.stringify(index)),
      'project/Main.dc.html': Buffer.from(
        `<!doctype html><html lang="en"><head><title>Menu</title><script src="./support.js"></script></head><body><x-dc>` +
          `<img src="/_blob/upl_Photo-1"><img src="/_blob/${OWN_BLOB}"><img src="/_blob/gone_1"><img src="/_blob/upl_Photo-10">` +
          `</x-dc><script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script></body></html>`,
      ),
      'project/flows/Checkout.dc.html': Buffer.from(
        `<!doctype html><html lang="en"><head><title>Checkout</title><script src="../support.js"></script></head><body><x-dc><p>Pay</p></x-dc>` +
          `<script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script></body></html>`,
      ),
    },
    blobs: {
      'upl_Photo-1': { bytes: PNG, type: 'image/png' },
      'upl_Photo-10': { bytes: JPEG, type: 'image/jpeg; charset=binary' },
      [OWN_BLOB]: { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' },
    },
    ...extra,
  };
};

/**
 * A slide deck as claude.ai serves it: Claude's editor beside the project, its index, two slides (one naming an
 * upload) and the copy of the design system it installed.
 */
const deck = (extra: Partial<FakeArtifact> = {}, title: string | null = 'Quarterly Review'): FakeArtifact => {
  const index = {
    v: 4,
    createdOnFiles: { v: 1, at: '2026-09-17T01:39:26Z' },
    ...(title === null ? {} : { title }),
    cover: 'cover',
    order: ['cover', 'numbers'],
    sections: { s0: { description: 'Opening', start: 'cover' } },
    faces: { 'source-sans-3': { family: 'Source Sans 3', href: 'https://fonts.googleapis.com/css2?family=Source+Sans+3:wght@400..900&display=swap' } },
    designSystems: [{ artifact: 'https://claude.ai/artifact/28wWyrSFbDkJw2pvCFWh1d', namespace: 'acme', title: 'Acme', version: null, copiedAt: '2026-09-17T01:39:26Z' }],
    attachments: {},
  };
  return {
    id: `Ge7E7vW7kjZ3nkpeX${String(counter++).padStart(5, '0')}`,
    version: '1796771795-39ec',
    files: {
      'SKILL.md': Buffer.from('---\nname: slides\n---\n# Slides\n'),
      'index.html': Buffer.from('<!doctype html><title>editor</title>\n'),
      'artifact-type/app.js': Buffer.from('console.log("editor");\n'),
      'project/deck.json': Buffer.from(JSON.stringify(index, null, 2)),
      'project/slides/cover.html': Buffer.from(
        '<section id="cover" style="background:#131313; color:#f2f2f2; padding:128px">\n<h1 style="font-size:144px">Quarterly Review</h1>\n  <aside>Open.</aside>\n</section>\n',
      ),
      'project/slides/numbers.html': Buffer.from(
        '<section id="numbers" style="background:#f8f8f8; padding:128px">\n<img src="/_blob/upl_Chart-1" alt="Chart" style="width:960px; height:540px">\n</section>\n',
      ),
      'project/ds/acme/tokens.json': Buffer.from(JSON.stringify({ color: { accent: '#3b63fb' } })),
    },
    blobs: { 'upl_Chart-1': { bytes: PNG, type: 'image/png' } },
    ...extra,
  };
};

/** What claude.ai shares of an artifact made from one of its types whose content it keeps: the type's editor and `SKILL.md`. */
const viewer = (skill: string): FakeArtifact => ({
  id: `claudeDoc${String(counter++).padStart(5, '0')}`,
  version: '1796457316-6376',
  files: {
    'SKILL.md': Buffer.from(skill),
    'index.html': Buffer.from('<!doctype html><title>Claude Docs</title>\n'),
    'artifact-type/app.js': Buffer.from('console.log("viewer");\n'),
  },
});

const LOGO_ID = 'a7603c4a96e2bf1fe3db3cc390f051c8';
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
const WOFF2 = Buffer.from('wOF2-a-font-of-the-brand');

/**
 * A design system as claude.ai serves it: Claude's editor beside the project, its index naming three uploads by
 * `"blob"` fields (a logo under an id of ours, a mark and a font under claude.ai's), its manifest listing the asset
 * uploads by `"id"`, and its README and an API card naming the mark by `/_blob/<id>`.
 */
const designSystem = (extra: Partial<FakeArtifact> = {}): FakeArtifact => {
  const index = {
    v: 3,
    layout: 'files',
    title: 'Acme Design System',
    namespace: 'Acme',
    libraries: [],
    sections: {},
    groups: ['Logos'],
    assetGroups: {
      Logos: {
        name: 'Logos',
        order: ['bell.svg', 'mark.png'],
        files: {
          'bell.svg': { name: 'bell.svg', blob: LOGO_ID, size: SVG.byteLength, type: 'image/svg+xml' },
          'mark.png': { name: 'mark.png', blob: 'upl_Mark-1', size: PNG.byteLength, type: 'image/png' },
        },
      },
    },
    blobs: { 'fonts/Brand.woff2': { name: 'fonts/Brand.woff2', blob: 'upl_Font-1', size: WOFF2.byteLength, type: 'font/woff2' } },
    docs: { readme: 'project/README.md', sections: [] },
  };
  const manifest = {
    manifestVersion: 3,
    name: 'Acme Design System',
    namespace: 'Acme',
    files: [],
    libraries: [],
    components: [{ name: 'Button', group: 'Actions' }],
    assetGroups: [{ name: 'Logos', files: [{ path: 'assets/Logos/bell.svg', id: LOGO_ID }, { path: 'assets/Logos/mark.png', id: 'upl_Mark-1' }] }],
  };
  return {
    id: `8EiyHvc7XhMxBVF1M${String(counter++).padStart(5, '0')}`,
    version: '1796773201-6986',
    files: {
      'SKILL.md': Buffer.from('---\nname: design-system\n---\n# Design system\n'),
      'index.html': Buffer.from('<!doctype html><title>editor</title>\n'),
      'artifact-type/app.js': Buffer.from('console.log("editor");\n'),
      'project/design-system.json': Buffer.from(JSON.stringify(index, null, 2)),
      'project/manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)),
      'project/README.md': Buffer.from('# Acme\n\nWarm paper, one accent.\n\n![The mark](/_blob/upl_Mark-1)\n'),
      'project/api/assets/logos.md': Buffer.from(`# Logos\n\n- \`/_blob/${LOGO_ID}\` (bell.svg)\n- \`/_blob/upl_Mark-1\` (mark.png)\n`),
      'project/tokens.json': Buffer.from(JSON.stringify({ color: { accent: '#3b63fb' } })),
      'project/components/Button/README.md': Buffer.from('# Button\n'),
    },
    blobs: {
      [LOGO_ID]: { bytes: SVG, type: 'image/svg+xml' },
      'upl_Mark-1': { bytes: PNG, type: 'image/png' },
      'upl_Font-1': { bytes: WOFF2, type: 'font/woff2' },
    },
    ...extra,
  };
};

/** The runtime claude.ai injects right after a page's `<head>` (its own script asks for a capability, which is not the page's). */
const RUNTIME = '<!-- frame-runtime --><script>window.__FRAME_PREAMBLE={"v":1,"capabilities":{"db":"db.js"}};window.claude.use("db");</script><script src="/_runtime/frame.js"></script><!-- /frame-runtime -->';

/**
 * A page of one file as claude.ai serves it: `_files.json` refuses, `/_f/<ver>/` is the document, its runtime after
 * `<head>`. `body` is the page's own; `title` its `<title>`, or none.
 */
const page = (body: string, title: string | null = 'Q&amp;A board', extra: Partial<FakeArtifact> = {}): FakeArtifact => ({
  id: `Cy2d8Vn63CnzCtonA${String(counter++).padStart(5, '0')}`,
  version: '1795622139-d6d1',
  files: {},
  document: Buffer.from(`<!doctype html><html lang="en"><head>${RUNTIME}<meta charset="utf-8">${title === null ? '' : `<title>${title}</title>`}<style>body{margin:0}</style></head><body>${body}</body></html>\n`),
  blobs: { 'upl_Logo-1': { bytes: PNG, type: 'image/png' } },
  ...extra,
});

/** A page's body that shows an upload and asks for its database, as a page written for claude.ai does. */
const ASKS = '<h1>Questions</h1><img src="/_blob/upl_Logo-1" alt="Logo"><script>(async () => { const db = await window.claude.use(\'db\'); })();</script>';

/** An archive's files, by their path under its top folder. */
const filesOf = async (archive: Buffer): Promise<{ top: string; files: Map<string, Buffer> }> => {
  const files = new Map<string, Buffer>();
  let top = '';
  for (const [name, read] of readZip(archive, 64 * 1024 * 1024)) {
    const [first, ...rest] = name.split('/');
    top = first!;
    if (rest.length && !name.endsWith('/')) files.set(rest.join('/'), read());
  }
  return { top, files };
};

// ---- the daemon -----------------------------------------------------------------------------------------------------

function post(name: string, body: unknown): Promise<{ status: number; body: Record<string, any> }> {
  return new Promise((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: daemon.port,
        path: `/api/open-artifacts.${name}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${daemon.port}`, Authorization: `Bearer ${state.token}` },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => done({ status: res.statusCode ?? 0, body: JSON.parse(text || '{}') as Record<string, any> }));
      },
    );
    req.on('error', fail);
    req.end(JSON.stringify(body));
  });
}

async function tool(caller: { harness: string; session: string; workspace: string }, args: Record<string, unknown>): Promise<ToolCallResult> {
  const r = await post('tools.call', { name: 'Artifact', arguments: args, caller });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as ToolCallResult;
}

const footprint = (): string => JSON.stringify({ folders: listAll(workspace), artifacts: daemon.store.list().map((r) => r.id).sort() });
const listAll = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? [d.name, ...listAll(join(dir, d.name)).map((n) => `${d.name}/${n}`)] : [d.name])).sort() : [];

before(async () => {
  writeFileSync(paths.settings(), JSON.stringify({ homeWorkspace: workspace }));
  await claudeSite();
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  for (const server of servers) server.close();
});

// ---- the tests ------------------------------------------------------------------------------------------------------

describe('a claude.ai link', () => {
  test('its forms: a page, under /code/ too, or the content origin; query and fragment ignored', () => {
    const uuid = '693e2d4e-459c-4f63-9946-2860cf8628cb';
    assert.deepEqual(parseClaudeArtifactLink('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2#page-dcb81aee8d83'), {
      pageUrl: 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      frame: null,
    });
    assert.equal(parseClaudeArtifactLink(' https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2/?from=share ')?.pageUrl, 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2');
    assert.equal(parseClaudeArtifactLink(`https://claude.ai/code/artifact/${uuid}`)?.pageUrl, `https://claude.ai/code/artifact/${uuid}`);
    assert.deepEqual(parseClaudeArtifactLink(`https://${uuid}.frame.claudeusercontent.com/_f/current/`), {
      pageUrl: `https://claude.ai/artifact/${uuid}`,
      frame: `https://${uuid}.frame.claudeusercontent.com`,
    });
    assert.equal(parseClaudeArtifactLink('http://127.0.0.1:9/artifact/abcdef123')?.pageUrl, 'http://127.0.0.1:9/artifact/abcdef123', 'plain http on loopback');
    for (const bad of [
      'http://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://user:pw@claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai:8443/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://example.com/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai.example.com/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai/artifacts/Dzm1D2F2hB1Eg4wwGtfua2',
      `https://claude.ai/public/artifacts/${uuid}`,
      'https://claude.ai/artifact/abc',
      'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2/more',
      'https://not-a-uuid.frame.claudeusercontent.com/_f/current/',
      `http://${uuid}.frame.claudeusercontent.com/`,
      `https://${uuid}.frame.claudeusercontent.com:444/`,
      'not a link',
    ]) {
      assert.equal(parseClaudeArtifactLink(bad), null, bad);
    }
  });

  test('a copy link of a share and a claude.ai link are both import links; anything else is refused with a fix', () => {
    assert.equal(importLinkOf('https://openartifacts.net/a/abcdefghij0123456789/copy'), 'share');
    assert.equal(importLinkOf('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'), 'claude');
    assert.throws(() => importLinkOf('https://example.com/x'), (error: any) => error.code === 'invalid_argument' && /claude\.ai/.test(error.fix));
  });
});

describe('a copy of a Claude design canvas', () => {
  test('its project files and the uploads they name, renamed where the id is not one of ours; a missing upload is named', async () => {
    const a = canvas();
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.title, 'Spring Menu Poster');
    assert.equal(copy.link.pageUrl, `${site}/artifact/${a.id}`);
    assert.equal(copy.version, a.version);
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'spring-menu-poster');
    const photo = sha(PNG).slice(0, 32);
    const photo10 = sha(JPEG).slice(0, 32);
    assert.deepEqual([...files.keys()].sort(), [
      '.artifact.json',
      `_blobs/${OWN_BLOB}.svg`,
      `_blobs/${photo10}.jpg`,
      `_blobs/${photo}.png`,
      'project/Main.dc.html',
      'project/canvas.json',
      'project/flows/Checkout.dc.html',
    ].sort());
    assert.deepEqual(JSON.parse(files.get('.artifact.json')!.toString()), { type: 'design' });
    assert.deepEqual(files.get(`_blobs/${photo}.png`), PNG);
    assert.deepEqual(files.get(`_blobs/${photo10}.jpg`), JPEG);
    const main = files.get('project/Main.dc.html')!.toString();
    // `upl_Photo-1` is renamed without touching `upl_Photo-10`; ours and the missing one keep their address.
    assert.match(main, new RegExp(`<img src="/_blob/${photo}"><img src="/_blob/${OWN_BLOB}"><img src="/_blob/gone_1"><img src="/_blob/${photo10}">`));
    assert.equal(JSON.parse(files.get('project/canvas.json')!.toString()).notes.photo.src, `/_blob/${photo}`);
    assert.deepEqual(files.get('project/flows/Checkout.dc.html'), a.files['project/flows/Checkout.dc.html']);
    assert.equal(copy.files, 6);
    assert.equal(copy.bytes, [...files].filter(([path]) => path !== '.artifact.json').reduce((sum, [, bytes]) => sum + bytes.byteLength, 0));
    assert.equal(copy.notes.length, 1);
    assert.match(copy.notes[0]!, /\/_blob\/gone_1/);
    assert.ok(!seen.some((url) => url.includes('artifact-type/') || url.endsWith('/SKILL.md')), "Claude's editor is not read");
  });

  test('a listing with sizes and sha256 is checked against them', async () => {
    const ok = canvas({ detailed: true });
    assert.equal((await fetchClaudeCopy(await serve(ok))).files, 6);
    const longer = canvas({ detailed: true, served: { 'project/Main.dc.html': Buffer.from('changed since it was listed, and longer than before it was, by a lot of bytes indeed') } });
    await assert.rejects(fetchClaudeCopy(await serve(longer)), (error: any) => error.code === 'checksum_mismatch');
    const main = canvas().files['project/Main.dc.html']!;
    const same = canvas({ detailed: true, served: { 'project/Main.dc.html': Buffer.alloc(main.byteLength, 0x20) } });
    await assert.rejects(fetchClaudeCopy(await serve(same)), (error: any) => error.code === 'checksum_mismatch' && /sha256/.test(error.message));
  });

  test('a listing that gives a size or sha256 it cannot mean is refused, not copied unchecked', async () => {
    const main = 'project/Main.dc.html';
    const bad: Array<[string, unknown]> = [['sha256', 'zz'], ['sha256', 'A'.repeat(64)], ['sha256', 7], ['size', '9'], ['size', -1], ['size', 1.5], ['size', null]];
    for (const [field, value] of bad) {
      const artifact = canvas({ detailed: true, listing: (body) => ({ ...body, files: { ...(body.files as object), [main]: { ...(body.files as any)[main], [field]: value } } }) });
      await assert.rejects(
        fetchClaudeCopy(await serve(artifact)),
        (error: any) => error.code === 'download_failed' && error.message.includes(main) && error.message.includes(field),
        `${field} ${JSON.stringify(value)}`,
      );
    }
    // A listing that leaves a size or sha256 out is still copied: there is nothing to check it against.
    const without = canvas({ detailed: true, listing: (body) => ({ ...body, files: { ...(body.files as object), [main]: {} } }) });
    assert.equal((await fetchClaudeCopy(await serve(without))).files, 6);
  });

  test('another kind of claude.ai artifact is unsupported, and says what it is', async () => {
    const other = canvas();
    delete other.files['project/canvas.json'];
    other.files['SKILL.md'] = Buffer.from('---\nname: kanban\n---\n# Kanban\n');
    await assert.rejects(fetchClaudeCopy(await serve(other)), (error: any) =>
      error.code === 'unsupported' &&
      /is an artifact of a type Open Artifacts does not copy: Open Artifacts copies Claude's design canvases, slide decks, design systems and pages only\./.test(error.message) &&
      /design canvas, slide deck, design system or page/.test(error.fix),
    );
    const nothing = { id: 'noPageInIt001', version: '1-1', files: { 'notes.txt': Buffer.from('hi') } };
    await assert.rejects(fetchClaudeCopy(await serve(nothing)), (error: any) => error.code === 'unsupported' && /is an artifact with no index\.html:/.test(error.message));
  });

  test('a Claude doc is unsupported, and its fix says to export its tabs on claude.ai and import the files into a doc', async () => {
    const doc = viewer('---\r\nname: "pages"\r\ndescription: "The shared Claude Docs viewer"\r\n---\r\n# Docs\n');
    await assert.rejects(fetchClaudeCopy(await serve(doc)), (error: any) =>
      error.code === 'unsupported' && /is a Claude doc: its text stays in Claude Docs/.test(error.message) && /Export menu/.test(error.fix) && /\.docx/.test(error.fix) && /Import file…/.test(error.fix),
    );
    // Another type's viewer, or a SKILL.md that cannot be read: refused all the same, saying less.
    const other = viewer('---\nname: kanban\n---\n');
    await assert.rejects(fetchClaudeCopy(await serve(other)), (error: any) => error.code === 'unsupported' && /a type Open Artifacts does not copy/.test(error.message) && !/Claude doc/.test(error.message));
    const unread = { ...viewer('---\nname: pages\n---\n'), redirectFile: 'SKILL.md' };
    await assert.rejects(fetchClaudeCopy(await serve(unread)), (error: any) => error.code === 'unsupported' && /a type Open Artifacts does not copy/.test(error.message));
  });

  test('a spreadsheet, a whiteboard and a dashboard are unsupported, each saying what it is and how to bring it over', async () => {
    const refusal = async (skill: string): Promise<any> => {
      const from = seen.length;
      const error = await fetchClaudeCopy(await serve(viewer(skill))).then(
        () => assert.fail('copied'),
        (e: unknown) => e,
      );
      assert.ok(seen.slice(from).some((url) => url.endsWith('/SKILL.md')), 'its SKILL.md is read');
      assert.ok(!seen.slice(from).some((url) => url.includes('artifact-type/') || url.endsWith('/index.html')), 'nothing else of its editor is read');
      return error;
    };
    // Sheets' SKILL.md has no front matter: its heading says what it is.
    for (const skill of ['# Claude Sheets\n\nA spreadsheet in Claude Docs.\n', '---\nname: sheets\n---\n# Sheets\n']) {
      const error = await refusal(skill);
      assert.equal(error.code, 'unsupported');
      assert.match(error.message, /is a Claude spreadsheet \(Sheets\): its cells stay in Claude Docs, and what claude\.ai shares of it is only the editor, so it cannot be copied from its link\.$/);
      assert.match(error.fix, /Export menu as Excel \(\.xlsx\) or CSV/);
      assert.match(error.fix, /Import CSV in the add-sheet menu/);
      assert.match(error.fix, /formulas coming over as their values/);
      assert.match(error.fix, /Import from Excel/);
    }
    const board = await refusal('---\nname: whiteboard\ndescription: x\n---\n');
    assert.equal(board.code, 'unsupported');
    assert.match(board.message, /is a Claude whiteboard: what is on it stays in claude\.ai's live store/);
    assert.match(board.fix, /download it as a PNG from its Export menu, then drop the picture on a whiteboard here; or ask an agent to redraw it/);
    const dashboard = await refusal('---\nname: dashboard\n---\n');
    assert.equal(dashboard.code, 'unsupported');
    assert.match(dashboard.message, /is a Claude dashboard: its layout and data stay on claude\.ai, and its numbers are fetched with each viewer's own connectors/);
    assert.match(dashboard.fix, /^Ask an agent to rebuild it here as a data dashboard/);
    assert.match(dashboard.fix, /JSON file that lists its sources/);
  });

  test('what a Claude artifact made from a type is, from its SKILL.md', () => {
    assert.equal(claudeKindOf('---\nname: pages\n---\n'), 'doc');
    assert.equal(claudeKindOf('# Claude Sheets\n'), 'sheets');
    assert.equal(claudeKindOf('\uFEFF\n# Claude Sheets\n'), 'sheets');
    assert.equal(claudeKindOf('---\nname: sheets\n---\n'), 'sheets');
    assert.equal(claudeKindOf('---\nname: "whiteboard"\n---\n'), 'whiteboard');
    assert.equal(claudeKindOf('---\nname: dashboard\n---\n'), 'dashboard');
    assert.equal(claudeKindOf('---\nname: kanban\n---\n# Claude Sheets\n'), null, 'a heading after front matter that names another type');
    assert.equal(claudeKindOf('# Sheets of Claude\n'), null);
    assert.equal(claudeKindOf('---\nname: slides\n---\n'), null);
  });

  test('the name a type gives itself is read from its SKILL.md front matter only', () => {
    assert.equal(skillNameOf('---\nname: pages\ndescription: x\n---\n# Pages'), 'pages');
    assert.equal(skillNameOf('﻿---\r\nname: \'pages\'\r\n---'), 'pages');
    assert.equal(skillNameOf('---\ndescription: x\n---\nname: pages\n'), '');
    assert.equal(skillNameOf('# Pages\nname: pages\n'), '');
  });

  test('an artifact not shared publicly is not_found, with a fix', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ current: 403 }))), (error: any) => error.code === 'not_found' && /publicly/.test(error.message) && !!error.fix);
  });

  test('a check for a browser is said as such, not as an artifact not shared', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ challenge: true }))), (error: any) => error.code === 'download_failed' && /check for a browser/.test(error.message) && !/publicly/.test(error.message));
  });

  test('no redirect is followed but /_f/current/ to a version of the same origin', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ currentTo: 'https://example.com/_f/1/' }))), (error: any) => error.code === 'download_failed' && /not to a version/.test(error.message));
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ currentTo: '/elsewhere/' }))), (error: any) => error.code === 'download_failed');
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ redirectFile: 'project/canvas.json' }))), (error: any) => error.code === 'download_failed' && /redirect/.test(error.message));
  });

  test('the content origin is the one the page names: on loopback a loopback one, on claude.ai its own uuid\'s', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ uchost: 'evil.example.com' }))), (error: any) => error.code === 'download_failed' && /not on this computer/.test(error.message));
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response('<!doctype html><html data-frame-uuid="693e2d4e-459c-4f63-9946-2860cf8628cb" data-frame-uchost="693e2d4e-459c-4f63-9946-2860cf8628cb.evil.example.com">', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as typeof fetch;
    try {
      await assert.rejects(fetchClaudeCopy('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'), (error: any) => error.code === 'download_failed' && /not claude\.ai's/.test(error.message));
    } finally {
      globalThis.fetch = real;
    }
    assert.deepEqual(asked, ['https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'], 'nothing is read from the origin it named');
  });

  test('a listing path that is not one a folder may hold is refused', async () => {
    const a = canvas({ listing: (body) => ({ ...body, files: [...(body.files as string[]), 'project/../../etc/passwd'] }) });
    await assert.rejects(fetchClaudeCopy(await serve(a)), (error: any) => error.code === 'download_failed' && /passwd/.test(error.message));
    const other = canvas({ listing: (body) => ({ ...body, ver: 'another' }) });
    await assert.rejects(fetchClaudeCopy(await serve(other)), (error: any) => error.code === 'download_failed' && /another version/.test(error.message));
  });

  test('over the limits: files, all bytes, one file', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { files: 2 } }), (error: any) => error.code === 'too_large');
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { totalBytes: 100 } }), (error: any) => error.code === 'too_large');
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { fileBytes: 100 } }), (error: any) => error.code === 'too_large');
  });
});

describe('a copy of a Claude slide deck', () => {
  test('its index, slides, design system copy and the uploads they name, as a slides artifact named from its title', async () => {
    const a = deck();
    const from = seen.length;
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.kind.type, 'slides');
    assert.equal(copy.title, 'Quarterly Review');
    assert.equal(copy.version, a.version);
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'quarterly-review');
    const chart = sha(PNG).slice(0, 32);
    assert.deepEqual([...files.keys()].sort(), [
      '.artifact.json',
      `_blobs/${chart}.png`,
      'project/deck.json',
      'project/ds/acme/tokens.json',
      'project/slides/cover.html',
      'project/slides/numbers.html',
    ]);
    assert.deepEqual(JSON.parse(files.get('.artifact.json')!.toString()), { type: 'slides' });
    // The index comes over byte for byte: what the slides type does not read it keeps, as Claude's editor does.
    assert.deepEqual(files.get('project/deck.json'), a.files['project/deck.json']);
    assert.deepEqual(files.get('project/slides/cover.html'), a.files['project/slides/cover.html']);
    assert.match(files.get('project/slides/numbers.html')!.toString(), new RegExp(`<img src="/_blob/${chart}" alt="Chart"`));
    assert.deepEqual(files.get(`_blobs/${chart}.png`), PNG);
    assert.equal(copy.files, 5, 'four project files and one upload');
    assert.deepEqual(copy.notes, []);
    assert.ok(!seen.slice(from).some((url) => url.includes('artifact-type/') || url.endsWith('/SKILL.md')), "Claude's editor is not read");
  });

  test('a deck without a title is named claude-deck; an upload it lost is named in the notes, as the deck\'s', async () => {
    const copy = await fetchClaudeCopy(await serve(deck({ blobs: {} }, null)));
    assert.equal(copy.title, '');
    assert.equal((await filesOf(copy.archive)).top, 'claude-deck');
    assert.equal(copy.notes.length, 1);
    assert.match(copy.notes[0]!, /^An upload the deck names is no longer on claude\.ai.*\/_blob\/upl_Chart-1/);
  });

  test('over the limits it says the deck holds too much', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(deck()), { limits: { files: 2 } }), (error: any) => error.code === 'too_large' && /^The deck holds 4 files/.test(error.message));
  });
});

describe('a copy of a Claude design system', () => {
  test('its project files and the uploads its index names by "blob" fields and its files by /_blob/, renamed where the id is not ours', async () => {
    const a = designSystem();
    const from = seen.length;
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.kind.type, 'design-system');
    assert.equal(copy.title, 'Acme Design System');
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'acme-design-system');
    const mark = sha(PNG).slice(0, 32);
    const font = sha(WOFF2).slice(0, 32);
    assert.deepEqual([...files.keys()].sort(), [
      '.artifact.json',
      `_blobs/${LOGO_ID}.svg`,
      `_blobs/${font}.woff2`,
      `_blobs/${mark}.png`,
      'project/README.md',
      'project/api/assets/logos.md',
      'project/components/Button/README.md',
      'project/design-system.json',
      'project/manifest.json',
      'project/tokens.json',
    ].sort());
    assert.deepEqual(JSON.parse(files.get('.artifact.json')!.toString()), { type: 'design-system' });
    assert.deepEqual(files.get(`_blobs/${LOGO_ID}.svg`), SVG);
    assert.deepEqual(files.get(`_blobs/${mark}.png`), PNG);
    assert.deepEqual(files.get(`_blobs/${font}.woff2`), WOFF2);
    // The index keeps its form: only the renamed uploads' fields change.
    const index = a.files['project/design-system.json']!.toString();
    assert.equal(files.get('project/design-system.json')!.toString(), index.replace('"blob": "upl_Mark-1"', `"blob": "${mark}"`).replace('"blob": "upl_Font-1"', `"blob": "${font}"`));
    const manifest = JSON.parse(files.get('project/manifest.json')!.toString());
    assert.deepEqual(manifest.assetGroups[0].files, [{ path: 'assets/Logos/bell.svg', id: LOGO_ID }, { path: 'assets/Logos/mark.png', id: mark }]);
    assert.equal(files.get('project/README.md')!.toString(), `# Acme\n\nWarm paper, one accent.\n\n![The mark](/_blob/${mark})\n`);
    assert.match(files.get('project/api/assets/logos.md')!.toString(), new RegExp(`/_blob/${LOGO_ID}\` \\(bell\\.svg\\)\n- \`/_blob/${mark}\``));
    assert.deepEqual(files.get('project/tokens.json'), a.files['project/tokens.json']);
    assert.equal(copy.files, 9, 'six project files and three uploads');
    assert.deepEqual(copy.notes, []);
    for (const id of [LOGO_ID, 'upl_Mark-1', 'upl_Font-1']) assert.equal(seen.slice(from).filter((url) => url === `/_blob/${id}`).length, 1, `/_blob/${id} is read once`);
    assert.ok(!seen.slice(from).some((url) => url.includes('artifact-type/') || url.endsWith('/SKILL.md') || url.endsWith('/index.html')), "Claude's editor is not read");
  });

  test('an upload it lost is named in the notes, as the design system\'s', async () => {
    const copy = await fetchClaudeCopy(await serve(designSystem({ blobs: {} })));
    assert.equal(copy.notes.length, 1);
    assert.match(copy.notes[0]!, /^3 uploads the design system names are no longer on claude\.ai/);
    assert.match(copy.notes[0]!, new RegExp(`/_blob/${LOGO_ID}, /_blob/upl_Font-1, /_blob/upl_Mark-1\\.$`));
  });
});

describe('a copy of a Claude page', () => {
  test('a page of one file: its document without claude.ai\'s runtime, named from its <title>, its uploads, and a note on its capabilities', async () => {
    const a = page(ASKS);
    const from = seen.length;
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.kind.type, 'page');
    assert.equal(copy.title, 'Q&A board');
    assert.deepEqual(seen.slice(from).filter((url) => url.startsWith('/_f/')), ['/_f/current/', `/_f/${a.version}/_files.json`, `/_f/${a.version}/`], 'the listing refuses, then the document is read');
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'q-a-board');
    const logo = sha(PNG).slice(0, 32);
    assert.deepEqual([...files.keys()].sort(), ['.artifact.json', `_blobs/${logo}`, `_blobs/${logo}.json`, 'index.html']);
    assert.deepEqual(JSON.parse(files.get('.artifact.json')!.toString()), { type: 'page' });
    // The upload as the page type keeps one: its bytes, and its media type beside them.
    assert.deepEqual(files.get(`_blobs/${logo}`), PNG);
    const about = JSON.parse(files.get(`_blobs/${logo}.json`)!.toString());
    assert.deepEqual({ ...about, createdAt: typeof about.createdAt }, { contentType: 'image/png', sizeBytes: PNG.byteLength, createdAt: 'string' });
    // Exactly the runtime block is gone; the upload it names points at its new id.
    const want = a.document!.toString().replace(RUNTIME, '').replace('/_blob/upl_Logo-1', `/_blob/${logo}`);
    assert.equal(files.get('index.html')!.toString(), want);
    assert.match(want, /^<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Q&amp;A board<\/title>/);
    assert.equal(copy.files, 2, 'its document and its upload');
    assert.deepEqual(copy.notes, [CLAUDE_PAGE_CAPABILITIES_NOTE]);
    assert.match(CLAUDE_PAGE_CAPABILITIES_NOTE, /did not come over/);
    assert.match(CLAUDE_PAGE_CAPABILITIES_NOTE, /Artifact \{action: "publish", url, capabilities: \{"db": true, …\}\}/);
  });

  test('a page that asks for no capabilities has no note, its runtime\'s asking aside; one with no title is named claude-page', async () => {
    const copy = await fetchClaudeCopy(await serve(page('<p>Hello</p><script>window.c4l.use("x"); const claudeUse = 1;</script>', null)));
    assert.equal(copy.title, '');
    assert.deepEqual(copy.notes, []);
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'claude-page');
    assert.doesNotMatch(files.get('index.html')!.toString(), /frame-runtime|__FRAME_PREAMBLE/);
  });

  test('a page written as a fragment keeps the head claude.ai wraps it in', async () => {
    const wrapped = Buffer.from(`<!doctype html><html><head>${RUNTIME}<meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1"><style>:root{color-scheme:light}</style></head><body>\n<title>The Last Slide</title>\n<p>Slide</p>\n</body></html>`);
    const copy = await fetchClaudeCopy(await serve(page('', null, { document: wrapped })));
    assert.equal(copy.title, 'The Last Slide');
    const { files } = await filesOf(copy.archive);
    assert.equal(files.get('index.html')!.toString(), wrapped.toString().replace(RUNTIME, ''));
  });

  test('only the first runtime block, and only one that opens inside <head>, is left out', () => {
    const strip = (html: string): string => withoutClaudeRuntime(Buffer.from(html)).toString();
    assert.equal(strip(`<html><head data-x="1">${RUNTIME}<title>t</title></head><body>${RUNTIME}</body></html>`), `<html><head data-x="1"><title>t</title></head><body>${RUNTIME}</body></html>`);
    for (const kept of [
      `<html><head></head><body>${RUNTIME}</body></html>`,
      `<html>${RUNTIME}<head></head></html>`,
      '<html><head><!-- frame-runtime --><script>x</script></head></html>',
      '<html><head><!-- /frame-runtime --></head></html>',
      '<html><head><title>t</title></head></html>',
    ]) {
      assert.equal(strip(kept), kept);
    }
    const bytes = Buffer.concat([Buffer.from(`<head>${RUNTIME}`), Buffer.from([0xff, 0xfe, 0x80])]);
    assert.deepEqual(withoutClaudeRuntime(bytes), Buffer.from([0x3c, 0x68, 0x65, 0x61, 0x64, 0x3e, 0xff, 0xfe, 0x80]), 'bytes that are not UTF-8 are kept as they are');
  });

  test('a page of one file whose document is not HTML is refused', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(page(ASKS, 'x', { documentType: 'application/json' }))), (error: any) => error.code === 'download_failed' && /answered application\/json, not a page/.test(error.message));
  });

  test('an untyped artifact whose listing can be read: its files at the copy\'s top, the runtime block left out of index.html', async () => {
    const a: FakeArtifact = {
      id: `untypedPage${String(counter++).padStart(5, '0')}`,
      version: '1-2',
      files: {
        'index.html': Buffer.from(`<!doctype html><html><head>${RUNTIME}<title>Board</title><script src="app.js"></script></head><body><img src="images/logo.svg"></body></html>`),
        'app.js': Buffer.from('const store = await openArtifacts.use("db");\n'),
        'images/logo.svg': SVG,
      },
    };
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.kind.type, 'page');
    assert.equal(copy.title, 'Board');
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'board');
    assert.deepEqual([...files.keys()].sort(), ['.artifact.json', 'app.js', 'images/logo.svg', 'index.html']);
    assert.equal(files.get('index.html')!.toString(), a.files['index.html']!.toString().replace(RUNTIME, ''));
    assert.deepEqual(files.get('app.js'), a.files['app.js']);
    assert.deepEqual(copy.notes, [CLAUDE_PAGE_CAPABILITIES_NOTE], 'its script asks openArtifacts for a capability');
  });
});

describe('importing a copy from a claude.ai link', () => {
  test('the import route makes a design artifact of it, named from its title, with its notes', async () => {
    const before = footprint();
    const r = await post(LIBRARY_ROUTES.import, { url: await serve(canvas()) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'design');
    assert.equal(r.body.title, 'Spring Menu Poster');
    assert.equal(r.body.files, 6);
    assert.match(r.body.copied_from, /\/artifact\/Dzm1D2F2hB1Eg4wwG/);
    assert.match(r.body.notes[0], /gone_1/);
    const root = String(r.body.root);
    assert.ok(root.startsWith(workspace));
    assert.ok(existsSync(join(root, 'project', 'canvas.json')));
    assert.ok(existsSync(join(root, '_blobs', `${OWN_BLOB}.svg`)));
    assert.ok(!existsSync(join(root, 'artifact-type')));
    assert.ok(!existsSync(join(root, 'SKILL.md')));
    assert.notEqual(footprint(), before);
  });

  test('Artifact {action: "import"} makes it the calling session\'s design, its notes in the result', async () => {
    const caller = { harness: 'perm-claude', session: 'claude-1', workspace };
    const r = await tool(caller, { action: 'import', source: await serve(canvas()), open: 'never' });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.equal(r.type, 'design');
    assert.equal(r.type_url, 'open-artifacts://type/design');
    assert.equal(r.title, 'Spring Menu Poster');
    assert.match(String(r.note), /A copy of .*\/artifact\//);
    assert.ok((r.notes as string[]).some((note) => /gone_1/.test(note)));
    const record = daemon.store.get(String(r.url).split('/').pop()!)!;
    assert.equal(record.owner?.session, 'claude-1');
    assert.equal(record.type, 'design');
    assert.equal(JSON.parse(readFileSync(join(record.root, 'project', 'canvas.json'), 'utf8')).title, 'Spring Menu Poster');
  });

  test('a slide deck becomes a slides artifact, from the import route and from Artifact {action: "import"}', async () => {
    const r = await post(LIBRARY_ROUTES.import, { url: await serve(deck()) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'slides');
    assert.equal(r.body.title, 'Quarterly Review');
    assert.equal(r.body.files, 5);
    assert.match(r.body.copied_from, /\/artifact\/Ge7E7vW7kjZ3nkpeX/);
    const root = String(r.body.root);
    assert.ok(existsSync(join(root, 'project', 'deck.json')));
    assert.ok(existsSync(join(root, 'project', 'slides', 'numbers.html')));
    assert.ok(!existsSync(join(root, 'artifact-type')));

    const caller = { harness: 'perm-claude', session: 'claude-3', workspace };
    const t = await tool(caller, { action: 'import', source: await serve(deck()), open: 'never' });
    assert.equal(t.error, undefined, JSON.stringify(t.error));
    assert.equal(t.type, 'slides');
    assert.equal(t.type_url, 'open-artifacts://type/slides');
    assert.equal(t.title, 'Quarterly Review');
    const record = daemon.store.get(String(t.url).split('/').pop()!)!;
    assert.equal(record.owner?.session, 'claude-3');
    assert.equal(record.type, 'slides');
    assert.notEqual(record.root, root, 'a second copy gets a folder of its own');
  });

  test('a design system and a page become design-system and page artifacts, from the import route and from Artifact {action: "import"}', async () => {
    const r = await post(LIBRARY_ROUTES.import, { url: await serve(designSystem()) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'design-system');
    assert.equal(r.body.title, 'Acme Design System');
    assert.equal(r.body.files, 9);
    assert.equal(r.body.notes, undefined);
    const root = String(r.body.root);
    assert.ok(existsSync(join(root, 'project', 'design-system.json')));
    assert.ok(existsSync(join(root, '_blobs', `${LOGO_ID}.svg`)));
    assert.ok(!existsSync(join(root, 'artifact-type')) && !existsSync(join(root, 'SKILL.md')) && !existsSync(join(root, 'index.html')));

    const a = page(ASKS);
    const caller = { harness: 'perm-claude', session: 'claude-4', workspace };
    const t = await tool(caller, { action: 'import', source: await serve(a), open: 'never' });
    assert.equal(t.error, undefined, JSON.stringify(t.error));
    assert.equal(t.type, 'page');
    assert.equal(t.type_url, 'open-artifacts://type/page');
    assert.equal(t.title, 'Q&A board');
    assert.ok((t.notes as string[]).includes(CLAUDE_PAGE_CAPABILITIES_NOTE), JSON.stringify(t.notes));
    const record = daemon.store.get(String(t.url).split('/').pop()!)!;
    assert.equal(record.type, 'page');
    assert.equal(record.capabilities ?? null, null, 'nothing is declared');
    assert.equal(readFileSync(join(record.root, 'index.html'), 'utf8'), a.document!.toString().replace(RUNTIME, '').replace('/_blob/upl_Logo-1', `/_blob/${sha(PNG).slice(0, 32)}`));
  });

  test('a refusal leaves nothing behind', async () => {
    const caller = { harness: 'perm-claude', session: 'claude-2', workspace };
    const before = footprint();
    const r = await tool(caller, { action: 'import', source: await serve(canvas({ current: 403 })) });
    assert.equal(r.error?.code, 'not_found');
    const bad = await tool(caller, { action: 'import', source: 'https://claude.ai/public/artifacts/693e2d4e-459c-4f63-9946-2860cf8628cb' });
    assert.equal(bad.error?.code, 'invalid_argument');
    assert.match(String(bad.error?.fix), /claude\.ai\/artifact/);
    assert.equal(footprint(), before);
  });
});
