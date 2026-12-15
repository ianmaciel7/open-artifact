/**
 * Folders on a site's library: what a role and a folder's `can` allow, folders shared with the person, the Shared and
 * Only you marks, the dialog that asks before a move changes who can open something, and the store's part in it. The
 * same functions on this computer's own library (no roles, nothing shared) allow everything and say nothing.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOLDER_LIMITS, type FolderMovePreview } from '@openartifactsai/protocol';
import { artifactActs, folderAccess, folderActs, folderStatus, previewWords, sharingKnown } from '../src/access.ts';
import type { FolderApi, PageApi } from '../src/api.ts';
import { moveOptions, refusalOf } from '../src/folders.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { errorPreview, RouteError, type PageArtifact, type PageFolder } from '../src/library/routes.ts';
import { folderList, pageView } from '../src/library/shape.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);
const ALL: PageFolder['can'] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];
const OWNER: PageFolder['can'] = [...ALL, 'share'];
const EDITOR: PageFolder['can'] = ['add_artifact', 'add_child'];

const art = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title: id,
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

const fold = (id: string, name: string, parentId: string | null = null, over: Partial<PageFolder> = {}): PageFolder => ({
  id,
  name,
  parentId,
  path: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  pinned: false,
  etag: '1',
  shared: false,
  can: ALL,
  ...over,
});

const preview = (over: Partial<FolderMovePreview> = {}): FolderMovePreview => ({
  gains: { people: 0, link: false },
  loses: { people: 0, link: false },
  from: null,
  to: 'Team',
  digest: 'd1',
  ...over,
});

describe('the shapes a site sends', () => {
  it('keeps a folder’s role and owner, and leaves out ones that are not well formed', () => {
    const list = folderList({
      folders: [
        { id: 'fld_a000000000', name: 'Mine', role: 'owner', can: OWNER },
        { id: 'fld_b000000000', name: 'Theirs', role: 'viewer', can: [], owner: { id: 'u2', name: 'Ada' } },
        { id: 'fld_c000000000', name: 'Odd', role: 'boss' as never, owner: { id: '', name: 'x' } },
        { id: 'fld_d000000000', name: 'Local' },
      ],
    });
    assert.equal(list.folders[0]!.role, 'owner');
    assert.equal(list.folders[0]!.owner, undefined);
    assert.equal(list.folders[1]!.role, 'viewer');
    assert.deepEqual(list.folders[1]!.owner, { id: 'u2', name: 'Ada' });
    assert.deepEqual(list.folders[1]!.can, []);
    assert.equal('role' in list.folders[2]!, false);
    assert.equal('owner' in list.folders[2]!, false);
    // This computer's own library: no role, no owner, everything but share.
    assert.equal('role' in list.folders[3]!, false);
    assert.deepEqual(list.folders[3]!.can, ALL);
  });

  it('keeps an artifact’s role; none on this computer’s own library', () => {
    assert.equal(pageView({ id: 'a', role: 'commenter' }, '').role, 'commenter');
    assert.equal('role' in pageView({ id: 'a' }, ''), false);
    assert.equal('role' in pageView({ id: 'a', role: 'nobody' as never }, ''), false);
  });

  it('a refusal carries the preview the error body had', () => {
    const body = { gains: { people: 2, link: true }, loses: { people: 0, link: false }, from: null, to: 'Team', digest: 'abc' };
    const error = new RouteError('needs a yes', 'move_preview_required', { preview: body });
    assert.deepEqual(error.preview, body);
    assert.deepEqual(errorPreview(error), body);
    assert.equal(errorPreview(new RouteError('no', 'folder_closed')), undefined);
    assert.equal(errorPreview(new RouteError('no', 'move_preview_required', { preview: { gains: {} } })), undefined, 'no digest, no preview');
    // A host's own error with a `preview` does as well.
    assert.equal(errorPreview(Object.assign(new Error('x'), { code: 'move_preview_stale', preview: body }))?.digest, 'abc');
  });
});

describe('what a role and a folder’s can allow', () => {
  it('an artifact: rename takes editor, move and delete take owner; no role is the owner', () => {
    assert.deepEqual(artifactActs({}), { rename: true, move: true, delete: true });
    assert.deepEqual(artifactActs({ role: 'owner' }), { rename: true, move: true, delete: true });
    assert.deepEqual(artifactActs({ role: 'editor' }), { rename: true, move: false, delete: false });
    assert.deepEqual(artifactActs({ role: 'commenter' }), { rename: false, move: false, delete: false });
    assert.deepEqual(artifactActs({ role: 'viewer' }), { rename: false, move: false, delete: false });
  });

  it('a folder: each action by its can; Share needs the host and share or a share already; Copy link the host', () => {
    const host = { share: true, links: true };
    assert.deepEqual(folderActs(fold('f', 'Mine', null, { can: OWNER }), host), { rename: true, move: true, share: true, copy: true, delete: true, addArtifact: true, addChild: true });
    assert.deepEqual(folderActs(fold('f', 'Edited', null, { can: EDITOR, shared: true }), host), {
      rename: false,
      move: false,
      share: true,
      copy: true,
      delete: false,
      addArtifact: true,
      addChild: true,
    });
    assert.deepEqual(folderActs(fold('f', 'Viewed', null, { can: [] }), host), { rename: false, move: false, share: false, copy: true, delete: false, addArtifact: false, addChild: false });
    assert.equal(folderActs(fold('f', 'Keeps', null, { can: ['delete_keeps'] }), host).delete, true);
    // This computer's own library: everything but Share (no share, nothing shared, and no host dialog).
    assert.deepEqual(folderActs(fold('f', 'Local'), { share: false, links: true }), { rename: true, move: true, share: false, copy: true, delete: true, addArtifact: true, addChild: true });
    assert.equal(folderActs(fold('f', 'Mine', null, { can: OWNER }), { share: false, links: false }).share, false, 'no host dialog, no Share');
    assert.equal(folderActs(fold('f', 'Mine', null, { can: OWNER }), { share: false, links: false }).copy, false);
  });
});

describe('folders shared with the person, and the marks', () => {
  const theirs = fold('fld_t000000000', 'Team plans', null, { role: 'editor', can: EDITOR, shared: true, owner: { id: 'u2', name: 'Ada' } });
  const nameless = fold('fld_n000000000', 'Notes', null, { role: 'viewer', can: [], shared: true, owner: { id: 'u3', name: '' } });

  it('says Shared with you on the home page, By {name} in a search, nothing on a folder’s page or for the person’s own', () => {
    assert.equal(folderStatus(theirs, 'home', t), 'Shared with you');
    assert.equal(folderStatus(theirs, 'found', t), 'By Ada');
    assert.equal(folderStatus(nameless, 'found', t), 'Shared with you');
    assert.equal(folderStatus(theirs, 'folder', t), '');
    assert.equal(folderStatus(fold('f', 'Mine'), 'home', t), '');
  });

  it('marks Shared and Only you where the library says who can open a folder; nothing on this computer’s own', () => {
    const local = [fold('f1', 'A'), fold('f2', 'B')];
    assert.equal(sharingKnown(local), false);
    assert.equal(folderAccess(local[0]!, sharingKnown(local)), null);
    const site = [fold('f1', 'A', null, { role: 'owner', can: OWNER }), fold('f2', 'B', null, { role: 'owner', can: OWNER, shared: true }), theirs];
    assert.equal(sharingKnown(site), true);
    assert.equal(folderAccess(site[0]!, true), 'private');
    assert.equal(folderAccess(site[1]!, true), 'shared');
    assert.equal(folderAccess(theirs, true), 'shared');
    // A library with no roles but a folder shared says so too.
    assert.equal(sharingKnown([fold('f1', 'A', null, { shared: true })]), true);
  });

  it('Move to: No folder, the person’s own tree, then the folders shared with them, each with its mark and why', () => {
    const folders = [
      fold('fld_m000000000', 'Mine', null, { role: 'owner', can: OWNER }),
      fold('fld_s000000000', 'Shared out', null, { role: 'owner', can: OWNER, shared: true }),
      theirs,
      fold('fld_u000000000', 'Sub', 'fld_t000000000', { role: 'editor', can: EDITOR, shared: true, owner: { id: 'u2', name: 'Ada' } }),
      nameless,
    ];
    const artifacts = [art('a', { role: 'owner' })];
    const options = moveOptions({ kind: 'artifact', id: 'a' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder', locale: 'en' });
    assert.deepEqual(
      options.map((o) => [o.name, o.group, o.level, o.access, o.refusal, o.owner ?? null]),
      [
        ['No folder', 'mine', 0, null, 'here', null],
        ['Mine', 'mine', 1, 'private', null, null],
        ['Shared out', 'mine', 1, 'shared', null, null],
        ['Notes', 'theirs', 1, 'shared', 'closed', ''],
        ['Team plans', 'theirs', 1, 'shared', null, 'Ada'],
        ['Sub', 'theirs', 2, 'shared', null, 'Ada'],
      ],
    );
    // A folder of the person's own does not go into someone else's, though its can takes folders.
    const moving = moveOptions({ kind: 'folder', id: 'fld_m000000000' }, folders, artifacts, FOLDER_LIMITS, { noFolder: 'No folder', locale: 'en' });
    assert.equal(moving.find((o) => o.id === 'fld_t000000000')?.refusal, 'closed');
    assert.equal(refusalOf({ kind: 'folder', id: 'fld_m000000000' }, 'fld_t000000000', folders, artifacts, FOLDER_LIMITS), 'closed');
    assert.equal(refusalOf({ kind: 'folder', id: 'fld_m000000000' }, 'fld_s000000000', folders, artifacts, FOLDER_LIMITS), null);
    // A search keeps the groups.
    const found = moveOptions({ kind: 'artifact', id: 'a' }, folders, artifacts, FOLDER_LIMITS, { query: 'u', noFolder: 'No folder', locale: 'en' });
    assert.deepEqual(found.map((o) => [o.name, o.group]), [['Shared out', 'mine'], ['Sub', 'theirs']]);
  });

  it('Move to on this computer’s own library: one group, no marks', () => {
    const options = moveOptions({ kind: 'artifact', id: 'a' }, [fold('f1', 'A'), fold('f2', 'B', 'f1')], [art('a')], FOLDER_LIMITS, { noFolder: 'No folder', locale: 'en' });
    assert.deepEqual(options.map((o) => [o.group, o.access]), [['mine', null], ['mine', null], ['mine', null]]);
  });
});

describe('the words that ask before a move changes who can open it', () => {
  const words = (p: FolderMovePreview, kind: 'artifact' | 'folder' = 'artifact', stale = false) => previewWords(p, kind, 'Plan', t, stale);

  it('the title and the button name what moves', () => {
    assert.equal(words(preview({ gains: { people: 1, link: false } })).title, 'Change who can open Plan?');
    assert.equal(words(preview({ gains: { people: 1, link: false } })).confirm, 'Move artifact');
    assert.equal(words(preview({ gains: { people: 1, link: false } }), 'folder').confirm, 'Move folder');
  });

  it('gains only: one person, people, the link, both', () => {
    assert.deepEqual(words(preview({ gains: { people: 1, link: false } })).body, [
      'Moving it into Team shares it with 1 person.',
      'Anyone with access to Team, now or later, gets that access to this artifact, which can include editing.',
    ]);
    assert.equal(words(preview({ gains: { people: 3, link: false } })).body[0], 'Moving it into Team shares it with 3 people.');
    assert.equal(words(preview({ gains: { people: 0, link: true } })).body[0], 'Moving it into Team shares it with anyone with the link.');
    assert.equal(words(preview({ gains: { people: 2, link: true } })).body[0], 'Moving it into Team shares it with 2 people and anyone with the link.');
    assert.match(words(preview({ gains: { people: 2, link: false } }), 'folder').body[1]!, /this folder and what’s in it/);
  });

  it('loses only: people, the link, both; what it leaves for the top level', () => {
    const out = (loses: FolderMovePreview['loses']) => words(preview({ loses, from: 'Team', to: null })).body;
    assert.deepEqual(out({ people: 1, link: false }), ['1 person will no longer be able to open it through Team.', 'Anyone it’s shared with directly keeps their access.']);
    assert.equal(out({ people: 4, link: false })[0], '4 people will no longer be able to open it through Team.');
    assert.equal(out({ people: 0, link: true })[0], 'People with the link to Team will no longer be able to open it through that folder.');
    assert.equal(out({ people: 2, link: true })[0], '2 people and people with the link to Team will no longer be able to open it through that folder.');
  });

  it('both: what it gains, then what it loses', () => {
    const body = words(preview({ gains: { people: 2, link: false }, loses: { people: 1, link: true }, from: 'Old', to: 'New' })).body;
    assert.deepEqual(body, [
      'Moving it into New shares it with 2 people.',
      'Anyone with access to New, now or later, gets that access to this artifact, which can include editing.',
      '1 person and people with the link to Old will no longer be able to open it through that folder.',
      'Anyone it’s shared with directly keeps their access.',
    ]);
  });

  it('a preview that changed says so first; one with no counts still says it changes access', () => {
    assert.equal(words(preview({ gains: { people: 1, link: false } }), 'artifact', true).body[0], 'Something changed while you were deciding. Check this again.');
    assert.deepEqual(words(preview()).body, ['Moving it changes who can open it.']);
    assert.deepEqual(words(preview(), 'artifact', true).body, ['Something changed while you were deciding. Check this again.', 'Moving it changes who can open it.']);
  });

  it('a folder with no name, and leaving with no name of the folder, have words too', () => {
    assert.equal(words(preview({ gains: { people: 1, link: false }, to: '' })).body[0], 'Moving it into Untitled folder shares it with 1 person.');
    assert.equal(words(preview({ loses: { people: 1, link: false }, from: null, to: null })).body[0], '1 person will no longer be able to open it through the folder it’s leaving.');
  });
});

// ---------- the store ----------

function siteStore(options: { artifacts?: PageArtifact[]; folders?: PageFolder[]; move?: FolderApi['move']; share?: boolean; storage?: PageHost['storage'] } = {}) {
  const artifacts = options.artifacts ?? [];
  const folderRecords = options.folders ?? [];
  const calls: unknown[][] = [];
  const shared: string[] = [];
  const created: unknown[][] = [];
  const updates: string[] = [];
  const removes: string[] = [];
  const folderApi: FolderApi = {
    list: async () => ({ folders: folderRecords, limits: FOLDER_LIMITS }),
    create: async () => folderRecords[0]!,
    update: async (id) => folderRecords.find((f) => f.id === id)!,
    remove: async () => {},
    move:
      options.move ??
      (async (...args) => {
        calls.push(args);
      }),
  };
  const api: PageApi = {
    list: async () => ({ artifacts, types: [{ id: 'docs', title: 'Docs', description: '' }] }),
    open: async () => ({ url: '', sessionId: '', title: '' }),
    preview: async () => null,
    update: async (id) => {
      updates.push(id);
      return artifacts.find((a) => a.id === id)!;
    },
    remove: async (id) => {
      removes.push(id);
      return { trash: '', path: '' };
    },
    restore: async () => artifacts[0]!,
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: () => null,
    folders: folderApi,
  };
  const host: PageHost = {
    canCreate: () => true,
    create: (...args) => void created.push(args),
    away: () => false,
    pendingWindow: () => null,
    show: async () => ({ sessionGone: false }),
    copy: async () => {},
    visible: () => true,
    storage: options.storage ?? null,
    ...(options.share ? { shareFolder: (folder: PageFolder) => void shared.push(folder.id) } : {}),
  };
  const store = createPageStore({ api, host, t, eventDelayMs: 0 });
  return { store, calls, shared, created, updates, removes };
}

describe('the store on a site’s library', () => {
  const team = fold('fld_t000000000', 'Team', null, { role: 'owner', can: OWNER, shared: true });

  it('remembers the filter reset after creating a folder without resetting the sort', async () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
    const freshStore = () => siteStore({ folders: [team], storage }).store;
    const first = freshStore();
    first.getState().setFilters({ sort: 'name', sharing: 'shared', site: 'cloud', pinned: true });
    assert.equal(freshStore().getState().filters.pinned, true);
    assert.equal(await first.getState().createFolder('Team', null), null);
    const saved = freshStore().getState().filters;
    assert.equal(saved.pinned, false);
    assert.equal(saved.sharing, 'any');
    assert.equal(saved.site, null);
    assert.equal(saved.sort, 'name');
  });

  it('a move that changes who can open it: back where it was, and the dialog asks; Cancel moves nothing', async () => {
    const refusal = preview({ gains: { people: 2, link: false }, digest: 'first' });
    const { store, calls } = siteStore({
      artifacts: [art('a', { role: 'owner' })],
      folders: [team],
      move: async (...args) => {
        calls.push(args);
        throw new RouteError('confirm first', 'move_preview_required', { preview: refusal });
      },
    });
    await store.getState().reload();
    assert.equal(await store.getState().move({ kind: 'artifact', id: 'a' }, team.id), false);
    assert.equal(store.getState().artifacts[0]!.folderId, null, 'shown where it was');
    assert.deepEqual(store.getState().moveConfirm, { what: { kind: 'artifact', id: 'a' }, to: team.id, from: null, title: 'a', quiet: false, preview: refusal, stale: false, busy: false });
    assert.equal(store.getState().toast, null, 'no notice: the dialog asks');
    store.getState().cancelMove();
    assert.equal(store.getState().moveConfirm, null);
    assert.deepEqual(calls, [[{ kind: 'artifact', id: 'a' }, team.id, null]]);
  });

  it('confirmed: sent again with the digest; a preview that changed asks again; then it moves', async () => {
    const answers: unknown[] = [
      new RouteError('confirm first', 'move_preview_required', { preview: preview({ gains: { people: 2, link: false }, digest: 'first' }) }),
      new RouteError('changed', 'move_preview_stale', { preview: preview({ gains: { people: 3, link: true }, digest: 'second' }) }),
      null,
    ];
    const { store, calls } = siteStore({
      artifacts: [art('a', { role: 'owner' })],
      folders: [team],
      move: async (...args) => {
        calls.push(args);
        const answer = answers.shift();
        if (answer) throw answer;
      },
    });
    await store.getState().reload();
    await store.getState().move({ kind: 'artifact', id: 'a' }, team.id);
    await store.getState().confirmMove();
    assert.equal(store.getState().moveConfirm?.stale, true, 'the dialog says it changed');
    assert.equal(store.getState().moveConfirm?.preview.digest, 'second');
    assert.equal(store.getState().moveConfirm?.busy, false);
    assert.equal(store.getState().artifacts[0]!.folderId, null);
    await store.getState().confirmMove();
    assert.equal(store.getState().moveConfirm, null, 'done: the dialog closes');
    assert.equal(store.getState().artifacts[0]!.folderId, team.id);
    assert.equal(store.getState().toast?.message, 'Moved to Team');
    assert.deepEqual(calls, [
      [{ kind: 'artifact', id: 'a' }, team.id, null],
      [{ kind: 'artifact', id: 'a' }, team.id, null, { confirm: 'first' }],
      [{ kind: 'artifact', id: 'a' }, team.id, null, { confirm: 'second' }],
    ]);
  });

  it('a confirmed move refused for another reason closes the dialog and says why', async () => {
    const answers: unknown[] = [new RouteError('confirm first', 'move_preview_required', { preview: preview({ gains: { people: 1, link: false } }) }), new RouteError('full', 'folder_full')];
    const { store } = siteStore({
      artifacts: [art('a', { role: 'owner' })],
      folders: [team],
      move: async () => {
        throw answers.shift();
      },
    });
    await store.getState().reload();
    await store.getState().move({ kind: 'artifact', id: 'a' }, team.id);
    await store.getState().confirmMove();
    assert.equal(store.getState().moveConfirm, null);
    assert.equal(store.getState().artifacts[0]!.folderId, null);
    assert.equal(store.getState().toast?.message, 'Couldn’t move a. That folder is full.');
  });

  it('what the role does not allow does nothing, and asks the library nothing', async () => {
    const viewed = fold('fld_v000000000', 'Viewed', null, { role: 'viewer', can: [], shared: true, owner: { id: 'u2', name: 'Ada' } });
    const { store, calls, updates, removes } = siteStore({
      artifacts: [art('v', { role: 'viewer' }), art('e', { role: 'editor' })],
      folders: [team, viewed],
    });
    await store.getState().reload();
    assert.equal(await store.getState().move({ kind: 'artifact', id: 'v' }, team.id), false);
    assert.equal(await store.getState().move({ kind: 'artifact', id: 'e' }, team.id), false, 'an editor does not move it');
    assert.equal(await store.getState().move({ kind: 'folder', id: viewed.id }, team.id), false, 'a folder without move');
    await store.getState().rename(store.getState().artifacts[0]!, 'New name');
    await store.getState().remove(store.getState().artifacts[1]!);
    assert.deepEqual([calls, updates, removes], [[], [], []]);
    await store.getState().rename(store.getState().artifacts[1]!, 'Edited');
    assert.deepEqual(updates, ['e'], 'an editor renames it');
  });

  it('Share calls the host for a folder that can be shared; a new artifact goes in a folder only when it takes one', async () => {
    const viewed = fold('fld_v000000000', 'Viewed', null, { role: 'viewer', can: [], owner: { id: 'u2', name: 'Ada' } });
    const { store, shared, created } = siteStore({ folders: [team, viewed], share: true });
    await store.getState().reload();
    assert.equal(store.getState().folderShare, true);
    store.getState().shareFolder(team);
    store.getState().shareFolder(viewed);
    assert.deepEqual(shared, [team.id]);
    store.getState().openFolder(viewed.id);
    store.getState().create('docs');
    store.getState().openFolder(team.id);
    store.getState().create('docs');
    assert.deepEqual(created, [[{ id: 'docs', title: 'Docs' }], [{ id: 'docs', title: 'Docs' }, team.id]]);
    const local = siteStore({ folders: [team] });
    assert.equal(local.store.getState().folderShare, false);
  });
});
