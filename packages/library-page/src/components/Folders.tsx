/**
 * The library's folders on the page (with the host's `PageApi.folders`): a folder's card and row, its menu, the path
 * at the top of a folder's page, the dialogs that make, rename, delete and move one, the Move to panel of an artifact's
 * menu, and dragging a card onto a folder. What each view lists, and why a place cannot be chosen, is folders.ts; what
 * the actions do is the store's.
 *
 * Dragging is the browser's own: a card or a folder carries {@link PAGE_MOVE_TYPE} (a token of the drag; what moves is
 * kept here), and an artifact its link too, for another app to take. Nothing lights up until the pointer is 10px from
 * where it started; then what is dragged, and every place it cannot go, fade, and a place it can go is outlined while
 * the pointer is over it. A drop where it cannot go says why; where it is already, nothing. Touch and the keyboard
 * have Move to.
 */
import { FOLDER_DESCRIPTION_MAX, FOLDER_FOLLOWS, FOLDER_INSTRUCTIONS_MAX, folderInstructionsOf, folderName, type FolderFollow, type FolderLimits } from '@openartifactsai/protocol';
import { type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FolderMovePreview } from '@openartifactsai/protocol';
import { accessWords, folderActs, previewWords, type FolderAccess } from '../access.ts';
import { usePageEnv } from '../env.tsx';
import { folderCells, folderIndex, folderLabel, moveOptions, NAME_PROBLEMS, refusalOf, refusalWords, type Cell, type MoveOption, type MoveSubject } from '../folders.ts';
import type { Translate } from '../i18n.ts';
import { PAGE_MOVE_TYPE } from '../import-link.ts';
import type { PageArtifact, PageFolder } from '../library/routes.ts';
import { Icon, ICON, TypeIcon, typeStyle } from '../look.tsx';
import { bulkMoveOptions, type SelectionSubject } from '../selection.ts';
import { usePage } from '../store.ts';
import { since } from '../time.ts';
import { Dialog } from './Dialog.tsx';
import { FolderCrumb } from '../folder-crumb.ts';
import { ItemLink } from '../item-link.ts';
import { sourceName } from '../folder-sharing.ts';
import { contextMenuAnchor, ITEMS, Menu, NewTabItem, SubMenu, type MenuPoint } from './Menu.tsx';

/**
 * A folder's mark: a filled folder. By default it fills the 36px box an artifact's glyph takes (a card's, a row's);
 * in a folder's cells it is as big as an artifact's glyph there (28px).
 */
export function FolderMark({ size = 36 }: { size?: number }) {
  return (
    <span className="oa-folder-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" style={{ display: 'block', width: size, height: size }}>
        <path d="M2.5 6.25A2.25 2.25 0 0 1 4.75 4h4.2c.6 0 1.17.24 1.6.66l1.1 1.1c.42.42 1 .66 1.59.66h6.01a2.25 2.25 0 0 1 2.25 2.25v9.08A2.25 2.25 0 0 1 19.25 20H4.75a2.25 2.25 0 0 1-2.25-2.25Z" fill="currentColor" />
      </svg>
    </span>
  );
}

// ---------- the card's picture ----------

function CellPicture({ cell }: { cell: Cell }) {
  const { api } = usePageEnv();
  const [broken, setBroken] = useState(false);
  if (cell.kind === 'free') return <span className="oa-folder-cell" data-free="" />;
  if (cell.kind === 'more') return <span className="oa-folder-cell" data-more="">+{cell.count}</span>;
  if (cell.kind === 'folder') {
    return (
      <span className="oa-folder-cell" data-kind="folder">
        <FolderMark size={28} />
      </span>
    );
  }
  const { artifact } = cell;
  const url = artifact.thumbnail === null ? null : api.thumbnailUrl(artifact.id, artifact.thumbnail);
  return (
    <span className="oa-folder-cell" data-kind="artifact" style={typeStyle(artifact.type)}>
      {url !== null && !broken ? (
        <img src={url} alt="" draggable={false} loading="lazy" decoding="async" onError={() => setBroken(true)} />
      ) : (
        <span className="oa-folder-cell-glyph">
          <TypeIcon type={artifact.type} size={16} />
        </span>
      )}
    </span>
  );
}

// ---------- dragging ----------

/** Where a drag stands for one place: it can go there (`open`, `over` while the pointer is on it), or it cannot (`shut`). */
type DropState = 'open' | 'over' | 'shut';

/** Element attributes. */
type Attrs = Record<string, unknown>;

export interface MoveDrag {
  /** What is dragged, once the pointer has gone far enough to count. */
  dragging: MoveSubject | null;
  /** A drag of a card or a row is under way, however far it has gone: the page hides its hover buttons. */
  active: boolean;
  /** A card's or a row's attributes that let it be dragged (`link`: an artifact's, for another app to take). */
  source(what: MoveSubject, link?: string): Attrs;
  /** A place's attributes that take a drop: a folder, or the top level (null). */
  target(to: string | null): Attrs;
}

const AWAY_PX = 10;
const keyOf = (to: string | null) => to ?? '';

/**
 * Dragging cards onto folders. `pill`: the element drawn under the pointer, off screen until a drag starts;
 * `onMove`: what a drop does.
 */
