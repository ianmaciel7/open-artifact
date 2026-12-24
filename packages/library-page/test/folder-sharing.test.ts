/**
 * A folder's sharing on this computer's library, with no DOM: each site's card and how it stands, what is behind and
 * why something did not go, share places and sizes, the shares that wait, what an artifact's menu offers inside a
 * folder (its home page here and on a site by the person's role, leaving it out of a share here only), the marks,
 * a move's words with sites, the words in both languages, and the store's part (progress events, sending, the
 * description, the home page, a folder from a project, a move with or without publishing).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOLDER_LIMITS, type FolderMovePreview, type FolderShareProgress, type FolderShareStatus, type FolderSiteShare, type SiteView } from '@openartifactsai/protocol';
import { previewWords, sharingKnown } from '../src/access.ts';
import type { FolderApi, PageApi } from '../src/api.ts';
import {
  artifactShareActs,
  behindText,
  deleteBlocked,
  failureLines,
  folderItemActs,
  folderItemMark,
  folderSiteCards,
  isLocalLibrary,
  leftOutReason,
  newerProgress,
  parseEmails,
  placesOf,
  shareCardState,
  sitePreviewWords,
  sizeText,
  sourceName,
  waitingShares,
} from '../src/folder-sharing.ts';
import { FOLDER_SHARE_EN, FOLDER_SHARE_ZH } from '../src/folder-words.ts';
import { en, fill, zh, type Translate } from '../src/i18n.ts';
import { FOLDER_ROUTES, folderRouteOf } from '../src/library/folder-routes.ts';
import { RouteError, type PageArtifact, type PageFolder } from '../src/library/routes.ts';
import { folderList } from '../src/library/shape.ts';
import { createPageStore, folderProgressOf, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);
const ALL: PageFolder['can'] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];

const art = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title: id.toUpperCase(),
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
  follow: 'suggest',
  ...over,
});

const share = (over: Partial<FolderSiteShare> = {}): FolderSiteShare => ({
  id: 'sh1',
  url: 'https://site.test/f/sh1',
  endpoint: 'https://site.test/api/v1',
  sync: 'snapshot',
  auto: false,
  allow_copy: true,
  updated_at: '2026-12-01T00:00:00.000Z',
  members: {},
  ...over,
});

const progress = (over: Partial<FolderShareProgress> = {}): FolderShareProgress => ({
  phase: 'uploading',
  artifacts_done: 1,
  artifacts_total: 3,
  current: 'a',
  error: null,
  code: null,
  failures: [],
  at: '2026-12-01T00:00:01.000Z',
  ...over,
});

const site = (id: string, over: Partial<SiteView> = {}): SiteView =>
  ({
    id,
    name: id,
    url: `https://${id}.test`,
    enabled: true,
    state: 'ready',
    caps: { snapshot: { protocol: 1, api: `https://${id}.test/api/v1`, access: ['link'], roles: ['viewer'], copy: true, folders: { max: 10 } } },
    ...over,
  }) as unknown as SiteView;

const byIdOf = (folders: PageFolder[]) => new Map(folders.map((f) => [f.id, f]));

describe('the cards of a folder’s sharing', () => {
  it('a card for each site that takes folders, and for any it is shared on or ended on; never this network', () => {
    const view = { sites: [site('local', { id: 'local' } as never), site('a'), site('b', { caps: { snapshot: { protocol: 1, api: '', access: ['link'], roles: ['viewer'] } } } as never), site('c', { enabled: false })] };
    assert.deepEqual(folderSiteCards(view, {}).map((s) => s.id), ['a']);
    assert.deepEqual(folderSiteCards(view, { shares: { b: share() }, ended: { c: { status: 'gone', url: '', at: '' } } }).map((s) => s.id), ['a', 'b', 'c']);
  });

  it('how a card stands: off, ended, a send under way, and shared with what is behind, waits and is left out', () => {
    assert.deepEqual(shareCardState({}, 'a', undefined), { kind: 'off' });
    assert.equal(shareCardState({ ended: { a: { status: 'revoked', url: '', at: '' } } }, 'a', undefined).kind, 'ended');
    assert.equal(shareCardState({ shares: { a: share() } }, 'a', progress()).kind, 'working');
    const on = shareCardState({ shares: { a: share({ behind: true, behindBy: { list: true, members: ['x', 'y'] }, unsent: 2, excluded: ['z'] }) } }, 'a', progress({ phase: 'done', failures: [{ artifact: 'q', code: 'too_large', message: 'big' }] }));
    assert.equal(on.kind, 'on');
    if (on.kind !== 'on') return;
    assert.deepEqual(on.behindBy, { list: true, members: 2 });
    assert.equal(on.unsent, 2);
    assert.deepEqual(on.excluded, ['z']);
    assert.equal(on.failed?.phase, 'done');
    assert.equal(behindText(t, on.behindBy), `Not sent yet: ${en['fs.behindList']} and new revisions of 2 artifacts.`);
    assert.deepEqual(failureLines(t, on.failed, (id) => id.toUpperCase()), [{ artifact: 'q', title: 'Q', why: en['fs.reason.tooLarge'] }]);
  });

  it('keeps the newest progress, and says why in its own words or the daemon’s', () => {
    const a = progress({ at: '2026-12-01T00:00:01.000Z' });
    const b = progress({ at: '2026-12-01T00:00:02.000Z', artifacts_done: 2 });
    assert.equal(newerProgress(a, b), b);
    assert.equal(newerProgress(b, a), b);
    assert.equal(newerProgress(undefined, a), a);
    assert.equal(leftOutReason(t, 'excluded', 'x'), en['fs.reason.excluded']);
    assert.equal(leftOutReason(t, 'odd_code', 'The daemon says so.'), 'The daemon says so.');
  });

  it('share places, sizes and email addresses', () => {
    assert.equal(placesOf({}), null);
    assert.deepEqual(placesOf({ places: { needed: 3, left: 2 } }), { needed: 3, left: 2, fits: false, after: 0 });
    assert.deepEqual(placesOf({ places: { needed: 1, left: null } }), { needed: 1, left: null, fits: true, after: null });
    assert.equal(sizeText(1536, 'en'), '1.5 KB');
    assert.deepEqual(parseEmails('Ada@x.test, bob; nope'), { emails: ['ada@x.test'], invalid: ['bob', 'nope'] });
  });
});

describe('inside a folder', () => {
  const top = fold('fld_top0000000', 'Talks', null, { shares: { a: share({ unsent: 2, excluded: ['fld_hid0000000'] }) } });
  const kid = fold('fld_kid0000000', 'Kid', top.id, { sharedBy: [{ site: 'a', id: top.id, name: 'Talks' }] });
  const hid = fold('fld_hid0000000', 'Hidden', top.id);
  const byId = byIdOf([top, kid, hid]);

  it('the shares that wait: the folder’s own, and the one above that takes it', () => {
    assert.deepEqual(waitingShares(top, byId), [{ folder: top.id, site: 'a', unsent: 2 }]);
    assert.deepEqual(waitingShares(kid, byId), [{ folder: top.id, site: 'a', unsent: 2 }]);
  });

  it('an artifact’s shares: nearest first, not through a folder left out', () => {
    assert.deepEqual(artifactShareActs(art('x', { folderId: kid.id }), byId), [{ folder: top.id, site: 'a', excluded: false }]);
    assert.deepEqual(artifactShareActs(art('y', { folderId: hid.id }), byId), []);
  });

  it('this computer: the home page and the shares; a site’s owner: the home page only; a viewer: nothing', () => {
    const here = folderItemActs(art('x', { folderId: top.id }), byId, true);
    assert.equal(here?.home, 'set');
    assert.equal(here?.shares.length, 1);
    const owner = fold('fld_own0000000', 'Team', null, { role: 'owner', can: [...ALL, 'share'], home: 'x', follow: undefined, shares: { a: share() } });
    const viewer = fold('fld_see0000000', 'Seen', null, { role: 'viewer', can: [], home: 'x', follow: undefined });
    const sites = byIdOf([owner, viewer]);
    assert.deepEqual(folderItemActs(art('x', { folderId: owner.id }), sites, false), { folder: owner, home: 'unset', shares: [] });
    assert.equal(folderItemActs(art('x', { folderId: viewer.id }), sites, false), null);
    // The home page's mark is everyone's; Not shared is this computer's only.
    assert.equal(folderItemMark(art('x', { folderId: viewer.id }), viewer, sites, false), 'home');
    assert.equal(folderItemMark(art('y', { folderId: viewer.id }), viewer, sites, false), null);
    const left = fold('fld_lef0000000', 'Left', null, { shares: { a: share({ excluded: ['y'] }) } });
    assert.equal(folderItemMark(art('y', { folderId: left.id }), left, byIdOf([left]), true), 'excluded');
    assert.equal(folderItemMark(art('y', { folderId: left.id }), left, byIdOf([left]), false), null);
  });

  it('a shared folder, or one holding one, is not deleted', () => {
    const folders = [top, kid, fold('fld_lon0000000', 'Alone')];
    assert.equal(deleteBlocked(folders, top.id), true);
    assert.equal(deleteBlocked(folders, 'fld_lon0000000'), false);
  });

  it('this computer’s folders say `follow`: no folder is marked Only you; a source’s name', () => {
    assert.equal(isLocalLibrary([top]), true);
    assert.equal(isLocalLibrary([fold('f', 'x', null, { follow: undefined })]), false);
    assert.equal(sharingKnown([{ ...top, shared: true }]), false);
    assert.equal(sourceName({ kind: 'project', project: '/work/deck' }, t), 'deck');
    assert.equal(sourceName({ kind: 'session', harness: 'h', session: 's' }, t), en['fs.sourceSession']);
  });
});

describe('a move on this computer', () => {
  const preview = (over: Partial<FolderMovePreview> = {}): FolderMovePreview => ({ gains: { people: 0, link: false }, loses: { people: 0, link: false }, from: 'Old', to: 'Talks', digest: 'd', sites: [], ...over });

  it('joining a shared folder: Move and share, or Move only', () => {
    const words = previewWords(preview({ sites: [{ site: 'a', name: 'Site A', url: 'https://a.test/f/1' }] }), 'artifact', 'Deck', t);
    assert.equal(words.confirm, en['move.share']);
    assert.equal(words.only, en['move.only']);
    assert.match(words.body.join(' '), /Site A/);
  });

  it('only leaving one: one button, and it says what is taken off', () => {
    const words = previewWords(preview({ sites: [{ site: 'a', name: 'Site A', url: '', leaves: true }] }), 'artifact', 'Deck', t);
    assert.equal(words.only, undefined);
    assert.equal(words.confirm, en['move.confirmArtifact']);
    assert.deepEqual(sitePreviewWords(preview({ sites: [{ site: 'a', name: 'Site A', url: '', leaves: true }] }), t).joins, false);
  });
});

describe('the words and the routes', () => {
  it('the same keys in both languages, and none says collection', () => {
    assert.deepEqual(Object.keys(FOLDER_SHARE_EN).sort(), Object.keys(FOLDER_SHARE_ZH).sort());
    for (const words of [FOLDER_SHARE_EN, FOLDER_SHARE_ZH]) for (const text of Object.values(words)) assert.doesNotMatch(text, /collection|合集/i);
    for (const key of Object.keys(FOLDER_SHARE_EN)) assert.equal(typeof (zh as Record<string, string>)[key], 'string');
  });

  it('the folder routes the page may call, and their methods', () => {
    assert.equal(FOLDER_ROUTES['folders.share.status'], 'GET');
    assert.equal(FOLDER_ROUTES['folders.share'], 'POST');
    assert.equal(folderRouteOf('folders.share.exclude'), 'folders.share.exclude');
    assert.equal(folderRouteOf('folders.delete'), null);
    assert.equal(folderRouteOf('sites'), null);
  });

  it('the folders route keeps a folder’s description, home page, source, follow, suggestions and shares', () => {
    const [folder] = folderList({
      folders: [{ id: 'fld_a000000000', name: 'A', description: 'About', home: 'x', source: { kind: 'project', project: '/p' }, follow: 'auto', suggested: 2, shares: { a: share() }, sharedBy: [], ended: {} }],
    }).folders;
    assert.equal(folder!.description, 'About');
    assert.equal(folder!.home, 'x');
    assert.deepEqual(folder!.source, { kind: 'project', project: '/p' });
    assert.equal(folder!.follow, 'auto');
    assert.equal(folder!.suggested, 2);
    assert.ok(folder!.shares?.a);
    const [bad] = folderList({ folders: [{ id: 'fld_b000000000', name: 'B', source: { kind: 'nope' } as never, follow: 'always' as never }] }).folders;
    assert.equal(bad!.source, undefined);
    assert.equal(bad!.follow, undefined);
  });

  it('a progress event is read with care', () => {
    assert.equal(folderProgressOf({ type: 'folders/changed' }), null);
    assert.equal(folderProgressOf({ type: 'folders/progress', id: 'f', site: 'a' }), null);
    assert.equal(folderProgressOf({ type: 'folders/progress', id: 'f', site: 'a', progress: progress() })?.progress.artifacts_done, 1);
  });
});

/** A store over a library of `folders` and `artifacts`; `call` answers the folder routes (this computer's library only). */
function store(options: { folders: PageFolder[]; artifacts?: PageArtifact[]; call?: (route: string, init?: { query?: Record<string, string>; body?: unknown }) => Promise<unknown>; move?: FolderApi['move']; remove?: FolderApi['remove']; update?: FolderApi['update']; list?: () => PageFolder[] }) {
  let folders = options.folders;
  const artifacts = options.artifacts ?? [];
  const updates: unknown[][] = [];
  const creates: unknown[][] = [];
  const moves: unknown[][] = [];
  const calls: unknown[][] = [];
  let onEvent: ((event?: unknown) => void) | null = null;
  const folderApi: FolderApi = {
    list: async () => ({ folders: options.list?.() ?? folders, limits: FOLDER_LIMITS }),
    create: async (name, parentId, more) => {
      creates.push([name, parentId, more]);
      const made = fold(`fld_new${folders.length}000000`, name, parentId, more?.source ? { source: more.source, follow: more.follow ?? 'suggest' } : {});
      folders = [...folders, made];
      return made;
    },
    update: options.update ?? (async (id, patch) => {
      updates.push([id, patch]);
      const saved = { ...folders.find((f) => f.id === id)!, ...patch } as PageFolder;
      folders = folders.map((f) => (f.id === id ? saved : f));
      return saved;
    }),
    remove: options.remove ?? (async () => {}),
    move:
      options.move ??
      (async (...args) => {
        moves.push(args);
      }),
    ...(options.call
      ? {
          call: async <T,>(route: string, init?: { query?: Record<string, string>; body?: unknown }) => {
            calls.push([route, init]);
            return (await options.call!(route, init)) as T;
          },
        }
      : {}),
  };
  const api: PageApi = {
    list: async () => ({ artifacts, types: [] }),
    open: async () => ({ url: '', sessionId: '', title: '' }),
    preview: async () => null,
    update: async (id) => artifacts.find((a) => a.id === id)!,
    remove: async () => ({ trash: '', path: '' }),
    restore: async () => artifacts[0]!,
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: (listener) => {
      onEvent = listener;
      return () => {};
    },
    folders: folderApi,
  };
  const host: PageHost = {
    canCreate: () => true,
    create: () => {},
    away: () => false,
    pendingWindow: () => null,
    show: async () => ({ sessionGone: false }),
    copy: async () => {},
    visible: () => true,
  };
  const made = createPageStore({ api, host, t, eventDelayMs: 0 });
  return { store: made, updates, creates, moves, calls, event: (e: unknown) => onEvent?.(e) };
}

