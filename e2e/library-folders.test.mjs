// Library folders on the daemon's home page, in Chrome, with no agent: a real daemon (`open-artifacts daemon run`, from
// source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port), three pages made as an agent app makes them, and
// the person's mouse and keyboard. What the page did is read back from the daemon's own records.
//
//  (a) New folder, the New menu's (+) first item: a dialog whose input has the keyboard; Enter makes the folder, a
//      card on the home page.
//  (b) The card opens the folder's page (`#folder/<id>`, its name as the heading); New folder there, now after the
//      New menu's types, makes a folder inside it.
//  (c) An artifact's menu, Move to: the folders as a submenu; one moves it there, off the home page and onto the
//      folder's.
//  (d) A folder's menu, Move to…: a dialog where the folder itself and the folders inside it are off; another one
//      takes it.
//  (e) An artifact dragged with the real mouse (Chrome's own drag and drop) onto a folder's card is moved into it,
//      no card showing its hover buttons on the way; dropped on the page, nowhere in particular, it stays, and the
//      page's link import does not open.
//  (f) On a folder's page, an artifact dragged onto "Artifacts" in the path above the heading leaves the folder.
//  (g) Rename and Pin from the folder's menu (the path's current folder, and the card's More).
//  (h) A search is flat: matching folders and artifacts from every folder, each saying the folder it is in.
//  (i) `#folder/<id>` opened directly shows that folder; Back goes to the page before.
//  (j) Deleting a folder that holds things moves them up to the folder it was in.
//  (k) A folder whose card shows an artifact's thumbnail: its card is as tall as an artifact's (the cards themselves,
//      not their grid cells, which the grid stretches to the row), and in the list view its row is as tall as an
//      artifact's. In both, the folder's mark (its drawing, not only its box) is as big as an artifact's glyph.
//  (t) Open in new tab, first in an artifact's and a folder's menu: a link to its own address, by Enter or by a click;
//      a new tab opens there and the page stays where it was.
//  A folder's card is as tall as an artifact's beside it, in the light theme and the dark.
//
// Each page gets a thumbnail (a 1200×630 JPEG, as the Shell's capture makes) before the cases run.
//
// `OA_E2E_SHOTS=<folder>` saves screenshots of the home page, a folder's page, the Move to submenu, a drag, the list
// view and the dark theme.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const IGNORE = [/favicon\.ico/];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
const shots = screenshots();
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
/** The heading's New button (+). */
const NEW = '.oa-tools .oa-tool[aria-label=New]';
/** The home page is on screen, its tiles and artifacts drawn. */
const HOME = `!!document.querySelector('.oa-tile[data-type]') && !!document.querySelector('[data-artifact]')`;
const NAME_DIALOG = '[data-testid=folder-name-dialog]';
const MOVE_DIALOG = '[data-testid=folder-move-dialog]';
const DELETE_DIALOG = '[data-testid=folder-delete-dialog]';
const IMPORT_DIALOG = '[data-testid=import-link-dialog]';
const TITLE = '[data-testid=folder-title]';
const card = id => `[data-artifact="${id}"]`;
const folderCard = id => `[data-folder-card="${id}"]`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
  return false;
}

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

