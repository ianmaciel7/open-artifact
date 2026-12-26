/**
 * The Open Artifacts page: an entry in the app's left sidebar that lists every artifact in the open-artifacts library,
 * as Artifacts page lists a person's artifacts:
 *
 *   Open Artifacts                          [search] [filter] [list/grid] [+]
 *
 *   Make something new
 *   [ Slides ] [ Design ] [ Whiteboard ] …
 *
 *   ┌────────────┐ ┌────────────┐ ┌────────────┐
 *   │ thumbnail  │ │ thumbnail  │ │ thumbnail  │
 *   │▣ Q3 results│ │▣ Landing   │ │▣ Brand kit │
 *   └────────────┘ └────────────┘ └────────────┘
 *
 * The tiles are the types the daemon has installed. A tile starts a session to make one of that type (how is the
 * host's: `PageHost.create`, store.ts). A pointer resting on a tile shows a card with what the type makes and a button
 * that does what the tile does (keyboard focus shows it too).
 *
 * A card opens the artifact's page (the Shell: comments, share, export) where the host shows it (`PageHost.show`). Its
 * thumbnail is a picture of its editor, taken by the host (`PageHost.capture`) again when its files changed. Its menu
 * pins, renames, copies the link, opens the share panel and deletes.
 *
 * With the host's settings routes (`PageEnv.settings`) the heading ends with a gear that swaps the library for the
 * settings view (SettingsView.tsx) in the same page; the store's `settings` says which section is on screen.
 *
 * With the host's `PageApi.importLink` the New menu (+ in the heading) ends with Import from link: a dialog that makes
 * a copy of an artifact shared to the web, or of a design canvas, a slide deck, a design system or a page shared on
 * claude.ai, from its link. A link pasted on the page (not into a field) or dropped on it opens the dialog with the link
 * in it; the person still starts the copy.
 * A copy that left something out keeps the dialog open, saying what, until the person opens the copy.
 */
import { type CSSProperties, Fragment, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PageArtifact, PageFolder, TypeTile } from '../library/routes.ts';
import { usePageEnv, useSessionTitle } from '../env.tsx';
import { countByType, DATES, isFiltered, NO_FILTERS, NO_PROJECT, projectChoices, projectName, sharedOn, sharingSites, SHARINGS, siteLabel, SORTS, visibleArtifacts, type Filters, type ProjectChoice } from '../filters.ts';
import { isKey, type Translate } from '../i18n.ts';
import { dragOffersLink, droppedLink, isEditableTarget, sharedLinkIn } from '../import-link.ts';
import { ArtifactsIcon, BETA, Doodle, Drawn, Icon, ICON, inTypeOrder, svg, TypeIcon, typeStyle } from '../look.tsx';
import { usePage } from '../store.ts';
import { ItemLink } from '../item-link.ts';
import { ChangelogFooter, ChangelogView, closeChangelog, useChangelog, VersionBadge, WhatsNewPanel } from '../changelog.tsx';
import { UpdatePanel } from '../updates.tsx';
import { SettingsView, type SettingsSectionEntry } from '../settings/SettingsView.tsx';
import { TasksView } from './TasksView.tsx';
import { composing, Dialog } from './Dialog.tsx';
import { contextMenuAnchor, Menu, NewTabItem, SubMenu, type MenuPoint } from './Menu.tsx';
import { FolderHandoff } from './FolderHandoff.tsx';
import { AccessBadge, BulkMoveDialog, DragPill, FolderCard, FolderDeleteDialog, FolderDescribeDialog, FolderInstructions, FolderMark, FolderMenu, FolderNameDialog, FolderPath, FolderRow, MoveConfirmDialog, MoveDialog, MovePanel, MoveSaid, useMoveDrag, type FolderAct, type MoveDrag } from './Folders.tsx';
import { FolderSharingDialog } from './FolderSharing.tsx';
import { FolderStrips } from './FolderStrips.tsx';
import { deleteBlocked, folderItemActs, folderItemMark } from '../folder-sharing.ts';
import { artifactActs, folderAccess, folderActs, folderStatus, sharingKnown, type ListedIn } from '../access.ts';
import { backgroundCreate, folderCells, folderHolds, folderIndex, folderLabel, folderTimes, listing, onBackground, popupOn, type Entry, type HeldPopup, type Listing, type MoveSubject } from '../folders.ts';
import { bulkCapabilities, marqueeSelection, parseSelectionKey, pruneSelection, selectionKey, type BulkCapabilities, type SelectionSubject } from '../selection.ts';
import { ago, useNow } from '../time.ts';

/** A type's name: the page's word for it, else the daemon's title. */
function typeLabel(t: Translate, id: string, title?: string): string {
  const key = `type.${id}`;
  return isKey(key) ? t(key) : title || id;
}

/** What a type makes: the page's words for it, else the daemon's description. */
function typeAbout(t: Translate, id: string, description?: string): string {
  const key = `about.${id}`;
  return isKey(key) ? t(key) : description || '';
}

// ---------- the picture ----------

function Preview({ artifact }: { artifact: PageArtifact }) {
  const { api } = usePageEnv();
  const url = artifact.thumbnail === null ? null : api.thumbnailUrl(artifact.id, artifact.thumbnail);
  const [broken, setBroken] = useState<string | null>(null);
  const shown = url !== null && broken !== url;
  return (
    <span className="oa-preview" data-stack={shown && artifact.type === 'docs'}>
      {shown ? (
        <span className="oa-sheet">
          <img src={url} alt="" draggable={false} loading="lazy" decoding="async" onError={() => setBroken(url)} />
        </span>
      ) : (
        <Drawn type={artifact.type} title={artifact.title} />
      )}
    </span>
  );
}

// ---------- menus and dialogs ----------

function ChoiceItem({ label, on, count, onPick }: { label: string; on: boolean; count?: number; onPick(): void }) {
  return (
    <button type="button" className="oa-menu-item" role="menuitemradio" aria-checked={on} onClick={onPick}>
      <span className="oa-menu-label">{label}</span>
      {count !== undefined && <span className="oa-menu-count">{count}</span>}
      {on && (
        <span className="oa-tick">
          <Icon d={ICON.tick} />
        </span>
      )}
    </button>
  );
}

function FilterMenu({ anchor, filters, setFilters, canResetView, resetView, types, counts, projects, sites, t, onClose, onFolderFromProject }: {
  anchor: HTMLElement;
  filters: Filters;
  setFilters(next: Filters): void;
  canResetView: boolean;
  resetView(): void;
  types: readonly { id: string; title: string }[];
  counts: Map<string, number>;
  /** The projects the library has artifacts of; empty: no project menu. */
  projects: readonly ProjectChoice[];
  /** The sites the library's artifacts are shared on, with how many each ({@link sharingSites}). */
  sites: Map<string, number>;
  t: Translate;
  onClose(): void;
  /** This computer's library: makes a folder of the one project chosen (its source) and opens it. */
  onFolderFromProject?(project: string): void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const oneProject = filters.projects.length === 1 && filters.projects[0] !== NO_PROJECT ? filters.projects[0]! : null;
  const titleOf = (id: string) => typeLabel(t, id, types.find((type) => type.id === id)?.title);
  const typeValue = filters.types.length === 0 ? t('filter.any') : filters.types.length === 1 ? titleOf(filters.types[0]!) : t('filter.some', { count: String(filters.types.length) });
  const projectLabel = (choice: ProjectChoice) => (choice.project === NO_PROJECT ? t('filter.noProject') : choice.label);
  const pickedProject = projects.find((choice) => choice.project === filters.projects[0]);
  const projectValue =
    filters.projects.length === 0 ? t('filter.any') : filters.projects.length === 1 ? (pickedProject ? projectLabel(pickedProject) : projectName(filters.projects[0]!)) : t('filter.some', { count: String(filters.projects.length) });
  return (
    <Menu anchor={anchor} label={t('filter.button')} onClose={onClose}>
      <SubMenu id="sort" label={t('filter.sort')} value={t(`sort.${filters.sort}`)} open={open} setOpen={setOpen}>
        {SORTS.map((sort) => (
          <ChoiceItem key={sort} label={t(`sort.${sort}`)} on={filters.sort === sort} onPick={() => setFilters({ ...filters, sort })} />
        ))}
      </SubMenu>
      <div className="oa-menu-rule" role="separator" />
      <SubMenu id="type" label={t('filter.type')} value={typeValue} open={open} setOpen={setOpen}>
        {types.map(({ id }) => {
          const on = filters.types.includes(id);
          return (
            <button
              key={id}
              type="button"
              className="oa-menu-item"
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={() => setFilters({ ...filters, types: on ? filters.types.filter((x) => x !== id) : [...filters.types, id] })}
            >
              <span className="oa-check" data-on={on}>
                <Icon d={ICON.tick} size={12} />
              </span>
              <span className="oa-menu-label">{titleOf(id)}</span>
              <span className="oa-menu-count">{counts.get(id) ?? 0}</span>
            </button>
          );
        })}
      </SubMenu>
      {projects.length > 0 && (
        <SubMenu id="project" label={t('filter.project')} value={projectValue} open={open} setOpen={setOpen}>
          {projects.map((choice) => {
            const on = filters.projects.includes(choice.project);
            return (
              <button
                key={choice.project || 'none'}
                type="button"
                className="oa-menu-item"
                role="menuitemcheckbox"
                aria-checked={on}
                title={choice.project || undefined}
                data-project={choice.project}
                onClick={() => setFilters({ ...filters, projects: on ? filters.projects.filter((x) => x !== choice.project) : [...filters.projects, choice.project] })}
              >
                <span className="oa-check" data-on={on}>
                  <Icon d={ICON.tick} size={12} />
                </span>
                <span className="oa-menu-label">{projectLabel(choice)}</span>
                <span className="oa-menu-count">{choice.count}</span>
              </button>
            );
          })}
        </SubMenu>
      )}
      <SubMenu id="date" label={t('filter.date')} value={t(`date.${filters.date}`)} open={open} setOpen={setOpen}>
        {DATES.map((date) => (
          <ChoiceItem key={date} label={t(`date.${date}`)} on={filters.date === date} onPick={() => setFilters({ ...filters, date })} />
        ))}
      </SubMenu>
      <SubMenu
        id="sharing"
        label={t('filter.sharing')}
        value={filters.sharing === 'shared' && filters.site !== null ? siteLabel(t, filters.site) : t(`sharing.${filters.sharing}`)}
        open={open}
        setOpen={setOpen}
      >
        {SHARINGS.map((sharing) => (
          <ChoiceItem key={sharing} label={t(`sharing.${sharing}`)} on={filters.sharing === sharing && filters.site === null} onPick={() => setFilters({ ...filters, sharing, site: null })} />
        ))}
        {/* Shared on one site: each site an artifact is shared on, with how many. */}
        {sites.size > 0 && <div className="oa-menu-rule" role="separator" />}
        {[...sites].map(([site, count]) => (
          <ChoiceItem
            key={site}
            label={t('sharing.on', { site: siteLabel(t, site) })}
            count={count}
            on={filters.sharing === 'shared' && filters.site === site}
            onPick={() => setFilters({ ...filters, sharing: 'shared', site })}
          />
        ))}
      </SubMenu>
      <div className="oa-menu-rule" role="separator" />
      <div onMouseEnter={() => setOpen(null)}>
        <button type="button" className="oa-menu-item" role="menuitemcheckbox" aria-checked={filters.pinned} onClick={() => setFilters({ ...filters, pinned: !filters.pinned })}>
          <span className="oa-menu-label">{t('filter.pinned')}</span>
          {filters.pinned && (
            <span className="oa-tick">
              <Icon d={ICON.tick} />
            </span>
          )}
        </button>
        {isFiltered(filters) && (
          <button type="button" className="oa-menu-item" role="menuitem" onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}>
            <span className="oa-menu-label">{t('filter.clear')}</span>
          </button>
        )}
        {canResetView && (
          <button type="button" className="oa-menu-item" role="menuitem" onClick={resetView}>
            <span className="oa-menu-label">{t('filter.resetView')}</span>
          </button>
        )}
        {oneProject !== null && onFolderFromProject && (
          <>
            <div className="oa-menu-rule" role="separator" />
            <button
              type="button"
              className="oa-menu-item"
              role="menuitem"
              data-testid="folder-from-project"
              onClick={() => {
                onClose();
                onFolderFromProject(oneProject);
              }}
            >
              <Icon d={ICON.folderPlus} />
              <span className="oa-menu-label">{t('fs.fromProject')}</span>
            </button>
          </>
        )}
      </div>
    </Menu>
  );
}

type Act = 'pin' | 'rename' | 'copy' | 'duplicate' | 'copyArtifact' | 'share' | 'delete';

/** A host's own item in a card's "More" menu (after Share): its words, an optional icon (a 16×16 path), and what it does. */
export interface CardAction {
  id: string;
  label: string;
  icon?: string;
  /** Group this action beside Copy link; the default is the existing host actions group. */
  placement?: 'after-copy-link';
  /** Optional per-artifact availability for a host's action. */
  visible?(artifact: PageArtifact): boolean;
  run(artifact: PageArtifact, anchor: HTMLElement): void;
}