export function useMoveDrag({ folders, artifacts, limits, pill, onMove }: {
  folders: readonly PageFolder[];
  artifacts: readonly PageArtifact[];
  limits: FolderLimits;
  pill: { current: HTMLElement | null };
  onMove(what: MoveSubject, to: string | null): void;
}): MoveDrag {
  const [drag, setDrag] = useState<{ what: MoveSubject; away: boolean } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const live = useRef<{ what: MoveSubject; x: number; y: number; away: boolean; token: string } | null>(null);
  const state = useRef({ folders, artifacts, limits, onMove });
  state.current = { folders, artifacts, limits, onMove };

  const end = useCallback(() => {
    live.current = null;
    setDrag(null);
    setOver(null);
  }, []);

  // The pointer's distance from where the drag started, wherever on the page it is.
  useEffect(() => {
    if (drag === null || drag.away) return;
    const moved = (event: DragEvent) => {
      const now = live.current;
      if (now === null || now.away) return;
      if (Math.hypot(event.clientX - now.x, event.clientY - now.y) >= AWAY_PX) {
        now.away = true;
        setDrag({ what: now.what, away: true });
      }
    };
    document.addEventListener('dragover', moved, true);
    return () => document.removeEventListener('dragover', moved, true);
  }, [drag]);

  const refusal = (to: string | null) => {
    const now = live.current;
    if (now === null) return 'here' as const;
    const { folders: f, artifacts: a, limits: l } = state.current;
    return refusalOf(now.what, to, f, a, l);
  };

  return {
    dragging: drag?.away ? drag.what : null,
    active: drag !== null,
    source(what, link) {
      const faded = drag?.away && drag.what.kind === what.kind && drag.what.id === what.id;
      return {
        draggable: true,
        ...(faded ? { 'data-faded': 'true' } : {}),
        onDragStart(event: ReactDragEvent<HTMLElement>) {
          // A drag that starts in a field, or on a button of the card's own, is not this one.
          if ((event.target as HTMLElement).closest?.('input, textarea, .oa-actions, .oa-row-tools, .oa-sel-btn')) return;
          const token = Math.random().toString(36).slice(2);
          const data = event.dataTransfer;
          data.clearData();
          data.setData(PAGE_MOVE_TYPE, token);
          if (link) {
            data.setData('text/uri-list', link);
            data.setData('text/plain', link);
          }
          data.effectAllowed = link ? 'all' : 'move';
          const ghost = pill.current;
          const from = event.currentTarget;
          if (ghost) {
            const icon = ghost.querySelector('.oa-drag-pill-icon');
            const glyph = from.querySelector('.oa-glyph svg, .oa-folder-mark svg');
            if (icon) icon.replaceChildren(...(glyph ? [glyph.cloneNode(true)] : []));
            const name = ghost.querySelector('.oa-drag-pill-name');
            if (name) name.textContent = from.querySelector('.oa-name')?.textContent ?? '';
            ghost.setAttribute('style', from.getAttribute('style') ?? '');
            ghost.dataset.kind = what.kind;
            data.setDragImage(ghost, -12, -4);
          }
          live.current = { what, x: event.clientX, y: event.clientY, away: false, token };
          // After the browser has its picture: changing the page in dragstart can end the drag.
          setTimeout(() => {
            if (live.current?.token === token) setDrag({ what, away: false });
          }, 0);
        },
        onDragEnd: end,
      };
    },
    target(to) {
      const key = keyOf(to);
      let place: DropState | undefined;
      if (drag?.away) {
        const why = refusal(to);
        place = why === 'here' ? undefined : why !== null ? 'shut' : over === key ? 'over' : 'open';
      }
      return {
        ...(place ? { 'data-drop': place } : {}),
        onDragOver(event: ReactDragEvent<HTMLElement>) {
          const now = live.current;
          if (now === null || !event.dataTransfer.types.includes(PAGE_MOVE_TYPE)) return;
          if (!now.away && Math.hypot(event.clientX - now.x, event.clientY - now.y) >= AWAY_PX) {
            now.away = true;
            setDrag({ what: now.what, away: true });
          }
          const why = refusal(to);
          // A place that takes nothing of this kind (a site's role) does not take the drop at all.
          if (!now.away || why === 'here' || why === 'closed') return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          if (why === null && over !== key) setOver(key);
        },
        onDragLeave(event: ReactDragEvent<HTMLElement>) {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setOver((at) => (at === key ? null : at));
        },
        onDrop(event: ReactDragEvent<HTMLElement>) {
          const now = live.current;
          if (now === null || !event.dataTransfer.types.includes(PAGE_MOVE_TYPE) || refusal(to) === 'closed') return;
          event.preventDefault();
          event.stopPropagation();
          const what = now.what;
          end();
          if (now.away) state.current.onMove(what, to);
        },
      };
    },
  };
}

/** The picture under the pointer while a card is dragged: drawn off screen, filled in when a drag starts. */
export function DragPill({ pill }: { pill: { current: HTMLDivElement | null } }) {
  return (
    <div ref={pill} className="oa-drag-pill" aria-hidden="true">
      <span className="oa-drag-pill-icon" />
      <span className="oa-drag-pill-name" />
    </div>
  );
}

// ---------- the card and the row ----------

export interface FolderItemProps {
  folder: PageFolder;
  /** The time it sorts by ({@link folderTimes}). */
  at: string;
  /** The folder it is in, said before the time (in a search). */
  place?: string;
  /** Said in place of the time: whose folder it is, when it is someone else's ({@link folderStatus}). */
  status?: string;
  /** Its mark: Shared, or Only you ({@link folderAccess}); none where the library does not say. */
  access?: FolderAccess | null;
  now: number;
  t: Translate;
  menuOpen: boolean;
  onOpen(folder: PageFolder): void;
  onMenu(folder: PageFolder, anchor: HTMLElement, point?: MenuPoint): void;
  drag: MoveDrag;
  selected?: boolean;
  onSelect?(event: ReactMouseEvent<HTMLElement>): void;
  onToggleSelect?(): void;
  /** Its address for a browser tab (the host's `newTabLink`): the card is a real link to it. None: a button. */
  href?: string | null;
}

