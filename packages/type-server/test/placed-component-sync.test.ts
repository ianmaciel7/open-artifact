/**
 * A component placed from a design system keeps the version it was placed
 * with until someone syncs the canvas's copy (#71, T71-4: the owner's
 * decision of 24 December). The artboard loads the system from the canvas's
 * own copy (`project/ds/<folder>/`), so a change to the source system shows
 * nowhere on the canvas: not on a status check, a reopen, a `check`, or with
 * time. The owner's Sync copies the change in; the artboard, with the
 * component's props, stays exactly as it was written.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';
import { runCheck } from '../src/project-check.ts';

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

const BUNDLE_V1 = '/* @ds-bundle Kit */\nwindow.Kit = { Badge: (props) => React.createElement("span", { className: "kit-badge" }, props.children) };\n';
const BUNDLE_V2 = '/* @ds-bundle Kit */\nwindow.Kit = { Badge: (props) => React.createElement("strong", { className: "kit-badge kit-badge--v2" }, props.children) };\n';
const TOKENS_CSS_V1 = ':root { --kit-accent: #2563eb; }\n';
const TOKENS_CSS_V2 = ':root { --kit-accent: #dc2626; }\n';

const BOARD = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Screen</title>
  <script src="./support.js"></script>
  <link rel="stylesheet" href="ds/kit/tokens.css">
  <script src="ds/kit/components/bundle.js"></script>
</head>
<body>
<x-dc>
<div style="width: 320px; height: 120px; padding: 24px; color: var(--kit-accent, #2563eb);">
  <x-import component-from-global-scope="Kit.Badge" tone="info" style="width: 80px;">New</x-import>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":320,"height":120}}'>
