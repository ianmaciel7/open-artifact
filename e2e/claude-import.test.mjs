// Making a local copy of a design canvas, a slide deck, a design system or a page shared on claude.ai, from its link,
// on a real daemon (`open-artifacts daemon run`, from source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port)
// with the built Design, Slides and Design System types and the Page type, against a fake claude.ai
// (`lib/fake-claude-server.mjs`): nothing reaches the real one.
//
// The canvas is served the way claude.ai serves one shared publicly: its page names a content origin, whose
// `/_f/current/` redirects to the live version and whose `_files.json` lists Claude's own editor beside the `project/`
// files. It has two artboards (one in a folder), an image note, and three uploads named in its files: one whose id is
// not one of this computer's (`upl_Photo-1`, renamed), one whose id is (32 hex digits, kept), and one the content
// origin no longer has (`gone_1`).
//
// The deck is served the same way: its `deck.json` (v4, with `title`, `cover` and `order`), two slides in Claude's own
// format (one `<section id>` a file, its style inline), the second naming an upload under claude.ai's id
// (`upl_Chart-1`, renamed), and the copy of the design system it installed (`project/ds/acme/tokens.json`).
//
// The design system is served the same way too: its index (`design-system.json`) names two uploads of its Logos group
// by `"blob"` fields, one under an id of this computer's form (kept), one under claude.ai's (`upl_Badge-1`, renamed),
// which its README shows by `/_blob/<id>` too. The page is a page of one file, as claude.ai serves a page Claude made
// without a type: its `_files.json` refuses (403) and `/_f/<ver>/` serves the document, claude.ai's runtime right after
// its `<head>`; it shows an upload (`upl_Logo-1`, renamed) and asks `window.claude` for its database.
//
//  (a) `open-artifacts import <link with a #page-… fragment>`: a design artifact with the `project/` files and the two
//      uploads in `_blobs/`, the renamed one's references rewritten, nothing of Claude's editor (not even read), the
//      missing upload named in `notes`; no token or cookie was sent; the daemon log has the audit line; its page answers.
//  (b) `Artifact {action: "import"}` over `/mcp`, in a session of an app that shows pages (`createHarness` with `open`):
//      a design artifact owned by the session that opens in the app. An artifact that is not shared publicly
//      (`/_f/current/` answers 403): `not_found` with a fix, and no folder is written.
//  (c) The copy opens in Chrome: the Shell frames the design editor, which draws both artboards with their titles from
//      `canvas.json`, and the uploads load in them (skipped without a browser).
//  (d) A slide deck on claude.ai (`project/deck.json`, no `canvas.json`), with the built Slides type (skipped without
//      it): `open-artifacts import <link>` and `Artifact {action: "import"}` each make a slides artifact named from the
//      deck's title, with every `project/` file (`deck.json` byte for byte) and the upload under its new id, its
//      reference rewritten; nothing of Claude's editor is read, no token or cookie is sent, and the daemon log has the
//      audit line.
//  (e) The deck's copy opens in Chrome: the Shell frames the slides editor, whose rail holds the deck's two slides in
//      its `order` and whose stage shows the cover's heading; on the second slide the upload loads at its new
//      `/_blob/<id>`, and nothing is read from the fake claude.ai (skipped without a browser).
//  (f) Artifacts whose content stays on claude.ai, told by their `SKILL.md`: a whiteboard (front matter `name:
//      whiteboard`) from the tool and a spreadsheet (Sheets' `# Claude Sheets` heading, no front matter) from the command
//      line: `unsupported`, saying what each is and how to bring it over; of their files only `SKILL.md` is read, and
//      nothing is written.
//  (g) A Claude doc (its share holds only the Claude Docs viewer, whose `SKILL.md` is named `pages`): `unsupported`,
//      saying its text stays in Claude Docs, with a fix to export its tabs as Word or Markdown and import the files
//      into a doc; of its files only `SKILL.md` is read, and nothing is written.
//  (h) A design system on claude.ai (`project/design-system.json`), with the built Design System type (skipped without
//      it): `open-artifacts import <link>` makes a design-system artifact named from its title, with its `project/`
//      files and both uploads (the renamed one's `"blob"` field and README reference rewritten), nothing of Claude's
//      editor read, no token or cookie sent; the type's check finds no error.
//  (i) The design system's copy opens in Chrome: the Shell frames the design-system editor, which shows the system's
//      README, and on its Assets page both logos load from the copy's uploads. The Shell's local project ZIP then
//      preserves the imported project files and uploads byte for byte (skipped without a browser).
//  (j) A page of one file on claude.ai, with the Page type (skipped without it): `Artifact {action: "import"}` makes a
//      page artifact of the session's, named from its `<title>`, whose `index.html` is the document without
//      claude.ai's runtime block (exactly), the upload under its new id, and a note that its capabilities and data did
//      not come over; the listing's refusal is followed by one read of `/_f/<ver>/`, with no token or cookie.
//  (k) The page's copy opens in Chrome: the Shell frames it, its heading and its upload show, `window.claude` is this
//      computer's runtime (its database, not declared, is null) and nothing of claude.ai's runtime is left (skipped
//      without a browser).
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { unpackEntrySync, zipEntries } from '../packages/server-sdk/src/zip.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { buttonNamed, clickOn } from './lib/editor.mjs';
import { startFakeClaudeServer } from './lib/fake-claude-server.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
const sha32 = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 32);

// The uploads: a photo under an id of claude.ai's, a mark under one of ours, and one that is gone.
const PHOTO = png([90, 140, 60], { width: 48, height: 32 });
const PHOTO_ID = sha32(PHOTO);
const MARK_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const MARK = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#c2562b"/></svg>');

