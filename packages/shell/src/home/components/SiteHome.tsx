/**
 * A site's home page: the library page (`@openartifactsai/library-page`'s `ArtifactsPage`, as on the daemon's own home
 * page, DSH and Desktop) on the site's Library API (site-library.ts), under the site's name, with its Artifacts and
 * Settings tabs for a person who is signed in. The site adds, in the heading's tools, Upload (a .zip also drops on the
 * library) and the account (Sign in for a visitor); the upload's progress or refusal at the bottom of the window; its
 * plugins' links on a quiet line at the foot of the window; and its own Settings sections (SiteSettings.tsx). The folder
 * on screen is in the path (`/f/<id>`), the settings section in the hash (`#settings/<id>`; `#types`, `#trash` and
 * `#models` still open theirs).
 */

import {
  ArtifactsPage,
  Dialog,
  ICON,
  type PageArtifact,
  createPageStore,
  EMPTY_SESSIONS,
  EnvProvider,
  StoreProvider,
  scopedViewStorage,
  viewScope,
  translator,
  usePage,
  type PageEnv,
  type PageFolder,
} from '@openartifactsai/library-page';
import { ExternalLink, LogIn, TriangleAlert, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { subscribeLibraryEvents } from '../../lib/api.ts';
import { leavesSite, siteLinks, signInHref } from '../../lib/cloud.ts';
import { copyText } from '../../lib/format.ts';
import { locale, t } from '../../lib/i18n.ts';
import { models } from '../../lib/models-backend.ts';
import { Account } from '../../components/Account.tsx';
import { uploadFiles } from '../actions.ts';
import { pathFolderAddress, syncFolderAddress } from '../folder-address.ts';
import { homeBoot, toHost } from '../host.ts';
import { browserAddress, syncSettingsHash, libraryCall } from '../library/page.ts';
import { canDuplicateSiteArtifact, siteApi, siteCopySupport, siteCopyPage, type SiteCopySupport, siteHost, siteSections, siteSettings, siteSettingsHash, siteWords } from '../site-library.ts';
import { siteTasks } from '../site-tasks.ts';
import { useHome } from '../store.ts';
import { archiveAccept, dragHasFiles, uploadBusy, uploadPercent } from '../upload.ts';
import { FolderShareDialog } from './FolderShareDialog.tsx';
import { EmptyTrashDialog, PurgeDialog, siteSettingsSections } from './SiteSettings.tsx';

const cloud = homeBoot.cloud;
const signedIn = !!cloud?.user;
const importTarGz = cloud?.limits?.importTarGz === true;
/** The site's name (its plugins' brand), or the page's own title without one. */
export const brandName = cloud?.site?.brand?.name ?? '';

/** The library page's words on this site. */
export const pageT = translator(siteWords(locale === 'zh-CN', t, brandName || undefined));

let storage: Storage | null = null;
try {
  storage = typeof localStorage === 'undefined' ? null : localStorage;
} catch {
  // Storage blocked: view preferences last the visit.
}

let creating = false;

const api = siteApi({
  folders: signedIn,
  app: () => useHome.getState().host,
  events: (onEvent) => subscribeLibraryEvents(onEvent),
});

/** The site's library page's store: one for the page's life. */
export const siteStore = createPageStore({
  api,
  t: pageT,
  host: siteHost({
    appOrigin: cloud?.appOrigin || location.origin,
    ...(signedIn ? { create: (type?: { id: string; title: string }, into?: string | null) => {
      if (!type || creating) return;
      creating = true;
      void libraryCall<{ id: string }>(fetch, 'artifacts.create', { body: { type: type.id, title: type.title, folderId: into ?? null } })
        .then((artifact) => location.assign(`/a/${encodeURIComponent(artifact.id)}`))
        .catch((error: unknown) => siteStore.getState().showToast(error instanceof Error ? error.message : String(error), 'error'))
        .finally(() => { creating = false; });
    } } : {}),
    framed: window.parent !== window,
    app: () => useHome.getState().host,
    toApp: toHost,
    navigate: (url) => location.assign(url),
    copy: copyText,
    visible: () => document.visibilityState === 'visible',
    storage: cloud ? scopedViewStorage(storage, viewScope(cloud.user?.id)) : storage,
    typeOf: (id) => siteStore.getState().artifacts.find((a) => a.id === id)?.type ?? '',
    ...(signedIn ? { shareFolder: (folder: PageFolder) => useHome.getState().setSharingFolder({ id: folder.id, name: folder.name, ...(folder.role ? { role: folder.role } : {}) }) } : {}),
  }),
});

/** The Settings sections this person has here (none: no Settings tab). */
const sections = siteSections({ signedIn, types: !!cloud?.siteTypes, models: !!cloud?.sample });

const env: PageEnv = {
  t: pageT,
  api,
  sessions: EMPTY_SESSIONS,
  ...(sections.length ? { settings: siteSettings(cloud?.sample ? models : null, cloud?.sample?.endpoints) } : {}),
  // A person's tasks are their own: the tab is there once they are signed in.
  ...(signedIn ? { tasks: siteTasks() } : {}),
};

const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const subscribeTheme = (listener: () => void): (() => void) => {
  dark?.addEventListener('change', listener);
  return () => dark?.removeEventListener('change', listener);
};
const readTheme = (): 'light' | 'dark' => (dark?.matches ? 'dark' : 'light');

/** The page's look, from the system's: light or dark, on the document too (the page's tokens and the dialogs' follow it). */
export function useTheme(): 'light' | 'dark' {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, readTheme);
  document.documentElement.dataset.theme = theme;
  return theme;
}