function folderMeta({ at, place, status, now, t }: Pick<FolderItemProps, 'at' | 'place' | 'status' | 'now' | 't'>): string {
  return [place, status || since(at, now, t)].filter(Boolean).join(' · ');
}

/**
 * A folder's mark on its card or row: a people icon for Shared, words for a screen reader only for Only you. None for
 * a folder that says whose it is (its `status`).
 */
function AccessMark({ access, status, t }: { access: FolderAccess | null | undefined; status?: string | undefined; t: Translate }) {
  if (!access || status) return null;
  const words = accessWords(access, t);
  if (access === 'private') {
    return (
      <span className="oa-sr" data-access={access}>
        {`, ${words}`}
      </span>
    );
  }
  return (
    <span className="oa-folder-access" data-access={access} title={words} aria-label={words} role="img">
      <Icon d={ICON.people} size={14} />
    </span>
  );
}

/** A folder's mark beside its name: Shared or Only you, in words (the folder's page, Move to). */
export function AccessBadge({ access, t }: { access: FolderAccess | null; t: Translate }) {
  if (!access) return null;
  return (
    <span className="oa-access-badge" data-access={access}>
      {access === 'shared' && <Icon d={ICON.people} size={12} />}
      {accessWords(access, t)}
    </span>
  );
}

/** What a screen reader hears for a folder's card. */
const folderAria = (folder: PageFolder, place: string | undefined, t: Translate) =>
  place ? t('folder.labelIn', { name: folderLabel(folder, t), place }) : t('folder.label', { name: folderLabel(folder, t) });

