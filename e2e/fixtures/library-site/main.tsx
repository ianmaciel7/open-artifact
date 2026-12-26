// The library page as a site's library hands it to a person (bundled by `e2e/library-folders.test.mjs` with esbuild):
// the real `ArtifactsPage` and store over routes kept in memory, shaped as a site answers. The person owns two
// folders (Mine, private; Team, shared) and two artifacts; Ada shares a folder with them as an editor (with an artifact
// in it), Grace one as a viewer, and someone an artifact as a viewer. A move into or out of Team or Ada's folder is
// answered `move_preview_required` until it carries the preview's digest, as a site's `folders.move` is. The host
// shares folders (`shareFolder`) and links to them (`folderLink`). What the page asked is kept in `window.site`.
import {
  ArtifactsPage,
  createPageStore,
  Dialog,
  EMPTY_SESSIONS,
  en,
  EnvProvider,
  fill,
  ICON,
  injectStyles,
  PAGE_CSS,
  RouteError,
  StoreProvider,
  type FolderApi,
  type PageApi,
  type PageArtifact,
  type PageEnv,
  type PageFolder,
  type PageHost,
  type Translate,
} from '@openartifactsai/library-page';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TOKEN_CSS } from '../../../packages/shell/src/home/library/tokens.ts';

type Can = PageFolder['can'];
const OWNER: Can = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename', 'share'];
const EDITOR: Can = ['add_artifact', 'add_child'];
const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T09:00:00.000Z`;

const folder = (id: string, name: string, over: Partial<PageFolder>): PageFolder => ({
  id,
  name,
  parentId: null,
  path: [],
  createdAt: at(1),
  updatedAt: at(1),
  pinned: false,
  etag: '1',
  shared: false,
  can: OWNER,
  role: 'owner',
  ...over,
});

const artifact = (id: string, title: string, type: string, over: Partial<PageArtifact>): PageArtifact => ({
  id,
  root: '',
  type,
  typeTitle: type,
  sessionId: '',
  ownerStatus: null,
  title,
  openedAt: at(4),
  createdAt: at(2),
  updatedAt: at(4),
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `https://site.test/a/${id}`,
  folderId: null,
  role: 'owner',
  ...over,
});

const folders: PageFolder[] = [
  folder('fld_mine000001', 'Mine', { updatedAt: at(3) }),
  folder('fld_team000001', 'Team', { shared: true, updatedAt: at(2) }),
  folder('fld_ada0000001', 'Launch plans', { role: 'editor', can: EDITOR, shared: true, owner: { id: 'usr_ada', name: 'Ada Lovelace' }, updatedAt: at(5) }),
  folder('fld_grace00001', 'Read only', { role: 'viewer', can: [], shared: true, owner: { id: 'usr_grace', name: 'Grace Hopper' }, updatedAt: at(1) }),
];
const artifacts: PageArtifact[] = [
  artifact('art_notes00001', 'My notes', 'docs', { openedAt: at(6) }),
  artifact('art_deck000001', 'Pitch deck', 'slides', { openedAt: at(5) }),
  artifact('art_viewed0001', 'Viewer doc', 'docs', { role: 'viewer', openedAt: at(4) }),
  artifact('art_inplans001', 'Timeline', 'sheets', { role: 'editor', folderId: 'fld_ada0000001', openedAt: at(3) }),
];

const params = new URLSearchParams(location.search);
const deep = params.get('folder');
if (deep) {
  folders.push(
    folder('fld_path000001', 'Quarterly planning documents', { parentId: 'fld_mine000001' }),
    folder('fld_path000002', 'International product launches', { parentId: 'fld_path000001' }),
    folder('fld_path000003', 'Communication guidelines', { parentId: 'fld_path000002' }),
    folder('fld_path000004', 'Drafts', { parentId: 'fld_path000003' }),
  );
  document.getElementById('root')!.style.width = '460px';
}

// Only the duplicate-menu scenario needs hosted Page cards or the hosted action.
const duplicateMenu = new URLSearchParams(location.search).has('duplicate-menu');
if (duplicateMenu) {
  artifacts.push(
    artifact('art_pageowner1', 'My page', 'page', { openedAt: at(7) }),
    artifact('art_pageview01', 'Shared page', 'page', { role: 'viewer', openedAt: at(6) }),
  );
}

/** What the page asked of the routes and the host. */
const site = { moves: [] as unknown[][], shares: [] as string[], copied: [] as string[], duplicates: [] as string[] };
(window as unknown as { site: typeof site }).site = site;

const shared = (id: string | null) => id !== null && folders.some((f) => f.id === id && f.shared);
const nameOf = (id: string | null) => (id === null ? null : (folders.find((f) => f.id === id)?.name ?? null));