/**
 * Starts what the page keeps up while it is open: the settings section in the hash (an older `#types` or `#trash` read
 * as its section), the folder in the path (`/f/<id>`, the boot's folder first), and the list read again when the app
 * that frames the page asks for other artifacts. Returns a stop.
 */
export function startSiteLibrary(): () => void {
  const stops: (() => void)[] = [];
  if (sections.length) {
    const older = () => {
      const next = siteSettingsHash(location.hash);
      if (next !== null) history.replaceState(history.state, '', `${location.pathname}${location.search}${next}`);
    };
    older();
    // Before the settings' own listener: it reads the address this leaves.
    window.addEventListener('hashchange', older);
    stops.push(() => window.removeEventListener('hashchange', older));
    stops.push(syncSettingsHash(siteStore, browserAddress(window)));
  }
  if (signedIn) {
    const boot = homeBoot.folderPage?.id;
    if (boot) siteStore.getState().openFolder(boot);
    stops.push(syncFolderAddress(siteStore, pathFolderAddress(window)));
  }
  stops.push(
    useHome.subscribe((state, previous) => {
      if (JSON.stringify(state.host?.library ?? null) !== JSON.stringify(previous.host?.library ?? null)) void siteStore.getState().reload();
    }),
  );
  return () => {
    for (const stop of stops) stop();
  };
}

/** Upload: a button with the page's look that picks a .zip and sends it. */
function UploadTool() {
  const input = useRef<HTMLInputElement>(null);
  const busy = useHome((state) => uploadBusy(state.upload));
  const folderId = usePage((state) => state.folder);
  return (
    <>
      <button type="button" className="oa-tool" data-label="true" disabled={busy} title={t(importTarGz ? 'uploadArchiveHint' : 'uploadHint')} onClick={() => input.current?.click()}>
        <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="oa-tool-text">{t(folderId ? 'uploadHere' : 'upload')}</span>
      </button>
      <input
        ref={input}
        type="file"
        accept={archiveAccept(importTarGz)}
        data-home-upload=""
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file can be picked again after a failure.
          event.target.value = '';
          uploadFiles(files, folderId);
        }}
      />
    </>
  );
}