function ActionsMenu({
  anchor,
  point,
  artifact,
  t,
  onClose,
  act,
  extra = [],
  onExtra,
  canDuplicate = false,
  canCopyArtifact = false,
  newTabHref,
  move,
  inFolder,
}: {
  anchor: HTMLElement;
  point?: MenuPoint;
  artifact: PageArtifact;
  t: Translate;
  onClose(): void;
  act: (what: Act) => void;
  extra?: readonly CardAction[];
  onExtra?: (action: CardAction) => void;
  /** Native duplicate item right after Copy link (when host has api.duplicate, owner, and no host duplicate action). */
  canDuplicate?: boolean;
  /** Copy artifact to internal clipboard for pasting into a folder or root. */
  canCopyArtifact?: boolean;
  /** The artifact's own address, where the host has one a browser tab can open. */
  newTabHref?: string | null;
  /** Move to, with the host's folders: a panel beside the menu, or a dialog on a narrow page. */
  move?: { narrow: boolean; panel: ReactNode; openDialog(): void };
  /**
   * This computer's library, for an artifact in a folder: making it the folder's home page (or not), and leaving it out
   * of the shares of its folder and those above (or putting it back).
   */
  inFolder?: { home: 'set' | 'unset' | null; onHome(): void; shares: Array<{ key: string; label: string; excluded: boolean; run(): void }> };
}) {
  const [open, setOpen] = useState<string | null>(null);
  // What the person's role does not allow is left out, and so are its keys (a site's library; on this computer's own
  // every artifact is the person's).
  const acts = artifactActs(artifact);
  const item = (what: Exclude<Act, 'delete'>, icon: ReactNode | string, label: string, key?: string, opts?: { testId?: string; actionId?: string }) => (
    <button
      type="button"
      className="oa-menu-item"
      role="menuitem"
      {...(key ? { 'aria-keyshortcuts': key } : {})}
      {...(opts?.actionId ? { 'data-action': opts.actionId } : {})}
      {...(opts?.testId ? { 'data-testid': opts.testId } : {})}
      onMouseEnter={() => setOpen(null)}
      onClick={() => act(what)}
    >
      <Icon d={icon} />
      <span className="oa-menu-label">{label}</span>
      {key && <kbd className="oa-menu-key">{key}</kbd>}
    </button>
  );
  const hostActions = (byLink: boolean) => extra.filter((action) => (action.placement === 'after-copy-link') === byLink && action.visible?.(artifact) !== false).map((action) => (
        <button key={action.id} type="button" className="oa-menu-item" role="menuitem" data-action={action.id} onMouseEnter={() => setOpen(null)} onClick={() => onExtra?.(action)}>
          <Icon d={action.icon ?? ''} />
          <span className="oa-menu-label">{action.label}</span>
        </button>
      ));
  return (
    <Menu
      anchor={anchor}
      point={point}
      label={t('action.more')}
      onClose={onClose}
      onKey={(key) => {
        const what = ({ p: 'pin', r: 'rename', c: 'copy', d: 'duplicate', s: 'share' } as const)[key];
        if (what === undefined || (what === 'rename' && !acts.rename) || (what === 'duplicate' && !canDuplicate)) return false;
        act(what);
        return true;
      }}
    >
      {newTabHref && <NewTabItem href={newTabHref} label={t('action.openNewTab')} anchor={anchor} onClose={onClose} onEnter={() => setOpen(null)} />}
      {item('pin', ICON.pin, t(artifact.pinned ? 'action.unpin' : 'action.pin'), 'P')}
      {acts.rename && item('rename', ICON.rename, t('action.rename'), 'R')}
      {item('copy', ICON.link, t('action.copy'), 'C')}
      {canDuplicate && item('duplicate', ICON.duplicate, t('action.duplicate'), 'D', { actionId: 'duplicate', testId: 'action-duplicate' })}
      {canCopyArtifact && item('copyArtifact', ICON.copyArtifact, t('action.copyArtifact'), undefined, { actionId: 'copy-artifact', testId: 'action-copy-artifact' })}
      {hostActions(true)}
      {item('share', ICON.share, t('action.share'), 'S')}
      {move &&
        acts.move &&
        (move.narrow ? (
          <button type="button" className="oa-menu-item" role="menuitem" aria-haspopup="dialog" data-testid="move-to" onMouseEnter={() => setOpen(null)} onClick={move.openDialog}>
            <Icon d={ICON.moveTo} />
            <span className="oa-menu-label">{t('folder.moveToDialog')}</span>
          </button>
        ) : (
          <SubMenu id="move" label={t('folder.moveTo')} value="" icon={ICON.moveTo} open={open} setOpen={setOpen} testId="move-to" panelClass="oa-move-panel">
            {move.panel}
          </SubMenu>
        ))}
      {inFolder && (inFolder.home !== null || inFolder.shares.length > 0) && <div className="oa-menu-rule" role="separator" />}
      {inFolder?.home && (
        <button type="button" className="oa-menu-item" role="menuitem" data-testid={inFolder.home === 'set' ? 'folder-home-set' : 'folder-home-unset'} onMouseEnter={() => setOpen(null)} onClick={inFolder.onHome}>
          <Icon d={ICON.folder} />
          <span className="oa-menu-label">{t(inFolder.home === 'set' ? 'fs.setHome' : 'fs.unsetHome')}</span>
        </button>
      )}
      {inFolder?.shares.map((share) => (
        <button key={share.key} type="button" className="oa-menu-item" role="menuitem" data-testid={share.excluded ? 'folder-include' : 'folder-exclude'} onMouseEnter={() => setOpen(null)} onClick={share.run}>
          <Icon d={ICON.share} />
          <span className="oa-menu-label">{share.label}</span>
        </button>
      ))}
      {hostActions(false)}
      {acts.delete && <div className="oa-menu-rule" role="separator" />}
      {acts.delete && (
        <button type="button" className="oa-menu-item" role="menuitem" data-danger="true" onMouseEnter={() => setOpen(null)} onClick={() => act('delete')}>
          <Icon d={ICON.trash} />
          <span className="oa-menu-label">{t('action.delete')}</span>
        </button>
      )}
    </Menu>
  );
}

/**
 * The New menu: a new session (when the host starts one with no type), then each type (while the app can start one),
 * then Import from link (with the host's `importLink`).
 */
function CreateMenu({ anchor, point, tiles, canCreate, session, canImport, folder, t, onClose, create, importLink, newFolder }: {
  anchor: HTMLElement;
  /** Where a right click on a folder's background opened it; left out, it hangs from `anchor`. */
  point?: MenuPoint;
  tiles: readonly TypeTile[];
  /** The app can start a session here, and on a folder's page the folder takes artifacts. */
  canCreate: boolean;
  session: boolean;
  canImport: boolean;
  /**
   * With the host's folders: `top` (Folder before the types), or `in` a folder's page (New folder after them); left
   * out on a folder's page whose folder takes no folders.
   */
  folder?: 'top' | 'in';
  t: Translate;
  onClose(): void;
  create(type?: string): void;
  importLink(): void;
  newFolder(): void;
}) {
  const sessionItem = session && canCreate;
  const types = canCreate ? tiles : [];
  const folderItem = (
    <button type="button" className="oa-menu-item" role="menuitem" aria-haspopup="dialog" data-testid="new-folder" onClick={newFolder}>
      <Icon d={folder === 'in' ? ICON.folderPlus : ICON.folder} />
      <span className="oa-menu-label">{t(folder === 'in' ? 'folder.newFolder' : 'folder.entry')}</span>
    </button>
  );
  return (
    <Menu anchor={anchor} {...(point ? { point } : {})} label={t('create.new')} onClose={onClose}>
      {sessionItem && (
        <button type="button" className="oa-menu-item" role="menuitem" onClick={() => create()}>
          <Icon d={ICON.chat} />
          <span className="oa-menu-label">{t('create.session')}</span>
        </button>
      )}
      {folder === 'top' && folderItem}
      {(sessionItem || folder === 'top') && types.length > 0 && <div className="oa-menu-rule" role="separator" />}
      {types.map((tile) => (
        <button key={tile.id} type="button" className="oa-menu-item" role="menuitem" data-type={tile.id} onClick={() => create(tile.id)} style={typeStyle(tile.id)}>
          <span className="oa-menu-glyph">
            <TypeIcon type={tile.id} size={16} />
          </span>
          <span className="oa-menu-label">{typeLabel(t, tile.id, tile.title)}</span>
        </button>
      ))}
      {folder === 'in' && types.length > 0 && <div className="oa-menu-rule" role="separator" />}
      {folder === 'in' && folderItem}
      {canImport && (sessionItem || types.length > 0 || folder !== undefined) && <div className="oa-menu-rule" role="separator" />}
      {canImport && (
        <button type="button" className="oa-menu-item" role="menuitem" aria-haspopup="dialog" data-testid="import-link" onClick={importLink}>
          <Icon d={ICON.link} />
          <span className="oa-menu-label">{t('importLink.entry')}</span>
        </button>
      )}
    </Menu>
  );
}