describe('library folders on the home page', { skip: skip() }, () => {
  const ctx = {};
  /** The ids of what the cases make, by name. */
  const ids = {};

  before(async () => {
    const root = tmpDir('library-folders');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    for (const dir of [ctx.workspace, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(root, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(root, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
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

    // Three pages, made as an agent app makes them.
    ctx.host = await createHarness({ harness: 'library-folders-e2e', agentName: 'Maker', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    const caller = { session: 'maker-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...caller, title: 'Maker chat', status: 'idle' });
    for (const [key, title] of [['alpha', 'Alpha notes'], ['beta', 'Beta plan'], ['gamma', 'Gamma deck']]) {
      const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const html = `<!doctype html><title>${title}</title><h1>${title}</h1><p>What it says.</p>\n`;
      const wrote = await ctx.host.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': html } }, caller);
      assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
      ids[key] = idOf(made.url);
    }
    // Native drag from a card to the heading requires both endpoints in one viewport.
    // Scrolling the second endpoint into view would otherwise move the measured source.
    ctx.browser = await launch({ width: 1280, height: 1440 });

    // A thumbnail for each page, as the Shell's capture sends one (a 1200×630 JPEG), so a folder's card shows them.
    const blank = await ctx.browser.load('about:blank', { settle: 0 });
    let jpeg;
    try {
      jpeg = Buffer.from(await blank.evaluate(`(() => {
        const c = document.createElement('canvas');
        c.width = 1200;
        c.height = 630;
        const g = c.getContext('2d');
        g.fillStyle = '#f4efe6';
        g.fillRect(0, 0, 1200, 630);
        g.fillStyle = '#3b5bdb';
        g.fillRect(80, 80, 640, 72);
        return c.toDataURL('image/jpeg', 0.8).split(',')[1];
      })()`), 'base64');
    } finally {
      await blank.close();
    }
    for (const id of Object.values(ids)) {
      const response = await fetch(`${ctx.state.url}/api/open-artifacts.artifacts.thumbnail?id=${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.state.token}`, 'Content-Type': 'image/jpeg' },
        body: jpeg,
      });
      assert.ok(response.ok, `the thumbnail of ${id}: ${response.status} ${await response.text()}`);
    }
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
    removeTmp(ctx.root);
  });

  const api = async (route, body) => {
    const response = await fetch(`${ctx.state.url}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${ctx.state.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  };
  /** Every folder the daemon keeps. */
  const folders = async () => (await api('folders')).folders;
  const folderNamed = async name => (await folders()).find(f => f.name === name);
  /** The folder an artifact is filed in, as the daemon says (null at the top level). */
  const filedIn = async id => (await api(`artifact?id=${encodeURIComponent(id)}`)).folderId ?? null;

  const loadHome = (hash = '') => ctx.browser.load(`${ctx.state.url}/${hash}`, { ready: HOME, ignore: IGNORE });
  const loadFolder = id => ctx.browser.load(`${ctx.state.url}/#folder/${id}`, { ready: `!!${q(TITLE)}`, ignore: IGNORE });

  /** The middle of the element `selector`, scrolled into view. */
  const middle = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `nothing matches ${selector}`);
    return page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  };
  /** A real click in the middle of the element `selector`. */
  const clickOn = async (page, selector) => page.click(...(await middle(page, selector)));
  /** The mouse over a card, then a click on its More button (shown on hover). */
  const moreOf = async (page, item) => {
    await page.hover(...(await middle(page, item)));
    await clickOn(page, `${item} .oa-actions .oa-act[aria-haspopup=menu]`);
    assert.ok(await page.waitFor(`!!document.querySelector('.oa-menu')`, 5000), `the menu of ${item} opens`);
  };
  /** The heights (and widths) of what `selector` matches, rounded to a hundredth of a pixel. */
  const boxes = (page, selector) =>
    page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => {
      const r = e.getBoundingClientRect();
      return { width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100 };
    })`);
  /** Every value within half a pixel of the first. */
  const alike = values => values.every(v => Math.abs(v - values[0]) < 0.5);
  /**
   * Every card in the grid is as tall as every other, a folder's and an artifact's alike, and so are their pictures.
   * The cards themselves: their grid cells (`.oa-item`) are stretched to the row's height whatever the card's.
   */
  const sameHeight = async page => {
    const folders = (await boxes(page, '.oa-grid [data-folder-card] .oa-card')).map(b => b.height);
    const artifacts = (await boxes(page, '.oa-grid [data-artifact] .oa-card')).map(b => b.height);
    const covers = (await boxes(page, '.oa-grid [data-folder-card] .oa-folder-cells')).map(b => b.height);
    const previews = (await boxes(page, '.oa-grid [data-artifact] .oa-preview')).map(b => b.height);
    const marks = await boxes(page, '.oa-grid [data-folder-card] .oa-info > .oa-folder-mark svg');
    const glyphs = await boxes(page, '.oa-grid [data-artifact] .oa-info > .oa-glyph');
    const said = JSON.stringify({ folders, artifacts, covers, previews, marks, glyphs });
    assert.ok(folders.length > 0 && artifacts.length > 0, `a folder's card and an artifact's: ${said}`);
    assert.ok(alike([...folders, ...artifacts]), `the cards are as tall: ${said}`);
    assert.ok(alike([...covers, ...previews]), `their pictures are as tall: ${said}`);
    assert.ok(sameSize([...marks, ...glyphs]), `the folder's mark is as big as an artifact's glyph: ${said}`);
  };
  /** Boxes all the size of the first, within half a pixel. */
  const sameSize = list => alike(list.map(b => b.width)) && alike(list.map(b => b.height));
  /** In the list, a folder's row is as tall as an artifact's, its mark as big as the artifact's glyph. */
  const sameRows = async page => {
    const folders = (await boxes(page, '.oa-list [data-folder-card] .oa-row')).map(b => b.height);
    const artifacts = (await boxes(page, '.oa-list [data-artifact] .oa-row')).map(b => b.height);
    const marks = await boxes(page, '.oa-list [data-folder-card] .oa-row > .oa-folder-mark svg');
    const glyphs = await boxes(page, '.oa-list [data-artifact] .oa-row > .oa-glyph');
    const said = JSON.stringify({ folders, artifacts, marks, glyphs });
    assert.ok(folders.length > 0 && artifacts.length > 0, `a folder's row and an artifact's: ${said}`);
    assert.ok(alike([...folders, ...artifacts]), `the rows are as tall: ${said}`);
    assert.ok(sameSize([...marks, ...glyphs]), `the folder's mark is as big as an artifact's glyph: ${said}`);
  };
  const selectAll = page => page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', commands: ['selectAll'] });
  /** Names a folder in the open New folder or Rename dialog, with Enter. */
  const nameIt = async (page, name) => {
    assert.ok(await page.waitFor(`!!${q(NAME_DIALOG)} && document.activeElement === ${q(`${NAME_DIALOG} input`)}`, 5000), 'the name dialog is open, its input focused');
    await selectAll(page);
    await page.type(name);
    await page.press('Enter');
    assert.ok(await page.waitFor(`!${q(NAME_DIALOG)}`, 10000), 'the dialog closes');
  };

  it('(a) New folder in the New menu makes a folder on the home page', T, async () => {
    const page = await loadHome();
    try {
      assert.deepEqual(page.problems, []);
      await clickOn(page, NEW);
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=new-folder]')}`, 5000), 'the New menu has New folder');
      assert.equal(await page.evaluate(`${q('.oa-menu [role=menuitem]')}.dataset.testid`), 'new-folder', 'first in the menu');
      await clickOn(page, '.oa-menu [data-testid=new-folder]');
      await nameIt(page, 'Research');
      const research = await folderNamed('Research');
      assert.ok(research, 'the daemon has the folder');
      assert.equal(research.parentId, null);
      ids.research = research.id;
      assert.ok(await page.waitFor(`!!${q(folderCard(research.id))}`, 10000), 'its card is on the home page');
      assert.equal(await page.evaluate(`${q(`${folderCard(research.id)} .oa-name`)}.textContent`), 'Research');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(b) the card opens the folder; New folder there makes one inside it', T, async () => {
    const page = await loadHome();
    try {
      await clickOn(page, `${folderCard(ids.research)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'the folder page is open');
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.research}`);
      assert.ok(await page.waitFor(`!!${q('[data-testid=folder-empty]')}`, 5000), 'it says the folder is empty');
      await clickOn(page, NEW);
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=new-folder]')}`, 5000));
      const items = await page.evaluate("[...document.querySelectorAll('.oa-menu [role=menuitem]')].map(b => b.dataset.testid ?? 'type')");
      assert.deepEqual(items.slice(-2), ['new-folder', 'import-link'], `after the types in a folder: ${JSON.stringify(items)}`);
      await clickOn(page, '.oa-menu [data-testid=new-folder]');
      await nameIt(page, 'Drafts');
      const drafts = await folderNamed('Drafts');
      assert.equal(drafts?.parentId, ids.research, 'made inside Research');
      ids.drafts = drafts.id;
      assert.ok(await page.waitFor(`!!${q(folderCard(drafts.id))}`, 10000), 'its card is on the folder page');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(c) Move to in an artifact\'s menu moves it into a folder', T, async () => {
    const page = await loadHome();
    try {
      await moreOf(page, card(ids.alpha));
      await clickOn(page, '.oa-menu [data-testid=move-to]');
      const item = `.oa-move-item[data-folder-id="${ids.research}"]`;
      assert.ok(await page.waitFor(`!!${q(item)}`, 5000), 'the submenu lists the folders');
      assert.equal(await page.evaluate(`${q('.oa-move-item[data-folder-id=""]')}.getAttribute('aria-checked')`), 'true', 'No folder is ticked');
      assert.equal(await page.evaluate(`!!${q(`.oa-move-item[data-folder-id="${ids.drafts}"]`)}`), true, 'folders inside folders too');
      await shots(page, 'folders-move-to.png');
      await clickOn(page, item);
      assert.ok(await page.waitFor(`!${q(card(ids.alpha))}`, 10000), 'gone from the home page');
      assert.ok(await until(async () => (await filedIn(ids.alpha)) === ids.research, 10000), 'the daemon files it in Research');
      assert.ok(await page.waitFor(`${q('[data-testid=folder-result-said]')}?.textContent.includes('Research')`, 5000), 'the move is said');
      await clickOn(page, `${folderCard(ids.research)} .oa-card`);
      assert.ok(await page.waitFor(`!!${q(card(ids.alpha))}`, 10000), 'on the folder page');
      await shots(page, 'folders-folder-page.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(d) Move to… moves a folder into another; itself and its folders are off', T, async () => {
    const made = await api('folders.create', { name: 'Archive', parentId: null });
    ids.archive = (made.folder ?? made).id;
    assert.ok(ids.archive);
    const page = await loadHome();
    try {
      await moreOf(page, folderCard(ids.research));
      await clickOn(page, '.oa-menu [data-act=move]');
      assert.ok(await page.waitFor(`!!${q(MOVE_DIALOG)}`, 5000), 'the dialog opens');
      const off = id => page.evaluate(`${q(`${MOVE_DIALOG} .oa-move-option[data-folder-id="${id}"]`)}?.getAttribute('aria-disabled')`);
      assert.equal(await off(ids.research), 'true', 'not into itself');
      assert.equal(await off(ids.drafts), 'true', 'not into a folder inside it');
      assert.equal(await off(ids.archive), 'false');
      assert.equal(await off(''), 'true', 'already at the top level');
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${ids.drafts}"]`);
      assert.ok(await page.waitFor(`!!${q(`${MOVE_DIALOG} [role=alert]`)}`, 5000), 'a place it cannot go says why');
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${ids.archive}"]`);
      await clickOn(page, `${MOVE_DIALOG} button[type=submit]`);
      assert.ok(await page.waitFor(`!${q(MOVE_DIALOG)} && !${q(folderCard(ids.research))}`, 10000), 'it leaves the home page');
      assert.ok(await until(async () => (await folderNamed('Research'))?.parentId === ids.archive, 10000), 'the daemon has it in Archive');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(e) an artifact dragged onto a folder\'s card moves into it; dropped elsewhere it stays, with no link import', T, async () => {
    const page = await loadHome();
    try {
      assert.ok(await page.waitFor(`!!${q(folderCard(ids.archive))}`, 10000));
      // Dropped on the heading: nothing is a place there, and the drag is the page's own, not a link.
      await page.dragDrop(await middle(page, `${card(ids.gamma)} .oa-card`), await middle(page, '.oa-heading h1'));
      await sleep(400);
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false, 'no link import');
      assert.equal(await filedIn(ids.gamma), null, 'it stays');
      assert.equal(await page.evaluate(`!!${q(card(ids.gamma))}`), true);

      let seen = null;
      await page.dragDrop(await middle(page, `${card(ids.beta)} .oa-card`), await middle(page, folderCard(ids.archive)), {
        steps: 8,
        over: async () => {
          await page.waitFor(`${q(folderCard(ids.archive))}.dataset.drop === 'over'`, 2000);
          seen = await page.evaluate(`({
            drop: ${q(folderCard(ids.archive))}.dataset.drop,
            faded: ${q(card(ids.beta))}.dataset.faded ?? null,
            buttons: [...document.querySelectorAll('.oa-act')].filter(e => e.closest('[data-artifact], [data-folder-card]') && getComputedStyle(e).opacity !== '0').length,
          })`);
          await shots(page, 'folders-dragging.png');
        },
      });
      assert.deepEqual(seen, { drop: 'over', faded: 'true', buttons: 0 }, 'the folder shows it takes the drop, the card fades, no card shows its hover buttons');
      assert.ok(await until(async () => (await filedIn(ids.beta)) === ids.archive, 10000), 'the daemon files it in Archive');
      assert.ok(await page.waitFor(`!${q(card(ids.beta))}`, 10000), 'gone from the home page');
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false, 'no link import');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(f) on a folder\'s page, an artifact dragged onto Artifacts in the path leaves the folder', T, async () => {
    const page = await loadFolder(ids.archive);
    try {
      assert.ok(await page.waitFor(`!!${q(card(ids.beta))}`, 10000));
      await page.dragDrop(await middle(page, `${card(ids.beta)} .oa-card`), await middle(page, '.oa-path .oa-crumb-link[data-move-to=""]'), { steps: 8 });
      assert.ok(await until(async () => (await filedIn(ids.beta)) === null, 10000), 'the daemon has it at the top level');
      assert.ok(await page.waitFor(`!${q(card(ids.beta))}`, 10000), 'gone from the folder page');
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('editor Chrome retains the newest artifact title', T, async () => {
    const id=ids.alpha;
    const page=await ctx.browser.load(ctx.state.url+'/a/'+id,{ready:'document.title==="Alpha notes"',ignore:IGNORE});
    try {
      await page.cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
        window.__streamOpen=false;
        const raw=window.EventSource;
        window.EventSource=class extends raw {
          constructor(...args){super(...args);this.addEventListener('open',()=>window.__streamOpen=true);}
        };
      `});
      await page.cdp('Page.reload');
      assert.ok(await page.waitFor('window.__streamOpen && document.title==="Alpha notes"',10000));
      await page.evaluate(`(() => {
        const f=window.fetch;
        window.fetch=async (...args)=>{
          const r=await f(...args);
          const u=new URL(args[0],location.href);
          if(!window.__hold&&u.pathname==='/api/open-artifacts.artifact'&&u.searchParams.get('id')===${JSON.stringify(id)}){
            const x=await r.clone().json();
            if(x.title==='Intermediate rename'){
              window.__hold=true;
              await new Promise(resolve=>window.__release=resolve);
            }
          }
          return r;
        };
        window.__paint=[];
        new MutationObserver(()=>window.__paint.push(document.title)).observe(document.head,{childList:true,subtree:true,characterData:true});
        return true;
      })()`);
      await api('artifacts.update',{id,title:'Intermediate rename'});
      assert.ok(await page.waitFor('window.__hold',10000),'first snapshot is held');
      await api('artifacts.update',{id,title:'Final rename'});
      assert.ok(await page.waitFor('document.title==="Final rename"',10000),'new title arrives while older read is held');
      await page.evaluate('void window.__release()');
      await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.notEqual(await page.evaluate('document.title'),'Intermediate rename','an obsolete snapshot must not replace the newest title');
      assert.equal(await page.evaluate('window.__paint.includes("Intermediate rename")'),false);
    } finally { await page.close(); }
  });

  it('(g) Rename from the path\'s menu, Pin from the card\'s', T, async () => {
    let page = await loadFolder(ids.archive);
    try {
      await clickOn(page, '[data-testid=folder-path-current]');
      await clickOn(page, '.oa-menu [data-act=rename]');
      await nameIt(page, 'Archive 2026');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Archive 2026'`, 10000), 'the heading has the new name');
      assert.equal((await folders()).find(f => f.id === ids.archive)?.name, 'Archive 2026');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    page = await loadHome();
    try {
      await moreOf(page, folderCard(ids.archive));
      await clickOn(page, '.oa-menu [data-act=pin]');
      assert.ok(await until(async () => (await folders()).find(f => f.id === ids.archive)?.pinned === true, 10000), 'the daemon has it pinned');
      assert.ok(await page.waitFor(`!!${q(`${folderCard(ids.archive)} .oa-act[data-static]`)}`, 5000), 'the card shows it is pinned');
      await sameHeight(page);
      await shots(page, 'folders-home.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(h) a search is flat: folders and artifacts from every folder, saying where they are', T, async () => {
    const page = await loadHome();
    try {
      await clickOn(page, '.oa-tools .oa-tool[aria-label="Search artifacts"]');
      assert.ok(await page.waitFor(`document.activeElement === ${q('.oa-search input')}`, 5000));
      await page.type('a');
      assert.ok(await page.waitFor(`!!${q('#oa-found-folders')}`, 5000), 'a Folders section');
      const found = await page.evaluate(`({
        folders: [...document.querySelectorAll('[data-folder-card] .oa-name')].map(e => e.textContent),
        artifacts: [...document.querySelectorAll('[data-artifact]')].map(e => e.dataset.artifact),
        alphaIn: document.querySelector(${JSON.stringify(`${card(ids.alpha)} .oa-place`)})?.textContent ?? null,
        draftsMeta: document.querySelector(${JSON.stringify(`${folderCard(ids.drafts)} .oa-meta`)})?.textContent ?? '',
      })`);
      assert.ok(found.folders.includes('Drafts') && found.folders.includes('Research'), `folders inside folders: ${JSON.stringify(found)}`);
      assert.ok(found.artifacts.includes(ids.alpha), 'an artifact inside a folder');
      assert.match(found.alphaIn ?? '', /Research/, 'it says the folder it is in');
      assert.match(found.draftsMeta, /Research/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(i) #folder/<id> opens that folder; Back goes to the page before', T, async () => {
    const page = await loadFolder(ids.research);
    try {
      assert.equal(await page.evaluate(`${q(TITLE)}.textContent`), 'Research');
      const crumbs = await page.evaluate("[...document.querySelectorAll('.oa-path .oa-crumb-link')].map(e => e.textContent.trim())");
      assert.deepEqual(crumbs, ['Artifacts', 'Archive 2026', 'Research']);
      await clickOn(page, `${folderCard(ids.drafts)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Drafts'`, 10000));
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.drafts}`);
      await page.evaluate('history.back()');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'Back is Research again');
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      assert.ok(await page.waitFor(`!${q(TITLE)} && !!${q(NEW)}`, 10000), 'Artifacts is the home page');
      await page.evaluate('history.back()');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'Back is the folder again');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(j) deleting a folder that holds things moves them up to the folder it was in', T, async () => {
    const page = await loadFolder(ids.research);
    try {
      await clickOn(page, '[data-testid=folder-path-current]');
      await clickOn(page, '.oa-menu [data-act=delete]');
      assert.ok(await page.waitFor(`!!${q(DELETE_DIALOG)}`, 5000));
      assert.match(await page.evaluate(`${q(DELETE_DIALOG)}.textContent`), /Archive 2026/, 'it says where they go');
      await clickOn(page, `${DELETE_DIALOG} button[data-danger]`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Archive 2026'`, 10000), 'the page goes to the folder it was in');
      const now = await folders();
      assert.equal(now.some(f => f.id === ids.research), false, 'gone');
      assert.equal(now.find(f => f.id === ids.drafts)?.parentId, ids.archive, 'its folder moved up');
      assert.equal(await filedIn(ids.alpha), ids.archive, 'its artifact moved up');
      assert.ok(await page.waitFor(`!!${q(card(ids.alpha))} && !!${q(folderCard(ids.drafts))}`, 10000), 'both on the page');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(k) a folder showing a thumbnail: its card and its row are as tall as an artifact\'s', T, async () => {
    const page = await loadHome();
    try {
      // Archive 2026 now holds Alpha notes, whose thumbnail its card shows.
      const pictures = `[...document.querySelectorAll(${JSON.stringify(`${folderCard(ids.archive)} .oa-folder-cell img`)})]`;
      assert.ok(await page.waitFor(`${pictures}.some(i => i.complete && i.naturalWidth === 1200)`, 10000), 'the folder\'s card shows the thumbnail');
      await sameHeight(page);
      await clickOn(page, '.oa-tool[aria-label="List view"]');
      assert.ok(await page.waitFor(`!!${q(`.oa-list ${folderCard(ids.archive)}`)} && !!${q('.oa-list [data-artifact]')}`, 5000), 'the list view');
      await sameRows(page);
      await shots(page, 'folders-list.png');
      // Back to the grid for the next case (the layout is kept).
      await clickOn(page, '.oa-tool[aria-label="Grid view"]');
      assert.ok(await page.waitFor(`!!${q(`.oa-grid ${folderCard(ids.archive)}`)}`, 5000), 'the grid again');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('the dark theme: a folder\'s card is as tall as an artifact\'s', T, async () => {
    const page = await loadHome();
    try {
      await page.colorScheme('dark');
      assert.ok(await page.waitFor(`${q('.oa-page')}?.dataset.theme === 'dark'`, 5000), 'the page is dark');
      await sleep(300);
      await sameHeight(page);
      await shots(page, 'folders-home-dark.png');
    } finally {
      await page.close();
    }
  });

  const MOD = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const MOD_FLAG = process.platform === 'darwin' ? 4 : 2;
  const mouseDown = async (page, x, y, modifiers = 0) => {
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers });
  };
  const mouseMove = async (page, x, y, modifiers = 0) => {
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, modifiers });
  };
  const mouseUp = async (page, x, y, modifiers = 0) => {
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers });
  };
  const selectedIds = page => page.evaluate("[...document.querySelectorAll('[data-selected=\"true\"]')].map(e => e.dataset.artifact ?? e.dataset.folderCard)");

  it('(l) marquee selection: partial intersection, drag-back-out, 6+ cards, reverse drag, Escape cancel, and autoscroll', T, async () => {
    const pack = await api('folders.create', { name: 'Marquee Pack', parentId: null });
    ids.pack = (pack.folder ?? pack).id;
    const sub = await api('folders.create', { name: 'Subpack', parentId: ids.pack });
    ids.subpack = (sub.folder ?? sub).id;
    ids.packItems = [];
    const caller = { session: 'maker-1', workspace: ctx.workspace };
    for (let i = 1; i <= 7; i++) {
      const title = `Pack ${i}`;
      const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const id = idOf(made.url);
      await api('folders.move', { kind: 'artifact', id, to: ids.pack, from: null });
      ids.packItems.push(id);
    }

    const page = await loadFolder(ids.pack);
    try {
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-artifact], [data-folder-card]').length === 8`, 10000), '8 items rendered');
      await sameHeight(page);

      const geom = await page.evaluate(`(() => {
        const scroller = document.querySelector('.oa-scroll').getBoundingClientRect();
        const grid = document.querySelector('.oa-grid').getBoundingClientRect();
        const items = [...document.querySelectorAll('.oa-grid .oa-item')].map(el => {
          const r = el.getBoundingClientRect();
          return { id: el.dataset.artifact ?? el.dataset.folderCard, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        });
        return { scroller: { left: scroller.left, top: scroller.top, right: scroller.right, bottom: scroller.bottom, width: scroller.width, height: scroller.height }, grid: { left: grid.left, top: grid.top, right: grid.right, bottom: grid.bottom }, items };
      })()`);

      // Partial intersection of first 2 cards, then drag back to only intersect card 0.
      const startX = Math.max(geom.scroller.left + 4, geom.grid.left - 14);
      const startY = geom.items[0].top + 20;
      await mouseDown(page, startX, startY);
      await mouseMove(page, geom.items[0].left + 20, geom.items[0].top + 35);
      await mouseMove(page, geom.items[1].left + 24, geom.items[1].top + 48);
      assert.ok(await page.waitFor(`!!${q('[data-testid=marquee-box]')}`, 3000), 'marquee box shows');
      assert.equal(await page.evaluate(`${q('.oa-page')}.dataset.marquee`), 'true');
      assert.equal((await selectedIds(page)).length, 2, 'first 2 items selected on partial intersection');
      assert.equal(await page.evaluate(`${q('[data-testid=bulk-count]')}?.textContent`), '2 selected');

      // Drag back out of card 1 before pointerup: card 1 reverts to unselected.
      await mouseMove(page, geom.items[0].left + 20, geom.items[0].top + 35);
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-selected="true"]').length === 1`, 3000), 'card 1 deselects when dragged back out');
      await mouseUp(page, geom.items[0].left + 20, geom.items[0].top + 35);
      assert.ok(await page.waitFor(`!${q('[data-testid=marquee-box]')}`, 3000), 'marquee box clears on pointerup');
      assert.equal((await selectedIds(page)).length, 1, 'selection stays after pointerup');
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.pack}`, 'no accidental card open');

      // Select 6+ cards (all 8 items) in one marquee drag.
      const last = geom.items[geom.items.length - 1];
      await mouseDown(page, startX, geom.items[0].top - 8);
      await mouseMove(page, geom.items[0].left + 20, geom.items[0].top + 20);
      await mouseMove(page, geom.grid.right + 10, last.bottom + 8);
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-selected="true"]').length >= 6`, 3000), 'selects 6+ cards');
      await mouseUp(page, geom.grid.right + 10, last.bottom + 8);
      assert.equal((await selectedIds(page)).length, 8, 'all 8 items selected');

      // Plain click on empty space clears selection.
      await page.click(startX, startY);
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-selected="true"]').length === 0`, 3000), 'empty click clears selection');

      // Reverse drag (bottom-right to top-left).
      await mouseDown(page, geom.grid.right + 10, last.bottom + 8);
      await mouseMove(page, geom.grid.right - 20, last.bottom - 20);
      await mouseMove(page, startX, startY);
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-selected="true"]').length >= 6`, 3000), 'reverse drag selects cards');
      await mouseUp(page, startX, startY);

      // Escape cancels active marquee and restores pre-drag selection.
      await page.click(startX, startY);
      const firstCardMid = await middle(page, `${folderCard(ids.subpack)} .oa-card`);
      await page.click(firstCardMid[0], firstCardMid[1], MOD);
      assert.deepEqual(await selectedIds(page), [ids.subpack]);
      await mouseDown(page, startX, geom.items[1].top + 20);
      await mouseMove(page, geom.items[2].left + 30, geom.items[2].top + 40);
      assert.ok(await page.waitFor(`!!${q('[data-testid=marquee-box]')}`, 3000));
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${q('[data-testid=marquee-box]')}`, 3000), 'Escape removes marquee box');
      assert.deepEqual(await selectedIds(page), [ids.subpack], 'Escape restores previous selection');
      await mouseUp(page, geom.items[2].left + 30, geom.items[2].top + 40);

      // Edge autoscroll in a shorter viewport.
      await page.click(startX, startY);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 480, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      const scrollMetrics = await page.evaluate(`(() => {
        const scroller = document.querySelector('.oa-scroll');
        scroller.scrollTop = 0;
        const r = scroller.getBoundingClientRect();
        const g = document.querySelector('.oa-grid').getBoundingClientRect();
        return { scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, r: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, g: { left: g.left, top: g.top, right: g.right } };
      })()`);
      assert.ok(scrollMetrics.scrollHeight > scrollMetrics.clientHeight, 'scroller overflows vertically');
      const autoStartX = Math.max(scrollMetrics.r.left + 4, scrollMetrics.g.left - 14);
      const autoStartY = scrollMetrics.g.top + 16;
      await mouseDown(page, autoStartX, autoStartY);
      await mouseMove(page, autoStartX + 30, autoStartY + 30);
      await mouseMove(page, scrollMetrics.g.right - 20, scrollMetrics.r.bottom - 10);
      assert.ok(await page.waitFor(`document.querySelector('.oa-scroll').scrollTop > 40`, 3000), 'autoscrolls down near bottom edge');
      await mouseUp(page, scrollMetrics.g.right - 20, scrollMetrics.r.bottom - 10);
      const afterAuto = await selectedIds(page);
      assert.ok(afterAuto.includes(ids.packItems[0]) && afterAuto.length >= 4, `autoscroll marquee selected items: ${JSON.stringify(afterAuto)}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(m) multi-selection shortcuts, list view, dark theme, and bulk Pin / Move / Delete', T, async () => {
    const page = await loadFolder(ids.pack);
    try {
      const order = await page.evaluate("[...document.querySelectorAll('.oa-grid .oa-item')].map(e => e.dataset.artifact ?? e.dataset.folderCard)");
      assert.equal(order.length, 8);
      const itemSel = id => (id === ids.subpack ? folderCard(id) : card(id));

      // Ctrl/Cmd+click toggles without opening; Shift+click selects visual range.
      const p0 = await middle(page, `${itemSel(order[0])} .oa-card`);
      await page.click(p0[0], p0[1], MOD);
      assert.deepEqual(await selectedIds(page), [order[0]]);
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.pack}`);

      const p3 = await middle(page, `${itemSel(order[3])} .oa-card`);
      await page.click(p3[0], p3[1], { shift: true });
      assert.deepEqual(await selectedIds(page), order.slice(0, 4));
      assert.equal(await page.evaluate(`${q('[data-testid=bulk-count]')}.textContent`), '4 selected');

      // Ctrl/Cmd+click removes one from selection.
      const p1 = await middle(page, `${itemSel(order[1])} .oa-card`);
      await page.click(p1[0], p1[1], MOD);
      assert.equal((await selectedIds(page)).length, 3);

      // Ctrl/Cmd+A selects all visible items; Escape clears selection.
      await page.press('a', MOD);
      assert.equal((await selectedIds(page)).length, 8, 'Ctrl/Cmd+A selects all 8 items');
      await page.press('Escape');
      assert.equal((await selectedIds(page)).length, 0, 'Escape clears selection');

      // Ctrl/Cmd+A inside search input selects input text instead of cards.
      await clickOn(page, '.oa-tools .oa-tool[aria-label^="Search"]');
      assert.ok(await page.waitFor(`document.activeElement === ${q('.oa-search input')}`, 5000));
      await page.type('Pack 1');
      await selectAll(page);
      const inputSel = await page.evaluate(`(() => { const i = ${q('.oa-search input')}; return { start: i.selectionStart, end: i.selectionEnd, len: i.value.length }; })()`);
      assert.deepEqual(inputSel, { start: 0, end: 6, len: 6 }, 'Ctrl/Cmd+A in search selects input text');
      assert.equal((await selectedIds(page)).length, 0, 'cards remain unselected');
      await page.press('Escape');
      assert.ok(await page.waitFor(`document.querySelectorAll('.oa-grid .oa-item').length === 8`, 5000));

      // Ctrl/Cmd+marquee XOR-toggles hit items against base selection.
      const p0Again = await middle(page, `${itemSel(order[0])} .oa-card`);
      await page.click(p0Again[0], p0Again[1], MOD);
      const boxInfo = await page.evaluate(`(() => {
        const scroller = document.querySelector('.oa-scroll').getBoundingClientRect();
        const grid = document.querySelector('.oa-grid').getBoundingClientRect();
        const r0 = document.querySelector('.oa-grid .oa-item:nth-child(1)').getBoundingClientRect();
        const r1 = document.querySelector('.oa-grid .oa-item:nth-child(2)').getBoundingClientRect();
        return { startX: Math.max(scroller.left + 4, grid.left - 14), y: r0.top + 24, toX: r1.left + 24, toY: r1.top + 40 };
      })()`);
      await mouseDown(page, boxInfo.startX, boxInfo.y, MOD_FLAG);
      await mouseMove(page, boxInfo.toX, boxInfo.toY, MOD_FLAG);
      await mouseUp(page, boxInfo.toX, boxInfo.toY, MOD_FLAG);
      assert.deepEqual(await selectedIds(page), [order[1]], 'Ctrl/Cmd+marquee XORs item 0 off and item 1 on');

      // Navigating into a folder clears selection.
      await clickOn(page, `${folderCard(ids.subpack)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Subpack'`, 10000));
      assert.equal((await selectedIds(page)).length, 0, 'folder navigation clears selection');
      assert.equal(await page.evaluate(`!!${q('[data-testid=bulk-selection-bar]')}`), false);
      await page.evaluate('history.back()');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Marquee Pack'`, 10000));

      // List view selection + dark theme visual/style checks + sameRows.
      await clickOn(page, '.oa-tool[aria-label="List view"]');
      assert.ok(await page.waitFor(`!!${q('.oa-list [data-folder-card]')}`, 5000));
      await clickOn(page, `${folderCard(ids.subpack)} .oa-sel-btn`);
      await clickOn(page, `${card(ids.packItems[0])} .oa-sel-btn`);
      assert.equal((await selectedIds(page)).length, 2);
      await sameRows(page);

      await page.colorScheme('dark');
      assert.ok(await page.waitFor(`${q('.oa-page')}?.dataset.theme === 'dark'`, 5000));
      const darkStyle = await page.evaluate(`(() => {
        const bar = getComputedStyle(${q('[data-testid=bulk-selection-bar]')});
        const row = getComputedStyle(${q(`.oa-list ${card(ids.packItems[0])}`)});
        return { barBg: bar.backgroundColor, rowShadow: row.boxShadow };
      })()`);
      assert.notEqual(darkStyle.rowShadow, 'none', 'selected row has inset highlight in dark mode');
      await sameRows(page);

      // Bulk Pin & Unpin on mixed folder + artifact.
      await clickOn(page, '[data-testid=bulk-pin]');
      assert.ok(await until(async () => {
        const f = (await folders()).find(x => x.id === ids.subpack);
        const a = await api(`artifact?id=${encodeURIComponent(ids.packItems[0])}`);
        return f?.pinned === true && a.pinned === true;
      }, 10000), 'both folder and artifact pinned via bulk action');
      assert.ok(await page.waitFor(`(() => { const b = ${q('[data-testid=bulk-pin]')}; return Boolean(b && !b.disabled && b.textContent.includes('Unpin')); })()`, 5000));
      await clickOn(page, '[data-testid=bulk-pin]');
      assert.ok(await until(async () => {
        const f = (await folders()).find(x => x.id === ids.subpack);
        const a = await api(`artifact?id=${encodeURIComponent(ids.packItems[0])}`);
        return f?.pinned === false && a.pinned === false;
      }, 10000), 'both unpinned via bulk action');

      // Switch back to Grid & light theme, clear selection, test Bulk Move.
      await page.colorScheme('light');
      await clickOn(page, '.oa-tool[aria-label="Grid view"]');
      assert.ok(await page.waitFor(`(() => { const b = ${q('[data-testid=bulk-clear]')}; return Boolean(b && !b.disabled); })()`, 5000));
      await clickOn(page, '[data-testid=bulk-clear]');
      assert.equal((await selectedIds(page)).length, 0);

      const moveTargets = [ids.packItems[1], ids.packItems[2]];
      for (const id of moveTargets) await clickOn(page, `${card(id)} .oa-sel-btn`);
      await clickOn(page, '[data-testid=bulk-move]');
      assert.ok(await page.waitFor(`!!${q(MOVE_DIALOG)}`, 5000));
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${ids.subpack}"]`);
      await clickOn(page, `${MOVE_DIALOG} button[type=submit]`);
      assert.ok(await page.waitFor(`!${q(MOVE_DIALOG)} && !${q(card(moveTargets[0]))} && !${q(card(moveTargets[1]))}`, 10000), 'moved artifacts leave Marquee Pack');
      assert.equal(await filedIn(moveTargets[0]), ids.subpack);
      assert.equal(await filedIn(moveTargets[1]), ids.subpack);

      // Bulk Delete two artifacts.
      const delTargets = [ids.packItems[3], ids.packItems[4]];
      for (const id of delTargets) await clickOn(page, `${card(id)} .oa-sel-btn`);
      await clickOn(page, '[data-testid=bulk-delete]');
      assert.ok(await page.waitFor(`!!${q('[data-testid=bulk-delete-dialog]')}`, 5000));
      await clickOn(page, '[data-testid=bulk-delete-confirm]');
      assert.ok(await page.waitFor(`!${q('[data-testid=bulk-delete-dialog]')} && !${q(card(delTargets[0]))} && !${q(card(delTargets[1]))}`, 10000), 'deleted artifacts removed from view');
      assert.equal((await selectedIds(page)).length, 0);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(m) Duplicate right after Copy link duplicates in the same folder with toast, dark theme, and reload persistence', T, async () => {
    const caller = { session: 'maker-1', workspace: ctx.workspace };
    const folderRes = await api('folders.create', { name: 'DupOrigin' });
    const originId = folderRes.folder.id;
    const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Dup Source', open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    const srcId = idOf(made.url);
    await api('folders.move', { kind: 'artifact', id: srcId, to: originId });

    const page = await loadFolder(originId);
    try {
      await moreOf(page, card(srcId));
      const labels = await page.evaluate("[...document.querySelectorAll('.oa-menu > [role^=menuitem]')].map(e => e.querySelector('.oa-menu-label')?.textContent ?? e.textContent.trim())");
      const copyLinkIdx = labels.indexOf('Copy link');
      assert.ok(copyLinkIdx >= 0, `expected Copy link in ${JSON.stringify(labels)}`);
      assert.equal(labels[copyLinkIdx + 1], 'Duplicate', `Duplicate must sit right after Copy link: ${JSON.stringify(labels)}`);
      assert.ok(labels.includes('Copy artifact'), `expected Copy artifact in ${JSON.stringify(labels)}`);

      // Verify the Duplicate icon path fits cleanly inside its 16x16 viewBox.
      const dupSvg = await page.evaluate(`(() => {
        const btn = document.querySelector('.oa-menu [data-testid=action-duplicate]');
        const svg = btn?.querySelector('svg');
        const b = svg?.querySelector('path')?.getBBox();
        return { viewBox: svg?.getAttribute('viewBox'), x: b?.x, y: b?.y, right: (b?.x ?? 0) + (b?.width ?? 0), bottom: (b?.y ?? 0) + (b?.height ?? 0) };
      })()`);
      assert.equal(dupSvg.viewBox, '0 0 16 16');
      assert.ok(dupSvg.x >= 0 && dupSvg.y >= 0 && dupSvg.right <= 16 && dupSvg.bottom <= 16, JSON.stringify(dupSvg));

      await clickOn(page, '.oa-menu [data-testid=action-duplicate]');
      assert.ok(await page.waitFor(`${q('.oa-toast')}?.textContent.includes('Duplicated')`, 10000), 'toast confirms duplicate');

      let copyRecord;
      assert.ok(
        await until(async () => {
          const list = (await api('artifacts')).artifacts;
          copyRecord = list.find(a => a.id !== srcId && a.folderId === originId && a.title === 'Copy of Dup Source');
          return !!copyRecord;
        }, 10000),
        'duplicated artifact saved in same folder with distinguishable title',
      );
      assert.ok(await page.waitFor(`!!${q(card(srcId))} && !!${q(card(copyRecord.id))}`, 10000), 'both original and duplicate cards show');

      // Dark theme renders duplicate cleanly without console/page errors.
      await page.colorScheme('dark');
      assert.ok(await page.waitFor(`${q('.oa-page')}?.dataset.theme === 'dark'`, 5000));
      assert.ok(await page.evaluate(`!!${q(card(copyRecord.id))}`));
      await page.colorScheme('light');

      // Reload persists both original and duplicate in the folder.
      const reloaded = await loadFolder(originId);
      try {
        assert.ok(await reloaded.waitFor(`!!${q(card(srcId))} && !!${q(card(copyRecord.id))}`, 10000));
        assert.deepEqual(reloaded.problems, []);
      } finally {
        await reloaded.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(n) Copy and Paste artifact works via menus, empty-folder state, and Ctrl/Cmd+C/V while preserving link paste', T, async () => {
    const MOD = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    const caller = { session: 'maker-1', workspace: ctx.workspace };
    const dstA = (await api('folders.create', { name: 'PasteMenuDst' })).folder.id;
    const dstB = (await api('folders.create', { name: 'PasteEmptyDst' })).folder.id;
    const dstC = (await api('folders.create', { name: 'PasteKeyDst' })).folder.id;
    const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Clip Source', open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    const srcId = idOf(made.url);

    const page = await loadHome();
    try {
      // 1. Copy via card context menu and Paste via target folder card menu.
      await moreOf(page, card(srcId));
      await clickOn(page, '.oa-menu [data-testid=action-copy-artifact]');
      assert.ok(await page.waitFor(`${q('.oa-toast')}?.textContent.includes('Copied')`, 5000));

      await page.evaluate(`${q(folderCard(dstA))}.scrollIntoView({ block: 'center' })`);
      await moreOf(page, folderCard(dstA));
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=folder-paste]')}`, 5000), 'folder menu shows Paste here');
      await clickOn(page, '.oa-menu [data-testid=folder-paste]');
      let pastedMenu;
      assert.ok(
        await until(async () => {
          pastedMenu = (await api('artifacts')).artifacts.find(a => a.folderId === dstA && a.title === 'Copy of Clip Source');
          return !!pastedMenu;
        }, 10000),
        'artifact pasted into PasteMenuDst via folder menu',
      );

      // 2. Shared-link paste still opens Import from link dialog even while copiedArtifact is active.
      await page.evaluate(`(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'https://openartifacts.net/a/abcdefghij0123456789');
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
      assert.ok(await page.waitFor(`!!${q(IMPORT_DIALOG)}`, 5000), 'shared link paste still opens Import dialog');
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${q(IMPORT_DIALOG)}`, 5000));

      // 3. Empty folder state Paste button.
      await page.evaluate(`${q('.oa-toast-close')}?.click(); ${q(folderCard(dstB))}.scrollIntoView({ block: 'center' })`);
      await clickOn(page, `${folderCard(dstB)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'PasteEmptyDst'`, 10000));
      assert.ok(await page.waitFor(`!!${q('[data-testid=folder-empty-paste]')}`, 5000));
      await clickOn(page, '[data-testid=folder-empty-paste]');
      let pastedEmpty;
      assert.ok(
        await until(async () => {
          pastedEmpty = (await api('artifacts')).artifacts.find(a => a.folderId === dstB && a.title === 'Copy of Clip Source');
          return !!pastedEmpty;
        }, 10000),
        'empty-folder paste creates copy',
      );
      assert.ok(await page.waitFor(`!!${q(card(pastedEmpty.id))}`, 10000), 'empty-folder paste displays copy');

      // 4. Keyboard Ctrl/Cmd+C on focused card and Ctrl/Cmd+V inside PasteKeyDst.
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      assert.ok(await page.waitFor(`!!${q(card(srcId))}`, 10000));
      await page.evaluate(`${q(`${card(srcId)} .oa-card`)}.scrollIntoView({ block: 'center' }); ${q(`${card(srcId)} .oa-card`)}.focus()`);
      await page.press('c', MOD);
      assert.ok(await page.waitFor(`${q('.oa-toast')}?.textContent.includes('Clip Source')`, 5000));

      await page.evaluate(`${q('.oa-toast-close')}?.click(); ${q(folderCard(dstC))}.scrollIntoView({ block: 'center' })`);
      await clickOn(page, `${folderCard(dstC)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'PasteKeyDst'`, 10000));
      await page.press('v', MOD);
      let pastedKey;
      assert.ok(
        await until(async () => {
          pastedKey = (await api('artifacts')).artifacts.find(a => a.folderId === dstC && a.title === 'Copy of Clip Source');
          return !!pastedKey;
        }, 10000),
        'Ctrl/Cmd+V pastes into current folder',
      );
      assert.ok(await page.waitFor(`!!${q(card(pastedKey.id))}`, 10000), 'Ctrl/Cmd+V displays copy');

      // Reload confirms persistence in PasteKeyDst.
      const reloaded = await loadFolder(dstC);
      try {
        assert.ok(await reloaded.waitFor(`!!${q(card(pastedKey.id))}`, 10000));
        assert.deepEqual(reloaded.problems, []);
      } finally {
        await reloaded.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(t) Open in new tab in a menu opens the artifact or folder in a new tab, and the page stays', T, async () => {
    const folder = await api('folders.create', { name: 'Tabs', parentId: null }).then(made => made.folder.id);
    const link = '.oa-menu [data-testid=open-new-tab]';
    // A page for each: the tab that opens takes the front, and a tab behind takes no more mouse input.
    const open = async (item, addressOf, how) => {
      const page = await loadHome();
      try {
        assert.ok(await page.waitFor(`!!${q(item)}`, 10000), `${item} is on the home page`);
        const { itemSelector, address } = await addressOf(page);
        await moreOf(page, itemSelector);
        assert.equal(await page.evaluate(`${q('.oa-menu [role=menuitem]')}.dataset.testid`), 'open-new-tab', 'first in the menu');
        assert.equal(await page.evaluate(`${q(link)}.href`), address);
        assert.ok(await page.waitFor(`document.activeElement === ${q(link)}`, 5000), 'the keyboard is on it');
        const before = await page.evaluate('location.href');
        const count = async () => (await ctx.browser.tabs()).filter(url => url === address).length;
        const had = await count();
        if (how === 'Enter') await page.press('Enter');
        else await clickOn(page, link);
        assert.ok(await until(async () => (await count()) === had + 1, 10000), `a tab opens at ${address}`);
        // Asked from here: the page is now behind the new tab, where waitFor's in-page polling stalls.
        assert.ok(await until(() => page.evaluate(`!${q('.oa-menu')}`), 5000), 'the menu closes');
        assert.equal(await page.evaluate(`document.activeElement === ${q(`${itemSelector} .oa-act[aria-haspopup=menu]`)}`), true, 'focus is back on More');
        assert.equal(await page.evaluate('location.href'), before, 'the page stays');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    };
    // Whichever artifact is on the home page: the cases before this one file some away.
    await open('[data-artifact]', async page => {
      const id = await page.evaluate(`${q('[data-artifact]')}.dataset.artifact`);
      return { itemSelector: card(id), address: `${ctx.state.url}/a/${id}` };
    }, 'Enter');
    await open(folderCard(folder), async () => ({ itemSelector: folderCard(folder), address: `${ctx.state.url}/#folder/${folder}` }), 'click');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The same page as a site's library hands it to a person (`fixtures/library-site/main.tsx`, bundled here with esbuild
// and served on a free port): roles, folders shared with the person, the Shared and Only you marks, Share, and the
// dialog that asks before a move changes who can open something. The routes are kept in the page, shaped as a site
// answers; what the page asked of them and of the host is in `window.site`.
//
//  (s1) A viewer's artifact and a viewer's folder: no Rename, Move to or Delete in their menus, neither can be dragged,
//       and the folder neither lights up nor takes a drop of the person's own artifact.
//  (s2) Someone else's folders say Shared with you on the home page; the person's own say Shared (an icon) or Only you
//       (for a screen reader). Move to lists them after the person's own, under Shared with you, with By {name}.
//  (s3) A move into a shared folder (Move to, then a drag) brings up "Change who can open …?": Cancel moves nothing;
//       Move artifact sends it again with the preview's digest, and it moves.
//  (s4) Share: in a folder's menu and on the folder's page (with its Shared or Only you beside the title), each one
//       calls the host's shareFolder.
//
// `OA_E2E_SHOTS=<folder>` also saves `shared-home.png`, `shared-move-to.png` and `shared-confirm.png`.
describe('library folders on a site’s library page', { skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false }, () => {
  const ctx = {};
  const MINE = 'fld_mine000001';
  const TEAM = 'fld_team000001';
  const ADA = 'fld_ada0000001';
  const GRACE = 'fld_grace00001';
  const NOTES = 'art_notes00001';
  const DECK = 'art_deck000001';
  const VIEWED = 'art_viewed0001';
  const CONFIRM = '[data-testid=folder-move-confirm]';
  const SITE_HOME = `!!document.querySelector('[data-folder-card="${MINE}"]') && !!document.querySelector('[data-artifact="${NOTES}"]')`;

  before(async () => {
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: [path.join(repoRoot, 'e2e', 'fixtures', 'library-site', 'main.tsx')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      write: false,
      logLevel: 'error',
    });
    const js = bundle.outputFiles[0].text;
    const html = '<!doctype html><meta charset="utf-8"><title>Site library</title><link rel="icon" href="data:,"><body style="margin:0"><div id="root" style="height:100vh"></div><script type="module" src="/main.js"></script>';
    const http = await import('node:http');
    ctx.server = http.createServer((req, res) => {
      if (req.url === '/main.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      if (req.url === '/' || req.url?.startsWith('/?')) return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      res.writeHead(404).end();
    });
    await new Promise(done => ctx.server.listen(0, '127.0.0.1', done));
    ctx.url = `http://127.0.0.1:${ctx.server.address().port}/`;
    ctx.browser = await launch({ width: 1280, height: 860 });
  });

  after(async () => {
    await ctx.browser?.close();
    await new Promise(done => (ctx.server ? ctx.server.close(done) : done()));
  });

  const more = '.oa-path .oa-crumb-link[aria-expanded]:not([aria-current])';
  const first = '.oa-menu [role=menuitem]';
  const drafts = '?folder=fld_path000004';
  const loadDrafts = (suffix = '') => ctx.browser.load(ctx.url + drafts + suffix, {
    ready: `${q(TITLE)}?.textContent === 'Drafts'`, ignore: IGNORE,
  });

  for (const gesture of ['Ctrl+click', 'middle click']) {
    it(`folded path opens a new tab on ${gesture} and keeps the source folder`, T, async () => {
      const page = await loadDrafts();
      try {
        await clickOn(page, more);
        const address = ctx.url + '?folder=' + MINE;
        assert.equal(await page.evaluate(`${q(first)}.href`), address);
        assert.ok(!(await ctx.browser.tabs()).includes(address));
        const [x, y] = await middle(page, first);
        if (gesture === 'Ctrl+click') await page.click(x, y, { ctrl: true });
        else await page.dragMouse([x, y], [x, y], { button: 'middle', steps: 1 });
        const tab = await ctx.browser.popup(5000, address);
        try {
          assert.ok(await until(() => tab.evaluate(`${q(TITLE)}?.textContent === 'Mine'`), 5000));
          assert.equal(await tab.evaluate('location.href'), address);
          assert.equal(await page.evaluate('location.href'), ctx.url + drafts);
          assert.equal(await page.evaluate(`${q(TITLE)}.textContent`), 'Drafts');
          assert.deepEqual(page.problems, []);
        } finally {
          await tab.close();
        }
      } finally {
        await page.close();
      }
    });
  }

  for (const buttons of [false, true]) {
    it(`folded path on mount and resize, keyboard and focus (buttons=${buttons})`, T, async () => {
      const page = await loadDrafts(buttons ? '&buttons' : '');
      try {
        assert.ok(await page.waitFor(`!!${q(more)}`, 3000), 'folded on narrow mount');
        await page.evaluate("document.getElementById('root').style.width = '1200px'");
        assert.ok(await page.waitFor(`!!${q('.oa-path .oa-crumb-link[data-move-to="' + MINE + '"]')}`, 3000));
        await page.evaluate("document.getElementById('root').style.width = '460px'");
        await clickOn(page, more);
        assert.ok(await page.waitFor(`document.activeElement === ${q(first)}`, 3000));
        assert.equal(await page.evaluate(`${q(first)}.tagName`), buttons ? 'BUTTON' : 'A');
        await page.press('Escape');
        assert.ok(await page.waitFor(`document.activeElement === ${q(more)}`, 3000));
        await page.press('Enter');
        assert.ok(await page.waitFor(`document.activeElement === ${q(first)}`, 3000));
        if (buttons) await page.press('Enter');
        else for (const type of ['rawKeyDown', 'keyUp']) {
          await page.cdp('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        }
        assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Mine'`, 3000));
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });
  }

  const load = () => ctx.browser.load(ctx.url, { ready: SITE_HOME, ignore: IGNORE });
  const middle = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `nothing matches ${selector}`);
    return page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  };
  const clickOn = async (page, selector) => page.click(...(await middle(page, selector)));
  const moreOf = async (page, item) => {
    await page.hover(...(await middle(page, item)));
    await clickOn(page, `${item} .oa-actions .oa-act[aria-haspopup=menu]`);
    assert.ok(await page.waitFor(`!!document.querySelector('.oa-menu')`, 5000), `the menu of ${item} opens`);
  };
  /** Escape until no menu is open (a submenu's Escape closes the submenu first). */
  const closeMenu = async page => {
    for (let n = 0; n < 3 && (await page.evaluate(`!!document.querySelector('.oa-menu')`)); n++) {
      await page.press('Escape');
      await page.waitFor(`!document.querySelector('.oa-submenu')`, 2000);
    }
    assert.ok(await page.waitFor(`!document.querySelector('.oa-menu')`, 5000), 'the menu closes');
  };
  /** The menu's items: an artifact's by their words, a folder's by `data-act`. */
  const menuItems = page => page.evaluate("[...document.querySelectorAll('.oa-menu > [role^=menuitem], .oa-menu > .oa-menu-row > [role^=menuitem]')].map(e => e.dataset.act ?? e.querySelector('.oa-menu-label')?.textContent ?? e.textContent.trim())");
  const site = page => page.evaluate('window.site');

  it('right-click reuses the More menu for folders and artifacts in grid and list', T, async () => {
    const page = await load();
    try {
      for (const layout of ['grid', 'list']) {
        if (layout === 'list') await clickOn(page, '.oa-tool[aria-label="List view"]');
        for (const item of [card(VIEWED), card(NOTES), folderCard(GRACE), folderCard(MINE)]) {
          const row = `.oa-${layout} ${item}`;
          const more = `${row} button[aria-haspopup="menu"]`;
          await page.hover(...await middle(page, row));
          await clickOn(page, more);
          assert.ok(await page.waitFor(`!!${q('.oa-menu')}`, 5000));
          const expected = await menuItems(page);
          await closeMenu(page);
          const [x, y] = await middle(page, `${row} .oa-${layout === 'grid' ? 'card' : 'row'}`);
          await page.rightClick(x, y);
          assert.ok(await page.waitFor(`!!${q('.oa-menu')}`, 5000));
          assert.deepEqual(await menuItems(page), expected);
          assert.equal(await page.evaluate(`!!parseFloat(${q('.oa-menu')}.style.left)`), true, 'positioned from pointer, not button');
          await closeMenu(page);
          assert.equal(await page.evaluate(`document.activeElement === ${q(more)}`), true);
        }
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('opens the focused item context menu with Shift+F10 and returns focus on Escape', T, async () => {
    const page = await load();
    try {
      for (const layout of ['grid', 'list']) {
        if (layout === 'list') await clickOn(page, '.oa-tool[aria-label="List view"]');
        for (const row of [card(NOTES), folderCard(MINE)]) {
          const trigger = `${row} .oa-${layout === 'grid' ? 'card' : 'row'}`;
          const more = `${row} button[aria-haspopup="menu"]`;
          await page.evaluate(`${q(trigger)}.focus()`);
          assert.equal(await page.evaluate(`document.activeElement === ${q(trigger)}`), true);
          for (const type of ['rawKeyDown', 'keyUp']) {
            await page.cdp('Input.dispatchKeyEvent', { type, key: 'F10', code: 'F10', windowsVirtualKeyCode: 121, modifiers: 8 });
          }
          assert.ok(await page.waitFor("document.activeElement?.closest('.oa-menu')", 5000), `Shift+F10 focuses a menu item in ${layout}: ${row}`);
          await closeMenu(page);
          assert.equal(await page.evaluate(`document.activeElement === ${q(more)}`), true);
        }
      }
      assert.deepEqual(page.problems, []);
    } finally { await page.close(); }
  });

  it('clamps a context menu at the right edge and leaves search editing native', T, async () => {
    const page = await load();
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 580, deviceScaleFactor: 1, mobile: false });
      await page.colorScheme('dark');
      await page.cdp('Page.reload', { ignoreCache: true });
      assert.ok(await page.waitFor("document.querySelector('.oa-page')?.dataset.theme === 'dark'", 5000), 'the compact list uses the dark theme');
      await clickOn(page, '.oa-tool[aria-label="List view"]');
      const row = `.oa-list ${card(NOTES)}`;
      await middle(page, row);
      const [x, y] = await page.evaluate(`(() => { const r = ${q(`${row} .oa-row`)}.getBoundingClientRect(); return [Math.min(innerWidth - 3, r.right - 3), r.top + r.height / 2]; })()`);
      await page.rightClick(x, y);
      assert.ok(await page.waitFor("document.activeElement?.closest('.oa-menu')", 5000));
      const bounds = await page.evaluate(`(() => { const r = ${q('.oa-menu')}.getBoundingClientRect(); return { right: r.right, bottom: r.bottom, width: r.width, vw: innerWidth, vh: innerHeight }; })()`);
      assert.ok(x + bounds.width > bounds.vw, 'the click requires horizontal clamping');
      assert.ok(bounds.right <= bounds.vw - 7 && bounds.bottom <= bounds.vh - 7, JSON.stringify(bounds));
      await closeMenu(page);
      await clickOn(page, '.oa-tools .oa-tool[aria-label="Search artifacts"]');
      const input = '.oa-search input';
      await page.evaluate(`window.lastEditingContextMenu = null; document.addEventListener('contextmenu', e => { window.lastEditingContextMenu = { input: e.target === ${q(input)}, cancelled: e.defaultPrevented, trusted: e.isTrusted }; }, {once:true})`);
      await page.rightClick(...await middle(page, input));
      assert.ok(await page.waitFor('window.lastEditingContextMenu !== null', 5000));
      assert.deepEqual(await page.evaluate('window.lastEditingContextMenu'), { input: true, cancelled: false, trusted: true });
      assert.equal(await page.evaluate("!!document.querySelector('.oa-menu')"), false);
      assert.deepEqual(page.problems, []);
    } finally { await page.close(); }
  });

  it('puts the hosted Duplicate action right after Copy link from both menu triggers', T, async () => {
    const page = await ctx.browser.load(new URL('?duplicate-menu', ctx.url).href, { ready: SITE_HOME, ignore: IGNORE });
    const owned = card('art_pageowner1');
    try {
      await moreOf(page, owned);
      const moreRows = await menuItems(page);
      const copyIndex = moreRows.indexOf('Copy link');
      assert.ok(copyIndex >= 0, 'Copy link is available');
      assert.equal(moreRows[copyIndex + 1], 'Duplicate…');
      const dupSvg = await page.evaluate(`(() => {
        const btn = [...document.querySelectorAll('.oa-menu [role=menuitem]')].find(e => e.textContent.trim() === 'Duplicate…');
        const svg = btn?.querySelector('svg');
        const b = svg?.querySelector('path')?.getBBox();
        return { viewBox: svg?.getAttribute('viewBox'), x: b?.x, y: b?.y, right: (b?.x ?? 0) + (b?.width ?? 0), bottom: (b?.y ?? 0) + (b?.height ?? 0) };
      })()`);
      assert.equal(dupSvg.viewBox, '0 0 16 16');
      assert.ok(dupSvg.x >= 0 && dupSvg.y >= 0 && dupSvg.right <= 16 && dupSvg.bottom <= 16, JSON.stringify(dupSvg));
      await closeMenu(page);

      await page.rightClick(...await middle(page, `${owned} .oa-card`));
      assert.ok(await page.waitFor(`!!${q('.oa-menu')}`, 5000));
      assert.deepEqual(await menuItems(page), moreRows);
      const duplicate = "[...document.querySelectorAll('.oa-menu [role=menuitem]')].find(e => e.textContent.trim() === 'Duplicate…')";
      await page.evaluate(`${duplicate}.focus()`);
      await page.press('Enter');
      assert.ok(await page.waitFor("window.site.duplicates.length === 1 && !document.querySelector('.oa-menu')", 5000));
      assert.deepEqual((await site(page)).duplicates, ['art_pageowner1']);

      for (const item of [card('art_pageview01'), card(NOTES)]) {
        await moreOf(page, item);
        assert.ok(!(await menuItems(page)).includes('Duplicate…'), 'only an owned Page can be duplicated');
        await closeMenu(page);
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s1) a viewer’s artifact and folder: no Rename, Move to or Delete, and no drag', T, async () => {
    const page = await load();
    try {
      await moreOf(page, card(VIEWED));
      assert.deepEqual(await menuItems(page), ['Pin', 'Copy link', 'Share…'], 'a viewer pins, copies the link and opens Share');
      await closeMenu(page);
      await moreOf(page, card(NOTES));
      assert.deepEqual(await menuItems(page), ['Pin', 'Rename', 'Copy link', 'Share…', 'Move to', 'Delete'], 'the owner has everything');
      await closeMenu(page);
      await moreOf(page, folderCard(GRACE));
      assert.deepEqual(await menuItems(page), ['pin', 'share', 'copy'], 'a viewer’s folder: pin, share, copy link');
      await closeMenu(page);
      await moreOf(page, folderCard(ADA));
      assert.deepEqual(await menuItems(page), ['pin', 'share', 'copy'], 'an editor’s folder: no rename, move or delete either');
      await closeMenu(page);
      await moreOf(page, folderCard(MINE));
      assert.deepEqual(await menuItems(page), ['pin', 'rename', 'describe', 'instruct', 'move', 'share', 'copy', 'delete'], 'the owner’s folder: everything');
      await closeMenu(page);
      const draggable = await page.evaluate(`({
        viewer: ${q(card(VIEWED))}.getAttribute('draggable'),
        mine: ${q(card(NOTES))}.getAttribute('draggable'),
        grace: ${q(folderCard(GRACE))}.getAttribute('draggable'),
        team: ${q(folderCard(TEAM))}.getAttribute('draggable'),
      })`);
      assert.deepEqual(draggable, { viewer: null, mine: 'true', grace: null, team: 'true' }, 'what may not move cannot be dragged');

      // The person's own artifact dragged onto the viewer's folder: it does not light up, and nothing is asked.
      let seen = null;
      await page.dragDrop(await middle(page, `${card(DECK)} .oa-card`), await middle(page, folderCard(GRACE)), {
        steps: 8,
        over: async () => {
          await page.waitFor(`!!${q(folderCard(GRACE))}.dataset.drop`, 2000);
          seen = await page.evaluate(`${q(folderCard(GRACE))}.dataset.drop ?? null`);
        },
      });
      assert.equal(seen, 'shut', 'the folder shows it takes nothing');
      await sleep(300);
      assert.deepEqual((await site(page)).moves, [], 'no move was asked');
      assert.equal(await page.evaluate(`!!${q(card(DECK))}`), true, 'it stays');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s2) folders shared with the person, the marks, and Move to’s Shared with you', T, async () => {
    const page = await load();
    try {
      const marks = await page.evaluate(`({
        ada: ${q(`${folderCard(ADA)} .oa-meta`)}.textContent,
        grace: ${q(`${folderCard(GRACE)} .oa-meta`)}.textContent,
        team: ${q(`${folderCard(TEAM)} [data-access]`)}?.getAttribute('aria-label') ?? null,
        mine: ${q(`${folderCard(MINE)} [data-access]`)}?.textContent ?? null,
        mineShown: ${q(`${folderCard(MINE)} [data-access]`)}?.getBoundingClientRect().width ?? null,
      })`);
      assert.deepEqual(marks, { ada: 'Shared with you', grace: 'Shared with you', team: 'Shared', mine: ', Only you', mineShown: 1 }, JSON.stringify(marks));
      await shots(page, 'shared-home.png');

      await moreOf(page, card(NOTES));
      await clickOn(page, '.oa-menu [data-testid=move-to]');
      assert.ok(await page.waitFor(`!!${q('[data-testid=move-shared-group]')}`, 5000), 'a Shared with you group');
      const listed = await page.evaluate(`[...document.querySelectorAll('.oa-move-list > *')].map(e => e.dataset.testid === 'move-shared-group' ? '[' + e.textContent + ']' : e.matches('[role=separator]') ? '—' : e.querySelector('.oa-menu-label').textContent + (e.querySelector('.oa-move-path') ? ' / ' + e.querySelector('.oa-move-path').textContent : '') + (e.querySelector('.oa-move-access') ? ' · ' + e.querySelector('.oa-move-access').textContent : '') + (e.getAttribute('aria-disabled') === 'true' ? ' (off)' : ''))`);
      assert.deepEqual(
        listed,
        ['Mine · Only you', 'Team · Shared', '—', '[Shared with you]', 'Launch plans / By Ada Lovelace · Shared', 'Read only / By Grace Hopper · Shared (off)'],
        JSON.stringify(listed),
      );
      await shots(page, 'shared-move-to.png');
      await closeMenu(page);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s3) a move into a shared folder asks first: Cancel moves nothing, Move artifact moves it', T, async () => {
    const page = await load();
    try {
      await moreOf(page, card(NOTES));
      await clickOn(page, '.oa-menu [data-testid=move-to]');
      await clickOn(page, `.oa-move-item[data-folder-id="${TEAM}"]`);
      assert.ok(await page.waitFor(`!!${q(CONFIRM)}`, 5000), 'the dialog asks');
      const asked = await page.evaluate(`({ title: ${q(`${CONFIRM} h2`)}.textContent, body: [...document.querySelectorAll(${JSON.stringify(`${CONFIRM} p`)})].map(p => p.textContent), focus: document.activeElement.textContent })`);
      assert.deepEqual(asked, {
        title: 'Change who can open My notes?',
        body: ['Moving it into Team shares it with 3 people.', 'Anyone with access to Team, now or later, gets that access to this artifact, which can include editing.'],
        focus: 'Cancel',
      });
      assert.equal(await page.evaluate(`!!${q(card(NOTES))}`), true, 'still on the home page while it asks');
      await shots(page, 'shared-confirm.png');
      await clickOn(page, `${CONFIRM} .oa-btn:not([data-primary])`);
      assert.ok(await page.waitFor(`!${q(CONFIRM)}`, 5000), 'Cancel closes it');
      await sleep(200);
      assert.deepEqual((await site(page)).moves, [[{ kind: 'artifact', id: NOTES }, TEAM, null, null]], 'asked once, without a yes');
      assert.equal(await page.evaluate(`!!${q(card(NOTES))}`), true, 'it stays');

      // A drag onto the shared folder asks too; Move artifact sends the digest, and it moves.
      await page.dragDrop(await middle(page, `${card(NOTES)} .oa-card`), await middle(page, folderCard(TEAM)), { steps: 8 });
      assert.ok(await page.waitFor(`!!${q(CONFIRM)}`, 5000), 'the dialog asks after a drag');
      assert.equal(await page.evaluate(`${q(`${CONFIRM} [data-primary]`)}.textContent`), 'Move artifact');
      await clickOn(page, `${CONFIRM} [data-primary]`);
      assert.ok(await page.waitFor(`!${q(CONFIRM)} && !${q(card(NOTES))}`, 5000), 'it leaves the home page');
      const moves = (await site(page)).moves;
      assert.deepEqual(moves.slice(1), [
        [{ kind: 'artifact', id: NOTES }, TEAM, null, null],
        [{ kind: 'artifact', id: NOTES }, TEAM, null, 'digest-1'],
      ]);
      await clickOn(page, `${folderCard(TEAM)} .oa-card`);
      assert.ok(await page.waitFor(`!!${q(card(NOTES))}`, 10000), 'on the folder’s page');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s4) Share in a folder’s menu and on its page calls the host', T, async () => {
    const page = await load();
    try {
      await moreOf(page, folderCard(MINE));
      await clickOn(page, '.oa-menu [data-act=share]');
      assert.deepEqual((await site(page)).shares, [MINE]);
      await clickOn(page, `${folderCard(MINE)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Mine'`, 10000));
      assert.equal(await page.evaluate(`${q('.oa-folder-heading .oa-access-badge')}?.textContent`), 'Only you');
      await clickOn(page, '[data-testid=folder-share]');
      assert.deepEqual((await site(page)).shares, [MINE, MINE]);
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      await clickOn(page, `${folderCard(TEAM)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Team'`, 10000));
      assert.equal(await page.evaluate(`${q('.oa-folder-heading .oa-access-badge')}?.textContent`), 'Shared');
      // Someone else's folder, as a viewer: nothing can be made or put in it, so no New and an empty page that says
      // only that; it is shared (with the person), so Share shows them who has it.
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      await clickOn(page, `${folderCard(GRACE)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Read only'`, 10000));
      const tools = await page.evaluate(`({ share: !!${q('[data-testid=folder-share]')}, newButton: !!${q(NEW)}, empty: ${q('[data-testid=folder-empty]')}?.textContent ?? null })`);
      assert.deepEqual(tools, { share: true, newButton: false, empty: 'Nothing in Read only yet' }, JSON.stringify(tools));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s5) mixed-permission bulk selection gates Move/Delete and confirms bulk move into shared folder', T, async () => {
    const MOD = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    const page = await load();
    try {
      const barState = () =>
        page.evaluate(`({
          count: ${q('[data-testid=bulk-count]')}?.textContent ?? null,
          pin: !!${q('[data-testid=bulk-pin]')},
          move: !!${q('[data-testid=bulk-move]')},
          del: !!${q('[data-testid=bulk-delete]')},
        })`);

      // Select two owned artifacts: Pin, Move to..., Delete are all available.
      for (const id of [NOTES, DECK]) {
        const [x, y] = await middle(page, `${card(id)} .oa-card`);
        await page.click(x, y, MOD);
      }
      assert.deepEqual(await barState(), { count: '2 selected', pin: true, move: true, del: true });

      // Add a viewer artifact: Move and Delete hide; Pin stays.
      const [vx, vy] = await middle(page, `${card(VIEWED)} .oa-card`);
      await page.click(vx, vy, MOD);
      assert.deepEqual(await barState(), { count: '3 selected', pin: true, move: false, del: false });

      // Unselect the viewer artifact: Move and Delete return.
      await page.click(vx, vy, MOD);
      assert.deepEqual(await barState(), { count: '2 selected', pin: true, move: true, del: true });

      // Bulk move both owned artifacts into shared folder TEAM (confirms each move).
      await clickOn(page, '[data-testid=bulk-move]');
      assert.ok(await page.waitFor(`!!${q(MOVE_DIALOG)}`, 5000));
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${TEAM}"]`);
      await clickOn(page, `${MOVE_DIALOG} button[type=submit]`);

      assert.ok(await page.waitFor(`!!${q(CONFIRM)}`, 5000), 'first item asks confirmation');
      await clickOn(page, `${CONFIRM} [data-primary]`);
      assert.ok(await page.waitFor(`!!${q(CONFIRM)}`, 5000), 'second item asks confirmation');
      await clickOn(page, `${CONFIRM} [data-primary]`);
      assert.ok(await page.waitFor(`!${q(CONFIRM)} && !${q(card(NOTES))} && !${q(card(DECK))}`, 5000), 'both artifacts moved into Team');
      assert.equal(await page.evaluate(`!!${q('[data-testid=bulk-selection-bar]')}`), false);
      assert.deepEqual((await site(page)).moves, [
        [{ kind: 'artifact', id: NOTES }, TEAM, null, null],
        [{ kind: 'artifact', id: NOTES }, TEAM, null, 'digest-1'],
        [{ kind: 'artifact', id: DECK }, TEAM, null, null],
        [{ kind: 'artifact', id: DECK }, TEAM, null, 'digest-1'],
      ]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(s6) DuplicateDialog restores focus to the card More button on Escape and Cancel', T, async () => {
    const page = await ctx.browser.load(new URL('?duplicate-menu&duplicate-dialog', ctx.url).href, { ready: SITE_HOME, ignore: IGNORE });
    const owned = card('art_pageowner1');
    const moreBtn = `${owned} .oa-actions .oa-act[aria-haspopup=menu]`;
    try {
      await moreOf(page, owned);
      await clickOn(page, ".oa-menu [data-action=duplicate]");
      assert.ok(await page.waitFor(`!!${q('[data-testid=duplicate-artifact]')}`, 5000));
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${q('[data-testid=duplicate-artifact]')}`, 5000));
      assert.equal(await page.evaluate(`document.activeElement === ${q(moreBtn)}`), true, 'Escape returns focus to More button');

      await moreOf(page, owned);
      await clickOn(page, ".oa-menu [data-action=duplicate]");
      assert.ok(await page.waitFor(`!!${q('[data-testid=duplicate-artifact]')}`, 5000));
      await clickOn(page, '[data-testid=dialog-cancel]');
      assert.ok(await page.waitFor(`!${q('[data-testid=duplicate-artifact]')}`, 5000));
      assert.equal(await page.evaluate(`document.activeElement === ${q(moreBtn)}`), true, 'Cancel returns focus to More button');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