export function FolderCard(props: FolderItemProps & { cells: Cell[] }) {
  const { folder, place, t, menuOpen, onOpen, onMenu, drag, cells, selected = false, onSelect, onToggleSelect, href } = props;
  const name = folderLabel(folder, t);
  return (
    <li
      className="oa-item"
      data-folder-card={folder.id}
      data-menu={menuOpen}
      data-selected={selected ? 'true' : undefined}
      aria-selected={selected ? 'true' : undefined}
      {...(folder.can.includes('move') ? drag.source({ kind: 'folder', id: folder.id }) : {})}
      {...drag.target(folder.id)}
      onContextMenu={(event) => onMenu(folder, ...contextMenuAnchor(event))}
    >
      <ItemLink
        href={href}
        className="oa-card oa-folder-card"
        aria-label={folderAria(folder, place, t)}
        disabled={false}
        onOpen={() => onOpen(folder)}
        {...(onSelect ? { onSelect } : {})}
      >
        <span className="oa-folder-cells" aria-hidden="true">
          {cells.map((cell, i) => (
            <CellPicture key={i} cell={cell} />
          ))}
        </span>
        <span className="oa-info">
          <FolderMark />
          <span className="oa-text">
            <span className="oa-name">{name}</span>
            <span className="oa-meta">
              {folderMeta(props)}
              <AccessMark access={props.access} status={props.status} t={t} />
            </span>
          </span>
        </span>
      </ItemLink>
      {onToggleSelect && (
        <button
          type="button"
          className="oa-sel-btn"
          aria-label={t('select.item', { name })}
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
        <FolderMoreButton folder={folder} t={t} menuOpen={menuOpen} onMenu={onMenu} />
        {folder.pinned && <FolderPinned t={t} />}
      </div>
    </li>
  );
}

export function FolderRow(props: FolderItemProps) {
  const { folder, place, t, menuOpen, onOpen, onMenu, drag, selected = false, onSelect, onToggleSelect, href } = props;
  const name = folderLabel(folder, t);
  return (
    <li
      className="oa-item"
      data-folder-card={folder.id}
      data-menu={menuOpen}
      data-selected={selected ? 'true' : undefined}
      aria-selected={selected ? 'true' : undefined}
      {...(folder.can.includes('move') ? drag.source({ kind: 'folder', id: folder.id }) : {})}
      {...drag.target(folder.id)}
      onContextMenu={(event) => onMenu(folder, ...contextMenuAnchor(event))}
    >
      <ItemLink
        href={href}
        className="oa-row"
        aria-label={folderAria(folder, place, t)}
        disabled={false}
        onOpen={() => onOpen(folder)}
        {...(onSelect ? { onSelect } : {})}
      >
        <FolderMark />
        <span className="oa-name">{name}</span>
        <span className="oa-meta">
          {folderMeta(props)}
          <AccessMark access={props.access} status={props.status} t={t} />
        </span>
      </ItemLink>
      <div className="oa-row-tools">
        {onToggleSelect && (
          <button
            type="button"
            className="oa-sel-btn"
            aria-label={t('select.item', { name })}
            aria-pressed={selected}
            onClick={(event) => {
              event.stopPropagation();
              onToggleSelect();
            }}
          >
            <Icon d={ICON.tick} size={12} />
          </button>
        )}
        {folder.pinned && <FolderPinned t={t} />}
        <FolderMoreButton folder={folder} t={t} menuOpen={menuOpen} onMenu={onMenu} extra="oa-act-more" />
      </div>
    </li>
  );
}

function FolderPinned({ t }: { t: Translate }) {
  return (
    <span className="oa-act" data-on="true" data-static="" title={t('filter.pinned')} aria-label={t('filter.pinned')}>
      <Icon d={ICON.pin} />
    </span>
  );
}

function FolderMoreButton({ folder, t, menuOpen, onMenu, extra }: { folder: PageFolder; t: Translate; menuOpen: boolean; onMenu: FolderItemProps['onMenu']; extra?: string }) {
  return (
    <button
      type="button"
      className={`oa-act ${extra ?? ''}`}
      aria-label={t('folder.moreOptions', { name: folderLabel(folder, t) })}
      title={t('action.more')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={(event) => onMenu(folder, event.currentTarget)}
    >
      <Icon d={ICON.more} />
    </button>
  );
}

// ---------- the folder's menu ----------

export type FolderAct = 'pin' | 'rename' | 'describe' | 'instruct' | 'move' | 'share' | 'copy' | 'paste' | 'delete';

/**
 * A folder's menu: pin, rename, its description, move, share (the host's dialog, or the
 * folder's sharing on this computer), copy its link (when the host has one), paste a copied artifact, what it does with its source's new
 * artifacts (a folder of a project or a session, on this computer), delete. What the folder's `can` does not allow is
 * left out ({@link folderActs}); pinning is the person's own, always there.
 */
export function FolderMenu({ anchor, point, folder, t, pinToSidebar, links, share, local = false, pasteLabel, newTabHref, onClose, act, onFollow }: {
  anchor: HTMLElement;
  point?: MenuPoint;
  folder: PageFolder;
  t: Translate;
  pinToSidebar: boolean;
  links: boolean;
  /** The host shares folders ({@link PageHost.shareFolder}), or the page does (this computer's library). */
  share: boolean;
  /** This computer's library: a folder of a source says what it does with its new artifacts. (A description is anyone's who may rename it.) */
  local?: boolean;
  /** Non-empty label for Paste when an artifact is copied and the folder accepts artifacts. */
  pasteLabel?: string | null;
  /** The folder's own address, where the host has one a browser tab can open. */
  newTabHref?: string | null;
  onClose(): void;
  act(what: FolderAct): void;
  onFollow?(follow: FolderFollow): void;
}) {
  const acts = folderActs(folder, { share, links });
  const [open, setOpen] = useState<string | null>(null);
  const follow = folder.follow ?? 'suggest';
  const pin = folder.pinned ? (pinToSidebar ? 'folder.unpinSidebar' : 'action.unpin') : pinToSidebar ? 'folder.pinSidebar' : 'action.pin';
  const item = (what: FolderAct, icon: ReactNode | string, label: string, opts: { dialog?: boolean; danger?: boolean; testId?: string } = {}) => (
    <button
      type="button"
      className="oa-menu-item"
      role="menuitem"
      data-act={what}
      {...(opts.testId ? { 'data-testid': opts.testId } : {})}
      {...(opts.dialog ? { 'aria-haspopup': 'dialog' as const } : {})}
      {...(opts.danger ? { 'data-danger': 'true' } : {})}
      onClick={() => act(what)}
    >
      <Icon d={icon} />
      <span className="oa-menu-label">{label}</span>
    </button>
  );
  return (
    <Menu anchor={anchor} point={point} label={t('folder.moreOptions', { name: folderLabel(folder, t) })} onClose={onClose}>
      {newTabHref && <NewTabItem href={newTabHref} label={t('action.openNewTab')} anchor={anchor} onClose={onClose} />}
      {item('pin', ICON.pin, t(pin))}
      {acts.rename && item('rename', ICON.rename, t('action.rename'), { dialog: true })}
      {acts.rename && item('describe', ICON.info, t('fs.describe'), { dialog: true })}
      {acts.rename && !folder.owner && item('instruct', ICON.info, t('fs.instruct'), { dialog: true })}
      {acts.move && item('move', ICON.moveTo, t('folder.moveToDialog'), { dialog: true })}
      {acts.share && item('share', ICON.share, local ? t('fs.openSharing') : t('action.share'), { dialog: true })}
      {acts.copy && item('copy', ICON.link, t('action.copy'))}
      {pasteLabel && acts.addArtifact && item('paste', ICON.paste, pasteLabel, { testId: 'folder-paste' })}
      {local && folder.source && onFollow && acts.rename && (
        <SubMenu id="follow" label={t('fs.follow', { source: sourceName(folder.source, t) })} value={t(`fs.follow.${follow}`)} open={open} setOpen={setOpen} icon={ICON.refresh} testId="folder-follow" panelClass="oa-fs-follow-menu">
          {FOLDER_FOLLOWS.map((choice) => (
            <button
              key={choice}
              type="button"
              className="oa-menu-item"
              role="menuitemradio"
              aria-checked={choice === follow}
              data-follow={choice}
              onClick={() => {
                onClose();
                onFollow(choice);
              }}
            >
              <span className="oa-menu-label">
                {t(`fs.follow.${choice}`)}
                <span className="oa-fs-menu-about">{t(`fs.follow.${choice}About`)}</span>
              </span>
              {choice === follow && (
                <span className="oa-tick">
                  <Icon d={ICON.tick} />
                </span>
              )}
            </button>
          ))}
        </SubMenu>
      )}
      {acts.delete && <div className="oa-menu-rule" role="separator" />}
      {acts.delete && item('delete', ICON.trash, t('folder.delete'), { dialog: true, danger: true })}
    </Menu>
  );
}

// ---------- the path at the top of a folder's page ----------

/**
 * `Artifacts / ancestors… / current ▾`: the ancestors and Artifacts go there (and take a drop: Artifacts is the top
 * level), the current one opens its menu. When the row has no room, the ancestors fold into one "…" button.
 */
export function FolderPath({ folder, path, t, drag, menuOpen, onGo, onMenu, hrefFor }: {
  folder: PageFolder;
  path: readonly PageFolder[];
  t: Translate;
  drag: MoveDrag;
  menuOpen: boolean;
  onGo(id: string | null): void;
  onMenu(folder: PageFolder, anchor: HTMLElement, point?: MenuPoint): void;
  hrefFor?(id: string): string | null;
}) {
  const nav = useRef<HTMLElement>(null);
  const [folded, setFolded] = useState(false);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const ids = path.map((f) => f.id).join('/');
  useLayoutEffect(() => setFolded(false), [ids, folder.name]);
  // Measured with every ancestor shown: folded when they do not fit, unfolded again when the room changes.
  useLayoutEffect(() => {
    const node = nav.current;
    if (node && !folded && path.length > 0 && node.scrollWidth > node.clientWidth + 1) setFolded(true);
  });
  useEffect(() => {
    const node = nav.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      setFolded(path.length > 0 && node.scrollWidth > width + 1);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [path.length]);
  const crumb = (id: string | null, label: string) => (
    <li key={id ?? ''} className="oa-crumb" {...drag.target(id)}>
      <FolderCrumb id={id} label={label} href={id === null ? null : (hrefFor?.(id) ?? null)} onGo={onGo} />
    </li>
  );
  const slash = (key: string) => (
    <li key={key} className="oa-crumb-slash" aria-hidden="true">
      /
    </li>
  );
  return (
    <nav ref={nav} className="oa-path" aria-label={t('folder.path')} data-folded={folded}>
      <ol>
        {crumb(null, t('folder.root'))}
        {slash('s0')}
        {folded ? (
          <>
            <li className="oa-crumb">
              <button type="button" className="oa-crumb-link" aria-label={t('folder.moreFolders')} aria-haspopup="menu" aria-expanded={more !== null} onClick={(event) => setMore(more ? null : event.currentTarget)}>
                <Icon d={ICON.more} />
              </button>
            </li>
            {slash('s1')}
          </>
        ) : (
          path.flatMap((f) => [crumb(f.id, folderLabel(f, t)), slash(`s-${f.id}`)])
        )}
        <li className="oa-crumb" data-current="">
          <button
            type="button"
            className="oa-crumb-link"
            aria-current="page"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t('folder.moreOptions', { name: folderLabel(folder, t) })}
            data-testid="folder-path-current"
            onClick={(event) => onMenu(folder, event.currentTarget)}
          >
            <span className="oa-crumb-name">{folderLabel(folder, t)}</span>
            <Icon d={ICON.caret} size={14} />
          </button>
        </li>
      </ol>
      {more !== null && (
        <Menu anchor={more} label={t('folder.moreFolders')} onClose={() => setMore(null)}>
          {path.map((f) => (
            <ItemLink
              key={f.id}
              href={hrefFor?.(f.id)}
              disabled={false}
              className="oa-menu-item"
              role="menuitem"
              onOpen={() => {
                setMore(null);
                onGo(f.id);
              }}
            >
              <Icon d={ICON.folder} />
              <span className="oa-menu-label">{folderLabel(f, t)}</span>
            </ItemLink>
          ))}
        </Menu>
      )}
    </nav>
  );
}

// ---------- Move to ----------

const optionStyle = (option: MoveOption, searching: boolean): CSSProperties | undefined =>
  searching || option.level <= 1 ? undefined : ({ '--oa-level': option.level - 1 } as CSSProperties);

function OptionText({ option, searching, t }: { option: MoveOption; searching: boolean; t: Translate }) {
  // Someone else's folder says whose it is (at the top of its tree, or anywhere in a search).
  const by = option.group === 'theirs' && option.owner && (searching || option.level <= 1) ? t('folder.by', { name: option.owner }) : '';
  const where = searching && option.path.length > 0 ? t('folder.inPath', { path: option.path.join(' / ') }) : '';
  return (
    <>
      <span className="oa-move-text">
        <span className="oa-menu-label">{option.id === null ? option.name : folderLabel({ name: option.name }, t)}</span>
        {(by || where) && <span className="oa-move-path">{[by, where].filter(Boolean).join(', ')}</span>}
        {option.id === null && <span className="oa-move-path">{t('folder.noFolderAbout')}</span>}
      </span>
      {option.access && (
        <span className="oa-move-access" data-access={option.access}>
          {accessWords(option.access, t)}
        </span>
      )}
    </>
  );
}

/** The heading of the folders shared with the person, in Move to (a site's library only). */
function SharedGroupHead({ t, rule }: { t: Translate; rule: boolean }) {
  return (
    <>
      {rule && <div className="oa-menu-rule" role="separator" />}
      <div className="oa-move-group" role="presentation" data-testid="move-shared-group">
        {t('folder.sharedGroup')}
      </div>
    </>
  );
}

/** The options with the heading of the folders shared with the person before the first of them. */
function withGroups<T>(options: readonly MoveOption[], draw: (option: MoveOption, i: number) => T, head: (rule: boolean) => T): T[] {
  const out: T[] = [];
  options.forEach((option, i) => {
    if (option.group === 'theirs' && (i === 0 || options[i - 1]!.group !== 'theirs')) out.push(head(i > 0));
    out.push(draw(option, i));
  });
  return out;
}

/**
 * The Move to panel of an artifact's menu: a search (when there is more than one folder), No folder, the folders as a
 * tree, and New folder. The place it is in now is ticked; a place it cannot go is off, saying why. Enter in a search
 * that matches nothing makes a folder of that name and moves it there.
 */
export function MovePanel({ what, t, onMove, onNew }: { what: MoveSubject; t: Translate; onMove(to: string | null): void; onNew(name: string): void }) {
  const folders = usePage((s) => s.folders);
  const artifacts = usePage((s) => s.artifacts);
  const limits = usePage((s) => s.limits);
  const [query, setQuery] = useState('');
  const locale = t('time.locale');
  const options = useMemo(() => moveOptions(what, folders, artifacts, limits, { query, noFolder: t('folder.noFolder'), locale }), [what, folders, artifacts, limits, query, t, locale]);
  const searching = query.trim() !== '';
  const noFolder = options.find((o) => o.id === null);
  const rest = options.filter((o) => o.id !== null);
  const item = (option: MoveOption) => {
    const why = option.refusal === null ? '' : refusalWords(option.refusal, t, limits, option.id === null);
    return (
      <button
        key={option.id ?? ''}
        type="button"
        className="oa-menu-item oa-move-item"
        role="menuitemradio"
        aria-checked={option.refusal === 'here'}
        aria-disabled={option.refusal !== null}
        {...(why ? { title: why, 'aria-description': why } : {})}
        data-folder-id={option.id ?? ''}
        style={optionStyle(option, searching)}
        onClick={() => option.refusal === null && onMove(option.id)}
      >
        <OptionText option={option} searching={searching} t={t} />
        {option.refusal === 'here' && (
          <span className="oa-tick">
            <Icon d={ICON.tick} />
          </span>
        )}
      </button>
    );
  };
  return (
    <>
      {folders.length > 1 && (
        <div className="oa-move-search">
          <input
            type="search"
            value={query}
            placeholder={t('folder.searchCreate')}
            aria-label={t('folder.searchCreate')}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.closest('[role=menu]')?.querySelector<HTMLElement>(ITEMS)?.focus();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                if (searching && options.length === 0) onNew(query.trim());
              } else if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
            }}
          />
        </div>
      )}
      {noFolder && item(noFolder)}
      {noFolder && rest.length > 0 && <div className="oa-menu-rule" role="separator" />}
      <div className="oa-move-list">{withGroups(rest, item, (rule) => <SharedGroupHead key="theirs" t={t} rule={rule} />)}</div>
      {options.length === 0 && <p className="oa-move-none">{searching ? t('folder.noMatchingFolders') : t('folder.noFolders')}</p>}
      <div className="oa-menu-rule" role="separator" />
      <button type="button" className="oa-menu-item" role="menuitem" aria-haspopup="dialog" data-testid="move-new-folder" onClick={() => onNew(query.trim())}>
        <Icon d={ICON.folderPlus} />
        <span className="oa-menu-label">{t('folder.newFolder')}</span>
      </button>
    </>
  );
}