function RenameDialog({ artifact, t, onClose, onSave, returnFocus }: { artifact: PageArtifact; t: Translate; onClose(): void; onSave(title: string): void; returnFocus: HTMLElement | null }) {
  const [title, setTitle] = useState(artifact.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const clean = title.trim();
  const ready = clean !== '' && clean !== artifact.title;
  return (
    <Dialog label={t('rename.title')} onClose={onClose} returnFocus={returnFocus}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSave(clean);
        }}
      >
        <h2>{t('rename.title')}</h2>
        <input ref={input} value={title} aria-label={t('rename.title')} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true" disabled={!ready}>
            {t('rename.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asks before an artifact is deleted. Cancel has the keyboard (the dialog's first control), so a repeated Enter does not delete. */
function DeleteDialog({ artifact, t, onClose, onDelete, returnFocus }: { artifact: PageArtifact; t: Translate; onClose(): void; onDelete(): void; returnFocus: HTMLElement | null }) {
  const title = t('delete.title', { title: artifact.title });
  return (
    <Dialog label={title} onClose={onClose} returnFocus={returnFocus}>
      <h2>{title}</h2>
      <p>{t('delete.moves')}</p>
      {artifact.webShare && <p data-webshare="">{t('delete.webShared', { url: artifact.webShare.url, manage: artifact.webShare.manage })}</p>}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button type="button" className="oa-btn" data-danger="true" onClick={onDelete}>
          {t('delete.confirm')}
        </button>
      </div>
    </Dialog>
  );
}

/** `returnFocus`: where the keyboard goes when the dialog closes, when it was opened from a menu's item (gone by then). */
function ImportDialog({ t, returnFocus }: { t: Translate; returnFocus: HTMLElement | null }) {
  const state = usePage((s) => s.importDialog);
  const busy = usePage((s) => s.importing);
  const setLink = usePage((s) => s.setImportLink);
  const close = usePage((s) => s.closeImport);
  const run = usePage((s) => s.importLink);
  const openCopy = usePage((s) => s.openImported);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const done = state?.done ?? null;
  // The input takes the keyboard, and again once a failed copy gives it back. While a copy runs the input and the
  // button are disabled, so the form holds it: Escape still closes the dialog. A copy that left something out is made:
  // the input is off and Open has it, so Enter opens the copy.
  useEffect(() => {
    if (done !== null) primary.current?.focus();
    else if (busy) form.current?.focus();
    else input.current?.focus();
  }, [busy, done]);
  if (state === null) return null;
  const typed = state.link.trim();
  const valid = sharedLinkIn(typed) !== null;
  const hint = typed !== '' && !valid && done === null;
  return (
    <Dialog label={t('importLink.title')} onClose={close} testId="import-link-dialog" returnFocus={returnFocus}>
      <form
        ref={form}
        className="oa-import"
        tabIndex={-1}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (done !== null) void openCopy();
          else if (valid && !busy) void run();
        }}
      >
        <h2>{t('importLink.title')}</h2>
        <p className="oa-import-text">{t('importLink.body')}</p>
        <input
          ref={input}
          type="url"
          value={state.link}
          aria-label={t('importLink.input')}
          placeholder={t('importLink.placeholder')}
          autoComplete="off"
          spellCheck={false}
          disabled={busy || done !== null}
          {...(hint ? { 'aria-invalid': true, 'aria-describedby': 'oa-import-hint' } : {})}
          onChange={(event) => setLink(event.target.value)}
        />
        {hint && (
          <p id="oa-import-hint" className="oa-import-note">
            {t('importLink.invalid')}
          </p>
        )}
        {state.error && (
          <p className="oa-import-note" role="alert" data-kind="error">
            {state.error}
          </p>
        )}
        {done !== null && (
          <p className="oa-import-note" role="status" data-kind="notes">
            {t('importLink.doneNotes', { title: done.artifact.title })}
            {done.notes.map((note, index) => (
              <Fragment key={index}>
                {' '}
                <span className="oa-import-left">{note}</span>
              </Fragment>
            ))}
          </p>
        )}
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={close}>
            {t(done !== null ? 'dialog.close' : 'dialog.cancel')}
          </button>
          <button ref={primary} type="submit" className="oa-btn" data-primary="true" disabled={done === null && (!valid || busy)}>
            {t(done !== null ? 'importLink.open' : busy ? 'importLink.copying' : 'importLink.copy')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Whether an event happened on the page: inside it, or on the document with nothing focused. */
function onPage(page: HTMLElement | null, target: EventTarget | null): boolean {
  if (page === null) return false;
  return target === document.body || target === document.documentElement || target === document || (target instanceof Node && page.contains(target));
}

/** Whether a modal dialog, the page's or the host's, is open in the document. */
const modalOpen = () => document.querySelector('[aria-modal="true"]') !== null;

function ToastBar() {
  const { t } = usePageEnv();
  const toast = usePage((s) => s.toast);
  const dismiss = usePage((s) => s.dismissToast);
  const undo = usePage((s) => s.undo);
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(dismiss, toast.undo || toast.kind === 'error' ? 10_000 : 4_000);
    return () => clearTimeout(timer);
  }, [toast, dismiss]);
  if (toast === null) return null;
  return (
    <div key={toast.id} className="oa-toast" role={toast.kind === 'error' ? 'alert' : 'status'} data-kind={toast.kind}>
      <Icon d={ICON.info} />
      <span className="oa-toast-text">{toast.message}</span>
      {toast.undo && (
        <button type="button" className="oa-toast-undo" onClick={() => void undo(toast.undo!)}>
          {t('toast.undo')}
        </button>
      )}
      <button type="button" className="oa-toast-close" aria-label={t('toast.close')} onClick={dismiss}>
        <Icon d={ICON.clear} size={14} />
      </button>
    </div>
  );
}

function BulkDeleteDialog({
  subjects,
  busy,
  t,
  onClose,
  onDelete,
  returnFocus,
}: {
  subjects: readonly SelectionSubject[];
  busy: boolean;
  t: Translate;
  onClose(): void;
  onDelete(): void;
  returnFocus: HTMLElement | null;
}) {
  const count = subjects.length;
  const hasArtifacts = subjects.some((s) => s.kind === 'artifact');
  const hasFolders = subjects.some((s) => s.kind === 'folder');
  const title = t(count === 1 ? 'bulk.deleteTitleOne' : 'bulk.deleteTitle', { count: String(count) });
  const body =
    hasArtifacts && !hasFolders
      ? t(count === 1 ? 'bulk.deleteArtifactsOnlyOne' : 'bulk.deleteArtifactsOnly', { count: String(count) })
      : !hasArtifacts && hasFolders
        ? t('bulk.deleteFoldersOnly')
        : t('bulk.deleteBody');
  return (
    <Dialog label={title} onClose={() => !busy && onClose()} returnFocus={returnFocus} testId="bulk-delete-dialog">
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" disabled={busy} onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button type="button" className="oa-btn" data-danger="true" data-testid="bulk-delete-confirm" disabled={busy} onClick={onDelete}>
          {busy ? t('bulk.deleting') : t('bulk.deleteConfirm', { count: String(count) })}
        </button>
      </div>
    </Dialog>
  );
}

function BulkToolbar({
  caps,
  busy,
  hasToast,
  t,
  onPin,
  onMove,
  onDelete,
  onClear,
}: {
  caps: BulkCapabilities;
  busy: boolean;
  hasToast: boolean;
  t: Translate;
  onPin(pinned: boolean): void;
  onMove(anchor: HTMLElement): void;
  onDelete(anchor: HTMLElement): void;
  onClear(): void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const items = [...bar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (items.length === 0) return;
    const clamped = Math.max(0, Math.min(focusIdx, items.length - 1));
    items.forEach((btn, i) => {
      btn.tabIndex = i === clamped ? 0 : -1;
    });
  }, [focusIdx, caps.canPin, caps.canMove, caps.canDelete, busy]);

  if (caps.count === 0) return null;
  return (
    <div
      ref={barRef}
      className="oa-bulk-bar"
      role="toolbar"
      aria-label={t('bulk.toolbar')}
      data-testid="bulk-selection-bar"
      data-toast={hasToast ? 'true' : undefined}
      onFocus={(event) => {
        const bar = barRef.current;
        if (!bar) return;
        const items = [...bar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const target = event.target instanceof HTMLButtonElement ? event.target : null;
        const idx = target ? items.indexOf(target) : -1;
        if (idx >= 0) setFocusIdx(idx);
      }}
      onKeyDown={(event) => {
        const bar = barRef.current;
        if (!bar) return;
        const items = [...bar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        if (items.length === 0) return;
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const rtl = getComputedStyle(bar).direction === 'rtl';
        const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight';
        const prevKey = rtl ? 'ArrowRight' : 'ArrowLeft';
        let targetIdx = -1;
        if (event.key === nextKey) targetIdx = current === -1 ? 0 : (current + 1) % items.length;
        else if (event.key === prevKey) targetIdx = current === -1 ? items.length - 1 : (current - 1 + items.length) % items.length;
        else if (event.key === 'Home') targetIdx = 0;
        else if (event.key === 'End') targetIdx = items.length - 1;
        if (targetIdx === -1) return;
        event.preventDefault();
        setFocusIdx(targetIdx);
        items[targetIdx]?.focus();
      }}
    >
      <span className="oa-bulk-count" data-testid="bulk-count">
        {t('bulk.selected', { count: String(caps.count) })}
      </span>
      <div className="oa-bulk-group" role="group" aria-label={t('bulk.toolbar')}>
        {caps.canPin && (
          <button type="button" className="oa-bulk-btn" data-testid="bulk-pin" disabled={busy} onClick={() => onPin(caps.pinTarget)}>
            <Icon d={ICON.pin} size={14} />
            <span>{t(caps.pinTarget ? 'action.pin' : 'action.unpin')}</span>
          </button>
        )}
        {caps.canMove && (
          <button type="button" className="oa-bulk-btn" data-testid="bulk-move" aria-haspopup="dialog" disabled={busy} onClick={(e) => onMove(e.currentTarget)}>
            <Icon d={ICON.moveTo} size={14} />
            <span>{t('folder.moveToDialog')}</span>
          </button>
        )}
        {caps.canDelete && (
          <button type="button" className="oa-bulk-btn" data-danger="true" data-testid="bulk-delete" aria-haspopup="dialog" disabled={busy} onClick={(e) => onDelete(e.currentTarget)}>
            <Icon d={ICON.trash} size={14} />
            <span>{t('action.delete')}</span>
          </button>
        )}
      </div>
      <span className="oa-bulk-sep" role="separator" aria-orientation="vertical" />
      <button type="button" className="oa-bulk-btn oa-bulk-clear" data-testid="bulk-clear" aria-label={t('bulk.clear')} title={t('bulk.clear')} disabled={busy} onClick={onClear}>
        <Icon d={ICON.clear} size={14} />
      </button>
    </div>
  );
}

// ---------- the list ----------

interface ItemProps {
  artifact: PageArtifact;
  opening: string | null;
  conversation: string;
  now: number;
  t: Translate;
  onOpen(artifact: PageArtifact): void;
  onPin(artifact: PageArtifact): void;
  menuOpen: boolean;
  onMenu(artifact: PageArtifact, button: HTMLElement, point?: MenuPoint): void;
  /** The folder it is in, said before the time (in a search with the host's folders). */
  place?: string;
  /** With the host's folders: what lets it be dragged onto a folder. */
  drag?: MoveDrag;
  /** On a folder's page of this computer's library: the folder's home page, or left out of every share of the folder. */
  mark?: 'home' | 'excluded' | null;
  selected?: boolean;
  onSelect?(event: ReactMouseEvent<HTMLElement>): void;
  onToggleSelect?(): void;
  /** Its address for a browser tab (the host's `newTabLink`): the card is a real link to it. None: a button. */
  href?: string | null;
}

/** An artifact's mark on a folder's page: Home page, or Not shared (left out of the folder's shares). */
function FolderItemMark({ mark, t }: { mark: ItemProps['mark']; t: Translate }) {
  if (!mark) return null;
  return (
    <>
      <span className="oa-fs-mark" data-mark={mark} data-testid="artifact-folder-mark">
        {t(mark === 'home' ? 'fs.homeMark' : 'fs.excludedMark')}
      </span>{' '}
    </>
  );
}

/** A card's or a row's drag attributes, with the host's folders. */
const dragOf = (artifact: PageArtifact, drag: MoveDrag | undefined) =>
  drag && artifactActs(artifact).move ? drag.source({ kind: 'artifact', id: artifact.id }, artifact.viewUrl || undefined) : {};

/** A card's tooltip: its folder, the project it was made for when its folder is somewhere else, and its conversation. */
const hint = (artifact: PageArtifact, conversation: string) =>
  [artifact.root, artifact.project && !artifact.root.startsWith(artifact.project) ? artifact.project : '', conversation].filter(Boolean).join('\n');

function PinButton({ artifact, t, onPin }: Pick<ItemProps, 'artifact' | 't' | 'onPin'>) {
  const label = t(artifact.pinned ? 'action.unpin' : 'action.pin');
  return (
    <button type="button" className="oa-act" data-on={artifact.pinned} aria-pressed={artifact.pinned} aria-label={label} title={label} onClick={() => onPin(artifact)}>
      {artifact.pinned ? (
        <svg viewBox="0 0 16 16" aria-hidden="true" style={svg(16)}>
          <path d="M9.75 2.25 13.75 6.25M10.75 3.25 7 6.25 4.5 6.5 9.5 11.5 9.75 9 12.75 5.25M7 9l-4 4" fill="currentColor" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <Icon d={ICON.pin} />
      )}
    </button>
  );
}

function MoreButton({ artifact, t, menuOpen, onMenu, extra }: Pick<ItemProps, 'artifact' | 't' | 'menuOpen' | 'onMenu'> & { extra?: string }) {
  return (
    <button type="button" className={`oa-act ${extra ?? ''}`} aria-label={t('action.more')} title={t('action.more')} aria-haspopup="menu" aria-expanded={menuOpen} onClick={(event) => onMenu(artifact, event.currentTarget)}>
      <Icon d={ICON.more} />
    </button>
  );
}

function Card({ artifact, opening, conversation, now, t, onOpen, onPin, menuOpen, onMenu, place, drag, mark, selected = false, onSelect, onToggleSelect, href }: ItemProps) {
  const busy = opening === artifact.id;
  return (
    <li
      className="oa-item"
      data-menu={menuOpen}
      data-artifact={artifact.id}
      data-selected={selected ? 'true' : undefined}
      aria-selected={selected ? 'true' : undefined}
      style={typeStyle(artifact.type)}
      {...dragOf(artifact, drag)}
      onContextMenu={(event) => onMenu(artifact, ...contextMenuAnchor(event))}
    >
      <ItemLink
        href={href}
        className="oa-card"
        disabled={opening !== null}
        busy={busy}
        title={hint(artifact, conversation)}
        onOpen={() => onOpen(artifact)}
        {...(onSelect ? { onSelect } : {})}
        data-type={artifact.type}
      >
        <span className="oa-preview-wrap" style={{ display: 'block', position: 'relative', width: '100%' }}>
          <Preview artifact={artifact} />
          {busy && (
            <span className="oa-busy">
              <span className="oa-spinner" />
              {t('card.opening')}
            </span>
          )}
        </span>
        <span className="oa-info">
          <span className="oa-glyph">
            <TypeIcon type={artifact.type} />
          </span>
          <span className="oa-text">
            <span className="oa-name">{artifact.title}</span>
            <span className="oa-meta">
              <FolderItemMark mark={mark} t={t} />
              {place ? <span className="oa-place">{place} · </span> : null}
              {artifact.project ? <span className="oa-project" data-project={artifact.project}>{projectName(artifact.project)} · </span> : null}
              {ago(artifact.openedAt, now, t)}
            </span>
          </span>
        </span>
      </ItemLink>
      {onToggleSelect && (
        <button
          type="button"
          className="oa-sel-btn"
          aria-label={t('select.item', { name: artifact.title })}
          aria-pressed={selected}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSelect();
          }}
        >
          <Icon d={ICON.tick} size={12} />
        </button>
      )}
      <div className="oa-actions">
        <MoreButton artifact={artifact} t={t} menuOpen={menuOpen} onMenu={onMenu} />
        <PinButton artifact={artifact} t={t} onPin={onPin} />
      </div>
    </li>
  );
}

function Row({ artifact, opening, conversation, now, t, onOpen, onPin, menuOpen, onMenu, place, drag, mark, selected = false, onSelect, onToggleSelect, href }: ItemProps) {
  const busy = opening === artifact.id;
  return (
    <li
      className="oa-item"
      data-menu={menuOpen}
      data-artifact={artifact.id}
      data-selected={selected ? 'true' : undefined}
      aria-selected={selected ? 'true' : undefined}
      style={typeStyle(artifact.type)}
      {...dragOf(artifact, drag)}
      onContextMenu={(event) => onMenu(artifact, ...contextMenuAnchor(event))}
    >
      <ItemLink
        href={href}
        className="oa-row"
        disabled={opening !== null}
        busy={busy}
        title={hint(artifact, conversation)}
        onOpen={() => onOpen(artifact)}
        {...(onSelect ? { onSelect } : {})}
        data-type={artifact.type}
      >
        <span className="oa-glyph">{busy ? <span className="oa-spinner" /> : <TypeIcon type={artifact.type} />}</span>
        <span className="oa-name">{artifact.title}</span>
        <span className="oa-meta">
          {busy ? (
            t('card.opening')
          ) : (
            <>
              <FolderItemMark mark={mark} t={t} />
              {place ? <span className="oa-place">{place} · </span> : null}
              {artifact.project ? <span className="oa-project" data-project={artifact.project}>{projectName(artifact.project)} · </span> : null}
              {ago(artifact.openedAt, now, t)}
            </>
          )}
        </span>
      </ItemLink>
      <div className="oa-row-tools">
        {onToggleSelect && (
          <button
            type="button"
            className="oa-sel-btn"
            aria-label={t('select.item', { name: artifact.title })}
            aria-pressed={selected}
            onClick={(event) => {
              event.stopPropagation();
              onToggleSelect();
            }}
          >
            <Icon d={ICON.tick} size={12} />
          </button>
        )}
        <SharedMarks artifact={artifact} t={t} />
        <PinButton artifact={artifact} t={t} onPin={onPin} />
        <MoreButton artifact={artifact} t={t} menuOpen={menuOpen} onMenu={onMenu} extra="oa-act-more" />
      </div>
    </li>
  );
}

/**
 * The marks of where an artifact is shared: people for this computer's network, a globe for the web (every site there
 * in one mark, its tooltip naming them). From `shares` when the host gives them, else the older fields.
 */
function SharedMarks({ artifact, t }: { artifact: PageArtifact; t: Translate }) {
  const sites = sharedOn(artifact);
  const web = sites.filter((site) => site !== 'local');
  const webTitle = artifact.shares
    ? t('card.sharedOn', { sites: web.map((site) => siteLabel(t, site)).join(', ') })
    : artifact.webShare
      ? `${t('card.webShared')}: ${artifact.webShare.url}`
      : t('card.webShared');
  return (
    <>
      {sites.includes('local') && (
        <span className="oa-shared" data-shared-on="local" title={t('card.shared')} aria-label={t('card.shared')}>
          <Icon d={ICON.people} />
        </span>
      )}
      {web.length > 0 && (
        <span className="oa-shared" data-webshare="" data-shared-on={web.join(' ')} title={webTitle} aria-label={webTitle}>
          <Icon d={ICON.globe} />
        </span>
      )}
    </>
  );
}

type Popup =
  | { kind: 'filter'; anchor: HTMLElement }
  /**
   * The New menu: from the New button, or (with `folder`) from a right click or the menu key on the blank background
   * of folder `folder`'s page, which makes things in that folder only.
   */
  | { kind: 'create'; anchor: HTMLElement; point?: MenuPoint; folder?: string }
  | { kind: 'actions'; anchor: HTMLElement; id: string; point?: MenuPoint }
  | { kind: 'folder'; anchor: HTMLElement; id: string; point?: MenuPoint };

/** How long the pointer rests on a tile before its card shows, and how long the card stays once the pointer has left. */
const PEEK_SHOW_MS = 350;
const PEEK_HIDE_MS = 160;
const PEEK_ABOUT_ID = 'oa-peek-about';

function TilePeek({ tile, anchor, t, onAct, onEnter, onLeave, onClose }: {
  tile: TypeTile;
  anchor: HTMLElement;
  t: Translate;
  onAct(): void;
  onEnter(): void;
  onLeave(): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const width = ref.current?.offsetWidth ?? 0;
    const height = ref.current?.offsetHeight ?? 0;
    const below = box.bottom + 8;
    setPlace({
      left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
      top: below + height <= window.innerHeight - 8 ? below : Math.max(8, box.top - 8 - height),
    });
  }, [anchor]);
  useEffect(() => {
    const gone = () => onClose();
    window.addEventListener('scroll', gone, true);
    window.addEventListener('resize', gone);
    return () => {
      window.removeEventListener('scroll', gone, true);
      window.removeEventListener('resize', gone);
    };
  }, [onClose]);
  const label = typeLabel(t, tile.id, tile.title);
  return (
    <div
      ref={ref}
      className="oa-peek"
      role="group"
      aria-label={label}
      data-testid="open-artifacts-peek"
      data-type={tile.id}
      style={{ ...typeStyle(tile.id), ...place }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onClose();
          anchor.focus();
        }
      }}
    >
      <div className="oa-peek-title">{label}</div>
      <div className="oa-peek-by">{t('peek.by')}</div>
      <p className="oa-peek-about" id={PEEK_ABOUT_ID}>
        {typeAbout(t, tile.id, tile.description)}
      </p>
      <button type="button" className="oa-peek-act" onClick={onAct}>
        {t('peek.start')}
      </button>
    </div>
  );
}