describe('the store on this computer’s library', () => {
  it('saves a folder’s instructions over the revision the person read, and says when it changed since', async () => {
    const team = fold('fld_tea0000000', 'Team', null, { can: ALL, instructions: 'old', etag: '3' });
    const sent: unknown[] = [];
    let stale = true;
    const update: FolderApi['update'] = async (_id, patch, etag) => {
      sent.push([patch, etag]);
      if (stale) throw new RouteError('The folder changed.', 'folder_stale');
      return { ...team, ...patch, etag: '9' } as PageFolder;
    };
    const { store: s } = store({ folders: [team], update });
    await s.getState().reload();
    s.getState().openFolderDialog({ kind: 'instruct', id: team.id });
    assert.equal(await s.getState().instructFolder(team, 'mine'), en['fs.instructStale']);
    assert.deepEqual(sent, [[{ instructions: 'mine' }, '3']]);
    assert.ok(s.getState().folderDialog, 'the dialog stays, with what was typed');
    // Nothing typed: nothing written, whatever the folder says by now.
    assert.equal(await s.getState().instructFolder(team, 'old'), null);
    assert.equal(sent.length, 1);
    stale = false;
    assert.equal(await s.getState().instructFolder(team, 'mine'), null);
    assert.equal(s.getState().folders.find((f) => f.id === team.id)?.instructions, 'mine');
  });

  const talks = fold('fld_tal0000000', 'Talks', null, { can: [...ALL, 'share'], shares: { a: share({ unsent: 1 }) } });
  const status = (folder: PageFolder, p: Record<string, FolderShareProgress> = {}): FolderShareStatus => ({ folder, progress: p });

  it('a folder changed otherwise since does not hold its instructions back; one whose text changed does, and shows it next', async () => {
    const read = fold('fld_tea0000000', 'Team', null, { can: ALL, instructions: 'old', etag: '3' });
    const sent: (string | undefined)[] = [];
    let kept = { ...read };
    const update: FolderApi['update'] = async (_id, patch, etag) => {
      sent.push(etag);
      if (etag !== kept.etag) throw new RouteError('The folder changed.', 'folder_stale');
      return (kept = { ...kept, ...patch, etag: String(Number(kept.etag) + 1) } as PageFolder);
    };
    const { store: s } = store({ folders: [read], update, list: () => [kept] });
    await s.getState().reload();
    kept = { ...kept, pinned: true, etag: '4' };
    assert.equal(await s.getState().instructFolder(read, 'mine'), null);
    assert.deepEqual(sent, ['3', '4']);
    kept = { ...kept, instructions: 'theirs', etag: '9' };
    assert.equal(await s.getState().instructFolder(read, 'mine again'), en['fs.instructStale']);
    assert.equal(kept.instructions, 'theirs');
    assert.equal(s.getState().folders[0]?.instructions, 'theirs', 'opened again, the dialog has it');
  });

  it('shares on the page: Share opens the folder’s sharing; progress comes from the events, not a reload', async () => {
    const { store: s, event } = store({ folders: [talks], call: async () => status(talks) });
    await s.getState().reload();
    assert.equal(s.getState().localFolders, true);
    assert.equal(s.getState().folderShare, true);
    s.getState().shareFolder(s.getState().folders[0]!);
    assert.deepEqual(s.getState().folderDialog, { kind: 'share', id: talks.id });
    s.getState().watchEvents();
    const before = s.getState().changes;
    event({ type: 'folders/progress', id: talks.id, site: 'a', progress: progress() });
    assert.equal(s.getState().shareProgress[talks.id]?.a?.artifacts_done, 1);
    assert.equal(s.getState().changes, before, 'a progress event reloads nothing');
    // An older answer does not undo a newer event.
    s.getState().takeShareStatus(status(talks, { a: progress({ at: '2026-11-01T00:00:00.000Z', artifacts_done: 0 }) }));
    assert.equal(s.getState().shareProgress[talks.id]?.a?.artifacts_done, 1);
  });

  it('a site’s library has none of it', async () => {
    const { store: s } = store({ folders: [fold('fld_sit0000000', 'Site', null, { role: 'owner', follow: undefined })] });
    await s.getState().reload();
    assert.equal(s.getState().localFolders, false);
    assert.equal(s.getState().folderShare, false);
  });

  it('Send now, leaving one out, and putting it back go through the folder routes', async () => {
    const { store: s, calls } = store({ folders: [talks], artifacts: [art('x', { folderId: talks.id })], call: async () => status(talks) });
    await s.getState().reload();
    await s.getState().sendFolder(talks, 'a');
    await s.getState().setExcluded(talks, 'a', art('x', { folderId: talks.id }), true);
    await s.getState().setExcluded(talks, 'a', art('x', { folderId: talks.id }), false);
    assert.deepEqual(calls, [
      ['folders.share', { body: { id: talks.id, site: 'a', update: true } }],
      ['folders.share.exclude', { body: { id: talks.id, site: 'a', exclude: ['x'] } }],
      ['folders.share.exclude', { body: { id: talks.id, site: 'a', include: ['x'] } }],
    ]);
  });

  it('the description, the home page and follow are folder updates; a description too long is refused here', async () => {
    const { store: s, updates } = store({ folders: [talks] });
    await s.getState().reload();
    assert.equal(await s.getState().describeFolder(talks, 'x'.repeat(2001)), fill(en['fs.describeLong'], { max: '2000' }));
    assert.equal(await s.getState().describeFolder(talks, '  About  '), null);
    await s.getState().setFolderHome(talks, art('x'));
    await s.getState().setFolderHome(talks, null);
    await s.getState().setFolderFollow(talks, 'auto');
    assert.deepEqual(updates, [
      [talks.id, { description: 'About' }],
      [talks.id, { home: 'x' }],
      [talks.id, { home: null }],
      [talks.id, { follow: 'auto' }],
    ]);
    assert.equal(s.getState().folders[0]!.description, 'About');
  });

  it('a folder from a project: made with that source, then opened', async () => {
    const { store: s, creates } = store({ folders: [], call: async () => ({}) });
    await s.getState().reload();
    await s.getState().folderFromProject('/work/deck');
    assert.deepEqual(creates, [['deck', null, { source: { kind: 'project', project: '/work/deck' }, follow: 'suggest' }]]);
    assert.equal(s.getState().folder, s.getState().folders[0]!.id);
  });

  it('Move and share, or Move only: the move goes again with the digest and `publish`', async () => {
    const answers: unknown[] = [new RouteError('confirm', 'move_preview_required', { preview: { gains: { people: 0, link: false }, loses: { people: 0, link: false }, from: null, to: 'Talks', digest: 'd1', sites: [{ site: 'a', name: 'A', url: '' }] } }), null];
    const moves: unknown[][] = [];
    const { store: s } = store({
      folders: [talks],
      artifacts: [art('x')],
      move: async (...args) => {
        moves.push(args);
        const answer = answers.shift();
        if (answer) throw answer;
      },
    });
    await s.getState().reload();
    await s.getState().move({ kind: 'artifact', id: 'x' }, talks.id);
    assert.ok(s.getState().moveConfirm);
    await s.getState().confirmMove(false);
    assert.deepEqual(moves[1], [{ kind: 'artifact', id: 'x' }, talks.id, null, { confirm: 'd1', publish: false }]);
    assert.equal(s.getState().moveConfirm, null);
  });

  it('a shared folder is not deleted: it says to stop sharing it first', async () => {
    const { store: s } = store({ folders: [talks], remove: async () => Promise.reject(new RouteError('shared', 'folder_shared')) });
    await s.getState().reload();
    await s.getState().removeFolder(talks);
    assert.equal(s.getState().toast?.message, fill(en['fs.deleteShared'], { name: 'Talks' }));
  });
});

describe('the store on a site’s library', () => {
  it('the owner sets the home page and the description through the folder update', async () => {
    const team = fold('fld_tea0000000', 'Team', null, { role: 'owner', follow: undefined, can: [...ALL, 'share'] });
    const { store: s, updates } = store({ folders: [team], artifacts: [art('x', { folderId: team.id })] });
    await s.getState().reload();
    await s.getState().setFolderHome(team, art('x', { folderId: team.id }));
    assert.equal(await s.getState().describeFolder(team, 'For the team'), null);
    assert.deepEqual(updates, [
      [team.id, { home: 'x' }],
      [team.id, { description: 'For the team' }],
    ]);
  });
});