class Component extends DCLogic {}
</script>
</body>
</html>
`;

interface Status { state: string; changed: number; sourceToken?: string }

describe('a placed design-system component waits for Sync (#71)', () => {
  let dir: string;
  let root: string;
  let kit: string;
  let server: TypeServer;
  let page: string;

  const onDisk = (path: string): Promise<string> => readFile(join(root, 'project', path), 'utf8');
  const served = async (path: string): Promise<string> => {
    const res = await fetch(new URL(`project/${path}`, page));
    assert.equal(res.status, 200, path);
    return res.text();
  };
  const call = async (body: Record<string, unknown>): Promise<{ status: number; body: Status }> => {
    const res = await fetch(new URL('_api/design/system-copy', page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ namespace: 'kit', ...body }) });
    return { status: res.status, body: (await res.json()) as Status };
  };
  /** Everything on the canvas a change to the source could reach: the artboard, the copy, the record. */
  const placed = async (): Promise<Record<string, string>> => ({
    board: await onDisk('Screen.dc.html'),
    bundle: await onDisk('ds/kit/components/bundle.js'),
    tokens: await onDisk('ds/kit/tokens.css'),
    servedBoard: await served('Screen.dc.html'),
    servedBundle: await served('ds/kit/components/bundle.js'),
    servedTokens: await served('ds/kit/tokens.css'),
  });

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-placed-sync-'));
    const assets = join(dir, 'assets');
    await writeFiles(assets, { 'editors/design/index.html': '<!doctype html><title>Design</title>', 'shell/index.html': '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>', 'support.js': '' });
    root = join(dir, 'Canvas');
    kit = join(dir, 'Kit');
    // The source system, as it was when the component was placed.
    await writeFiles(kit, {
      'project/design-system.json': '{"v":1,"title":"Kit"}',
      'project/README.md': '# Kit\n',
      'project/tokens.json': '{"color":"blue"}',
      'project/tokens.css': TOKENS_CSS_V1,
      'project/components/bundle.js': BUNDLE_V1,
    });
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0 });
    await server.listen();
    page = (await server.open({ root, type: 'design', title: 'Canvas' })).url;
    // Installed and placed: the copy, its record, an artboard that mounts Kit.Badge from the copy.
    await writeFiles(join(root, 'project'), {
      'ds/kit/README.md': '# Kit\n',
      'ds/kit/tokens.json': '{"color":"blue"}',
      'ds/kit/tokens.css': TOKENS_CSS_V1,
      'ds/kit/components/bundle.js': BUNDLE_V1,
      'Screen.dc.html': BOARD,
    });
    const file = join(root, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    canvas.designSystems = [{ title: 'Kit', namespace: 'kit', artifact: kit, version: null, copiedAt: '2026-12-24T00:00:00Z' }];
    await writeFile(file, `${JSON.stringify(canvas, null, 2)}\n`);
    assert.equal((await call({ action: 'status' })).body.state, 'current');
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('a change to the source system leaves the placed component as it was, and Sync then brings it in', async () => {
    const atPlacement = await placed();
    const record = await onDisk('canvas.json');

    // The system changes after the component was placed: its Badge and its accent.
    await writeFiles(kit, { 'project/components/bundle.js': BUNDLE_V2, 'project/tokens.css': TOKENS_CSS_V2 });

    // The Theme tab's check (on open and on every focus) says the copy is behind, and copies nothing.
    const status = await call({ action: 'status' });
    assert.equal(status.status, 200);
    assert.equal(status.body.state, 'behind');
    assert.equal(status.body.changed, 2);
    assert.deepEqual(await placed(), atPlacement, 'a status check changes nothing placed');

    // Opening the canvas again (a reload) and its `check` change nothing either.
    assert.equal((await server.open({ root, type: 'design', title: 'Canvas' })).url, page);
    const { findings } = await runCheck(root, 'design');
    assert.ok(findings.some((f) => f.file === 'ds/kit/' && f.level === 'warning' && f.message.startsWith('Stale copy')), 'check notes the copy is behind');
    // Nor does time: nothing watches the source and copies it in.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(await placed(), atPlacement, 'a reopen, a check or a wait changes nothing placed');
    assert.equal(await onDisk('canvas.json'), record, 'the record is not stamped before Sync');

    // The owner presses Sync (with the changes they were shown): the copy takes the new version.
    const sync = await call({ action: 'sync', sourceToken: status.body.sourceToken });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.state, 'current');
    const synced = await placed();
    assert.equal(synced.bundle, BUNDLE_V2);
    assert.equal(synced.servedBundle, BUNDLE_V2, 'the artboard now loads the new Badge');
    assert.equal(synced.servedTokens, TOKENS_CSS_V2, 'and the new accent');
    // The artboard itself, with the component's props and slot, stays exactly as written.
    assert.equal(synced.board, atPlacement.board);
    assert.equal(synced.servedBoard, atPlacement.servedBoard);
    const stamped = JSON.parse(await onDisk('canvas.json')) as { designSystems: { copiedAt: string }[] };
    assert.notEqual(stamped.designSystems[0]!.copiedAt, '2026-12-24T00:00:00Z', 'Sync stamps copiedAt');
  });

  it('check leaves the sync to the person: its stale-copy note says the canvas keeps this version until synced', async () => {
    await writeFiles(kit, { 'project/components/bundle.js': `${BUNDLE_V2}// again\n` });
    const before = await placed();
    const stale = (await runCheck(root, 'design')).findings.find((f) => f.message.startsWith('Stale copy'));
    assert.ok(stale);
    assert.match(stale.message, /keeps? (showing )?this version until (it is|someone) sync/i);
    assert.match(stale.message, /when the person asks/i);
    assert.deepEqual(await placed(), before);
  });

  it('adding a second component while the copy is behind keeps the pinned copy; Sync then updates both', async () => {
    // The source moved on (the test above); the person only asks for another artboard with the same component.
    const pinned = await placed();
    const status = await call({ action: 'status' });
    assert.equal(status.body.state, 'behind');
    await writeFiles(join(root, 'project'), { 'Second.dc.html': BOARD.replace('<title>Screen</title>', '<title>Second</title>') });
    assert.deepEqual(await placed(), pinned, 'the first artboard and the pinned copy stay as they were');
    assert.match(await served('Second.dc.html'), /ds\/kit\/components\/bundle\.js/);
    assert.equal(await served('ds/kit/components/bundle.js'), pinned.servedBundle, 'the new artboard loads the same pinned copy');
    assert.equal((await call({ action: 'status' })).body.state, 'behind', 'nothing synced by itself');
    const sync = await call({ action: 'sync', sourceToken: (await call({ action: 'status' })).body.sourceToken });
    assert.equal(sync.body.state, 'current');
    const bundle = await served('ds/kit/components/bundle.js');
    assert.equal(bundle, `${BUNDLE_V2}// again\n`, 'after Sync both artboards load the new version');
    assert.equal(await onDisk('Screen.dc.html'), pinned.board);
  });

  it("the Design skill keeps an installed copy as it is when a component is added, and copies again only on the person's Sync", async () => {
    const repo = fileURLToPath(new URL('../../../', import.meta.url));
    const skill = await readFile(join(repo, 'artifact-types/design/SKILL.md'), 'utf8');
    const ref = await readFile(join(repo, 'artifact-types/design/reference/design-systems.md'), 'utf8');
    const deck = await readFile(join(repo, 'artifact-types/slides/reference/deck-files.md'), 'utf8');
    for (const [name, text] of [['SKILL.md', skill], ['design-systems.md', ref], ['deck-files.md', deck]] as const) {
      assert.match(text.replace(/\s+/g, ' '), /already installed: use (that|its) copy as it is/i, `${name}: an installed system is used as it is`);
    }
    const flat = ref.replace(/\s+/g, ' ');
    assert.match(flat, /even when you add a component/i);
    assert.match(flat, /Update, only when the person asks for it or presses Sync/i);
    assert.match(flat, /first read the canvas's `project\/canvas\.json` to check its `designSystems` list/i);
    assert.match(flat, /<base>\/api\/components\/<Comp>\.md/i);
    assert.match(deck.replace(/\s+/g, ' '), /First read `project\/deck\.json`: if `designSystems` already has a record/i);
    assert.doesNotMatch(flat, /Read `<its root>\/project\/README\.md` first/i);
  });
});