/** A group of type tiles under a heading of its own ({@link ArtifactsPageProps.tileGroups}). */
export interface TileGroup {
  /** On the group's element as `data-group`, for the host's CSS. */
  id: string;
  /** The group's heading. */
  title: string;
  /** The type ids in the group, in the order the tiles show. Ones that are not installed are left out. */
  types: readonly string[];
}

/** The installed tiles in their groups: what no group names goes at the end of the last one; empty groups are left out. */
function groupTiles(tiles: readonly TypeTile[], groups: readonly TileGroup[]): { group: TileGroup; tiles: TypeTile[] }[] {
  const placed = new Set(groups.flatMap((group) => group.types));
  const rest = tiles.filter((tile) => !placed.has(tile.id));
  return groups
    .map((group, at) => ({
      group,
      tiles: [...group.types.map((id) => tiles.find((tile) => tile.id === id)).filter((tile): tile is TypeTile => tile !== undefined), ...(at === groups.length - 1 ? rest : [])],
    }))
    .filter((entry) => entry.tiles.length > 0);
}

/** Props of {@link ArtifactsPage}. */
export interface ArtifactsPageProps {
  /** The app can start a session from here: the type tiles and the New button. */
  canCreate: boolean;
  /** The search button in the heading (default `true`). Without it the search box shows only when the host asks for it (`focusSearch`) or while there is a query. */
  searchButton?: boolean;
  /**
   * The New button in the heading, with `canCreate` or the host's `PageApi.importLink` (default `true`): its menu has
   * the types, then Import from link. The tiles stay either way; without the button a link pasted or dropped on the
   * page still opens the import dialog, and so does the store's `openImport` (a host's own entry, such as a menu item).
   */
  createButton?: boolean;
  /**
   * The New menu's first item, a new session with no type (default `true`). Off for a host whose `create` makes an
   * artifact of a type and starts no session (the daemon's own page): its menu lists the types only.
   */
  createSession?: boolean;
  /** The type tiles in groups, each under its own heading, instead of one row under "Make something new" (default: one row). */
  tileGroups?: readonly TileGroup[];
  /** The host's look, on the page's root as `data-theme`: `dark` draws the dark one. */
  theme?: 'light' | 'dark';
  /** The host's platform, on the page's root as `data-platform`: `darwin` leaves room for a macOS title bar. */
  platform?: string;
  /** The host's own controls at the start of the heading's tools (e.g. a status button); none by default. */
  headingTools?: ReactNode;
  /** The host's own items in each card's "More" menu, after Share (e.g. a desktop app's Show in Finder); none by default. */
  cardActions?: readonly CardAction[];
  /**
   * The settings view's sections, in order: the shared ones by id and the host's own (default
   * `['models', 'access', 'usage', 'types', 'about']`). The view is there only with `PageEnv.settings`.
   */
  settingsSections?: readonly SettingsSectionEntry[];
  /**
   * With the host's folders, a folder's pin is a place in the host's sidebar: its menu says Pin to sidebar and Unpin
   * from sidebar instead of Pin and Unpin (default `false`).
   */
  pinToSidebar?: boolean;
}

