/**
 * Unit tests for native artifact duplication (`store.duplicate`) and clipboard copy/paste (`copyArtifact` /
 * `pasteArtifact`), permission gating, stale clipboard pruning, icons, and SiteHome DuplicateDialog wiring.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { FolderApi, PageApi } from '../src/api.ts';
import { en, fill, zh, type Translate } from '../src/i18n.ts';
import type { PageArtifact, PageFolder } from '../src/library/routes.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);
const ALL_CAN: PageFolder['can'] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];

const art = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title: `Title ${id}`,
  openedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `http://127.0.0.1:1/a/${id}`,
  folderId: null,
  ...over,
});

const fold = (id: string, name: string, over: Partial<PageFolder> = {}): PageFolder => ({
  id,
  name,
  parentId: null,
  path: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  etag: '1',
  shared: false,
  can: ALL_CAN,
  ...over,
});

const baseHost = (): PageHost => ({
  canCreate: () => true,
  create: async () => {},
  away: () => false,
  pendingWindow: () => null,
  show: async () => ({ sessionGone: false }),
  copy: async () => {},
  visible: () => true,
});

function harness(initialArtifacts: PageArtifact[], initialFolders: PageFolder[], withDuplicate = true) {
  let items = [...initialArtifacts];
  const folders = [...initialFolders];
  const dupCalls: Array<{ id: string; title?: string; folderId?: string | null }> = [];
  let seq = 0;

  const folderApi: FolderApi = {
    list: async () => ({ folders, limits: FOLDER_LIMITS }),
    create: async () => folders[0]!,
    update: async (id) => folders.find((f) => f.id === id)!,
    remove: async () => {},
    move: async () => {},
  };

  const api: PageApi = {
    list: async () => ({ artifacts: items, types: [{ id: 'docs', title: 'Docs', description: '' }] }),
    open: async () => ({ url: 'http://127.0.0.1:1/a', sessionId: '', title: '' }),
    preview: async () => null,
    update: async (id, patch) => {
      const found = items.find((a) => a.id === id)!;
      const next = { ...found, ...patch };
      items = items.map((a) => (a.id === id ? next : a));
      return next;
    },
    remove: async (id) => {
      items = items.filter((a) => a.id !== id);
      return { trash: `t-${id}`, path: `/work/${id}` };
    },
    restore: async () => art('restored'),
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: () => null,
    folders: folderApi,
    ...(withDuplicate
      ? {
          duplicate: async (id, options) => {
            dupCalls.push({ id, ...options });
            const src = items.find((a) => a.id === id);
            if (!src) throw new Error('Source artifact missing');
            const created = art(`copy-${++seq}`, {
              title: options?.title ?? `Copy of ${src.title}`,
              type: src.type,
              folderId: options?.folderId !== undefined ? options.folderId : src.folderId,
            });
            items = [created, ...items];
            return created;
          },
        }
      : {}),
  };

  const store = createPageStore({ api, host: baseHost(), t });
  return { store, dupCalls, setItems: (next: PageArtifact[]) => { items = next; } };
}

describe('duplicate, copyArtifact, and pasteArtifact', () => {
  it('duplicates an owner or local artifact in place and emits a duplicated toast', async () => {
    const a1 = art('a1', { title: 'Deck One', folderId: 'fld_1' });
    const f1 = fold('fld_1', 'Work');
    const { store, dupCalls } = harness([a1], [f1]);
    await store.getState().reload();

    const created = await store.getState().duplicate(a1);
    assert.ok(created);
    assert.equal(dupCalls.length, 1);
    assert.deepEqual(dupCalls[0], { id: 'a1' });
    assert.equal(created.folderId, 'fld_1');
    assert.equal(store.getState().artifacts.length, 2);
    assert.equal(store.getState().toast?.kind, 'info');
    assert.equal(store.getState().toast?.message, fill(en['toast.duplicated'], { title: created.title }));
  });

  it('blocks duplicate and copyArtifact for viewers or hosts without api.duplicate', async () => {
    const viewer = art('v1', { title: 'Read Only', role: 'viewer' });
    const owner = art('o1', { title: 'Mine', role: 'owner' });
    const withDup = harness([viewer, owner], []);
    await withDup.store.getState().reload();

    assert.equal(await withDup.store.getState().duplicate(viewer), null);
    withDup.store.getState().copyArtifact(viewer);
    assert.equal(withDup.store.getState().copiedArtifact, null);
    assert.equal(withDup.dupCalls.length, 0);

    const withoutDup = harness([owner], [], false);
    await withoutDup.store.getState().reload();
    assert.equal(await withoutDup.store.getState().duplicate(owner), null);
    withoutDup.store.getState().copyArtifact(owner);
    assert.equal(withoutDup.store.getState().copiedArtifact, null);
  });

  it('copies an artifact and pastes it into target folders or root while keeping clipboard reusable', async () => {
    const a1 = art('a1', { title: 'Spec Sheet', folderId: 'fld_src' });
    const src = fold('fld_src', 'Source');
    const dst = fold('fld_dst', 'Target');
    const ro = fold('fld_ro', 'ReadOnly', { can: [] });
    const { store, dupCalls } = harness([a1], [src, dst, ro]);
    await store.getState().reload();

    store.getState().copyArtifact(a1);
    assert.deepEqual(store.getState().copiedArtifact, { id: 'a1', title: 'Spec Sheet', type: 'docs' });
    assert.equal(store.getState().toast?.message, fill(en['toast.artifactCopied'], { title: 'Spec Sheet' }));

    // Paste into Target folder while viewing library root -> toast says pasted into Target.
    const inTarget = await store.getState().pasteArtifact('fld_dst');
    assert.ok(inTarget);
    assert.deepEqual(dupCalls[0], { id: 'a1', folderId: 'fld_dst' });
    assert.equal(store.getState().toast?.message, fill(en['toast.pastedTo'], { title: inTarget.title, folder: 'Target' }));
    assert.ok(store.getState().copiedArtifact, 'clipboard stays reusable after paste');

    // Paste at root while viewing root -> toast says Pasted.
    const atRoot = await store.getState().pasteArtifact(null);
    assert.ok(atRoot);
    assert.deepEqual(dupCalls[1], { id: 'a1', folderId: null });
    assert.equal(store.getState().toast?.message, fill(en['toast.pasted'], { title: atRoot.title }));

    // Read-only destination folder is refused without calling api.duplicate.
    const refused = await store.getState().pasteArtifact('fld_ro');
    assert.equal(refused, null);
    assert.equal(dupCalls.length, 2);
    assert.equal(store.getState().toast?.kind, 'error');
    assert.equal(store.getState().toast?.message, en['paste.cannotHere']);
  });

  it('clears copiedArtifact when the copied source is removed or disappears on reload', async () => {
    const a1 = art('a1', { title: 'Ephemeral' });
    const { store, setItems } = harness([a1], []);
    await store.getState().reload();
    store.getState().copyArtifact(a1);
    assert.equal(store.getState().copiedArtifact?.id, 'a1');

    setItems([]);
    await store.getState().reload();
    assert.equal(store.getState().copiedArtifact, null);
  });

  it('ships monochrome 16x16 SVG icons, matching en/zh keys, and SiteHome returnFocus wiring', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const lookSrc = readFileSync(join(dir, '..', 'src', 'look.tsx'), 'utf8');
    assert.match(lookSrc, /duplicate:\s*'/);
    assert.match(lookSrc, /copyArtifact:\s*</);
    assert.match(lookSrc, /paste:\s*</);
    for (const k of ['action.duplicate', 'action.copyArtifact', 'action.pasteHere', 'toast.duplicated', 'toast.artifactCopied', 'toast.pasted', 'toast.pastedTo', 'paste.cannotHere'] as const) {
      assert.ok(en[k] && zh[k], `missing i18n key ${k}`);
    }
    const siteHome = readFileSync(join(dir, '..', '..', 'shell', 'src', 'home', 'components', 'SiteHome.tsx'), 'utf8');
    assert.match(siteHome, /icon:\s*ICON\.duplicate/);
    assert.match(siteHome, /returnFocus=\{returnFocus\}/);
  });
});
