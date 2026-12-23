/**
 * A library folder's pages on the app origin: `GET /f/<id>` and its reading view, `GET /f/<id>/<artifact id>`.
 *
 * The reading view is the Shell's own document for one artifact of the folder, booted exactly as `/a/<id>` boots it
 * (the same Shell, principal, role, page token, and CSP with the artifact's content origin), with a rail written into
 * it by the server: the folder's name (a link to `/f/<id>`), "All contents" (`/f/<id>?list`), and the folder's tree.
 * Subfolders are `<details>`, open on the way to the artifact shown. The tree lists what the person can open: every
 * folder of the subtree (a role on a folder is a role on all in it) and every artifact outside the trash, each
 * checked again where a site plugin may change roles. The rail is plain HTML and CSS: each artifact is a link and
 * moving between them is a navigation, so it works with scripts off. Below {@link NARROW_PX} the rail is a drawer (the
 * HTML `popover` attribute), opened from a bar with the folder's name, the position and previous / next links.
 *
 * `GET /f/<id>`: with a home page set (one the person can open), the reading view of it. Without one, or with
 * `?list`: a signed-in person gets the library page opened in the folder, as before; a guest of the folder's link
 * (who has no library) gets a page the server writes, the rail and the folder's contents as a list.
 *
 * Who gets what is as at `/a/<id>`: someone not signed in with no role is sent to sign in; anyone else without a role,
 * and a folder that is not there, get the same "No access" page. An artifact that is not in the folder's subtree, or
 * that the person cannot open, sends them back to `/f/<id>` (302, `no-store`). A link preview gets nothing of the
 * folder: the page's title is the generic word, and there are no Open Graph tags. The words are in the languages of
 * the host's own pages.
 */

import { ARTIFACT_ID, compareFolders, FOLDER_ID, type HomeBoot, type ShellBoot } from '@openartifactsai/protocol';
import { loadPrincipal, principalRef } from '../authz/access.ts';
import type { FolderRow } from '../catalog/folders.ts';
import { escapeHtml, pageLanguage, type PageLanguage } from '../auth/pages.ts';
import { SIGN_IN_PATH } from '../auth/routes.ts';
import { authenticate, type Authentication } from '../auth/session.ts';
import { httpError, type Router } from '../http.ts';
import type { ArtifactRole, Principal } from '../types.ts';
import { folderPagePath } from './folder-share.ts';
import { folderRoleOf } from './folders.ts';
import { HOME_BOOT_PLACEHOLDER, noAccessPage, SHELL_BOOT_PLACEHOLDER, signInRedirect } from './pages.ts';
import { builtPage, inlineBoot } from './security.ts';
import type { AppCtx } from './services.ts';
import { allInOrder, homeBoot, live, personOf, shellBoot, visit } from './views.ts';

/** Below this width (CSS pixels) the rail is a drawer. */
export const NARROW_PX = 720;

/** The drawer's element id (the bar's button opens it with `popovertarget`). */
const DRAWER_ID = 'oa-f-drawer';

const WORDS = {
  en: {
    folder: 'Folder',
    home: 'Your artifacts',
    all: 'All contents',
    list: 'What is in this folder',
    show: 'Show the folder',
    close: 'Close the folder',
    previous: 'Previous',
    next: 'Next',
    position: (at: number, of: number) => `${at} of ${of}`,
    empty: 'There is nothing in this folder you can open yet.',
  },
  zh: {
    folder: '文件夹',
    home: '你的 artifact',
    all: '全部内容',
    list: '这个文件夹里的内容',
    show: '显示文件夹',
    close: '关闭文件夹',
    previous: '上一个',
    next: '下一个',
    position: (at: number, of: number) => `第 ${at} 个，共 ${of} 个`,
    empty: '这个文件夹里还没有你能打开的内容。',
  },
} satisfies Record<PageLanguage, unknown>;

type Words = (typeof WORDS)[PageLanguage];

// ---- what the person sees of the folder ----------------------------------------------------------------------------

/** One artifact of the tree. */
export interface TreeArtifact {
  id: string;
  title: string;
  type: string;
  folderId: string;
}