/** Sign in, for a visitor: a link with the page's look, back to this address once signed in. */
export function SignIn() {
  if (!cloud) return null;
  return (
    <a className="oa-tool oa-site-signin" data-label="true" href={signInHref(cloud.signInUrl, `${location.pathname}${location.search}`, location.origin)}>
      <LogIn size={16} strokeWidth={1.75} aria-hidden="true" />
      <span className="oa-tool-text">{t('signIn')}</span>
    </a>
  );
}

/** The heading's tools the site adds: Upload while the library is on screen, then the account. */
function HeadingTools() {
  const inSettings = usePage((s) => s.settings !== null) && sections.length > 0;
  if (!cloud) return null;
  return (
    <>
      {signedIn && !inSettings && <UploadTool />}
      {signedIn ? <Account cloud={cloud} /> : <SignIn />}
    </>
  );
}

/** Where an upload stands, at the bottom of the window: a bar while it goes, the plain-words reason when refused. */
function UploadStatus() {
  const upload = useHome((state) => state.upload);
  if (upload.kind === 'idle') return null;
  if (upload.kind === 'failed') {
    return (
      <div role="alert" data-home-upload-error="" className="oa-site-status" data-kind="error">
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="oa-site-status-text">{t(upload.said.key, upload.said.vars)}</span>
        <button type="button" className="oa-tool" aria-label={t('dismiss')} onClick={() => useHome.getState().uploadEvent({ type: 'dismiss' })}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }
  const percent = uploadPercent(upload);
  const text =
    upload.kind === 'done'
      ? t('uploadOpening', { name: upload.name })
      : upload.kind === 'checking'
        ? t('uploadChecking', { name: upload.name })
        : percent === null
          ? t('uploadSendingSize', { name: upload.name })
          : t('uploadSending', { name: upload.name, percent });
  return (
    <div role="status" data-home-upload-state={upload.kind} className="oa-site-status">
      <span className="oa-site-status-text">{text}</span>
      <span className="oa-site-bar" aria-hidden="true">
        <span style={{ width: `${percent ?? 5}%` }} />
      </span>
    </div>
  );
}

/** The library as a drop target for a .zip (a person who is signed in, the library on screen): an outline and a word. */
function DropZone({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const inSettings = usePage((s) => s.settings !== null) && sections.length > 0;
  const folderId = usePage((state) => state.folder);
  const files = (event: DragEvent): boolean => signedIn && !inSettings && dragHasFiles([...event.dataTransfer.types]);
  return (
    <div
      className="oa-site-main"
      data-home-drop={over ? 'over' : ''}
      onDragEnter={(event) => {
        if (!files(event)) return;
        event.preventDefault();
        depth.current++;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!files(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!files(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      }}
      onDrop={(event) => {
        if (!files(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        uploadFiles([...event.dataTransfer.files], folderId);
      }}
    >
      {children}
      {over && (
        <div className="oa-site-drop">
          <span>
            <Upload size={16} aria-hidden="true" />
            {t(importTarGz ? (folderId ? 'uploadArchiveDropHere' : 'uploadArchiveDrop') : (folderId ? 'uploadDropHere' : 'uploadDrop'))}
          </span>
        </div>
      )}
    </div>
  );
}

/** The site's links meant for the home page (terms, privacy and the like), on a quiet line at the foot of the window. */
export function SiteLinks() {
  const links = siteLinks(cloud?.site, 'home');
  if (links.length === 0) return null;
  return (
    <nav aria-label="Site links" className="oa-site-links">
      {links.map((link) => {
        const away = leavesSite(link.href, location.origin);
        return (
          <a key={`${link.label} ${link.href}`} href={link.href} {...(away ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
            {link.label}
            {away && <ExternalLink size={11} aria-hidden="true" />}
          </a>
        );
      })}
    </nav>
  );
}

const copyWords = locale === 'zh-CN'
  ? { action: '复制作品…', title: '复制作品', name: '名称', destination: '目标文件夹', root: '作品库根目录', note: '仅复制静态内容，不复制历史记录、评论、运行时数据或权限。原作品保持不变。', submit: '复制', cancel: '取消', busy: '正在复制并验证内容…', done: '已复制作品' }
  : { action: 'Duplicate…', title: 'Duplicate artifact', name: 'Name', destination: 'Destination folder', root: 'Library root', note: 'Copies static content only. History, comments, runtime state and permissions are not copied. The original stays unchanged.', submit: 'Duplicate', cancel: 'Cancel', busy: 'Copying and verifying content…', done: 'Artifact duplicated' };

function DuplicateDialog({ artifact, returnFocus, onClose }: { artifact: PageArtifact; returnFocus: HTMLElement | null; onClose(): void }) {
  const folders = usePage((state) => state.folders);
  const privateFolders = folders.filter((folder) => folder.role === 'owner' && !folder.shared);
  const [title, setTitle] = useState(() => `${artifact.title.slice(0, 193)} (Copy)`);
  const [folderId, setFolderId] = useState(() => privateFolders.some((folder) => folder.id === artifact.folderId) ? artifact.folderId ?? '' : '');
  const [copyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const ready = !!title.trim() && (!folderId || privateFolders.some((folder) => folder.id === folderId));
  const close = () => { if (!running.current) onClose(); };
  const folderName = (folder: PageFolder): string => {
    const parts = [folder.name];
    const seen = new Set([folder.id]);
    let parent = folders.find((item) => item.id === folder.parentId);
    while (parent && !seen.has(parent.id)) {
      parts.unshift(parent.name);
      seen.add(parent.id);
      const parentId = parent.parentId;
      parent = folders.find((item) => item.id === parentId);
    }
    return parts.join(' / ');
  };
  const submit = async () => {
    if (!ready || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const copy = await siteCopyPage({ id: artifact.id, title: title.trim(), folderId: folderId || null, copyKey });
      await siteStore.getState().changed();
      siteStore.getState().showToast(`${copyWords.done}: ${copy.title}`);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog label={copyWords.title} onClose={close} returnFocus={returnFocus} testId="duplicate-artifact">
      <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2>{copyWords.title}</h2>
        <div className="oa-site-copy-fields">
          <label>{copyWords.name}<input value={title} maxLength={200} disabled={busy} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>{copyWords.destination}
            <select value={folderId} disabled={busy} onChange={(event) => setFolderId(event.target.value)}>
              <option value="">{copyWords.root}</option>
              {privateFolders.map((folder) => <option key={folder.id} value={folder.id}>{folderName(folder)}</option>)}
            </select>
          </label>
          <p>{copyWords.note}</p>
          {busy && <p role="status">{copyWords.busy}</p>}
          {error && <p role="alert" className="oa-site-copy-error">{error}</p>}
        </div>
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" disabled={busy} onClick={close}>{copyWords.cancel}</button>
          <button type="submit" className="oa-btn" data-primary="true" disabled={!ready || busy}>{copyWords.submit}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** The home page. */
export function SiteHome() {
  const theme = useTheme();
  const [copySupport, setCopySupport] = useState<SiteCopySupport>('none');
  const [duplicate, setDuplicate] = useState<{ artifact: PageArtifact; anchor: HTMLElement } | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    void siteCopySupport().then((supported) => { if (active) setCopySupport(supported); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return (
    <div className="oa-site" data-site-library="">
      <EnvProvider env={env}>
        <StoreProvider store={siteStore}>
          <DropZone>
            <ArtifactsPage
              canCreate={signedIn}
              createSession={false}
              theme={theme}
              headingTools={<HeadingTools />}
              {...(copySupport !== 'none' ? { cardActions: [{ id: 'duplicate', placement: 'after-copy-link', label: copyWords.action, icon: ICON.duplicate, visible: (artifact: PageArtifact) => canDuplicateSiteArtifact(artifact, copySupport), run: (artifact: PageArtifact, anchor: HTMLElement) => setDuplicate({ artifact, anchor }) }] } : {})}
              {...(sections.length ? { settingsSections: siteSettingsSections(sections) } : {})}
            />
          </DropZone>
          <UploadStatus />
          <SiteLinks />
          {signedIn && <PurgeDialog />}
          {signedIn && <EmptyTrashDialog />}
          {duplicate && <DuplicateDialog key={duplicate.artifact.id} artifact={duplicate.artifact} returnFocus={duplicate.anchor} onClose={() => setDuplicate(null)} />}
        </StoreProvider>
      </EnvProvider>
      {signedIn && <FolderShareDialog />}
    </div>
  );
}

/**
 * The site's own CSS around the page: the page fills the window above the links' line; the upload's status at the
 * bottom of the window, the drop outline over the library. On the page's tokens (`TOKEN_CSS`), light and dark.
 */
export const SITE_CSS = `
.oa-site{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--oa-page-bg)}
.oa-site-main{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.oa-site-main>.oa-page{flex:1}
.oa-site .oa-tool:disabled{opacity:.5;cursor:default}
.oa-site-copy-fields{display:grid;gap:12px}
.oa-site-copy-fields label{display:grid;gap:6px;font-size:13px;color:var(--oa-page-text-primary)}
.oa-site-copy-fields select{width:100%;min-width:0;padding:8px;border:1px solid var(--oa-page-border);border-radius:6px;background:var(--oa-page-bg);color:var(--oa-page-text-primary);font:inherit}
.oa-site-copy-fields p{margin:0;color:var(--oa-page-text-secondary);font-size:13px;line-height:1.5}
.oa-site-copy-fields .oa-site-copy-error{color:var(--oa-page-danger);overflow-wrap:anywhere}
.oa-site-signin{text-decoration:none}
.oa-site-status{position:fixed;left:50%;bottom:24px;z-index:900;display:flex;flex-direction:column;gap:8px;width:min(480px,calc(100% - 32px));padding:10px 14px;border:.5px solid var(--oa-page-border);border-radius:12px;background:var(--oa-page-bg);box-shadow:0 8px 28px -6px rgba(0,0,0,.28);transform:translateX(-50%);color:var(--oa-page-text-primary);font-size:14px;line-height:20px}
.oa-site-status[data-kind=error]{flex-direction:row;align-items:flex-start;gap:10px;padding-right:6px;color:var(--oa-page-danger)}
.oa-site-status[data-kind=error]>svg{flex:none;margin-top:2px}
.oa-site-status[data-kind=error] .oa-tool{flex:none;width:28px;height:28px;margin:-4px 0}
.oa-site-status-text{flex:1;min-width:0;overflow-wrap:anywhere}
.oa-site-status:not([data-kind]) .oa-site-status-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oa-site-bar{display:block;height:6px;overflow:hidden;border-radius:3px;background:var(--oa-page-hover-bg)}
.oa-site-bar>span{display:block;height:100%;border-radius:3px;background:var(--oa-page-accent);transition:width .15s}
.oa-site-drop{position:absolute;inset:12px;z-index:20;display:grid;place-items:center;border:2px dashed var(--oa-page-accent);border-radius:16px;background:color-mix(in srgb,var(--oa-page-bg) 85%,transparent);color:var(--oa-page-accent);font-size:14px;font-weight:500;pointer-events:none}
.oa-site-drop>span{display:flex;align-items:center;gap:8px}
.oa-site-links{display:flex;flex-wrap:wrap;justify-content:center;gap:2px 16px;padding:6px 16px 8px;border-top:.5px solid var(--oa-page-border);color:var(--oa-page-text-caption);font-size:12px;line-height:18px}
.oa-site-links a{display:inline-flex;align-items:center;gap:3px;color:var(--oa-page-text-tertiary);text-decoration:none}
.oa-site-links a:hover{color:var(--oa-page-text-primary);text-decoration:underline}
@media (prefers-reduced-motion:reduce){.oa-site-bar>span{transition:none}}
`;