/** An artboard in the design type's format, `depth` folders under `project/`. */
const artboard = ({ title, depth = 0, w, h, body }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="${depth ? '../'.repeat(depth) : './'}support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{margin:0}
</style>
</helmet>
<div style="width: ${w}px; height: ${h}px; box-sizing: border-box; padding: 40px; display: flex; flex-direction: column; gap: 16px; background: #fbfbf8; font-family: Georgia, serif">
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {}
</script>
</body>
</html>
`;

/** The canvas's `project/` files, as claude.ai serves them. */
const CANVAS = {
  'project/canvas.json': JSON.stringify({
    v: 3,
    createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
    title: 'Spring Menu Poster',
    launch: { view: 'canvas' },
    pages: [],
    boards: {
      'Main.dc.html': { x: 0, y: 0, w: 640, h: 400, title: 'Poster' },
      'flows/Checkout.dc.html': { x: 720, y: 0, w: 360, h: 400, title: 'Checkout' },
    },
    order: ['Main.dc.html', 'flows/Checkout.dc.html'],
    notes: { photo: { kind: 'image', x: 0, y: 480, w: 96, h: 64, src: '/_blob/upl_Photo-1' } },
    designSystems: [],
  }),
  'project/Main.dc.html': artboard({
    title: 'Spring menu poster',
    w: 640,
    h: 400,
    body: [
      '<h1 id="headline" style="margin: 0; font-size: 44px; color: #2f4f2f">Spring menu</h1>',
      '<img id="photo" src="/_blob/upl_Photo-1" alt="Asparagus on a plate" style="width: 192px; height: 128px; object-fit: cover">',
      `<img id="mark" src="/_blob/${MARK_ID}" alt="The restaurant's mark" style="width: 48px; height: 48px">`,
      '<img id="gone" src="/_blob/gone_1" alt="Last year\'s menu" style="width: 48px; height: 48px">',
    ].join('\n'),
  }),
  'project/flows/Checkout.dc.html': artboard({ title: 'Checkout', depth: 1, w: 360, h: 400, body: '<h2 id="pay" style="margin: 0; font-size: 32px">Pay at the counter</h2>' }),
};

const BLOBS = { 'upl_Photo-1': { bytes: PHOTO, type: 'image/png' }, [MARK_ID]: { bytes: MARK, type: 'image/svg+xml' } };

/** The deck's cases need the built Slides type (what a deck is copied as). */
const NO_SLIDES = skipFor('slides');

// The deck's upload: a chart under an id of claude.ai's.
const CHART = png([40, 90, 200], { width: 64, height: 36 });
const CHART_ID = sha32(CHART);

/**
 * The deck's `project/` files, as claude.ai serves them: its index, two slides in Claude's own format (one `<section>`
 * a file, its id the slide's), the second naming the chart, and the copy of the design system it installed.
 */
const DECK = {
  'project/deck.json': JSON.stringify(
    {
      v: 4,
      createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
      title: 'Quarterly Review',
      cover: 'cover',
      order: ['cover', 'numbers'],
      sections: { s0: { description: 'Opening', start: 'cover' } },
      faces: {},
      designSystems: [{ artifact: 'https://claude.ai/artifact/28wWyrSFbDkJw2pvCFWh1d', namespace: 'acme', title: 'Acme', version: null, copiedAt: '2026-11-25T00:20:00Z' }],
      attachments: {},
    },
    null,
    2,
  ),
  'project/slides/cover.html': '<section id="cover" style="background:#131313; color:#f2f2f2; padding:128px">\n<h1 style="font-size:144px">Quarterly Review</h1>\n  <aside>Open with the headline.</aside>\n</section>\n',
  'project/slides/numbers.html':
    '<section id="numbers" style="background:#f8f8f8; padding:128px">\n<h2 style="font-size:72px">The numbers</h2>\n<img src="/_blob/upl_Chart-1" alt="Revenue by month" style="width:960px; height:540px">\n</section>\n',
  'project/ds/acme/tokens.json': JSON.stringify({ color: { accent: '#3b63fb' } }),
};

const DECK_BLOBS = { 'upl_Chart-1': { bytes: CHART, type: 'image/png' } };

/** The design system's cases need the built Design System type, the page's the Page type (it has nothing to build). */
const NO_SYSTEM = skipFor('design-system');
const NO_PAGE = fs.existsSync(path.join(typePath('page'), 'artifact-type.json')) ? false : `page is not in ${typePath('page')}`;

// The design system's uploads: a bell under an id of this computer's form, a badge under one of claude.ai's.
const BELL_ID = 'b2c3d4e5f60718293a4b5c6d7e8f90a1';
const BELL = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="#2b2118"/></svg>');
const BADGE = png([194, 86, 43], { width: 40, height: 40 });
const BADGE_ID = sha32(BADGE);

/** Every file of a folder under the fixtures, by its path inside it. */
const fixtureFiles = dir => {
  const out = {};
  const walk = (at, rel) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(at, entry.name), `${rel}${entry.name}/`);
      else out[`${rel}${entry.name}`] = fs.readFileSync(path.join(at, entry.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
};

/**
 * The design system's `project/` files, as claude.ai serves them: the suite's own small system (tokens, a button, a
 * cover), its index naming the two logos of its Logos group by `"blob"` fields, and its README showing the badge.
 */
const SYSTEM = {
  ...Object.fromEntries(Object.entries(fixtureFiles(path.join(fixtures, 'design-system', 'project'))).map(([file, text]) => [`project/${file}`, text])),
  'project/design-system.json': JSON.stringify(
    {
      v: 3,
      layout: 'files',
      createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
      title: 'Acme Design System',
      namespace: 'AcmeDS',
      libraries: [],
      sections: {},
      groups: ['Logos'],
      assetGroups: {
        Logos: {
          name: 'Logos',
          tile: 'l',
          order: ['bell.svg', 'badge.png'],
          files: {
            'bell.svg': { name: 'bell.svg', blob: BELL_ID, size: BELL.byteLength, type: 'image/svg+xml' },
            'badge.png': { name: 'badge.png', blob: 'upl_Badge-1', size: BADGE.byteLength, type: 'image/png' },
          },
        },
      },
      blobs: {},
      docs: { readme: 'project/README.md', sections: [] },
    },
    null,
    2,
  ),
  'project/README.md': '# Acme\n\nWarm paper surfaces, one terracotta accent.\n\n![The badge](/_blob/upl_Badge-1)\n',
};

const SYSTEM_BLOBS = { [BELL_ID]: { bytes: BELL, type: 'image/svg+xml' }, 'upl_Badge-1': { bytes: BADGE, type: 'image/png' } };

// The page's upload: a logo under an id of claude.ai's.
const LOGO = png([43, 120, 86], { width: 30, height: 20 });
const LOGO_ID = sha32(LOGO);

/** What claude.ai injects right after a page's `<head>`: its runtime, which asks for capabilities of its own. */
const RUNTIME =
  '<!-- frame-runtime --><script>window.__FRAME_PREAMBLE={"v":1,"capabilities":{"db":"db.js"}};window.__claudeRuntimeE2E=true;window.claude={use:async()=>({claude:true})};</script><script src="/_runtime/frame.e2e.js"></script><!-- /frame-runtime -->';

/** The page's own document, as its author wrote it: a heading, the logo, and its database asked for. */
const PAGE_AFTER_HEAD =
  '<meta charset="utf-8"><title>Team Q&amp;A</title><style>body{margin:0;font:16px Georgia, serif;background:#fbf7f1;color:#2b2118}</style></head><body>' +
  '<h1 id="heading">Questions for Friday</h1><img id="logo" src="/_blob/upl_Logo-1" alt="Logo" width="30" height="20"><p id="db">asking…</p>' +
  '<script>(async () => { const db = await window.claude.use("db"); document.getElementById("db").textContent = db ? "a database" : "no database"; })();</script></body></html>\n';
const PAGE_DOCUMENT = `<!doctype html><html lang="en"><head>${RUNTIME}${PAGE_AFTER_HEAD}`;
const PAGE_BLOBS = { 'upl_Logo-1': { bytes: LOGO, type: 'image/png' } };

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Every file of a folder, by its path inside it (forward slashes). */
function filesOf(root) {
  const found = new Map();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
    }
  };
  walk(root);
  return found;
}

/** What the folders hold at their top, where a copy's folder would go (the copies' own servers write inside theirs). */
const footprint = dirs => JSON.stringify(dirs.map(dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null)));

describe('making a local copy of a design canvas, a slide deck, a design system or a page shared on claude.ai', { skip: skipFor('design') }, () => {
  const ctx = { opened: [] };

  before(async () => {
    ctx.claude = await startFakeClaudeServer();
    ctx.canvas = await ctx.claude.add({ files: CANVAS, blobs: BLOBS });
    const root = tmpDir('claude-import');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    // The person's Open Artifacts folder, where a copy goes when nothing names a folder: this suite's own.
    ctx.homeWorkspace = path.join(root, 'open-artifacts');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, ctx.homeWorkspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('design'), path.join(builtin, 'design'), { recursive: true });
    if (!NO_SLIDES) fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
    if (!NO_SYSTEM) fs.cpSync(typePath('design-system'), path.join(builtin, 'design-system'), { recursive: true });
    if (!NO_PAGE) fs.cpSync(typePath('page'), path.join(builtin, 'page'), { recursive: true });
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_HOME_WORKSPACE: ctx.homeWorkspace,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    // An app that shows pages itself (`host.open`).
    ctx.host = await createHarness({ harness: 'claude-import-e2e', agentName: 'Copier', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued', open: request => void ctx.opened.push(request) });
    await ctx.host.ready();
    ctx.caller = { session: 'claude-copy-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Copy chat', status: 'idle' });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.claude?.close();
    removeTmp(ctx.root);
  });

  /** The command line, as the person runs it in a terminal of their own. */
  const cli = args =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => (stdout += chunk));
      child.stderr.on('data', chunk => (stderr += chunk));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });

  /** `Artifact` over `/mcp`, as an agent app's MCP client sends it for the attached session. */
  const mcp = async args => {
    const response = await fetch(`${ctx.state.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${ctx.state.token}`,
        'X-Open-Artifacts-Harness': 'claude-import-e2e',
        'X-Open-Artifacts-Session': ctx.caller.session,
        'X-Open-Artifacts-Workspace': encodeURIComponent(ctx.workspace),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args } }),
    });
    const reply = await response.json();
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    return { isError: reply.result.isError === true, result: reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text) };
  };

  /** The requests the fake has had for an artifact since `from`. */
  const asked = (artifact, from = 0) => ctx.claude.requests.slice(from).filter(r => r.artifact === artifact.id);

  /** Where a copy's folder goes: the person's Open Artifacts folder, the session's folder in it, the working folder. */
  const places = () => footprint([ctx.homeWorkspace, ctx.workspace, ...(ctx.copy ? [path.dirname(ctx.copy.root)] : [])]);

  /** The daemon log so far. */
  const daemonLog = () => fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8');

  /** Checks a copy's folder: the canvas's `project/` files and its two uploads, renamed where claude.ai's id is not ours. */
  const assertCopy = (root, id) => {
    const got = filesOf(root);
    const own = [...got.keys()].filter(rel => !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore').sort();
    const want = ['.artifact.json', `_blobs/${MARK_ID}.svg`, `_blobs/${PHOTO_ID}.png`, 'project/Main.dc.html', 'project/canvas.json', 'project/flows/Checkout.dc.html'];
    assert.deepEqual(own, want.sort(), 'the project files and the uploads, nothing of Claude’s editor');
    assert.ok(!fs.existsSync(path.join(root, 'artifact-type')) && !fs.existsSync(path.join(root, 'SKILL.md')) && !fs.existsSync(path.join(root, 'index.html')));
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'design');
    assert.equal(marker.id, id);
    assert.ok(got.get(`_blobs/${PHOTO_ID}.png`).equals(PHOTO), 'the photo, byte for byte');
    assert.ok(got.get(`_blobs/${MARK_ID}.svg`).equals(MARK), 'the mark, byte for byte');
    // The photo's references point at its new id; the mark's and the missing one's are kept as they were.
    const main = got.get('project/Main.dc.html').toString('utf8');
    assert.equal(main, CANVAS['project/Main.dc.html'].replace('/_blob/upl_Photo-1', `/_blob/${PHOTO_ID}`));
    assert.doesNotMatch(main, /upl_Photo/);
    const canvas = JSON.parse(got.get('project/canvas.json').toString('utf8'));
    assert.equal(canvas.notes.photo.src, `/_blob/${PHOTO_ID}`);
    assert.deepEqual(canvas.boards, JSON.parse(CANVAS['project/canvas.json']).boards);
    assert.equal(got.get('project/flows/Checkout.dc.html').toString('utf8'), CANVAS['project/flows/Checkout.dc.html'], 'a file naming no upload, as it was');
  };

  /** Checks a deck's copy: every `project/` file of the deck and its upload under its new id, as a slides artifact. */
  const assertDeck = (root, id) => {
    const got = filesOf(root);
    const own = [...got.keys()].filter(rel => !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore').sort();
    const want = ['.artifact.json', `_blobs/${CHART_ID}.png`, ...Object.keys(DECK)];
    assert.deepEqual(own, want.sort(), 'the project files and the upload, nothing of Claude’s editor');
    assert.ok(!fs.existsSync(path.join(root, 'artifact-type')) && !fs.existsSync(path.join(root, 'SKILL.md')) && !fs.existsSync(path.join(root, 'index.html')));
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'slides');
    assert.equal(marker.id, id);
    assert.ok(got.get(`_blobs/${CHART_ID}.png`).equals(CHART), 'the chart, byte for byte');
    // The index, the cover and the design system's copy come over byte for byte; the slide naming the chart points at
    // its new id.
    for (const file of ['project/deck.json', 'project/slides/cover.html', 'project/ds/acme/tokens.json']) assert.equal(got.get(file).toString('utf8'), DECK[file], `${file}, byte for byte`);
    const numbers = got.get('project/slides/numbers.html').toString('utf8');
    assert.equal(numbers, DECK['project/slides/numbers.html'].replace('/_blob/upl_Chart-1', `/_blob/${CHART_ID}`));
    assert.doesNotMatch(numbers, /upl_Chart/);
  };

  /** Checks what the fake was asked for a deck since `from`: its page once, its listing, its files and upload, as GETs with no token or cookie. */
  const assertDeckRead = (deck, from) => {
    const seen = asked(deck, from);
    const paths = seen.map(r => `${r.at} ${r.path}`);
    const folder = `/_f/${deck.version}`;
    assert.deepEqual(paths.filter(p => p.startsWith('page ')), [`page /artifact/${deck.id}`], 'the page once, without its fragment');
    for (const want of ['/_f/current/', `${folder}/_files.json`, ...Object.keys(DECK).map(file => `${folder}/${file}`), '/_blob/upl_Chart-1']) {
      assert.ok(paths.includes(`content ${want}`), `${want} was read:\n${paths.join('\n')}`);
    }
    assert.deepEqual(paths.filter(p => /\/(index\.html|SKILL\.md|artifact-type\/)/.test(p)), [], 'Claude’s editor is not read');
    assert.deepEqual(seen.filter(r => r.auth || r.cookie || r.method !== 'GET'), [], 'GETs only, with no token and no cookie');
  };

  it('(a) open-artifacts import <claude.ai link> makes a design artifact of the canvas', T, async () => {
    const from = ctx.claude.requests.length;
    const run = await cli(['import', ctx.canvas.link]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'design');
    assert.equal(made.title, 'Spring Menu Poster');
    assert.equal(made.copied_from, ctx.canvas.pageUrl, 'the page, without its fragment');
    assert.equal(made.files, 5, 'three project files and two uploads');
    assert.equal(made.notes?.length, 1, JSON.stringify(made.notes));
    assert.match(made.notes[0], /no longer on claude\.ai/);
    assert.match(made.notes[0], /\/_blob\/gone_1/);
    assert.ok(made.root.startsWith(ctx.homeWorkspace), `${made.root} is in the person's Open Artifacts folder`);
    assert.equal(path.basename(made.root), 'spring-menu-poster');
    assertCopy(made.root, made.id);
    ctx.cliCopy = made;

    const seen = asked(ctx.canvas, from);
    const paths = seen.map(r => `${r.at} ${r.path}`);
    const folder = `/_f/${ctx.canvas.version}`;
    assert.deepEqual(paths.filter(p => p.startsWith('page ')), [`page /artifact/${ctx.canvas.id}`], 'the page once, without its fragment');
    for (const want of ['/_f/current/', `${folder}/_files.json`, `${folder}/project/canvas.json`, `${folder}/project/Main.dc.html`, `${folder}/project/flows/Checkout.dc.html`, '/_blob/upl_Photo-1', `/_blob/${MARK_ID}`, '/_blob/gone_1']) {
      assert.ok(paths.includes(`content ${want}`), `${want} was read:\n${paths.join('\n')}`);
    }
    assert.deepEqual(paths.filter(p => /\/(index\.html|SKILL\.md|artifact-type\/)/.test(p)), [], 'Claude’s editor is not read');
    assert.deepEqual(seen.filter(r => r.auth || r.cookie || r.method !== 'GET'), [], 'GETs only, with no token and no cookie');

    const page = await fetch(`${ctx.state.url}/a/${made.id}`);
    assert.equal(page.status, 200);
    assert.ok(daemonLog().includes(`audit: imported ${ctx.canvas.pageUrl} (version ${ctx.canvas.version}) as ${made.id} (design)`), 'the daemon log says what was copied');
  });

  it('(b) Artifact import over /mcp: a design of the session’s, open in the app; not shared publicly: not_found', T, async () => {
    const opened = ctx.opened.length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.canvas.link });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'design');
    assert.equal(result.type_url, 'open-artifacts://type/design');
    assert.equal(result.title, 'Spring Menu Poster');
    assert.equal(result.open, 'now');
    assert.equal(result.copied_from, ctx.canvas.pageUrl);
    assert.match(result.note, /^A copy of .+, made on this computer/);
    assert.ok(result.notes?.some(note => /\/_blob\/gone_1/.test(note)), JSON.stringify(result.notes));
    assert.ok(result.root.startsWith(ctx.homeWorkspace) && result.root !== ctx.cliCopy?.root, `${result.root} is a folder of its own in the person's Open Artifacts folder`);
    assertCopy(result.root, idOf(result.url));
    assert.ok(await until(() => ctx.opened.length > opened, 10000), 'the app was asked to show it');
    const shown = ctx.opened.at(-1);
    assert.equal(shown.url, result.url);
    assert.equal(shown.viewUrl, result.view_url);
    const listed = await ctx.host.call('Artifact', { action: 'list' }, ctx.caller);
    const mine = (listed.artifacts ?? []).find(a => a.url === result.url);
    assert.ok(mine, `the session lists the copy: ${JSON.stringify(listed)}`);
    assert.equal(mine.type, 'design');
    ctx.copy = result;

    // An artifact its owner has not shared publicly: its content origin refuses `/_f/current/`.
    const hidden = await ctx.claude.add({ files: CANVAS, blobs: BLOBS, current: 403 });
    const before = places();
    const from = ctx.claude.requests.length;
    const refused = await mcp({ action: 'import', source: hidden.link });
    assert.equal(refused.isError, true);
    const error = refused.result.error ?? refused.result;
    assert.equal(error.code, 'not_found', JSON.stringify(refused.result));
    assert.match(error.message, /Nothing is shared publicly at /);
    assert.ok(error.message.includes(hidden.pageUrl), error.message);
    assert.match(error.fix, /share it with anyone who has the link/);
    assert.deepEqual(asked(hidden, from).map(r => `${r.at} ${r.path}`), [`page /artifact/${hidden.id}`, 'content /_f/current/'], 'nothing past the refusal is read');
    assert.equal(places(), before, 'no folder is written');
    assert.ok(!daemonLog().includes(`imported ${hidden.pageUrl}`), 'nothing was imported');
  });

  it('(c) the copy opens in the Shell: the design editor draws both artboards and their uploads', { ...T, skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false }, async () => {
    assert.ok(ctx.copy, 'a copy was made');
    ctx.browser = await launch({ width: 1400, height: 900 });
    // The upload claude.ai no longer has is missing in the copy too: its 404 is expected.
    const page = await ctx.browser.load(ctx.copy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/, /\/_blob\/gone_1/] });
    try {
      /** The first defined answer of `expression` in any frame, once there is one. */
      const answer = async (expression, ms = 30000) => {
        let value;
        await until(async () => (value = (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null)) !== undefined, ms);
        return value;
      };
      const boards = await answer(`document.querySelector('[data-board-title]') ? [...document.querySelectorAll('[data-board-title]')].map(e => e.getAttribute('data-board-title')).sort().join() : undefined`);
      assert.equal(boards, 'Main.dc.html,flows/Checkout.dc.html', `the editor shows both artboards: ${await page.evaluate('document.body.innerText')}`);
      const titles = await answer(`document.querySelector('[data-board-title]') ? [...document.querySelectorAll('[data-board-title]')].map(e => e.textContent.trim()).join(' | ') : undefined`);
      assert.match(titles, /Poster/, 'the titles canvas.json gives');
      assert.match(titles, /Checkout/);

      // Each artboard runs in a frame of its own, from the copy's files.
      const inBoard = (file, code) => `(() => { const doc = document.querySelector('iframe[data-board="${file}"]')?.contentDocument; return doc && doc.readyState === 'complete' ? ${code} : undefined; })()`;
      assert.equal(await answer(inBoard('Main.dc.html', `doc.getElementById('headline')?.textContent`)), 'Spring menu');
      assert.equal(await answer(inBoard('flows/Checkout.dc.html', `doc.getElementById('pay')?.textContent`)), 'Pay at the counter');
      // The uploads load from the copy's `_blobs/`: the photo under its new id, the mark under its own.
      const loaded = id => inBoard('Main.dc.html', `(() => { const img = doc.getElementById('${id}'); return img && img.complete && img.naturalWidth ? img.naturalWidth + ' ' + new URL(img.src).pathname : undefined; })()`);
      assert.equal(await answer(loaded('photo')), `48 /_blob/${PHOTO_ID}`);
      assert.equal(await answer(loaded('mark')), `24 /_blob/${MARK_ID}`);
      assert.equal(await answer(inBoard('Main.dc.html', `(() => { const img = doc.getElementById('gone'); return img && img.complete ? img.naturalWidth : undefined; })()`)), 0, 'the missing upload does not load');
      assert.ok([...page.urls].some(u => u.endsWith(`/_blob/${PHOTO_ID}`)), 'the photo was asked for under its new id');
      assert.ok(![...page.urls].some(u => u.includes('upl_Photo')), 'nothing asks for the photo under claude.ai’s id');
      assert.ok(![...page.urls].some(u => u.startsWith(ctx.claude.origin) || u.startsWith(ctx.canvas.frame)), 'nothing is read from claude.ai');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(d) a slide deck on claude.ai becomes a slides artifact, from the command line and from Artifact import', { ...T, skip: NO_SLIDES }, async () => {
    ctx.deck = await ctx.claude.add({ files: DECK, blobs: DECK_BLOBS });

    // The command line, with the link as the Share menu copies it.
    let from = ctx.claude.requests.length;
    const run = await cli(['import', ctx.deck.link]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'slides');
    assert.equal(made.title, 'Quarterly Review');
    assert.equal(made.copied_from, ctx.deck.pageUrl, 'the page, without its fragment');
    assert.equal(made.files, 5, 'four project files and one upload');
    assert.equal(made.notes, undefined, 'nothing was left out');
    assert.ok(made.root.startsWith(ctx.homeWorkspace), `${made.root} is in the person's Open Artifacts folder`);
    assert.equal(path.basename(made.root), 'quarterly-review', 'named from deck.json\'s title');
    assertDeck(made.root, made.id);
    assertDeckRead(ctx.deck, from);
    assert.equal((await fetch(`${ctx.state.url}/a/${made.id}`)).status, 200);
    assert.ok(daemonLog().includes(`audit: imported ${ctx.deck.pageUrl} (version ${ctx.deck.version}) as ${made.id} (slides)`), 'the daemon log says what was copied');

    // The tool, in the host's session: a deck of the session's, open in the app.
    const opened = ctx.opened.length;
    from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.deck.link });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'slides');
    assert.equal(result.type_url, 'open-artifacts://type/slides');
    assert.equal(result.title, 'Quarterly Review');
    assert.equal(result.open, 'now');
    assert.equal(result.copied_from, ctx.deck.pageUrl);
    assert.equal(result.files, 5);
    assert.ok(!(result.notes ?? []).some(note => /no longer on claude\.ai/.test(note)), JSON.stringify(result.notes));
    assert.ok(result.root.startsWith(ctx.homeWorkspace) && result.root !== made.root, `${result.root} is a folder of its own in the person's Open Artifacts folder`);
    assertDeck(result.root, idOf(result.url));
    assertDeckRead(ctx.deck, from);
    assert.ok(await until(() => ctx.opened.length > opened, 10000), 'the app was asked to show it');
    assert.equal(ctx.opened.at(-1).url, result.url);
    const listed = await ctx.host.call('Artifact', { action: 'list' }, ctx.caller);
    const mine = (listed.artifacts ?? []).find(a => a.url === result.url);
    assert.ok(mine, `the session lists the copy: ${JSON.stringify(listed)}`);
    assert.equal(mine.type, 'slides');
    assert.ok(daemonLog().includes(`audit: imported ${ctx.deck.pageUrl} (version ${ctx.deck.version}) as ${idOf(result.url)} (slides)`));
    ctx.deckCopy = result;
  });

  it('(e) the deck\'s copy opens in the Shell: the slides editor shows its slides, and the upload loads', { ...T, skip: NO_SLIDES || (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false) }, async () => {
    assert.ok(ctx.deckCopy, 'a copy of the deck was made');
    ctx.browser ??= await launch({ width: 1400, height: 900 });
    const page = await ctx.browser.load(ctx.deckCopy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    try {
      const rail = '[data-open-artifacts-thumbs] [data-slide-index]';
      const stage = slide => `document.querySelector('[data-open-artifacts-mode="edit"][data-open-artifacts-slide="${slide}"]')`;
      // The rail has the deck's slides in its order; the stage opens on the first, the cover.
      const order = `[...document.querySelectorAll('${rail}')].map(item => item.querySelector('[data-open-artifacts-slide]')?.getAttribute('data-open-artifacts-slide') ?? '?').join()`;
      assert.ok(
        await page.waitFor(`document.querySelectorAll('${rail}').length === 2 && ${order} === 'cover,numbers'`, 30000),
        `the rail does not show the deck's two slides: ${JSON.stringify(await page.evaluateAll(order).catch(() => []))}`,
      );
      assert.ok(await page.waitFor(`${stage('cover')}?.querySelector('h1')?.textContent === 'Quarterly Review'`, 30000), 'the stage shows the cover\'s heading');

      // The second slide on the stage: its chart loads from the copy's `_blobs/`, under its new id.
      await page.evaluateAll(`if (document.querySelector('${rail}')) location.hash = '#slide-~numbers'`);
      const chart = `${stage('numbers')}?.querySelector('img')`;
      assert.ok(await page.waitFor(`${stage('numbers')}?.querySelector('h2')?.textContent === 'The numbers'`, 30000), 'the stage shows the second slide');
      assert.ok(await page.waitFor(`${chart}?.complete && ${chart}.naturalWidth === 64`, 30000), 'the chart loads');
      const src = (await page.evaluateAll(`${chart} ? new URL(${chart}.src).pathname : undefined`)).find(Boolean);
      assert.equal(src, `/_blob/${CHART_ID}`);
      assert.ok([...page.urls].some(u => u.endsWith(`/_blob/${CHART_ID}`)), 'the chart was asked for under its new id');
      assert.ok(![...page.urls].some(u => u.includes('upl_Chart')), 'nothing asks for the chart under claude.ai’s id');
      assert.ok(![...page.urls].some(u => u.startsWith(ctx.claude.origin) || u.startsWith(ctx.deck.frame)), 'nothing is read from claude.ai');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(f) a whiteboard and a spreadsheet are unsupported, saying what each is and how to bring it over; only their SKILL.md is read, nothing is written', T, async () => {
    /** What claude.ai shares of an artifact whose content it keeps: the type's editor and its `SKILL.md`. */
    const editorOnly = skill =>
      ctx.claude.add({
        editor: false,
        files: {
          'SKILL.md': skill,
          'index.html': '<!doctype html><html lang="en"><head><title>Claude</title></head><body></body></html>\n',
          'artifact-type/app.js': 'document.body.textContent = "editor";\n',
        },
      });
    const onlySkill = (artifact, from) =>
      assert.deepEqual(
        asked(artifact, from).map(r => `${r.at} ${r.path}`),
        [`page /artifact/${artifact.id}`, 'content /_f/current/', `content /_f/${artifact.version}/_files.json`, `content /_f/${artifact.version}/SKILL.md`],
        'only the listing and its SKILL.md are read',
      );
    const board = await editorOnly('---\nname: whiteboard\ndescription: "A Claude whiteboard"\n---\n\n# Whiteboard\n');
    const sheet = await editorOnly('# Claude Sheets\n\nThe spreadsheet editor of Claude Docs.\n');
    const before = places();

    let from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: board.link });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'unsupported', JSON.stringify(result));
    assert.equal(error.message, `${board.pageUrl} is a Claude whiteboard: what is on it stays in claude.ai's live store, and what claude.ai shares of it is only the editor, so it cannot be copied from its link.`);
    assert.match(error.fix ?? '', /download it as a PNG from its Export menu, then drop the picture on a whiteboard here; or ask an agent to redraw it here/);
    onlySkill(board, from);

    from = ctx.claude.requests.length;
    const run = await cli(['import', sheet.link]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /is a Claude spreadsheet \(Sheets\): its cells stay in Claude Docs/);
    assert.match(run.stderr, /Export menu as Excel \(\.xlsx\) or CSV/);
    assert.match(run.stderr, /Import CSV in the add-sheet menu/);
    onlySkill(sheet, from);
    assert.equal(places(), before, 'nothing was written');
    assert.ok(!daemonLog().includes(`imported ${board.pageUrl}`) && !daemonLog().includes(`imported ${sheet.pageUrl}`), 'nothing was imported');
  });

  it('(g) a Claude doc is unsupported, saying to export its tabs and import the files into a doc; only its SKILL.md is read', T, async () => {
    const doc = await ctx.claude.add({
      editor: false,
      files: {
        'SKILL.md': '---\nname: pages\ndescription: "The shared Claude Docs viewer"\n---\n\n# Claude Docs\n',
        'index.html': '<!doctype html><html lang="en"><head><title>Claude Docs</title></head><body></body></html>\n',
        'artifact-type/app.js': 'document.body.textContent = "viewer";\n',
      },
    });
    const before = places();
    const from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: doc.link });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'unsupported', JSON.stringify(result));
    assert.match(error.message, /is a Claude doc: its text stays in Claude Docs/);
    assert.match(error.fix ?? '', /Export menu as Word \(\.docx\) or Markdown \(\.md\).*import each file into a doc here/s);
    assert.deepEqual(
      asked(doc, from).map(r => `${r.at} ${r.path}`),
      [`page /artifact/${doc.id}`, 'content /_f/current/', `content /_f/${doc.version}/_files.json`, `content /_f/${doc.version}/SKILL.md`],
      'only the listing and the viewer\'s SKILL.md are read',
    );

    const run = await cli(['import', doc.link]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /is a Claude doc/);
    assert.match(run.stderr, /Export menu/);
    assert.equal(places(), before, 'nothing was written');
  });
  /** Checks the design system's copy: its `project/` files and both uploads, the badge under its new id. */
  const assertSystem = (root, id) => {
    const got = filesOf(root);
    const own = [...got.keys()].filter(rel => !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore').sort();
    const want = ['.artifact.json', `_blobs/${BELL_ID}.svg`, `_blobs/${BADGE_ID}.png`, ...Object.keys(SYSTEM)];
    assert.deepEqual(own, want.sort(), 'the project files and the uploads, nothing of Claude’s editor');
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'design-system');
    assert.equal(marker.id, id);
    assert.ok(got.get(`_blobs/${BELL_ID}.svg`).equals(BELL), 'the bell, byte for byte');
    assert.ok(got.get(`_blobs/${BADGE_ID}.png`).equals(BADGE), 'the badge, byte for byte');
    // The index keeps its form: only the badge's field changes; the README points at its new id.
    assert.equal(got.get('project/design-system.json').toString('utf8'), SYSTEM['project/design-system.json'].replace('"blob": "upl_Badge-1"', `"blob": "${BADGE_ID}"`));
    assert.equal(got.get('project/README.md').toString('utf8'), SYSTEM['project/README.md'].replace('/_blob/upl_Badge-1', `/_blob/${BADGE_ID}`));
    for (const [file, text] of Object.entries(SYSTEM)) {
      if (file === 'project/design-system.json' || file === 'project/README.md') continue;
      assert.deepEqual(got.get(file), Buffer.from(text), file + ' is unchanged by import');
    }
  };

  it('(h) a design system on claude.ai becomes a design-system artifact from the command line, and its check finds no error', { ...T, skip: NO_SYSTEM }, async () => {
    ctx.system = await ctx.claude.add({ files: SYSTEM, blobs: SYSTEM_BLOBS });
    const from = ctx.claude.requests.length;
    const run = await cli(['import', ctx.system.link]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'design-system');
    assert.equal(made.title, 'Acme Design System');
    assert.equal(made.copied_from, ctx.system.pageUrl, 'the page, without its fragment');
    assert.equal(made.files, Object.keys(SYSTEM).length + 2, 'the project files and two uploads');
    assert.equal(made.notes, undefined, 'nothing was left out');
    assert.ok(made.root.startsWith(ctx.homeWorkspace), `${made.root} is in the person's Open Artifacts folder`);
    assert.equal(path.basename(made.root), 'acme-design-system', 'named from design-system.json\'s title');
    assertSystem(made.root, made.id);

    const seen = asked(ctx.system, from);
    const paths = seen.map(r => `${r.at} ${r.path}`);
    const folder = `/_f/${ctx.system.version}`;
    for (const want of ['/_f/current/', `${folder}/_files.json`, ...Object.keys(SYSTEM).map(file => `${folder}/${file}`), `/_blob/${BELL_ID}`, '/_blob/upl_Badge-1']) {
      assert.ok(paths.includes(`content ${want}`), `${want} was read:\n${paths.join('\n')}`);
    }
    assert.deepEqual(paths.filter(p => /\/(index\.html|SKILL\.md|artifact-type\/)/.test(p)), [], 'Claude’s editor is not read');
    assert.deepEqual(seen.filter(r => r.auth || r.cookie || r.method !== 'GET'), [], 'GETs only, with no token and no cookie');
    assert.ok(daemonLog().includes(`audit: imported ${ctx.system.pageUrl} (version ${ctx.system.version}) as ${made.id} (design-system)`), 'the daemon log says what was copied');

    // The type's own check, as an agent runs it: every upload the index names is there.
    const check = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(typePath('design-system'), 'scripts', 'cli.mjs'), 'check', made.root, '--json'], { env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      child.stdout.on('data', chunk => (stdout += chunk));
      child.on('error', reject);
      child.on('close', code => resolve({ code, stdout }));
    });
    assert.equal(check.code, 0, check.stdout);
    assert.deepEqual(JSON.parse(check.stdout).findings.filter(f => f.level === 'error'), [], check.stdout);
    ctx.systemCopy = made;
  });

  it('(i) the design system\'s copy opens in the Shell: its logos load and its project ZIP preserves the imported files', { ...T, skip: NO_SYSTEM || (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false) }, async () => {
    assert.ok(ctx.systemCopy, 'a copy of the design system was made');
    ctx.browser ??= await launch({ width: 1400, height: 900 });
    const page = await ctx.browser.load(ctx.systemCopy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    try {
      assert.ok(await page.waitFor(`document.body?.innerText.includes('Warm paper surfaces, one terracotta accent.')`, 30000), 'the editor shows the README');
      // The README's picture, from the copy's upload under its new id.
      const readme = `[...document.querySelectorAll('img')].find(img => img.alt === 'The badge')`;
      assert.ok(await page.waitFor(`${readme}?.complete && ${readme}.naturalWidth === 40`, 30000), 'the README shows the badge');
      await page.evaluateAll(`[...document.querySelectorAll('nav button')].find(b => b.textContent.trim().startsWith('Assets'))?.click()`);
      const tile = name => `[...document.querySelectorAll('figure')].find(tile => tile.innerText.includes('${name}'))?.querySelector('img')`;
      for (const name of ['bell.svg', 'badge.png']) {
        assert.ok(await page.waitFor(`${tile(name)}?.complete && ${tile(name)}.naturalWidth > 0`, 30000), `the Assets page shows ${name}`);
      }
      assert.ok([...page.urls].some(u => u.endsWith(`/_blob/${BADGE_ID}`)), 'the badge was asked for under its new id');
      assert.ok([...page.urls].some(u => u.endsWith(`/_blob/${BELL_ID}`)), 'the bell was asked for under its own id');
      assert.ok(![...page.urls].some(u => u.includes('upl_Badge')), 'nothing asks for the badge under claude.ai’s id');
      assert.ok(![...page.urls].some(u => u.startsWith(ctx.claude.origin) || u.startsWith(ctx.system.frame)), 'nothing is read from claude.ai');

      // Test the Open Artifacts export contract, not a Claude archive format or a private migration.
      const { root } = ctx.systemCopy;
      const imported = filesOf(root);
      const archiveRoot = path.basename(root);
      const downloadDir = tmpDir('ds-import-export');
      try {
        await ctx.browser.downloadsTo(downloadDir);
        await clickOn(page, buttonNamed('Share'));
        await clickOn(page, buttonNamed('Export'));
        await clickOn(page, `document.querySelector('[data-export-row="Whole folder (.zip)"]')`);
        const archive = () => fs.readdirSync(downloadDir).find(name => name.endsWith('.zip'));
        assert.ok(await until(archive, 15000), 'the Shell downloaded a project ZIP');
        const bytes = fs.readFileSync(path.join(downloadDir, archive()));
        const { declared, entries } = zipEntries(bytes);
        assert.equal(entries.length, declared, 'complete ZIP directory');
        const byName = new Map(entries.map(entry => [entry.name, entry]));
        assert.equal(byName.size, entries.length, 'no duplicate ZIP entries');
        for (const file of [...Object.keys(SYSTEM), `_blobs/${BELL_ID}.svg`, `_blobs/${BADGE_ID}.png`]) {
          const entry = byName.get(`${archiveRoot}/${file}`);
          assert.ok(entry, file + ' is in the ZIP');
          assert.deepEqual(unpackEntrySync(bytes, entry, 1024 * 1024), imported.get(file), file + ' is unchanged by export');
        }
      } finally {
        await ctx.browser.dropDownloads();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(j) a page of one file on claude.ai becomes a page of the session\'s, without claude.ai\'s runtime, with a note on its capabilities', { ...T, skip: NO_PAGE }, async () => {
    ctx.page = await ctx.claude.add({ document: PAGE_DOCUMENT, blobs: PAGE_BLOBS });
    const opened = ctx.opened.length;
    const from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.page.link });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'page');
    assert.equal(result.type_url, 'open-artifacts://type/page');
    assert.equal(result.title, 'Team Q&A', 'its <title>, as text');
    assert.equal(result.copied_from, ctx.page.pageUrl);
    assert.equal(result.files, 2, 'its document and one upload');
    assert.ok(result.notes?.some(note => /^The page asks for capabilities \(use\(\) on window\.claude\), but what it declared on claude\.ai and the data it stored there did not come over/.test(note)), JSON.stringify(result.notes));
    assert.ok(result.notes?.some(note => note.includes('Artifact {action: "publish", url, capabilities: {"db": true, …}}')), JSON.stringify(result.notes));
    assert.equal(path.basename(result.root), 'team-q-a');
    const got = filesOf(result.root);
    // The page's server, started as the app opens it, keeps its state beside the page.
    const own = [...got.keys()].filter(rel => !rel.startsWith('_agent/') && !rel.startsWith('history/') && !rel.startsWith('.artifact-server.') && rel !== '.gitignore').sort();
    assert.deepEqual(own, ['.artifact.json', `_blobs/${LOGO_ID}`, `_blobs/${LOGO_ID}.json`, 'index.html']);
    // Exactly the runtime block is gone; the logo points at its new id.
    assert.equal(got.get('index.html').toString('utf8'), `<!doctype html><html lang="en"><head>${PAGE_AFTER_HEAD.replace('/_blob/upl_Logo-1', `/_blob/${LOGO_ID}`)}`);
    // The logo, kept as the page type keeps an upload: its bytes, and its media type beside them.
    assert.ok(got.get(`_blobs/${LOGO_ID}`).equals(LOGO), 'the logo, byte for byte');
    assert.equal(JSON.parse(got.get(`_blobs/${LOGO_ID}.json`).toString('utf8')).contentType, 'image/png');
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'page');
    assert.equal(marker.capabilities, undefined, 'nothing is declared');

    const seen = asked(ctx.page, from);
    assert.deepEqual(
      seen.map(r => `${r.at} ${r.path}`),
      [`page /artifact/${ctx.page.id}`, 'content /_f/current/', `content /_f/${ctx.page.version}/_files.json`, `content /_f/${ctx.page.version}/`, 'content /_blob/upl_Logo-1'],
      'the listing refuses, then the document and its upload are read',
    );
    assert.deepEqual(seen.filter(r => r.auth || r.cookie || r.method !== 'GET'), [], 'GETs only, with no token and no cookie');
    assert.ok(await until(() => ctx.opened.length > opened, 10000), 'the app was asked to show it');
    assert.ok(daemonLog().includes(`audit: imported ${ctx.page.pageUrl} (version ${ctx.page.version}) as ${idOf(result.url)} (page)`), 'the daemon log says what was copied');
    ctx.pageCopy = result;
  });

  it('(k) the page\'s copy opens in the Shell: it shows, its upload loads, and window.claude is this computer\'s runtime', { ...T, skip: NO_PAGE || (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false) }, async () => {
    assert.ok(ctx.pageCopy, 'a copy of the page was made');
    ctx.browser ??= await launch({ width: 1400, height: 900 });
    const page = await ctx.browser.load(ctx.pageCopy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    try {
      const logo = `document.getElementById('logo')`;
      assert.ok(await page.waitFor(`document.getElementById('heading')?.textContent === 'Questions for Friday'`, 30000), 'the page shows');
      assert.ok(await page.waitFor(`${logo}?.complete && ${logo}.naturalWidth === 30`, 30000), 'the logo loads');
      assert.equal((await page.evaluateAll(`${logo} ? new URL(${logo}.src).pathname : undefined`)).find(Boolean), `/_blob/${LOGO_ID}`);
      // The database is not declared here: this computer's runtime answers null, not claude.ai's.
      assert.ok(await page.waitFor(`document.getElementById('db')?.textContent === 'no database'`, 30000), 'the page asked this computer\'s runtime');
      assert.deepEqual(
        (await page.evaluateAll(`document.getElementById('heading') ? [typeof window.claude?.use, window.claude === window.openArtifacts, typeof window.__claudeRuntimeE2E].join() : undefined`)).filter(Boolean),
        ['function,true,undefined'],
        'window.claude is the runtime, and nothing of claude.ai\'s is left',
      );
      assert.ok(![...page.urls].some(u => u.includes('/_runtime/') || u.includes('upl_Logo')), 'nothing asks for claude.ai\'s runtime or the logo under claude.ai\'s id');
      assert.ok(![...page.urls].some(u => u.startsWith(ctx.claude.origin) || u.startsWith(ctx.page.frame)), 'nothing is read from claude.ai');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