/** The page. */
export function ArtifactsPage({ canCreate, theme, platform, searchButton = true, createButton = true, createSession = true, tileGroups, headingTools, cardActions, settingsSections, pinToSidebar = false }: ArtifactsPageProps) {
  const { t, api, settings: settingsRoutes, tasks: tasksApi } = usePageEnv();
  const [tasksOpen, setTasksOpen] = useState(false);
  const canImport = typeof api.importLink === 'function';
  const sessionTitle = useSessionTitle();
  const status = usePage((s) => s.status);
  const artifacts = usePage((s) => s.artifacts);
  const types = usePage((s) => s.types);
  const error = usePage((s) => s.error);
  const opening = usePage((s) => s.opening);
  const filters = usePage((s) => s.filters);
  const query = usePage((s) => s.query);
  const layout = usePage((s) => s.layout);
  const dialog = usePage((s) => s.dialog);
  const importDialog = usePage((s) => s.importDialog);
  const openImport = usePage((s) => s.openImport);
  const searchFocus = usePage((s) => s.searchFocus);
  const settingsAt = usePage((s) => s.settings);
  const openSettings = usePage((s) => s.openSettings);
  const closeSettings = usePage((s) => s.closeSettings);
  const inTasks = tasksApi !== undefined && tasksOpen;
  const inSettingsView = settingsAt !== null && settingsRoutes !== undefined && !inTasks;
  // The Tasks tab stands where the settings view does: the library's own keys, drops and menus rest under both.
  const inSettings = inSettingsView || inTasks;
  const hasFolders = api.folders !== undefined;
  const folders = usePage((s) => s.folders);
  const limits = usePage((s) => s.limits);
  const foldersRead = usePage((s) => s.foldersRead);
  const folderAt = usePage((s) => (hasFolders ? s.folder : null));
  const folderDialog = usePage((s) => s.folderDialog);
  const folderLinks = usePage((s) => s.folderLinks);
  const newTabLink = usePage((s) => s.newTabLink);
  const folderShare = usePage((s) => s.folderShare);
  const moveConfirm = usePage((s) => s.moveConfirm);
  const localFolders = usePage((s) => s.localFolders);
  const selected = usePage((s) => s.selected);
  const selectionAnchor = usePage((s) => s.selectionAnchor);
  const bulkDialog = usePage((s) => s.bulkDialog);
  const bulkBusy = usePage((s) => s.bulkBusy);
  const copiedArtifact = usePage((s) => s.copiedArtifact);
  const toast = usePage((s) => s.toast);
  const index = useMemo(() => folderIndex(folders), [folders]);
  const current = folderAt === null ? undefined : index.byId.get(folderAt);
  /** Whether the library says who can open a folder (a site's): then a folder not shared is marked Only you. */
  const known = useMemo(() => sharingKnown(folders), [folders]);
  /** What the folder on screen allows (a site's `can`); everything on this computer's own library. */
  const here = current === undefined ? null : folderActs(current, { share: folderShare, links: folderLinks });
  /** A folder's page is on screen (the settings view is not). */
  const inFolder = hasFolders && folderAt !== null && !inSettings;
  // The heading and its tabs stay; what is under them starts at its top when the tab changes.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [inSettings, folderAt]);
  const {
    reload, watchEvents, watchThumbnails, setFilters, setQuery, setLayout, openDialog, closeDialog, open, create, createIn, pin, rename, copyLink, duplicate, copyArtifact, pasteArtifact, share, remove,
    openFolder, openFolderDialog, closeFolderDialog, createFolder, renameFolder, pinFolder, removeFolder, move, copyFolderLink, shareFolder, confirmMove, cancelMove,
    describeFolder, instructFolder, setFolderHome, setFolderFollow, setExcluded, folderFromProject,
    setSelected, clearSelection, toggleSelected, selectRange, selectAllVisible, openBulkDialog, closeBulkDialog, bulkPin, bulkMove, bulkRemove,
  } = usePage((s) => s);
  const hasNativeDuplicate = typeof api.duplicate === 'function';
  const hostDuplicateAction = cardActions?.find((action) => action.id === 'duplicate');
  const canDuplicateArtifact = useCallback(
    (artifact: PageArtifact) => hasNativeDuplicate && (artifact.role ?? 'owner') === 'owner' && hostDuplicateAction === undefined,
    [hasNativeDuplicate, hostDuplicateAction],
  );
  const canCopyArtifactFor = useCallback(
    (artifact: PageArtifact) =>
      hasNativeDuplicate &&
      (artifact.role ?? 'owner') === 'owner' &&
      (hostDuplicateAction === undefined || hostDuplicateAction.visible?.(artifact) !== false),
    [hasNativeDuplicate, hostDuplicateAction],
  );
  // The card of the tile the pointer rests on, and the timer that shows or hides it.
  const [peek, setPeek] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const overPeek = useRef(false);
  const [searching, setSearching] = useState(false);
  // A menu belongs to the folder on screen when it opened: the host opening another one (its address, Back) closes it.
  const [held, setHeld] = useState<HeldPopup<Popup> | null>(null);
  const folderNow = useRef(folderAt);
  folderNow.current = folderAt;
  const popup = popupOn(held, folderAt);
  // A menu of a folder's page left behind goes for good: back on that page, it does not show again.
  useEffect(() => {
    setHeld((before) => (before !== null && before.at !== folderAt ? null : before));
  }, [folderAt]);
  const setPopup = useCallback((next: Popup | null | ((shown: Popup | null) => Popup | null)) => {
    setHeld((before) => {
      const value = typeof next === 'function' ? next(popupOn(before, folderNow.current)) : next;
      return value === null ? null : { popup: value, at: folderNow.current };
    });
  }, []);
  /** The button whose menu opened the rename or delete dialog. */
  const dialogAnchor = useRef<HTMLElement | null>(null);
  /** The New button, when its menu opened the import dialog; the keyboard goes back to it. */
  const importAnchor = useRef<HTMLElement | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  /** The heading's New button: a folder background's menu gives the keyboard back to it. */
  const newButton = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const pasteTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pasteHandledRef = useRef(false);
  const now = useNow();
  const changelogOpen = useChangelog().open;
  // A link pasted or dropped on the library opens the import dialog; not over the settings view or another dialog.
  const linkLands = canImport && !inSettings && dialog === null && importDialog === null && !changelogOpen;
  const pasteLands = hasNativeDuplicate && copiedArtifact !== null && !inSettings && status === 'ready' && popup === null && dialog === null && folderDialog === null && importDialog === null && bulkDialog === null && moveConfirm === null && !changelogOpen;

  const [marqueeBox, setMarqueeBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const marqueeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    baseSelected: string[];
    baseAnchor: string | null;
    toggleMode: boolean;
    active: boolean;
    rafId: number;
    cleanup: () => void;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  useEffect(() => () => {
    marqueeRef.current?.cleanup();
    clearTimeout(pasteTimerRef.current);
  }, []);

  useEffect(() => {
    void reload();
    // The events keep the list current; coming back to the window reads it again in case they could not.
    const again = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [reload]);
  useEffect(() => watchEvents(), [watchEvents]);
  // The dialog has given the keyboard back: the next one may open some other way.
  useEffect(() => {
    if (importDialog === null) importAnchor.current = null;
  }, [importDialog]);
  useEffect(() => watchThumbnails(), [watchThumbnails]);
  useEffect(() => {
    if (!linkLands && !pasteLands) return;
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target) || !onPage(pageRef.current, event.target) || modalOpen()) return;
      const link = linkLands ? sharedLinkIn(event.clipboardData?.getData('text/plain')) : null;
      if (link !== null) {
        pasteHandledRef.current = true;
        clearTimeout(pasteTimerRef.current);
        event.preventDefault();
        setPopup(null);
        openImport(link);
        return;
      }
      if (pasteLands) {
        pasteHandledRef.current = true;
        clearTimeout(pasteTimerRef.current);
        event.preventDefault();
        void pasteArtifact(inFolder ? folderAt : null);
      }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [linkLands, pasteLands, openImport, pasteArtifact, inFolder, folderAt]);

  useEffect(() => {
    if (!hasNativeDuplicate || inSettings || status !== 'ready') return;
    const copy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || popup !== null || dialog !== null || folderDialog !== null || importDialog !== null || bulkDialog !== null || moveConfirm !== null || changelogOpen || modalOpen()) return;
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
      if (!onPage(pageRef.current, document.activeElement) && !onPage(pageRef.current, event.target)) return;
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const artifactId = active?.closest<HTMLElement>('.oa-item[data-artifact]')?.dataset.artifact;
      if (!artifactId) return;
      const artifact = artifacts.find((a) => a.id === artifactId);
      if (!artifact || !canCopyArtifactFor(artifact)) return;
      event.preventDefault();
      copyArtifact(artifact);
    };
    document.addEventListener('copy', copy);
    return () => document.removeEventListener('copy', copy);
  }, [hasNativeDuplicate, inSettings, status, popup, dialog, folderDialog, importDialog, bulkDialog, moveConfirm, changelogOpen, artifacts, canCopyArtifactFor, copyArtifact]);

  useEffect(() => {
    if (searching) searchBox.current?.focus();
  }, [searching]);
  // The host's own search entry: the box shows (the effect above focuses it), or takes the keyboard when it shows already.
  useEffect(() => {
    if (searchFocus === 0) return;
    setSearching(true);
    searchBox.current?.focus();
    searchBox.current?.select();
  }, [searchFocus]);

  const counts = useMemo(() => countByType(artifacts), [artifacts]);
  const projects = useMemo(() => projectChoices(artifacts, t('time.locale')), [artifacts, t]);
  const sites = useMemo(() => sharingSites(artifacts), [artifacts]);
  
  const tiles = useMemo(() => inTypeOrder(types.map((type) => type.id)).map((id) => types.find((type) => type.id === id)!), [types]);
  // A type shows in the filter when it is installed or something listed is of it.
  const filterTypes = useMemo(
    () =>
      inTypeOrder([...types.map((type) => type.id), ...counts.keys()]).map((id) => ({
        id,
        title: types.find((type) => type.id === id)?.title || artifacts.find((a) => a.type === id)?.typeTitle || id,
      })),
    [types, counts, artifacts],
  );

  const closePeek = useMemo(
    () => () => {
      clearTimeout(peekTimer.current);
      overPeek.current = false;
      setPeek(null);
    },
    [],
  );
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  // The library's popups belong to it: the settings view starts without them.
  useEffect(() => {
    if (!inSettings) return;
    setPopup(null);
    closePeek();
  }, [inSettings, closePeek]);
  /** Show a tile's card: after a rest, or at once when a card is up already (moving along the row) or for the keyboard. */
  const showPeek = (id: string, anchor: HTMLElement, at_once = false) => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => setPeek({ id, anchor }), at_once || peek !== null ? 0 : PEEK_SHOW_MS);
  };
  const hidePeek = () => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => setPeek(null), PEEK_HIDE_MS);
  };
  /** What a tile, and its card's button, do: start a session that makes one of its type. */
  const tileAct = (id: string) => {
    closePeek();
    create(id);
  };

  const shown = useMemo(
    () => visibleArtifacts(artifacts, { filters, query, now, locale: t('time.locale'), sessionTitle }),
    [artifacts, filters, query, now, t, sessionTitle],
  );

  const locale = t('time.locale');
  // With the host's folders: what this view lists (folders.ts), and the time each folder sorts by.
  const view = useMemo(
    () => (hasFolders ? listing(artifacts, folders, { filters, query, now, locale, sessionTitle, folder: folderAt }) : null),
    [hasFolders, artifacts, folders, filters, query, now, locale, sessionTitle, folderAt],
  );

  const orderedKeys = useMemo(() => {
    if (inSettings || status !== 'ready' || (inFolder && current === undefined)) return [];
    if (view !== null) {
      if (view.kind === 'mixed') {
        return view.entries.map((entry) =>
          selectionKey(entry.kind === 'folder' ? { kind: 'folder', id: entry.folder.id } : { kind: 'artifact', id: entry.artifact.id }),
        );
      }
      return [
        ...view.folders.map((f) => selectionKey({ kind: 'folder', id: f.id })),
        ...view.artifacts.map((a) => selectionKey({ kind: 'artifact', id: a.id })),
      ];
    }
    return shown.map((a) => selectionKey({ kind: 'artifact', id: a.id }));
  }, [inSettings, status, inFolder, current, view, shown]);

  const visibleKeySet = useMemo(() => new Set(orderedKeys), [orderedKeys]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  useEffect(() => {
    if (status !== 'ready' || inSettings || selected.length === 0) return;
    const pruned = pruneSelection(selected, visibleKeySet);
    if (pruned.length !== selected.length) setSelected(pruned);
  }, [status, inSettings, selected, visibleKeySet, setSelected]);

  const { selectedSubjects, selectedFoldersList, selectedArtifactsList } = useMemo(() => {
    const subjects: SelectionSubject[] = [];
    const folderIds = new Set<string>();
    const artifactIds = new Set<string>();
    for (const key of selected) {
      if (!visibleKeySet.has(key)) continue;
      const parsed = parseSelectionKey(key);
      if (!parsed) continue;
      subjects.push(parsed);
      if (parsed.kind === 'folder') folderIds.add(parsed.id);
      else artifactIds.add(parsed.id);
    }
    return {
      selectedSubjects: subjects,
      selectedFoldersList: folders.filter((f) => folderIds.has(f.id)),
      selectedArtifactsList: artifacts.filter((a) => artifactIds.has(a.id)),
    };
  }, [selected, visibleKeySet, folders, artifacts]);

  const caps = useMemo(
    () => bulkCapabilities(selectedFoldersList, selectedArtifactsList, { hasFolders, localFolders, allFolders: folders }),
    [selectedFoldersList, selectedArtifactsList, hasFolders, localFolders, folders],
  );

  // Keyboard shortcuts: Ctrl/Cmd+A selects all visible items; Ctrl/Cmd+C copies focused artifact; Ctrl/Cmd+V pastes; Escape clears selection.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (composing(event) || inSettings || status !== 'ready') return;
      if (popup !== null || dialog !== null || folderDialog !== null || importDialog !== null || bulkDialog !== null || moveConfirm !== null || changelogOpen || modalOpen()) return;
      if (marqueeRef.current?.active) return;

      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const key = event.key.toLowerCase();
        if (key === 'a') {
          if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
          if (!onPage(pageRef.current, document.activeElement) && !onPage(pageRef.current, event.target)) return;
          event.preventDefault();
          selectAllVisible(orderedKeys);
          return;
        }
        if (key === 'c' && hasNativeDuplicate) {
          if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
          if (!onPage(pageRef.current, document.activeElement) && !onPage(pageRef.current, event.target)) return;
          const active = document.activeElement instanceof Element ? document.activeElement : null;
          const artifactId = active?.closest<HTMLElement>('.oa-item[data-artifact]')?.dataset.artifact;
          if (!artifactId) return;
          const artifact = artifacts.find((a) => a.id === artifactId);
          if (!artifact || !canCopyArtifactFor(artifact)) return;
          event.preventDefault();
          copyArtifact(artifact);
          return;
        }
        if (key === 'v' && hasNativeDuplicate && copiedArtifact !== null) {
          if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
          if (!onPage(pageRef.current, document.activeElement) && !onPage(pageRef.current, event.target)) return;
          pasteHandledRef.current = false;
          clearTimeout(pasteTimerRef.current);
          const targetFolder = inFolder ? folderAt : null;
          pasteTimerRef.current = setTimeout(() => {
            if (pasteHandledRef.current) return;
            if (inSettings || status !== 'ready' || modalOpen()) return;
            void pasteArtifact(targetFolder);
          }, 25);
          return;
        }
      }

      if (event.key === 'Escape' && !event.defaultPrevented && peek === null && selected.length > 0) {
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
        if (!onPage(pageRef.current, document.activeElement) && !onPage(pageRef.current, event.target)) return;
        event.preventDefault();
        clearSelection();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [inSettings, status, popup, dialog, folderDialog, importDialog, bulkDialog, moveConfirm, changelogOpen, peek, selected.length, orderedKeys, selectAllVisible, clearSelection, hasNativeDuplicate, artifacts, canCopyArtifactFor, copyArtifact, copiedArtifact, inFolder, folderAt, pasteArtifact]);

  const times = useMemo(() => (hasFolders ? folderTimes(folders, artifacts, filters.sort, index) : new Map<string, string>()), [hasFolders, folders, artifacts, filters.sort, index]);
  const pill = useRef<HTMLDivElement>(null);
  /** Moves something; a folder whose card is on screen shows where it went, so only a screen reader is told. */
  const moveWith = (what: MoveSubject, to: string | null) => {
    const card = to === null ? null : pageRef.current?.querySelector(`[data-folder-card="${CSS.escape(to)}"]`);
    const box = card?.getBoundingClientRect();
    const quiet = box !== undefined && box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
    void move(what, to, { quiet });
  };
  const drag = useMoveDrag({ folders, artifacts, limits, pill, onMove: moveWith });
  const closePopup = useMemo(() => () => setPopup(null), []);
  const actionsFor = popup?.kind === 'actions' ? artifacts.find((a) => a.id === popup.id) : undefined;
  const dialogFor = dialog ? artifacts.find((a) => a.id === dialog.id) : undefined;
  const folderFor = popup?.kind === 'folder' ? index.byId.get(popup.id) : undefined;
  const dialogFolder = folderDialog && folderDialog.kind !== 'new' && folderDialog.kind !== 'move' ? index.byId.get(folderDialog.id) : undefined;
  /** What an artifact's menu offers about the folder it is in ({@link folderItemActs}). */
  const inFolderActs = (artifact: PageArtifact) => {
    const found = folderItemActs(artifact, index.byId, localFolders);
    if (!found) return undefined;
    const { folder, home, shares: acts } = found;
    const many = acts.length > 1;
    return {
      home,
      onHome: () => {
        setPopup(null);
        void setFolderHome(folder, folder.home === artifact.id ? null : artifact);
      },
      shares: acts.map((act) => {
        const owner = index.byId.get(act.folder)!;
        const site = siteLabel(t, act.site);
        return {
          key: `${act.folder} ${act.site}`,
          excluded: act.excluded,
          label: act.excluded ? (many ? t('fs.includeOn', { site }) : t('fs.includeItem')) : many ? t('fs.excludeOn', { site }) : t('fs.exclude'),
          run: () => {
            setPopup(null);
            void setExcluded(owner, act.site, artifact, !act.excluded);
          },
        };
      }),
    };
  };
  /** On a folder's page: an artifact's mark ({@link folderItemMark}). */
  const markOf = (artifact: PageArtifact): ItemProps['mark'] => (inFolder ? folderItemMark(artifact, current, index.byId, localFolders) : null);
  const peekTile = peek === null ? undefined : tiles.find((tile) => tile.id === peek.id);

  const handleItemSelect = useCallback(
    (key: string, event: ReactMouseEvent<HTMLElement>) => {
      if (event.shiftKey) selectRange(orderedKeys, key, event.ctrlKey || event.metaKey);
      else if (event.ctrlKey || event.metaKey) toggleSelected(key);
    },
    [orderedKeys, selectRange, toggleSelected],
  );

  const itemProps = (artifact: PageArtifact): ItemProps => {
    const key = selectionKey({ kind: 'artifact', id: artifact.id });
    return {
      artifact,
      opening,
      conversation: sessionTitle(artifact.sessionId),
      now,
      t,
      onOpen: (a) => void open(a),
      onPin: (a) => void pin(a, !a.pinned),
      menuOpen: popup?.kind === 'actions' && popup.id === artifact.id,
      onMenu: (a, anchor, point) => setPopup((p) => (!point && p?.kind === 'actions' && p.id === a.id ? null : { kind: 'actions', anchor, point, id: a.id })),
      ...(hasFolders ? { drag } : {}),
      mark: markOf(artifact),
      selected: selectedSet.has(key),
      onSelect: (event) => handleItemSelect(key, event),
      onToggleSelect: () => toggleSelected(key),
      href: artifact.openable ? newTabLink({ kind: 'artifact', id: artifact.id }) : null,
    };
  };

  const onFolderMenu = (folder: PageFolder, anchor: HTMLElement, point?: MenuPoint) =>
    setPopup((p) => (!point && p?.kind === 'folder' && p.id === folder.id && p.anchor === anchor ? null : { kind: 'folder', anchor, point, id: folder.id }));
  /** A folder's card or row; `listed`: where (says whose it is, when someone else's); `place`: the folder it is in, said in a search. */
  const folderItem = (folder: PageFolder, at: string, listed: ListedIn, place?: string) => {
    const status = folderStatus(folder, listed, t);
    const key = selectionKey({ kind: 'folder', id: folder.id });
    const props = {
      key: `folder:${folder.id}`,
      folder,
      at,
      ...(place ? { place } : {}),
      ...(status ? { status } : {}),
      access: folderAccess(folder, known),
      now,
      t,
      menuOpen: popup?.kind === 'folder' && popup.id === folder.id,
      onOpen: (f: PageFolder) => openFolder(f.id),
      onMenu: onFolderMenu,
      drag,
      selected: selectedSet.has(key),
      onSelect: (event: ReactMouseEvent<HTMLElement>) => handleItemSelect(key, event),
      onToggleSelect: () => toggleSelected(key),
      href: newTabLink({ kind: 'folder', id: folder.id }),
    };
    return layout === 'grid' ? <FolderCard {...props} cells={folderCells(folder.id, folders, artifacts, locale)} /> : <FolderRow {...props} />;
  };
  const artifactItem = (artifact: PageArtifact, place?: string) =>
    layout === 'grid' ? <Card key={artifact.id} {...itemProps(artifact)} {...(place ? { place } : {})} /> : <Row key={artifact.id} {...itemProps(artifact)} {...(place ? { place } : {})} />;
  const entryItem = (entry: Entry) => (entry.kind === 'folder' ? folderItem(entry.folder, entry.at, inFolder ? 'folder' : 'home') : artifactItem(entry.artifact));
  const listClass = layout === 'grid' ? 'oa-grid' : 'oa-list';
  const placeOfArtifact = (artifact: PageArtifact) => {
    const at = index.folderOf(artifact);
    return at === null || at === folderAt ? undefined : folderLabel(index.byId.get(at), t);
  };
  const placeOfFolder = (folder: PageFolder) => {
    const at = index.parentOf(folder.id);
    return at === null || at === folderAt ? undefined : folderLabel(index.byId.get(at), t);
  };
  const folderName = folderLabel(current, t);
  /** On a folder's page: the New menu's types (the folder takes artifacts) and New folder (it takes folders). */
  const newArtifacts = canCreate && (!inFolder || here === null || here.addArtifact);
  const newFolders = hasFolders && (!inFolder || here === null || here.addChild);
  /** What an empty folder's page says it takes: New, Move to, both, or nothing (a site's viewer). */
  const emptyBody = ((): 'folder.emptyBody' | 'folder.emptyNew' | 'folder.emptyMove' | null => {
    if (here === null) return 'folder.emptyBody';
    const made = (canCreate && here.addArtifact) || here.addChild;
    return made && here.addArtifact ? 'folder.emptyBody' : made ? 'folder.emptyNew' : here.addArtifact ? 'folder.emptyMove' : null;
  })();

  /** What a view lists with the host's folders: folders and artifacts in one list, or a search's two sections. */
  const folderListing = (shown: Listing): ReactNode => {
    if (shown.kind === 'mixed') {
      if (shown.entries.length > 0) return <ul className={listClass}>{shown.entries.map(entryItem)}</ul>;
      if (inFolder) {
        return (
          <div className="oa-empty" data-testid="folder-empty">
            <FolderMark size={28} />
            <h2>{t('folder.empty', { name: folderName })}</h2>
            {emptyBody !== null && <p>{t(emptyBody)}</p>}
            {copiedArtifact !== null && hasNativeDuplicate && (here === null || here.addArtifact) && (
              <button type="button" className="oa-retry" data-testid="folder-empty-paste" onClick={() => void pasteArtifact(folderAt)}>
                {t('action.pasteHere', { title: copiedArtifact.title })}
              </button>
            )}
          </div>
        );
      }
      return (
        <div className="oa-empty">
          <ArtifactsIcon size={28} />
          <h2>{t('empty.title')}</h2>
          <p>{t('empty.body')}</p>
          {copiedArtifact !== null && hasNativeDuplicate && (
            <button type="button" className="oa-retry" data-testid="folder-empty-paste" onClick={() => void pasteArtifact(null)}>
              {t('action.pasteHere', { title: copiedArtifact.title })}
            </button>
          )}
        </div>
      );
    }
    if (shown.folders.length === 0 && shown.artifacts.length === 0) {
      return (
        <div className="oa-empty">
          <p>{inFolder && query.trim() ? t('folder.noMatches', { name: folderName, search: query.trim() }) : t('empty.noMatches')}</p>
          {isFiltered(filters) && (
            <button type="button" className="oa-retry" onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}>
              {t('filter.clear')}
            </button>
          )}
          {inFolder && query.trim() && (
            <button
              type="button"
              className="oa-retry"
              onClick={() => {
                const search = query;
                openFolder(null);
                setQuery(search);
              }}
            >
              {t('folder.searchAll')}
            </button>
          )}
        </div>
      );
    }
    if (shown.folders.length === 0) return <ul className={listClass}>{shown.artifacts.map((a) => artifactItem(a, placeOfArtifact(a)))}</ul>;
    return (
      <>
        <section className="oa-found" aria-labelledby="oa-found-folders">
          <h2 className="oa-section-title" id="oa-found-folders">
            {t('folder.folders')}
          </h2>
          <ul className={listClass}>{shown.folders.map((f) => folderItem(f, times.get(f.id) ?? f.updatedAt, 'found', placeOfFolder(f)))}</ul>
        </section>
        {shown.artifacts.length > 0 && (
          <section className="oa-found" aria-labelledby="oa-found-artifacts">
            <h2 className="oa-section-title" id="oa-found-artifacts">
              {t('folder.artifacts')}
            </h2>
            <ul className={listClass}>{shown.artifacts.map((a) => artifactItem(a, placeOfArtifact(a)))}</ul>
          </section>
        )}
      </>
    );
  };

  /** One type tile, in the row or in a group. */
  const tileItem = (tile: TypeTile) => {
    const peeking = peek?.id === tile.id;
    return (
      <li key={tile.id} onPointerEnter={(event) => event.pointerType !== 'touch' && showPeek(tile.id, event.currentTarget.firstElementChild as HTMLElement)} onPointerLeave={hidePeek}>
        <button
          type="button"
          className="oa-tile"
          data-type={tile.id}
          {...(peeking ? { 'data-peek': 'true', 'aria-describedby': PEEK_ABOUT_ID } : {})}
          style={typeStyle(tile.id)}
          onClick={() => tileAct(tile.id)}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) showPeek(tile.id, event.currentTarget, true);
          }}
          onBlur={() => {
            if (!overPeek.current) hidePeek();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && peek !== null) closePeek();
          }}
        >
          <span className="oa-tile-art">
            <Doodle type={tile.id} />
            <TypeIcon type={tile.id} size={42} />
            {BETA.includes(tile.id) && <span className="oa-tile-beta">{t('tile.beta')}</span>}
          </span>
          <span className="oa-tile-label">{typeLabel(t, tile.id, tile.title)}</span>
        </button>
      </li>
    );
  };

  const toggle = (kind: 'filter' | 'create', anchor: HTMLElement) => setPopup((p) => (p?.kind === kind ? null : { kind, anchor }));

  /** The heading's tools: the host's own, then the library's while the library is on screen. */
  const tools = (
    <div className="oa-tools">
      {headingTools}
      {!inSettings && (
        <>
          {inFolder && current !== undefined && here?.share && (
            <button type="button" className="oa-tool" data-label="true" data-testid="folder-share" aria-haspopup="dialog" onClick={() => shareFolder(current)}>
              <Icon d={ICON.share} size={18} />
              <span className="oa-tool-text">{t('folder.share')}</span>
            </button>
          )}
          {searching || query ? (
            <label className="oa-search">
              <Icon d={ICON.search} size={14} />
              <input
                ref={searchBox}
                type="search"
                value={query}
                placeholder={inFolder ? t('folder.search', { name: folderName }) : t('search')}
                aria-label={inFolder ? t('folder.search', { name: folderName }) : t('search')}
                onChange={(e) => setQuery(e.target.value)}
                onBlur={() => {
                  if (!query) setSearching(false);
                }}
                onKeyDown={(e) => {
                  // An input method's Escape drops its candidate, not the search.
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape') {
                    setQuery('');
                    setSearching(false);
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label={t('search.clear')}
                  onClick={() => {
                    setQuery('');
                    searchBox.current?.focus();
                  }}
                >
                  <Icon d={ICON.clear} size={12} />
                </button>
              )}
            </label>
          ) : searchButton ? (
            <button type="button" className="oa-tool" aria-label={t('search')} title={t('search')} onClick={() => setSearching(true)}>
              <Icon d={ICON.search} size={18} />
            </button>
          ) : null}
          <button type="button" className="oa-tool" aria-label={t('filter.button')} title={t('filter.button')} aria-haspopup="menu" aria-expanded={popup?.kind === 'filter'} data-active={isFiltered(filters)} onClick={(e) => toggle('filter', e.currentTarget)}>
            <Icon d={ICON.filter} size={18} />
          </button>
          <button
            type="button"
            className="oa-tool"
            aria-label={t(layout === 'grid' ? 'view.list' : 'view.grid')}
            title={t(layout === 'grid' ? 'view.list' : 'view.grid')}
            onClick={() => setLayout(layout === 'grid' ? 'list' : 'grid')}
          >
            <Icon d={layout === 'grid' ? ICON.list : ICON.grid} size={18} />
          </button>
          {(newArtifacts || canImport || newFolders) && createButton && (
            <button
              ref={newButton}
              type="button"
              className="oa-tool"
              aria-label={t('create.new')}
              title={t('create.new')}
              aria-haspopup="menu"
              aria-expanded={popup?.kind === 'create'}
              {...(inFolder ? { 'data-label': 'true' } : {})}
              onClick={(e) => toggle('create', e.currentTarget)}
            >
              <Icon d={ICON.plus} size={18} />
              {inFolder && (
                <>
                  <span className="oa-tool-text">{t('create.new')}</span>
                  <Icon d={ICON.caret} size={14} />
                </>
              )}
            </button>
          )}
        </>
      )}
    </div>
  );

  /** What the folder on screen's background menu offers (what it allows now), or null: no such menu. */
  const background = inFolder && !inSettings && status === 'ready' ? backgroundCreate(current, { canCreate, hasFolders }) : null;
  /** A right click (or the keyboard's menu key) on a folder's blank background: its New menu, for that folder. */
  const onScrollerContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    // Only where the page has a New button (a host can leave it out): the menu is that button's, and gives it the focus back.
    const anchor = newButton.current;
    if (background === null || folderAt === null || anchor === null || !onBackground(event)) return;
    if (dialog !== null || folderDialog !== null || importDialog !== null || bulkDialog !== null || moveConfirm !== null || changelogOpen || modalOpen()) return;
    event.preventDefault();
    const point = event.button === 2 || event.clientX !== 0 || event.clientY !== 0 ? { x: event.clientX, y: event.clientY } : undefined;
    setPopup({ kind: 'create', anchor, ...(point ? { point } : {}), folder: folderAt });
  };

  const onScrollerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.isPrimary === false || event.pointerType === 'touch') return;
    if (inSettings || status !== 'ready' || popup !== null || dialog !== null || folderDialog !== null || importDialog !== null || bulkDialog !== null || moveConfirm !== null || changelogOpen || modalOpen()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.oa-item, [draggable="true"], button, a, input, textarea, select, [role="menu"], [role="dialog"], .oa-tile, .oa-path, .oa-fs-strip, .oa-bulk-bar, .oa-tools, .oa-tabbar, .oa-toast, .oa-peek')) {
      return;
    }
    const scrollerEl = scroller.current;
    if (!scrollerEl) return;
    const rect = scrollerEl.getBoundingClientRect();
    const minX = rect.left + scrollerEl.clientLeft;
    const minY = rect.top + scrollerEl.clientTop;
    const maxX = minX + scrollerEl.clientWidth;
    const maxY = minY + scrollerEl.clientHeight;
    if (event.clientX < minX || event.clientX >= maxX || event.clientY < minY || event.clientY >= maxY) return;

    marqueeRef.current?.cleanup();
    const startX = event.clientX - minX + scrollerEl.scrollLeft;
    const startY = event.clientY - minY + scrollerEl.scrollTop;

    const sameSelection = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

    const updateMarquee = () => {
      const m = marqueeRef.current;
      if (!m || !m.active) return;
      const r = scrollerEl.getBoundingClientRect();
      const ox = r.left + scrollerEl.clientLeft;
      const oy = r.top + scrollerEl.clientTop;
      const contentW = Math.max(scrollerEl.scrollWidth, scrollerEl.clientWidth);
      const contentH = Math.max(scrollerEl.scrollHeight, scrollerEl.clientHeight);
      const curX = Math.max(0, Math.min(contentW, m.lastClientX - ox + scrollerEl.scrollLeft));
      const curY = Math.max(0, Math.min(contentH, m.lastClientY - oy + scrollerEl.scrollTop));
      const left = Math.min(m.startX, curX);
      const top = Math.min(m.startY, curY);
      const width = Math.abs(curX - m.startX);
      const height = Math.abs(curY - m.startY);
      setMarqueeBox({ left, top, width, height });

      const vLeft = left - scrollerEl.scrollLeft + ox;
      const vTop = top - scrollerEl.scrollTop + oy;
      const vRight = vLeft + width;
      const vBottom = vTop + height;
      const hitKeys: string[] = [];
      for (const el of scrollerEl.querySelectorAll<HTMLElement>('[data-artifact], [data-folder-card]')) {
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) continue;
        if (box.left < vRight && box.right > vLeft && box.top < vBottom && box.bottom > vTop) {
          const key = el.dataset.artifact
            ? selectionKey({ kind: 'artifact', id: el.dataset.artifact })
            : el.dataset.folderCard
              ? selectionKey({ kind: 'folder', id: el.dataset.folderCard })
              : null;
          if (key) hitKeys.push(key);
        }
      }
      const next = marqueeSelection(m.baseSelected, hitKeys, m.toggleMode);
      if (!sameSelection(selectedRef.current, next)) {
        setSelected(next, next.length > 0 ? next[0]! : null);
      }
    };

    const stepAutoscroll = () => {
      const m = marqueeRef.current;
      if (!m || !m.active) return;
      const r = scrollerEl.getBoundingClientRect();
      const topEdge = r.top + scrollerEl.clientTop;
      const bottomEdge = topEdge + scrollerEl.clientHeight;
      const leftEdge = r.left + scrollerEl.clientLeft;
      const rightEdge = leftEdge + scrollerEl.clientWidth;
      const EDGE = 40;
      const MAX_SPEED = 18;
      let dy = 0;
      let dx = 0;
      if (m.lastClientY < topEdge + EDGE) {
        dy = -Math.ceil(Math.min(1, (topEdge + EDGE - m.lastClientY) / EDGE) * MAX_SPEED);
      } else if (m.lastClientY > bottomEdge - EDGE) {
        dy = Math.ceil(Math.min(1, (m.lastClientY - (bottomEdge - EDGE)) / EDGE) * MAX_SPEED);
      }
      if (scrollerEl.scrollWidth > scrollerEl.clientWidth) {
        if (m.lastClientX < leftEdge + EDGE) {
          dx = -Math.ceil(Math.min(1, (leftEdge + EDGE - m.lastClientX) / EDGE) * MAX_SPEED);
        } else if (m.lastClientX > rightEdge - EDGE) {
          dx = Math.ceil(Math.min(1, (m.lastClientX - (rightEdge - EDGE)) / EDGE) * MAX_SPEED);
        }
      }
      if (dy !== 0 || dx !== 0) {
        const prevTop = scrollerEl.scrollTop;
        const prevLeft = scrollerEl.scrollLeft;
        if (dy !== 0) scrollerEl.scrollTop += dy;
        if (dx !== 0) scrollerEl.scrollLeft += dx;
        if (scrollerEl.scrollTop !== prevTop || scrollerEl.scrollLeft !== prevLeft) updateMarquee();
      }
      m.rafId = requestAnimationFrame(stepAutoscroll);
    };

    const finish = (cancel: boolean) => {
      const m = marqueeRef.current;
      if (!m) return;
      marqueeRef.current = null;
      m.cleanup();
      if (m.active) {
        suppressNextClickRef.current = true;
        setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 100);
        if (cancel) setSelected(m.baseSelected, m.baseAnchor);
      } else if (!cancel && !m.toggleMode) {
        clearSelection();
      }
      setMarqueeBox(null);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const m = marqueeRef.current;
      if (!m || moveEvent.pointerId !== m.pointerId) return;
      m.lastClientX = moveEvent.clientX;
      m.lastClientY = moveEvent.clientY;
      if (!m.active) {
        if (Math.hypot(moveEvent.clientX - m.startClientX, moveEvent.clientY - m.startClientY) < 5) return;
        m.active = true;
        window.getSelection()?.removeAllRanges();
        try {
          scrollerEl.setPointerCapture(m.pointerId);
        } catch {
          // Synthetic pointer events in headless drivers may not support pointer capture.
        }
        m.rafId = requestAnimationFrame(stepAutoscroll);
      }
      updateMarquee();
    };

    const onUp = (upEvent: PointerEvent) => {
      const m = marqueeRef.current;
      if (!m || upEvent.pointerId !== m.pointerId) return;
      finish(false);
    };

    const onCancel = (cancelEvent: PointerEvent) => {
      const m = marqueeRef.current;
      if (!m || cancelEvent.pointerId !== m.pointerId) return;
      finish(false);
    };

    const onLostCapture = (lostEvent: PointerEvent) => {
      const m = marqueeRef.current;
      if (!m || lostEvent.pointerId !== m.pointerId) return;
      finish(false);
    };

    const onBlur = () => finish(false);

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      const m = marqueeRef.current;
      if (!m || !m.active) return;
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        finish(true);
      }
    };

    const onScroll = () => {
      if (marqueeRef.current?.active) updateMarquee();
    };

    const cleanup = () => {
      if (gesture.rafId) cancelAnimationFrame(gesture.rafId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown, true);
      scrollerEl.removeEventListener('lostpointercapture', onLostCapture);
      scrollerEl.removeEventListener('scroll', onScroll);
      try {
        if (scrollerEl.hasPointerCapture?.(gesture.pointerId)) scrollerEl.releasePointerCapture(gesture.pointerId);
      } catch {
        // Ignore if capture already released.
      }
    };

    const gesture = {
      pointerId: event.pointerId,
      startX,
      startY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      baseSelected: [...selected],
      baseAnchor: selectionAnchor,
      toggleMode: event.ctrlKey || event.metaKey,
      active: false,
      rafId: 0,
      cleanup,
    };
    marqueeRef.current = gesture;

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown, true);
    scrollerEl.addEventListener('lostpointercapture', onLostCapture);
    scrollerEl.addEventListener('scroll', onScroll);
  };

  return (
    <section
      ref={pageRef}
      className="oa-page"
      aria-label={t('title')}
      data-testid="open-artifacts-page"
      data-theme={theme}
      data-platform={platform}
      {...(drag.active ? { 'data-dragging': 'true' } : {})}
      {...(marqueeBox !== null ? { 'data-marquee': 'true' } : {})}
      {...(caps.count > 0 ? { 'data-has-selection': 'true' } : {})}
      // A dragged link may land (files are left to the host): its text is readable only once dropped.
      onDragOver={(event) => {
        if (!linkLands || !dragOffersLink([...event.dataTransfer.types]) || isEditableTarget(event.target) || modalOpen()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(event) => {
        if (!linkLands || !dragOffersLink([...event.dataTransfer.types]) || isEditableTarget(event.target) || modalOpen()) return;
        const link = droppedLink((type) => event.dataTransfer.getData(type));
        if (link === null) return;
        event.preventDefault();
        setPopup(null);
        openImport(link);
      }}
    >
      <div
        className="oa-scroll"
        ref={scroller}
        {...(marqueeBox !== null ? { 'data-marquee': 'true' } : {})}
        onPointerDown={onScrollerPointerDown}
        onContextMenu={onScrollerContextMenu}
        onClickCapture={(event) => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        <div className="oa-content">
          {inFolder ? (
            current === undefined ? (
              foldersRead && status === 'ready' ? (
                <div className="oa-empty oa-folder-missing" data-testid="folder-missing">
                  <h1 className="oa-sr">{t('folder.missing')}</h1>
                  <p>
                    {t('folder.missing')}{' '}
                    <button type="button" className="oa-link" onClick={() => openFolder(null)}>
                      {t('folder.back')}
                    </button>
                  </p>
                </div>
              ) : null
            ) : (
              <>
                <FolderPath
                  folder={current}
                  path={index.path(current.id)}
                  t={t}
                  drag={drag}
                  menuOpen={popup?.kind === 'folder' && popup.id === current.id && popup.anchor.closest('.oa-path') !== null}
                  onGo={openFolder}
                  onMenu={onFolderMenu}
                  hrefFor={(id) => newTabLink({ kind: 'folder', id })}
                />
                <div className="oa-heading oa-folder-heading">
                  <div className="oa-title">
                    <h1 tabIndex={-1} data-testid="folder-title">
                      {folderName}
                    </h1>
                    <AccessBadge access={folderAccess(current, known)} t={t} />
                  </div>
                  {tools}
                </div>
                {current.description && (
                  <p className="oa-fs-description" data-testid="folder-description" dir="auto">
                    {current.description}
                  </p>
                )}
                <FolderInstructions folder={current} folders={folders} t={t} />
                <FolderHandoff folder={current} t={t} />
                {localFolders && <FolderStrips folder={current} byId={index.byId} t={t} />}
              </>
            )
          ) : (
          <>
          <div className="oa-heading" data-tabs={settingsRoutes !== undefined}>
            <div className="oa-title">
              <h1>{t('title')}</h1>
              <VersionBadge />
            </div>
            {settingsRoutes === undefined && tools}
          </div>
          {settingsRoutes !== undefined && (
            <div className="oa-tabbar">
              <nav className="oa-tabs" aria-label={t('tab.label')}>
                <button type="button" className="oa-tab" data-testid="tab-artifacts" aria-current={inSettings ? undefined : 'page'} onClick={() => { setTasksOpen(false); if (inSettingsView) closeSettings(); }}>
                  {t('tab.artifacts')}
                </button>
                {tasksApi !== undefined && (
                  <button type="button" className="oa-tab" data-testid="tab-tasks" aria-current={inTasks ? 'page' : undefined} onClick={() => { closeSettings(); setTasksOpen(true); }}>
                    {t('tasks.tab')}
                  </button>
                )}
                <button type="button" className="oa-tab" data-testid="tab-settings" aria-current={inSettingsView ? 'page' : undefined} onClick={() => { setTasksOpen(false); if (!inSettingsView) openSettings(); }}>
                  {t('settings')}
                </button>
              </nav>
              {tools}
            </div>
          )}
          </>
          )}
          {inTasks && tasksApi !== undefined ? (
            <TasksView api={tasksApi} />
          ) : inSettings ? (
            <SettingsView sections={settingsSections} canCreate={canCreate} />
          ) : inFolder && current === undefined ? null : (
            <>
              {!inFolder && <UpdatePanel />}
              {!inFolder && <WhatsNewPanel />}
              {!inFolder && canCreate && tiles.length > 0 && (
                <>
                  {tileGroups === undefined ? (
                    <>
                      <h2 className="oa-section-title">{t('create.heading')}</h2>
                      <ul className="oa-tiles">{tiles.map(tileItem)}</ul>
                    </>
                  ) : (
                    <div className="oa-tile-groups">
                      {groupTiles(tiles, tileGroups).map(({ group, tiles: grouped }) => (
                        <section key={group.id} className="oa-tile-group" data-group={group.id} aria-label={group.title}>
                          <h2 className="oa-section-title">{group.title}</h2>
                          <ul className="oa-tiles">{grouped.map(tileItem)}</ul>
                        </section>
                      ))}
                    </div>
                  )}
                  {peek !== null && peekTile !== undefined && popup === null && (
                    <TilePeek
                      tile={peekTile}
                      anchor={peek.anchor}
                      t={t}
                      onAct={() => tileAct(peekTile.id)}
                      onEnter={() => {
                        overPeek.current = true;
                        clearTimeout(peekTimer.current);
                      }}
                      onLeave={() => {
                        overPeek.current = false;
                        hidePeek();
                      }}
                      onClose={closePeek}
                    />
                  )}
                </>
              )}
              {status === 'loading' && artifacts.length === 0 ? (
                <ul className="oa-grid oa-skeleton" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <li key={i} className="oa-item">
                      <div className="oa-card">
                        <div className="oa-preview" />
                        <div className="oa-line" />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : status === 'error' && artifacts.length === 0 ? (
                <div className="oa-empty" role="alert">
                  <p>{t('load.error', { message: error })}</p>
                  <button type="button" className="oa-retry" onClick={() => void reload()}>
                    {t('load.retry')}
                  </button>
                </div>
              ) : view !== null ? (
                folderListing(view)
              ) : artifacts.length === 0 ? (
                <div className="oa-empty">
                  <ArtifactsIcon size={28} />
                  <h2>{t('empty.title')}</h2>
                  <p>{t('empty.body')}</p>
                </div>
              ) : shown.length === 0 ? (
                <div className="oa-empty">
                  <p>{t('empty.noMatches')}</p>
                  {isFiltered(filters) && (
                    <button type="button" className="oa-retry" onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}>
                      {t('filter.clear')}
                    </button>
                  )}
                </div>
              ) : layout === 'grid' ? (
                <ul className="oa-grid">
                  {shown.map((artifact) => (
                    <Card key={artifact.id} {...itemProps(artifact)} />
                  ))}
                </ul>
              ) : (
                <ul className="oa-list">
                  {shown.map((artifact) => (
                    <Row key={artifact.id} {...itemProps(artifact)} />
                  ))}
                </ul>
              )}
              {!inFolder && <ChangelogFooter />}
            </>
          )}
        </div>
        {marqueeBox !== null && (
          <div
            className="oa-marquee"
            data-testid="marquee-box"
            aria-hidden="true"
            style={{
              left: `${marqueeBox.left}px`,
              top: `${marqueeBox.top}px`,
              width: `${marqueeBox.width}px`,
              height: `${marqueeBox.height}px`,
            }}
          />
        )}
      </div>
      {popup?.kind === 'filter' && (
        <FilterMenu
          anchor={popup.anchor}
          filters={filters}
          setFilters={(next) => setFilters(next)}
          canResetView={filters.sort !== NO_FILTERS.sort || layout !== 'grid'}
          resetView={() => { setFilters(NO_FILTERS); setLayout('grid'); }}
          types={filterTypes}
          counts={counts}
          projects={projects}
          sites={sites}
          t={t}
          onClose={closePopup}
          {...(localFolders && newFolders ? { onFolderFromProject: (project: string) => void folderFromProject(project) } : {})}
        />
      )}
      {popup?.kind === 'create' && popup.folder !== undefined && background !== null && (
        <CreateMenu
          anchor={popup.anchor}
          {...(popup.point ? { point: popup.point } : {})}
          tiles={tiles}
          canCreate={background.artifacts}
          session={createSession}
          canImport={false}
          {...(background.folders ? { folder: 'in' as const } : {})}
          t={t}
          onClose={closePopup}
          newFolder={() => {
            dialogAnchor.current = popup.anchor;
            setPopup(null);
            openFolderDialog({ kind: 'new', parentId: popup.folder! });
          }}
          create={(type) => {
            setPopup(null);
            createIn(type, popup.folder!);
          }}
          importLink={() => {}}
        />
      )}
      {popup?.kind === 'create' && popup.folder === undefined && (
        <CreateMenu
          anchor={popup.anchor}
          tiles={tiles}
          canCreate={newArtifacts}
          session={createSession}
          canImport={canImport}
          {...(newFolders ? { folder: inFolder ? ('in' as const) : ('top' as const) } : {})}
          t={t}
          onClose={closePopup}
          newFolder={() => {
            dialogAnchor.current = popup.anchor;
            setPopup(null);
            openFolderDialog({ kind: 'new', parentId: inFolder ? folderAt : null });
          }}
          create={(type) => {
            setPopup(null);
            create(type);
          }}
          importLink={() => {
            importAnchor.current = popup.anchor;
            setPopup(null);
            openImport();
          }}
        />
      )}
      {popup?.kind === 'actions' && actionsFor && (
        <ActionsMenu
          anchor={popup.anchor}
          point={popup.point}
          artifact={actionsFor}
          t={t}
          onClose={closePopup}
          extra={cardActions}
          newTabHref={actionsFor.openable ? newTabLink({ kind: 'artifact', id: actionsFor.id }) : null}
          canDuplicate={canDuplicateArtifact(actionsFor)}
          canCopyArtifact={canCopyArtifactFor(actionsFor)}
          {...(inFolderActs(actionsFor) ? { inFolder: inFolderActs(actionsFor)! } : {})}
          {...(hasFolders
            ? {
                move: {
                  narrow: (pageRef.current?.clientWidth ?? window.innerWidth) < 560,
                  openDialog: () => {
                    dialogAnchor.current = popup.anchor;
                    setPopup(null);
                    openFolderDialog({ kind: 'move', what: { kind: 'artifact', id: actionsFor.id } });
                  },
                  panel: (
                    <MovePanel
                      what={{ kind: 'artifact', id: actionsFor.id }}
                      t={t}
                      onMove={(to) => {
                        setPopup(null);
                        popup.anchor.focus({ preventScroll: true });
                        moveWith({ kind: 'artifact', id: actionsFor.id }, to);
                      }}
                      onNew={(name) => {
                        dialogAnchor.current = popup.anchor;
                        setPopup(null);
                        openFolderDialog({ kind: 'new', parentId: inFolder ? folderAt : null, name, then: { kind: 'artifact', id: actionsFor.id } });
                      }}
                    />
                  ),
                },
              }
            : {})}
          onExtra={(action) => {
            const anchor = popup.anchor;
            setPopup(null);
            action.run(actionsFor, anchor);
          }}
          act={(what) => {
            const anchor = popup.anchor;
            setPopup(null);
            if (what === 'pin') void pin(actionsFor, !actionsFor.pinned);
            else if (what === 'copy') void copyLink(actionsFor);
            else if (what === 'duplicate') {
              anchor.focus({ preventScroll: true });
              void duplicate(actionsFor);
            } else if (what === 'copyArtifact') {
              anchor.focus({ preventScroll: true });
              copyArtifact(actionsFor);
            } else if (what === 'share') void share(actionsFor);
            else {
              // The menu's item goes with the menu: the keyboard returns to the button that opened it.
              dialogAnchor.current = anchor;
              openDialog({ kind: what, id: actionsFor.id });
            }
          }}
        />
      )}
      {dialog?.kind === 'rename' && dialogFor && (
        <RenameDialog
          artifact={dialogFor}
          t={t}
          onClose={closeDialog}
          returnFocus={dialogAnchor.current}
          onSave={(title) => {
            closeDialog();
            void rename(dialogFor, title);
          }}
        />
      )}
      {dialog?.kind === 'delete' && dialogFor && (
        <DeleteDialog
          artifact={dialogFor}
          t={t}
          onClose={closeDialog}
          returnFocus={dialogAnchor.current}
          onDelete={() => {
            closeDialog();
            void remove(dialogFor);
          }}
        />
      )}
      {canImport && importDialog !== null && <ImportDialog t={t} returnFocus={importAnchor.current} />}
      {changelogOpen && (
        <Dialog label={t('changelog.title')} onClose={closeChangelog} wide initialFocus="panel">
          <ChangelogView />
        </Dialog>
      )}
      {popup?.kind === 'folder' && folderFor && (
        <FolderMenu
          anchor={popup.anchor}
          point={popup.point}
          folder={folderFor}
          t={t}
          pinToSidebar={pinToSidebar}
          links={folderLinks}
          newTabHref={newTabLink({ kind: 'folder', id: folderFor.id })}
          share={folderShare}
          local={localFolders}
          pasteLabel={
            copiedArtifact !== null && hasNativeDuplicate && folderFor.can.includes('add_artifact')
              ? t('action.pasteHere', { title: copiedArtifact.title })
              : null
          }
          onFollow={(follow) => void setFolderFollow(folderFor, follow)}
          onClose={closePopup}
          act={(what: FolderAct) => {
            const anchor = popup.anchor;
            setPopup(null);
            dialogAnchor.current = anchor;
            if (what === 'pin') void pinFolder(folderFor, !folderFor.pinned);
            else if (what === 'copy') void copyFolderLink(folderFor);
            else if (what === 'paste') {
              anchor.focus({ preventScroll: true });
              void pasteArtifact(folderFor.id);
            } else if (what === 'share') shareFolder(folderFor);
            else if (what === 'rename') openFolderDialog({ kind: 'rename', id: folderFor.id });
            else if (what === 'describe') openFolderDialog({ kind: 'describe', id: folderFor.id });
            else if (what === 'instruct') openFolderDialog({ kind: 'instruct', id: folderFor.id });
            else if (what === 'move') openFolderDialog({ kind: 'move', what: { kind: 'folder', id: folderFor.id } });
            else openFolderDialog({ kind: 'delete', id: folderFor.id });
          }}
        />
      )}
      {folderDialog?.kind === 'new' && (
        <FolderNameDialog
          t={t}
          title={t('folder.newFolder')}
          initial={folderDialog.name ?? ''}
          submit={t(folderDialog.then ? 'folder.createMove' : 'folder.create')}
          busyWord={t('folder.creating')}
          returnFocus={dialogAnchor.current}
          onClose={closeFolderDialog}
          onSubmit={(name) => createFolder(name, folderDialog.parentId, folderDialog.then)}
        />
      )}
      {folderDialog?.kind === 'rename' && dialogFolder && (
        <FolderNameDialog
          t={t}
          title={t('folder.renameTitle')}
          initial={dialogFolder.name}
          submit={t('folder.renameSave')}
          busyWord={t('folder.renameSave')}
          returnFocus={dialogAnchor.current}
          onClose={closeFolderDialog}
          onSubmit={(name) => renameFolder(dialogFolder, name)}
        />
      )}
      {folderDialog?.kind === 'delete' && dialogFolder && (
        <FolderDeleteDialog
          folder={dialogFolder}
          full={folderDialog.full === true || folderHolds(dialogFolder.id, folders, artifacts)}
          blocked={localFolders && deleteBlocked(folders, dialogFolder.id)}
          onSharing={() => openFolderDialog({ kind: 'share', id: dialogFolder.id })}
          parent={index.byId.get(index.parentOf(dialogFolder.id) ?? '')}
          t={t}
          returnFocus={dialogAnchor.current}
          onClose={closeFolderDialog}
          onDelete={() => removeFolder(dialogFolder)}
        />
      )}
      {folderDialog?.kind === 'instruct' && dialogFolder && (
        <FolderDescribeDialog folder={dialogFolder} what="instructions" t={t} returnFocus={dialogAnchor.current} onClose={closeFolderDialog} onSave={(text, opened) => instructFolder(opened, text)} />
      )}
      {folderDialog?.kind === 'describe' && dialogFolder && (
        <FolderDescribeDialog folder={dialogFolder} t={t} returnFocus={dialogAnchor.current} onClose={closeFolderDialog} onSave={(text) => describeFolder(dialogFolder, text)} />
      )}
      {folderDialog?.kind === 'share' && dialogFolder && <FolderSharingDialog t={t} folder={dialogFolder} onClose={closeFolderDialog} />}
      {folderDialog?.kind === 'move' && (
        <MoveDialog
          what={folderDialog.what}
          t={t}
          returnFocus={dialogAnchor.current}
          onClose={closeFolderDialog}
          onMove={(to) => {
            closeFolderDialog();
            moveWith(folderDialog.what, to);
          }}
        />
      )}
      {moveConfirm !== null && (
        <MoveConfirmDialog
          kind={moveConfirm.what.kind}
          what={moveConfirm.title}
          preview={moveConfirm.preview}
          stale={moveConfirm.stale}
          busy={moveConfirm.busy}
          t={t}
          returnFocus={dialogAnchor.current}
          onClose={cancelMove}
          onConfirm={(publish) => void confirmMove(publish)}
        />
      )}
      {bulkDialog?.kind === 'move' && (
        <BulkMoveDialog
          subjects={bulkDialog.subjects}
          t={t}
          returnFocus={dialogAnchor.current}
          onClose={closeBulkDialog}
          onMove={(to) => void bulkMove(bulkDialog.subjects, to)}
        />
      )}
      {bulkDialog?.kind === 'delete' && (
        <BulkDeleteDialog
          subjects={bulkDialog.subjects}
          busy={bulkBusy}
          t={t}
          returnFocus={dialogAnchor.current}
          onClose={closeBulkDialog}
          onDelete={() => void bulkRemove(bulkDialog.subjects)}
        />
      )}
      {!inSettings && (
        <BulkToolbar
          caps={caps}
          busy={bulkBusy}
          hasToast={toast !== null}
          t={t}
          onPin={(pinned) => void bulkPin(selectedSubjects, pinned)}
          onMove={(anchor) => {
            dialogAnchor.current = anchor;
            openBulkDialog({ kind: 'move', subjects: selectedSubjects });
          }}
          onDelete={(anchor) => {
            dialogAnchor.current = anchor;
            openBulkDialog({ kind: 'delete', subjects: selectedSubjects });
          }}
          onClear={clearSelection}
        />
      )}
      {hasFolders && <MoveSaid />}
      {hasFolders && <DragPill pill={pill} />}
      <ToastBar />
    </section>
  );
}