/** The folder as the person sees it: its subfolders (the whole subtree) and the artifacts in it they can open. */
export interface SeenFolder {
  folder: FolderRow;
  role: ArtifactRole;
  principal: Principal;
  auth: Authentication;
  /** Every folder of the subtree but the folder itself. */
  folders: FolderRow[];
  artifacts: TreeArtifact[];
  /** The home page while it is still one: directly in the folder, outside the trash, one they can open. */
  home: string | null;
}

/**
 * Who asks, their role on the folder, and what of it they can open; `seen` is null when they have no role (or there
 * is no such folder).
 */
async function folderAsSeen(request: Request, ctx: AppCtx, id: string): Promise<{ principal: Principal; seen: SeenFolder | null }> {
  const auth = await authenticate(request, ctx, FOLDER_ID.test(id) ? { folderId: id } : {});
  if (auth.invalid.includes('bearer')) throw httpError('unauthorized', 'The access token is expired, revoked or unknown.', { status: 401 });
  // Read again as the catalog has them now (a person's groups, a guest's folder), as an artifact list does.
  const principal = (await loadPrincipal(ctx.catalog, ctx.config, principalRef(auth.principal), { groupsOf: (user) => ctx.catalog.userGroups(user) })) ?? auth.principal;
  const { folder, role } = await folderRoleOf(ctx, principal, id);
  if (!folder || !role) return { principal, seen: null };
  const [subtree, contents] = await Promise.all([ctx.catalog.folderSubtree(folder.id), ctx.catalog.folderSubtreeContents(folder.id)]);
  // A role on the folder is a role on all in it; a site plugin may still change each artifact's.
  let artifacts: TreeArtifact[] = contents.map((row) => ({ id: row.id, title: row.title, type: row.type, folderId: row.folderId }));
  if (ctx.access.hasPluginRoles) {
    const ref = principalRef(principal);
    const open = await Promise.all(artifacts.map(async (item) => live(await ctx.access.role(item.id, ref)) !== null));
    artifacts = artifacts.filter((_, index) => open[index]);
  }
  const home = folder.homeArtifact && artifacts.some((item) => item.id === folder.homeArtifact && item.folderId === folder.id) ? folder.homeArtifact : null;
  return { principal, seen: { folder, role, principal, auth, folders: subtree.filter((row) => row.id !== folder.id), artifacts, home } };
}

/** The artifacts in the order the rail shows them: depth first, each level's folders first, then its artifacts. */
export function treeOrder(seen: Pick<SeenFolder, 'folder' | 'folders' | 'artifacts' | 'home'>): TreeArtifact[] {
  const ordered: TreeArtifact[] = [];
  const walked = new Set<string>();
  const write = (id: string): void => {
    if (walked.has(id)) return;
    walked.add(id);
    for (const child of childFolders(seen.folders, id)) write(child.id);
    ordered.push(...childArtifacts(seen, id));
  };
  write(seen.folder.id);
  return ordered;
}

function childFolders(folders: readonly FolderRow[], parentId: string): FolderRow[] {
  return folders.filter((row) => row.parentId === parentId).sort((a, b) => compareFolders(a, b));
}