function MovePickerDialog({
  title,
  subtitle,
  optionsForQuery,
  t,
  returnFocus,
  onClose,
  onMove,
}: {
  title: string;
  subtitle: string;
  optionsForQuery(query: string): MoveOption[];
  t: Translate;
  returnFocus: HTMLElement | null;
  onClose(): void;
  onMove(to: string | null): void;
}) {
  const limits = usePage((s) => s.limits);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const options = optionsForQuery(query);
  const searching = query.trim() !== '';
  const reason = (option: MoveOption) => (option.refusal === null ? '' : refusalWords(option.refusal, t, limits, option.id === null));
  const choose = (option: MoveOption) => {
    if (option.refusal !== null) return setError(reason(option));
    setChosen(option.id);
    setError('');
  };
  const optionId = (i: number) => `${id}-o${i}`;
  return (
    <Dialog label={title} onClose={onClose} returnFocus={returnFocus} testId="folder-move-dialog">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen === undefined) {
            setError(t('folder.chooseFirst'));
            input.current?.focus();
            return;
          }
          onMove(chosen);
        }}
      >
        <h2>{title}</h2>
        <p>{subtitle}</p>
        <label className="oa-field-label" htmlFor={`${id}-input`}>
          {t('folder.moveTo')}
        </label>
        <input
          ref={input}
          id={`${id}-input`}
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          {...(active >= 0 && active < options.length ? { 'aria-activedescendant': optionId(active) } : {})}
          {...(error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})}
          value={query}
          placeholder={chosen === undefined ? t('folder.choosePlace') : t('folder.searchFolders')}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(-1);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (options.length === 0) return;
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setActive((at) => (at + step + options.length) % options.length);
            } else if (event.key === 'Enter' && active >= 0 && options[active]) {
              const option = options[active]!;
              if (option.id !== chosen) {
                event.preventDefault();
                choose(option);
              }
            }
          }}
        />
        <div className="oa-move-box" role="listbox" id={`${id}-list`} aria-label={t('folder.moveTo')}>
          {withGroups(options, (option, i) => {
            const why = reason(option);
            return (
              <div
                key={option.id ?? ''}
                id={optionId(i)}
                role="option"
                className="oa-move-option"
                aria-selected={chosen === option.id}
                aria-disabled={option.refusal !== null}
                {...(why ? { title: why, 'aria-description': why } : {})}
                data-folder-id={option.id ?? ''}
                data-active={i === active}
                style={optionStyle(option, searching)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  setActive(i);
                  choose(option);
                }}
              >
                <OptionText option={option} searching={searching} t={t} />
                {chosen === option.id && (
                  <span className="oa-tick">
                    <Icon d={ICON.tick} />
                  </span>
                )}
              </div>
            );
          }, (rule) => <SharedGroupHead key="theirs" t={t} rule={rule} />)}
          {options.length === 0 && <p className="oa-move-none">{t('folder.noMatchingFolders')}</p>}
        </div>
        {error && (
          <p id={`${id}-error`} className="oa-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true">
            {t('folder.move')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Move to as a dialog: a folder's Move to…, and an artifact's on a narrow page. */
export function MoveDialog({ what, t, returnFocus, onClose, onMove }: { what: MoveSubject; t: Translate; returnFocus: HTMLElement | null; onClose(): void; onMove(to: string | null): void }) {
  const folders = usePage((s) => s.folders);
  const artifacts = usePage((s) => s.artifacts);
  const limits = usePage((s) => s.limits);
  const locale = t('time.locale');
  const index = folderIndex(folders);
  const name = what.kind === 'folder' ? folderLabel(index.byId.get(what.id), t) : (artifacts.find((a) => a.id === what.id)?.title ?? '');
  const now = what.kind === 'folder' ? index.parentOf(what.id) : (() => {
    const artifact = artifacts.find((a) => a.id === what.id);
    return artifact ? index.folderOf(artifact) : null;
  })();
  const optionsForQuery = useCallback(
    (query: string) => moveOptions(what, folders, artifacts, limits, { query, noFolder: t('folder.noFolder'), locale }),
    [what, folders, artifacts, limits, t, locale],
  );
  return (
    <MovePickerDialog
      title={t('folder.moveTitle', { name })}
      subtitle={now === null ? t('folder.nowTop') : t('folder.nowIn', { name: folderLabel(index.byId.get(now), t) })}
      optionsForQuery={optionsForQuery}
      t={t}
      returnFocus={returnFocus}
      onClose={onClose}
      onMove={onMove}
    />
  );
}

/** Bulk Move to… dialog for multi-item selection. */
export function BulkMoveDialog({ subjects, t, returnFocus, onClose, onMove }: { subjects: readonly SelectionSubject[]; t: Translate; returnFocus: HTMLElement | null; onClose(): void; onMove(to: string | null): void }) {
  const folders = usePage((s) => s.folders);
  const artifacts = usePage((s) => s.artifacts);
  const limits = usePage((s) => s.limits);
  const locale = t('time.locale');
  const count = String(subjects.length);
  const optionsForQuery = useCallback(
    (query: string) => bulkMoveOptions(subjects, folders, artifacts, limits, { query, noFolder: t('folder.noFolder'), locale }),
    [subjects, folders, artifacts, limits, t, locale],
  );
  return (
    <MovePickerDialog
      title={t(subjects.length === 1 ? 'bulk.moveTitleOne' : 'bulk.moveTitle', { count })}
      subtitle={t(subjects.length === 1 ? 'bulk.moveSubtitleOne' : 'bulk.moveSubtitle', { count })}
      optionsForQuery={optionsForQuery}
      t={t}
      returnFocus={returnFocus}
      onClose={onClose}
      onMove={onMove}
    />
  );
}

// ---------- making, renaming and deleting ----------

/** New folder and Rename folder: one field, its problem under it, Create (or Create and move, or Rename). */
export function FolderNameDialog({ t, title, initial, submit, busyWord, returnFocus, onClose, onSubmit }: {
  t: Translate;
  title: string;
  initial: string;
  submit: string;
  busyWord: string;
  returnFocus: HTMLElement | null;
  onClose(): void;
  /** Answers what went wrong, or null when it is done (the store closes the dialog). */
  onSubmit(name: string): Promise<string | null>;
}) {
  const limits = usePage((s) => s.limits);
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <Dialog label={title} onClose={() => !busy && onClose()} returnFocus={returnFocus} testId="folder-name-dialog">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const checked = folderName(name);
          if ('problem' in checked) {
            setError(t(NAME_PROBLEMS[checked.problem], { max: String(limits.name) }));
            input.current?.focus();
            return;
          }
          setBusy(true);
          void onSubmit(checked.name).then((problem) => {
            setBusy(false);
            if (problem !== null) {
              setError(problem);
              requestAnimationFrame(() => input.current?.focus());
            }
          });
        }}
      >
        <h2>{title}</h2>
        <label className="oa-field-label" htmlFor={`${id}-name`}>
          {t('folder.name')}
        </label>
        <input
          ref={input}
          id={`${id}-name`}
          value={name}
          autoComplete="off"
          dir="auto"
          disabled={busy}
          {...(error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
          }}
          onChange={(event) => {
            setName(event.target.value);
            setError('');
          }}
        />
        {error && (
          <p id={`${id}-error`} className="oa-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" disabled={busy} onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true" disabled={busy}>
            {busy ? busyWord : submit}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * A folder's description, or its instructions for agents (`what`): plain text, checked as the daemon does, Save.
 */
export function FolderDescribeDialog({ folder, what = 'description', t, returnFocus, onClose, onSave }: {
  folder: PageFolder;
  what?: 'description' | 'instructions';
  t: Translate;
  returnFocus: HTMLElement | null;
  onClose(): void;
  /** Answers what went wrong, or null when it is saved (the store closes the dialog). `opened`: what the text began from. */
  onSave(text: string, opened: PageFolder): Promise<string | null>;
}) {
  // The list can change under an open dialog: what was typed here answers the folder as it was then.
  const [opened] = useState(folder);
  const [text, setText] = useState(folder[what] ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const instruct = what === 'instructions';
  const act = instruct ? 'folder-instruct' : 'folder-describe';
  const title = t(instruct ? 'fs.instructTitle' : 'fs.describeTitle', { name: folderLabel(folder, t) });
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <Dialog label={title} onClose={() => !busy && onClose()} returnFocus={returnFocus} testId={`${act}-dialog`}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          void onSave(text, opened).then((problem) => {
            setBusy(false);
            if (problem !== null) {
              setError(problem);
              requestAnimationFrame(() => field.current?.focus());
            }
          });
        }}
      >
        <h2>{title}</h2>
        <label className="oa-field-label" htmlFor={`${id}-text`}>
          {t(instruct ? 'fs.instructLabel' : 'fs.describeLabel')}
        </label>
        <textarea
          ref={field}
          id={`${id}-text`}
          className="oa-fs-textarea"
          value={text}
          dir="auto"
          maxLength={(instruct ? FOLDER_INSTRUCTIONS_MAX : FOLDER_DESCRIPTION_MAX) * 2}
          disabled={busy}
          data-testid={`${act}-field`}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
          {...(error ? { 'aria-invalid': true } : {})}
          onChange={(event) => {
            setText(event.target.value);
            setError('');
          }}
        />
        <p id={`${id}-hint`} className="oa-fs-hint">
          {t(instruct ? 'fs.instructHint' : 'fs.describeHint')}
        </p>
        {error && (
          <p id={`${id}-error`} className="oa-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" disabled={busy} onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true" data-testid={`${act}-save`} disabled={busy}>
            {t('fs.describeSave')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asks before a folder is deleted, saying where what it holds goes. Cancel has the keyboard. */
export function FolderDeleteDialog({ folder, full, blocked = false, parent, t, returnFocus, onClose, onDelete, onSharing }: {
  folder: PageFolder;
  full: boolean;
  /** This computer's library: it, or a folder in it, is shared to a site, so it is not deleted until that stops. */
  blocked?: boolean;
  /** Opens the folder's sharing (with `blocked`). */
  onSharing?(): void;
  /** The folder it is in (what it holds goes there); undefined at the top level. */
  parent: PageFolder | undefined;
  t: Translate;
  returnFocus: HTMLElement | null;
  onClose(): void;
  onDelete(): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (blocked) {
    const name = folderLabel(folder, t);
    const title = t('fs.deleteSharedTitle', { name });
    return (
      <Dialog label={title} onClose={onClose} returnFocus={returnFocus} testId="folder-delete-dialog">
        <h2>{title}</h2>
        <p data-testid="folder-delete-shared">{t('fs.deleteShared', { name })}</p>
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={onClose}>
            {t('dialog.close')}
          </button>
          {onSharing && folder.shares && Object.keys(folder.shares).length > 0 && (
            <button type="button" className="oa-btn" data-primary="true" data-testid="folder-delete-sharing" onClick={onSharing}>
              {t('fs.openSharing')}
            </button>
          )}
        </div>
      </Dialog>
    );
  }
  const title = t('folder.deleteTitle', { name: folderLabel(folder, t) });
  return (
    <Dialog label={title} onClose={() => !busy && onClose()} returnFocus={returnFocus} testId="folder-delete-dialog">
      <h2>{title}</h2>
      <p>{!full ? t('folder.deleteBody') : parent ? t('folder.deleteUp', { parent: folderLabel(parent, t) }) : t('folder.deleteTop')}</p>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" disabled={busy} onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button
          type="button"
          className="oa-btn"
          data-danger="true"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onDelete().finally(() => setBusy(false));
          }}
        >
          {busy ? t('folder.deleting') : t('folder.deleteConfirm')}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Asks before a move changes who can open what moves (the library answered `move_preview_required`): on a site's
 * library who gains and who loses access, on this computer's the sites it is shared to or taken off, from the preview
 * ({@link previewWords}). Cancel has the keyboard; the move button sends it again with the preview's digest. When
 * something joins a shared folder on this computer, Move and share sends it now and Move only leaves it to wait.
 */
export function MoveConfirmDialog({ kind, what, preview, stale, busy, t, returnFocus, onClose, onConfirm }: {
  kind: 'artifact' | 'folder';
  /** The name of what moves. */
  what: string;
  preview: FolderMovePreview;
  stale: boolean;
  busy: boolean;
  t: Translate;
  returnFocus: HTMLElement | null;
  onClose(): void;
  /** `publish`: this computer's library, Move and share (true) or Move only (false); undefined with one button. */
  onConfirm(publish?: boolean): void;
}) {
  const words = previewWords(preview, kind, what, t, stale);
  return (
    <Dialog label={words.title} onClose={() => !busy && onClose()} returnFocus={returnFocus} testId="folder-move-confirm">
      <h2>{words.title}</h2>
      {words.body.map((line, i) => (
        <p key={i} {...(stale && i === 0 ? { role: 'alert' } : {})}>
          {line}
        </p>
      ))}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" disabled={busy} data-testid="move-cancel" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        {words.only !== undefined && (
          <button type="button" className="oa-btn" disabled={busy} data-testid="move-only" onClick={() => onConfirm(false)}>
            {words.only}
          </button>
        )}
        <button type="button" className="oa-btn" data-primary="true" disabled={busy} data-testid="move-confirm" onClick={() => onConfirm(words.only !== undefined ? true : undefined)}>
          {words.confirm}
        </button>
      </div>
    </Dialog>
  );
}

/** What a move did, said to a screen reader (`role=status`), not shown. */
export function MoveSaid() {
  const said = usePage((s) => s.said);
  return (
    <p className="oa-sr" role="status" aria-live="polite" data-testid="folder-result-said">
      {said}
    </p>
  );
}

/** On a folder's page: the instructions that apply in it, closed to one line; from a folder above, its name is said. */
export function FolderInstructions({ folder, folders, t }: { folder: PageFolder; folders: readonly PageFolder[]; t: Translate }) {
  const applied = folderInstructionsOf(folders, folder.id);
  if (!applied) return null;
  return (
    <details className="oa-fs-instructions" data-testid="folder-instructions">
      <summary>{applied.inherited ? t('fs.instructFrom', { name: applied.folder.name }) : t('fs.instructLabel')}</summary>
      <p dir="auto">{applied.text}</p>
    </details>
  );
}