const folderApi: FolderApi = {
  list: async () => ({ folders: folders.map((f) => ({ ...f })), limits: { depth: 8, folders: 1000, children: 1000, name: 200 } }),
  create: async () => {
    throw new RouteError('Not here.', 'folder_closed');
  },
  update: async (id, patch) => {
    const found = folders.find((f) => f.id === id)!;
    Object.assign(found, 'pinned' in patch ? { pinned: !!patch.pinned } : {}, patch.name ? { name: patch.name } : {});
    return { ...found };
  },
  remove: async () => {},
  async move(what, to, from, options) {
    site.moves.push([what, to, from ?? null, options?.confirm ?? null]);
    const now = what.kind === 'artifact' ? (artifacts.find((a) => a.id === what.id)?.folderId ?? null) : (folders.find((f) => f.id === what.id)?.parentId ?? null);
    if ((shared(to) || shared(now)) && options?.confirm !== 'digest-1') {
      const preview = {
        gains: shared(to) ? { people: 3, link: false } : { people: 0, link: false },
        loses: shared(now) ? { people: 3, link: false } : { people: 0, link: false },
        from: nameOf(now),
        to: nameOf(to),
        digest: 'digest-1',
      };
      throw new RouteError('Moving it changes who can open it.', 'move_preview_required', { preview });
    }
    if (what.kind === 'artifact') artifacts.find((a) => a.id === what.id)!.folderId = to;
    else folders.find((f) => f.id === what.id)!.parentId = to;
  },
};

const api: PageApi = {
  list: async () => ({ artifacts: artifacts.map((a) => ({ ...a })), types: [{ id: 'docs', title: 'Docs', description: '' }] }),
  open: async (id) => ({ url: `https://site.test/a/${id}`, sessionId: '', title: '' }),
  preview: async () => null,
  update: async (id, patch) => {
    const found = artifacts.find((a) => a.id === id)!;
    Object.assign(found, patch);
    return { ...found };
  },
  remove: async () => ({ trash: '', path: '' }),
  restore: async () => artifacts[0]!,
  saveThumbnail: async () => null,
  thumbnailUrl: () => '',
  events: () => null,
  folders: folderApi,
};

const host: PageHost = {
  canCreate: () => true,
  create: () => {},
  away: () => false,
  pendingWindow: () => null,
  show: async () => ({ sessionGone: false }),
  copy: async (text) => void site.copied.push(text),
  visible: () => true,
  folderLink: (id) => `https://site.test/f/${id}`,
  newTabLink: (item) => deep && !params.has('buttons') && item.kind === 'folder' ? '/?folder=' + item.id : null,
  shareFolder: (f) => void site.shares.push(f.id),
};

const t: Translate = (key, params) => fill(en[key], params);
const store = createPageStore({ api, host, t });
if (deep) store.getState().openFolder(deep);
const env: PageEnv = { t, api, sessions: EMPTY_SESSIONS };
const theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
document.documentElement.dataset.theme = theme;
const duplicateDialog = new URLSearchParams(location.search).has('duplicate-dialog');
injectStyles('library-site/page.css', TOKEN_CSS + PAGE_CSS);

function SiteFixture() {
  const [dup, setDup] = useState<{ item: PageArtifact; anchor: HTMLElement } | null>(null);
  return (
    <EnvProvider env={env}>
      <StoreProvider store={store}>
        <ArtifactsPage
          canCreate
          theme={theme}
          createSession={false}
          cardActions={duplicateMenu ? [{
            id: 'duplicate',
            label: 'Duplicate…',
            icon: ICON.duplicate,
            placement: 'after-copy-link',
            visible: (item) => item.type === 'page' && item.role === 'owner',
            run: (item, anchor) => {
              site.duplicates.push(item.id);
              if (duplicateDialog) setDup({ item, anchor });
            },
          }] : undefined}
        />
        {dup ? (
          <Dialog
            testId="duplicate-artifact"
            label="Duplicate"
            returnFocus={dup.anchor}
            onClose={() => setDup(null)}
          >
            <div className="oa-dialog">
              <h2>Duplicate</h2>
              <p className="oa-dialog-note">Duplicate {dup.item.title}</p>
              <div className="oa-dialog-actions">
                <button type="button" className="oa-btn" data-testid="dialog-cancel" onClick={() => setDup(null)}>
                  Cancel
                </button>
              </div>
            </div>
          </Dialog>
        ) : null}
      </StoreProvider>
    </EnvProvider>
  );
}

createRoot(document.getElementById('root')!).render(<SiteFixture />);