/** A level's artifacts: by title (case ignored, numbers by value), the home page first at the top level. */
function childArtifacts(seen: Pick<SeenFolder, 'folder' | 'artifacts' | 'home'>, folderId: string): TreeArtifact[] {
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  return seen.artifacts
    .filter((item) => item.folderId === folderId)
    .sort((a, b) => {
      if (folderId === seen.folder.id && (a.id === seen.home) !== (b.id === seen.home)) return a.id === seen.home ? -1 : 1;
      return collator.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
}

// ---- marks ---------------------------------------------------------------------------------------------------------

/** A small drawing for each built-in type (24 by 24, stroked in the text colour); any other type gets a square. */
const MARKS: Record<string, string> = {
  slides: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
  docs: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 11h6M9 15h6"/>',
  sheets: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/>',
  whiteboard: '<path d="M4 17c3-7 6 3 9-4s5 1 7-3"/><path d="M4 21h16"/>',
  design: '<rect x="3" y="3" width="12" height="12" rx="2"/><rect x="9" y="9" width="12" height="12" rx="2"/>',
  'design-system': '<circle cx="7" cy="8" r="3"/><circle cx="17" cy="8" r="3"/><circle cx="12" cy="17" r="3"/>',
  data: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  motion: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
  page: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
};
const OTHER_MARK = '<rect x="4" y="4" width="16" height="16" rx="3"/>';
const FOLDER_MARK = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>';

function mark(drawing: string): string {
  return (
    `<svg class="oa-f-mark" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${drawing}</svg>`
  );
}

const ICON_LIST = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';
const ICON_PREVIOUS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>';

// ---- the rail ------------------------------------------------------------------------------------------------------

/**
 * The rail's style. Its colours are the Shell's (light, dark by the system, or the theme the Shell sets on `<html>`).
 * The page's own layout moves aside for it: the body gets the rail's width (or the bar's height) as padding, so the
 * Shell's `#root` (100% of the body) fills the rest; the Shell's loading cover moves with it.
 */
const RAIL_CSS = `
:root { --oa-f-canvas: #f2f2f0; --oa-f-surface: #ffffff; --oa-f-line: rgb(0 0 0 / 0.1); --oa-f-fg: #1c1c1a; --oa-f-muted: #5c5c57; --oa-f-subtle: #8a8a84; --oa-f-hover: rgb(0 0 0 / 0.05); --oa-f-current: rgb(0 0 0 / 0.08); --oa-f-focus: #c96442; --oa-f-rail: 272px; --oa-f-bar: 48px; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --oa-f-canvas: #1a1a19; --oa-f-surface: #242423; --oa-f-line: rgb(255 255 255 / 0.1); --oa-f-fg: #ededeb; --oa-f-muted: #a8a8a3; --oa-f-subtle: #7c7c77; --oa-f-hover: rgb(255 255 255 / 0.06); --oa-f-current: rgb(255 255 255 / 0.1); } }
:root[data-theme="dark"] { --oa-f-canvas: #1a1a19; --oa-f-surface: #242423; --oa-f-line: rgb(255 255 255 / 0.1); --oa-f-fg: #ededeb; --oa-f-muted: #a8a8a3; --oa-f-subtle: #7c7c77; --oa-f-hover: rgb(255 255 255 / 0.06); --oa-f-current: rgb(255 255 255 / 0.1); }
html, body { height: 100%; margin: 0; }
body { box-sizing: border-box; background: var(--oa-f-canvas); }
.oa-f-rail, .oa-f-bar, .oa-f-drawer, .oa-f-main { box-sizing: border-box; color: var(--oa-f-fg); font: 13px/1.45 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.oa-f-rail *, .oa-f-bar *, .oa-f-drawer *, .oa-f-main * { box-sizing: border-box; }
.oa-f-rail { position: fixed; z-index: 30; top: 0; bottom: 0; left: 0; width: var(--oa-f-rail); display: flex; flex-direction: column; background: var(--oa-f-surface); border-right: 1px solid var(--oa-f-line); overflow: hidden; }
.oa-f-head { flex: none; padding: 14px 16px 12px; border-bottom: 1px solid var(--oa-f-line); }
.oa-f-home { display: inline-flex; align-items: center; gap: 4px; margin: 0 0 8px -2px; color: var(--oa-f-muted); text-decoration: none; font-size: 12px; border-radius: 6px; padding: 2px 4px 2px 2px; }
.oa-f-home:hover { color: var(--oa-f-fg); background: var(--oa-f-hover); }
.oa-f-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.oa-f-title a { color: inherit; text-decoration: none; }
.oa-f-title a:hover { text-decoration: underline; }
.oa-f-desc { margin: 6px 0 0; color: var(--oa-f-muted); white-space: pre-line; overflow-wrap: anywhere; max-height: 9em; overflow: auto; }
.oa-f-all { display: inline-block; margin: 8px 0 0; color: var(--oa-f-muted); font-size: 12px; }
.oa-f-all[aria-current="page"] { color: var(--oa-f-fg); font-weight: 600; }
.oa-f-items { flex: 1; min-height: 0; overflow: auto; padding: 8px 8px 16px; }
.oa-f-list { list-style: none; margin: 0; padding: 0; }
.oa-f-list .oa-f-list { padding-left: 14px; }
.oa-f-item, .oa-f-folder > summary { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; color: var(--oa-f-fg); text-decoration: none; min-height: 32px; }
.oa-f-folder > summary { cursor: pointer; list-style: none; color: var(--oa-f-muted); }
.oa-f-folder > summary::-webkit-details-marker { display: none; }
.oa-f-item:hover, .oa-f-folder > summary:hover { background: var(--oa-f-hover); }
.oa-f-item[aria-current="page"] { background: var(--oa-f-current); font-weight: 600; }
.oa-f-item span, .oa-f-folder > summary span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oa-f-mark { flex: none; display: block; color: var(--oa-f-muted); }
.oa-f-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.oa-f-rail a:focus-visible, .oa-f-rail summary:focus-visible, .oa-f-bar a:focus-visible, .oa-f-bar button:focus-visible, .oa-f-drawer a:focus-visible, .oa-f-drawer button:focus-visible, .oa-f-drawer summary:focus-visible, .oa-f-main a:focus-visible, .oa-f-main summary:focus-visible { outline: 2px solid var(--oa-f-focus); outline-offset: 1px; }
.oa-f-bar { display: none; }
.oa-f-drawer { display: none; }
.oa-f-drawer-nav { display: contents; }
.oa-f-main { height: 100%; overflow: auto; padding: 32px; }
.oa-f-main > h1 { margin: 0 0 8px; font-size: 22px; font-weight: 600; overflow-wrap: anywhere; }
.oa-f-main > .oa-f-desc { max-height: none; font-size: 14px; }
.oa-f-main > .oa-f-list { max-width: 40em; margin-top: 20px; }
.oa-f-empty { color: var(--oa-f-muted); font-size: 15px; }
@media (min-width: ${NARROW_PX}px) {
  body { padding-left: var(--oa-f-rail); }
  body > #oa-preboot, body > #oa-preboot-error { left: var(--oa-f-rail); }
}
@media (max-width: ${NARROW_PX - 0.02}px) {
  body { padding-top: var(--oa-f-bar); }
  body > #oa-preboot, body > #oa-preboot-error { top: var(--oa-f-bar); }
  .oa-f-rail { display: none; }
  .oa-f-main { padding: 20px 16px; }
  .oa-f-bar { position: fixed; z-index: 30; top: 0; left: 0; right: 0; height: var(--oa-f-bar); display: flex; align-items: center; gap: 4px; padding: 0 6px; background: var(--oa-f-surface); border-bottom: 1px solid var(--oa-f-line); }
  .oa-f-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--oa-f-fg); font: inherit; text-align: left; cursor: pointer; }
  .oa-f-open:hover { background: var(--oa-f-hover); }
  .oa-f-open svg { flex: none; }
  .oa-f-bar-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .oa-f-pos { flex: none; color: var(--oa-f-subtle); font-variant-numeric: tabular-nums; }
  .oa-f-step { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 8px; color: var(--oa-f-fg); text-decoration: none; }
  .oa-f-step:hover { background: var(--oa-f-hover); }
  .oa-f-step[aria-disabled="true"] { color: var(--oa-f-subtle); opacity: 0.45; }
  .oa-f-drawer:popover-open { display: block; position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: transparent; overflow: hidden; }
  .oa-f-scrim { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; background: rgb(0 0 0 / 0.35); cursor: default; }
  .oa-f-drawer .oa-f-drawer-nav { position: relative; display: flex; flex-direction: column; width: min(320px, 86vw); height: 100%; background: var(--oa-f-surface); border-right: 1px solid var(--oa-f-line); overflow: hidden; }
  .oa-f-drawer .oa-f-head { position: relative; padding-right: 48px; }
  .oa-f-close { position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 0; border-radius: 8px; background: transparent; color: var(--oa-f-muted); cursor: pointer; }
  .oa-f-close:hover { background: var(--oa-f-hover); color: var(--oa-f-fg); }
}
`;

/** What the rail is drawn from. */
interface RailInput {
  seen: SeenFolder;
  /** The artifact shown, or null (the listing). */
  open: string | null;
  typeTitle: (type: string) => string;
  w: Words;
}

/** The folders on the way from the folder down to `folderId` (both included). */
function pathTo(seen: SeenFolder, folderId: string | null): Set<string> {
  const byId = new Map(seen.folders.map((row) => [row.id, row]));
  const out = new Set<string>();
  for (let at = folderId; at && !out.has(at) && at !== seen.folder.id; at = byId.get(at)?.parentId ?? null) out.add(at);
  return out;
}

/** The tree under `folderId` as nested lists: each subfolder a `<details>` (open on the way to `open`, or all with `allOpen`). */
function treeHtml(input: RailInput, folderId: string, opened: ReadonlySet<string>, allOpen: boolean, inDrawer: boolean, walked: Set<string> = new Set()): string {
  if (walked.has(folderId)) return '';
  walked.add(folderId);
  const { seen, open } = input;
  const base = folderPagePath(seen.folder.id);
  const folders = childFolders(seen.folders, folderId)
    .map((child) => {
      const inner = treeHtml(input, child.id, opened, allOpen, inDrawer, walked);
      return `<li><details class="oa-f-folder"${allOpen || opened.has(child.id) ? ' open' : ''}><summary>${mark(FOLDER_MARK)}<span>${escapeHtml(child.name)}</span></summary>${inner}</details></li>`;
    })
    .join('');
  const artifacts = childArtifacts(seen, folderId)
    .map((item) => {
      const current = item.id === open;
      return (
        `<li><a class="oa-f-item" href="${escapeHtml(`${base}/${item.id}`)}"${current ? ' aria-current="page"' : ''}${current && inDrawer ? ' autofocus' : ''}>` +
        `${mark(MARKS[item.type] ?? OTHER_MARK)}<span>${escapeHtml(item.title || item.id)}</span><span class="oa-f-sr"> (${escapeHtml(input.typeTitle(item.type))})</span></a></li>`
      );
    })
    .join('');
  return folders || artifacts ? `<ul class="oa-f-list">${folders}${artifacts}</ul>` : '';
}

/** The rail's header and tree (written twice: the wide rail and the narrow drawer; only one of them shows). */
function railBody(input: RailInput, inDrawer: boolean): string {
  const { seen, open, w } = input;
  const base = folderPagePath(seen.folder.id);
  const signedIn = seen.principal.kind === 'user';
  const titleTag = inDrawer ? 'p' : 'h1';
  const head =
    `<div class="oa-f-head">` +
    // Guests have no library of their own: the way home is a signed-in person's only.
    (signedIn ? `<a class="oa-f-home" href="/">${ICON_BACK}${escapeHtml(w.home)}</a>` : '') +
    (inDrawer ? `<button type="button" class="oa-f-close" popovertarget="${DRAWER_ID}" popovertargetaction="hide" aria-label="${escapeHtml(w.close)}">${ICON_CLOSE}</button>` : '') +
    `<${titleTag} class="oa-f-title"><a href="${escapeHtml(base)}">${escapeHtml(seen.folder.name)}</a></${titleTag}>` +
    (seen.folder.description ? `<p class="oa-f-desc">${escapeHtml(seen.folder.description)}</p>` : '') +
    `<a class="oa-f-all" href="${escapeHtml(`${base}?list`)}"${open === null ? ' aria-current="page"' : ''}>${escapeHtml(w.all)}</a>` +
    `</div>`;
  const where = open ? seen.artifacts.find((item) => item.id === open)?.folderId ?? null : null;
  return `${head}<div class="oa-f-items">${treeHtml(input, seen.folder.id, pathTo(seen, where), false, inDrawer)}</div>`;
}

/** The narrow screen's bar: the drawer's button (the folder's name and the position), previous and next. */
function railBar(input: RailInput): string {
  const { seen, open, w } = input;
  const ordered = treeOrder(seen);
  const at = open ? ordered.findIndex((item) => item.id === open) : -1;
  const base = folderPagePath(seen.folder.id);
  const step = (index: number, label: string, icon: string, rel: string): string => {
    const item = index >= 0 ? ordered[index] : undefined;
    return item
      ? `<a class="oa-f-step" href="${escapeHtml(`${base}/${item.id}`)}" rel="${rel}" aria-label="${escapeHtml(label)}">${icon}</a>`
      : `<span class="oa-f-step" aria-disabled="true" role="link" aria-label="${escapeHtml(label)}">${icon}</span>`;
  };
  const position = at >= 0 ? `<span class="oa-f-pos" aria-label="${escapeHtml(w.position(at + 1, ordered.length))}">${at + 1} / ${ordered.length}</span>` : '';
  return (
    `<header class="oa-f-bar">` +
    `<button type="button" class="oa-f-open" popovertarget="${DRAWER_ID}" aria-label="${escapeHtml(`${w.show}: ${seen.folder.name}`)}">${ICON_LIST}<span class="oa-f-bar-title">${escapeHtml(seen.folder.name)}</span>${position}</button>` +
    (at >= 0 ? step(at - 1, w.previous, ICON_PREVIOUS, 'prev') + step(at + 1 < ordered.length ? at + 1 : -1, w.next, ICON_NEXT, 'next') : '') +
    `</header>`
  );
}

/** Everything the page puts before the Shell's root: the wide rail, the narrow bar and its drawer. */
function railHtml(input: RailInput): string {
  return (
    `<nav class="oa-f-rail" aria-label="${escapeHtml(input.w.list)}">${railBody(input, false)}</nav>` +
    railBar(input) +
    `<div class="oa-f-drawer" id="${DRAWER_ID}" popover role="dialog" aria-label="${escapeHtml(input.w.list)}">` +
    // The parts of the screen beside the panel: the Shell's frame is underneath, and a click in a frame never reaches
    // this document, so the popover's own light dismiss would not see it. This button covers them and closes the drawer.
    `<button type="button" class="oa-f-scrim" popovertarget="${DRAWER_ID}" popovertargetaction="hide" tabindex="-1" aria-hidden="true"></button>` +
    `<nav class="oa-f-drawer-nav" aria-label="${escapeHtml(input.w.list)}">${railBody(input, true)}</nav></div>`
  );
}

/**
 * The Shell's document with the rail written in: the generic title (a link preview learns nothing of the folder or
 * the artifact) and the style at the end of `<head>`, the rail first in `<body>`.
 */
export function withRail(html: string, rail: string, title: string): string {
  const body = /<body\b[^>]*>/i.exec(html);
  if (!body || !/<\/head>/i.test(html)) throw new Error('The Shell page has no <head> or <body>: rebuild the Shell (npm run build).');
  let out = html.slice(0, body.index + body[0].length) + rail + html.slice(body.index + body[0].length);
  const tag = `<title>${escapeHtml(title)}</title>`;
  let head = '';
  if (/<title>[\s\S]*?<\/title>/i.test(out)) out = out.replace(/<title>[\s\S]*?<\/title>/i, () => tag);
  else head = tag;
  return out.replace(/<\/head>/i, () => `${head}<style>${RAIL_CSS}</style></head>`);
}

/** The listing a guest gets: the rail, and the folder's name, description and contents as a list. No Shell. */
function listingDocument(lang: PageLanguage, input: RailInput): string {
  const { seen, w } = input;
  const tree = treeHtml(input, seen.folder.id, new Set(), true, false);
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="referrer" content="same-origin"><title>${escapeHtml(w.folder)}</title><style>${RAIL_CSS}</style></head>` +
    `<body>${railHtml(input)}<main class="oa-f-main"><h1>${escapeHtml(seen.folder.name)}</h1>` +
    (seen.folder.description ? `<p class="oa-f-desc">${escapeHtml(seen.folder.description)}</p>` : '') +
    (tree || `<p class="oa-f-empty">${escapeHtml(w.empty)}</p>`) +
    `</main></body></html>`
  );
}

/** The answer for an artifact that is not one the person sees in the folder: back to the folder. */
function backToFolder(id: string): Response {
  return new Response(null, { status: 302, headers: { location: folderPagePath(id), 'cache-control': 'no-store' } });
}

/** The reading view of `item` (one of `seen.artifacts`); null when the person cannot open it after all. */
async function readingView(request: Request, ctx: AppCtx, seen: SeenFolder, item: string, here: string): Promise<Response | null> {
  const visited = await visit(request, ctx, item);
  const access = live(visited.access);
  if (!access) return null;
  // The built page does not depend on who asks: read alongside the boot, not after it.
  const [boot, shell]: readonly [ShellBoot, string] = await allInOrder([shellBoot(ctx, access.artifact, access.principal, access.role), ctx.shellHtml()] as const);
  // Signing in from the Shell comes back here, not to the artifact's own address.
  if (boot.cloud) boot.cloud = { ...boot.cloud, signInUrl: `${ctx.config.appOrigin}${SIGN_IN_PATH}?${new URLSearchParams({ return_to: here })}` };
  const lang = pageLanguage(request);
  const w = WORDS[lang];
  const rail = railHtml({ seen, open: item, typeTitle: (type) => ctx.typeInfo(type)?.title ?? type, w });
  const html = withRail(inlineBoot(shell, SHELL_BOOT_PLACEHOLDER, boot), rail, w.folder);
  const setCookie = visited.auth.setCookie ?? seen.auth.setCookie;
  return builtPage(html, ctx.config, item, setCookie ? { headers: { 'set-cookie': setCookie } } : {});
}

/** `/f/<id>` (`item` null) and `/f/<id>/<artifact id>`. */
async function folderPage(request: Request, ctx: AppCtx, id: string, item: string | null): Promise<Response> {
  const valid = FOLDER_ID.test(id);
  const here = valid ? folderPagePath(id) + (item !== null && ARTIFACT_ID.test(item) ? `/${item}` : '') : '/';
  const { principal, seen } = await folderAsSeen(request, ctx, id);
  if (!seen) {
    // As `/a/<id>` answers an artifact you cannot open: signing in may help someone not signed in; anyone else is told
    // the same whether or not it exists.
    if (principal.kind === 'anonymous') return signInRedirect(here);
    return noAccessPage(request, principal, here, { folder: true });
  }
  if (item !== null) {
    if (!seen.artifacts.some((entry) => entry.id === item)) return backToFolder(seen.folder.id);
    return (await readingView(request, ctx, seen, item, here)) ?? backToFolder(seen.folder.id);
  }
  const listing = new URL(request.url).searchParams.has('list');
  if (seen.home && !listing) {
    const shown = await readingView(request, ctx, seen, seen.home, here);
    if (shown) return shown;
  }
  const headers = seen.auth.setCookie ? { headers: { 'set-cookie': seen.auth.setCookie } } : {};
  if (personOf(seen.principal)) {
    // A signed-in person: the library page opened in the folder.
    const path = folderPagePath(seen.folder.id);
    const boot: HomeBoot = { ...homeBoot(ctx, seen.principal, path), folderPage: { id: seen.folder.id } };
    return builtPage(inlineBoot(await ctx.homeHtml(), HOME_BOOT_PLACEHOLDER, boot), ctx.config, undefined, headers);
  }
  const lang = pageLanguage(request);
  const w = WORDS[lang];
  return builtPage(listingDocument(lang, { seen, open: null, typeTitle: (type) => ctx.typeInfo(type)?.title ?? type, w }), ctx.config, undefined, headers);
}

/** Registers `GET /f/:id` and `GET /f/:id/:item`. */
export function folderPageRoutes(router: Router<AppCtx>): void {
  router.get('/f/:id', (request, ctx) => folderPage(request, ctx, ctx.params.id ?? '', null));
  router.get('/f/:id/:item', (request, ctx) => folderPage(request, ctx, ctx.params.id ?? '', ctx.params.item ?? ''));
}
