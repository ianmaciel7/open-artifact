/**
 * The canvas context menu (right-click): edit actions for the selected
 * elements, artboards or notes, with their shortcuts.
 */

import { ContextMenu } from '@base-ui/react/context-menu';
import { createContext, useContext, useMemo, useState, type ReactElement } from 'react';
import { cn, toast } from '@openartifactsai/ui';
import { boardReviewState, boardsOnPage, notesOnPage, pageOf, readDesignSections, sectionOfBoard, unlockedObjects } from '@openartifactsai/design-core';
import { reviewMenu } from '../lib/board-review.ts';
import { useDocument } from '../state/document.ts';
import { useView, type Selection } from '../state/view.ts';
import {
  addNote,
  viewportCenter,
  deleteSelection,
  detachSelection,
  detachSelectionRefusal,
  duplicateSelection,
  flipSelection,
  groupSelectedNotes,
  noteGroupingFor,
  renameBoardOnCanvas,
  selectAllSiblings,
  selectionIsPositioned,
  tryEdit,
  wrapSelection,
  setArtboardReview,
} from '../services/commands.ts';
import { canPasteHere, copyToSystem, menuPasteRefusal, pasteFromSystem, pasteHere, pasteIntoLocked } from '../services/clipboard.ts';
import { addCanvasSection, removeCanvasSectionMembership } from '../services/sections.ts';
import { toggleSelectionLock, useDeleteLockedWhy, useSelectionLock } from '../services/locks.ts';
import { LOCKED_REASON, UNLOCKABLE_REASON } from '../lib/locks.ts';
import { canCaptureSelection, canCopyAs, copyAs } from '../services/capture.ts';
import { exportSvg } from '../services/export.ts';
import { mayExportHere } from '@openartifactsai/editor-kit';
import { armScale } from '../services/scale.ts';
import { swapSelectionPaint } from '../services/paint.ts';
import { copyProperties, copyPropertiesRefusal, pasteProperties, pastePropertiesRefusal } from '../services/properties.ts';
import { announce, writeClipboardText } from '@openartifactsai/editor-kit';
import { AUTHORED_LINK_ATTRIBUTE, authoredLinkId, canAssignAuthoredLinkId } from '../lib/authored-links.ts';
import { addressOf } from '../lib/ops.ts';
import { authoredSelection } from '../services/page-link.ts';
import { placeFromHash } from '../lib/place-link.ts';
import { session } from '../services/session.ts';
import { AddSectionMembers, SectionSettings } from './SectionSettings.tsx';
import { StackingItems } from './StackingItems.tsx';
import { ChromeMenuItem, ChromeMenuSeparator, menuFit, POPUP } from '@openartifactsai/editor-kit/react';
import { groupSelection, ungroupSelection } from '../services/structure.ts';
import { resolveElement } from '@openartifactsai/dc';
import { templateOf } from '../services/agent.ts';
import { describeElement } from '../lib/outline.ts';

/** Why a piece's Rename is off. */
const LOOSE_PIECE_RENAME = 'A loose piece shows no title on the canvas. Rename it in Layers.';

const SectionMenuContext = createContext<(id: string) => void>(() => {});
export const useOpenSectionSettings = () => useContext(SectionMenuContext);

/** Wraps the canvas root, which becomes the menu's trigger. */
export function CanvasMenu({ children }: { children: ReactElement<Record<string, unknown>> }) {
  const [sectionTarget, setSectionTarget] = useState<string | null>(null);
  const [addingBoards, setAddingBoards] = useState<readonly string[] | null>(null);
  return (
    <SectionMenuContext.Provider value={setSectionTarget}>
    <ContextMenu.Root>
      <ContextMenu.Trigger render={children} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-[1000]">
          <MenuPopup openSections={() => setSectionTarget('')} addToSection={setAddingBoards} />
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
    {sectionTarget !== null ? <SectionSettings sectionId={sectionTarget} onClose={() => setSectionTarget(null)} /> : null}
    {addingBoards ? <AddSectionMembers boards={addingBoards} onClose={() => setAddingBoards(null)} /> : null}
    </SectionMenuContext.Provider>
  );
}

type SectionActions = { openSections: () => void; addToSection: (paths: readonly string[]) => void };
function MenuPopup({ openSections, addToSection }: SectionActions) {
  const selection = useView((s) => s.selection);
  // Read when it opens: the layer names come from the artboard file.
  const sources = useDocument((s) => s.boards);
  const title = useMemo(() => menuTitle(selection), [selection, sources]);
  return (
    <ContextMenu.Popup className={cn(POPUP, 'min-w-[220px]')} style={menuFit()} aria-label={title}>
      <MenuItems openSections={openSections} addToSection={addToSection} />
    </ContextMenu.Popup>
  );
}

/** What the menu is called: the element's layer name, or what kind of thing it acts on. */
export function menuTitle(selection: Selection): string {
  if (selection.kind === 'elements' && selection.items[0]) {
    const item = selection.items[0];
    const source = useDocument.getState().boards[selection.board]?.source;
    const element = source ? resolveElement(templateOf(source), item.tid, item.path) : null;
    if (element) return `${describeElement(element).name} actions`;
  }
  return selection.kind === 'none' ? 'Canvas actions' : 'Object actions';
}

function MenuItems({ openSections, addToSection }: SectionActions) {
  const selection = useView((s) => s.selection);
  const readOnly = useDocument((s) => s.readOnly);
  const elements = selection.kind === 'elements' && selection.items.length > 0;
  const objects = selection.kind === 'objects' && selection.boards.length + selection.notes.length > 0;
  const here = canPasteHere();
  const lock = useSelectionLock();
  // Changes that move, resize, delete or restructure locked things are disabled.
  const lockedWhy = lock.locked ? LOCKED_REASON : undefined;
  // Delete skips locked artboards and notes; it is off only when all are locked.
  const deleteLocked = useDeleteLockedWhy() ?? undefined;
  const pasteLocked = pasteIntoLocked();
  const pasteOff = pasteLocked ? LOCKED_REASON : menuPasteRefusal();
  const mixed = selection.kind === 'mixed';
  const onScreen = useView((s) => Boolean(s.screen));
  const page = useView(s => s.page);
  const hasSections = useDocument(s => {
    return Object.values(readDesignSections(s.canvas.sections)?.items ?? {}).some(section => pageOf(s.canvas, section) === page);
  });
  const canManageSections = !readOnly && !onScreen && hasSections;
  const canvas = useDocument((s) => s.canvas);
  const boards = canvas.boards;
  const sectionBoards = selection.kind === 'objects' && !selection.notes.length ? selection.boards : [];
  const canMakeSection = !readOnly && !onScreen && (selection.kind === 'none' ||
    sectionBoards.length > 0 && sectionBoards.every(path => boards[path] && !boards[path]!.locked && !sectionOfBoard(canvas, boards[path]!)));
  const canDetachSection = !readOnly && !onScreen && sectionBoards.length === 1 &&
    Boolean(boards[sectionBoards[0]!] && sectionOfBoard(canvas, boards[sectionBoards[0]!]!) && !boards[sectionBoards[0]!]!.locked);
  const sectionActions = canMakeSection || canDetachSection || canManageSections ? (<>
    <ChromeMenuSeparator />
    {canMakeSection ? <ChromeMenuItem onSelect={addCanvasSection}>Create section</ChromeMenuItem> : null}
    {canManageSections && canMakeSection && sectionBoards.length ? <ChromeMenuItem onSelect={() => addToSection(sectionBoards)}>Add to section…</ChromeMenuItem> : null}
    {canManageSections ? <ChromeMenuItem onSelect={openSections}>Manage sections…</ChromeMenuItem> : null}
    {canDetachSection ? <ChromeMenuItem onSelect={removeCanvasSectionMembership}>Remove from section</ChromeMenuItem> : null}
  </>) : null;

  const selectAll = () => {
    if (elements) {
      selectAllSiblings();
      return;
    }
    const { canvas } = useDocument.getState();
    const { page, screen } = useView.getState();
    if (screen) return;
    const free = unlockedObjects(canvas, boardsOnPage(canvas, page), notesOnPage(canvas, page));
    useView.getState().select({ kind: 'objects', boards: free.boards, notes: free.notes });
  };

  const paste = (
    <>
      <ChromeMenuItem shortcut="⌘V" disabled={readOnly || Boolean(pasteOff)} title={pasteOff ?? undefined} onSelect={() => void pasteFromSystem(true)}>
        Paste
      </ChromeMenuItem>
      {here ? (
        <ChromeMenuItem disabled={readOnly} onSelect={() => void pasteHere()}>
          Paste here
        </ChromeMenuItem>
      ) : null}
    </>
  );

  const copyWhy = copyPropertiesRefusal();
  const pasteWhy = pastePropertiesRefusal();
  const propertyItems = (
    <>
      <ChromeMenuItem shortcut="⌥⌘C" disabled={readOnly || Boolean(copyWhy)} title={copyWhy ?? undefined} onSelect={copyProperties}>
        Copy properties
      </ChromeMenuItem>
      <ChromeMenuItem shortcut="⌥⌘V" disabled={readOnly || Boolean(pasteWhy)} title={pasteWhy ?? undefined} onSelect={pasteProperties}>
        Paste properties
      </ChromeMenuItem>
    </>
  );

  // Elements of several artboards with or without canvas objects: what
  // each file does for its own part, as one undo step.
  if (mixed) {
    const blockedMixed = readOnly || Boolean(lockedWhy);
    return (
      <>
        {paste}
        <ChromeMenuItem shortcut="⌘D" disabled={readOnly} onSelect={duplicateSelection}>
          Duplicate
        </ChromeMenuItem>
        <ChromeMenuItem shortcut="⌘L" disabled={readOnly || !lock.lockable} title={lock.lockable ? undefined : UNLOCKABLE_REASON} onSelect={toggleSelectionLock}>
          {lock.next === false ? 'Unlock' : 'Lock'}
        </ChromeMenuItem>
        <ChromeMenuSeparator />
        {propertyItems}
        <ChromeMenuSeparator />
        <StackingItems disabled={blockedMixed} reason={lockedWhy} />
        <ChromeMenuItem shortcut="⇧H" disabled={blockedMixed} title={lockedWhy} onSelect={() => flipSelection('x')}>
          Flip horizontal
        </ChromeMenuItem>
        <ChromeMenuItem shortcut="⇧V" disabled={blockedMixed} title={lockedWhy} onSelect={() => flipSelection('y')}>
          Flip vertical
        </ChromeMenuItem>
        <ChromeMenuSeparator />
        <ChromeMenuItem shortcut="⌫" danger disabled={readOnly || Boolean(deleteLocked)} title={deleteLocked} onSelect={deleteSelection}>
          Delete
        </ChromeMenuItem>
      </>
    );
  }

  if (!elements && !objects) {
    return (
      <>
        <ChromeMenuItem disabled={readOnly} onSelect={() => addNote('html', viewportCenter(), { w: 360, h: 160, html: '<button type="button">Example</button>' })}>
          Add HTML embed
        </ChromeMenuItem>
        {paste}
        <ChromeMenuItem shortcut="⌘A" onSelect={selectAll}>
          Select all
        </ChromeMenuItem>
        {sectionActions}
      </>
    );
  }

  const copyAsItems = canCopyAs() ? (
    <>
      {(['png', 'svg', 'html'] as const).map((format) => (
        <ChromeMenuItem key={format} shortcut={format === 'png' ? '⇧⌘C' : undefined} disabled={!canCaptureSelection()} onSelect={() => void copyAs(format)}>
          {`Copy as ${format.toUpperCase()}`}
        </ChromeMenuItem>
      ))}
    </>
  ) : null;

  // The same drawing as "Copy as SVG", as a file. Downloading has its own permission: it needs no clipboard.
  const mayDownload = mayExportHere(session().viewer.role, session().downloads);
  const downloadSvgItem = (
    <ChromeMenuItem
      disabled={!mayDownload || !canCaptureSelection()}
      title={mayDownload ? undefined : 'Downloads aren’t available to you'}
      onSelect={() => {
        const board = selection.kind === 'elements' ? selection.board : selection.kind === 'objects' ? selection.boards[0] : undefined;
        if (!board) return;
        void exportSvg(board, selection.kind === 'elements').then((outcome) => {
          if (outcome.state === 'busy') toast.add({ title: 'Still exporting…' });
          else if (outcome.state === 'failed') toast.add({ title: 'Couldn’t export', description: outcome.reason });
        });
      }}
    >
      Download as SVG
    </ChromeMenuItem>
  );

  const positioned = elements && selectionIsPositioned();
  const detachable = elements && detachSelectionRefusal() === null;
  // Canvas notes group among themselves; the menu offers only what applies.
  const canGroupNotes = objects && noteGroupingFor('group');
  const canUngroupNotes = objects && noteGroupingFor('ungroup');
  // Locked artboards and notes stay in place when restacking; with all of them locked there is nothing to do.
  const free = selection.kind === 'objects' ? unlockedObjects(useDocument.getState().canvas, selection.boards, selection.notes) : null;
  const objectsLocked = objects && free !== null && !free.boards.length && !free.notes.length;
  const blocked = readOnly || Boolean(lockedWhy);
  // One artboard: its title can be renamed in place. A piece has no title on the canvas: the layers list renames it.
  const loneBoard = selection.kind === 'objects' && selection.boards.length === 1 && selection.notes.length === 0 ? selection.boards[0]! : null;
  const noteId = selection.kind === 'objects' && selection.boards.length === 0 && selection.notes.length === 1 ? selection.notes[0]! : null;
  const validNote = (id: string) => placeFromHash('#element=' + id, useDocument.getState().canvas)?.kind === 'note';
  const boardId = (path: string, create = false): string | null => {
    const doc = useDocument.getState();
    if (!Object.hasOwn(doc.canvas.boards, path)) return null;
    const entry = doc.canvas.boards[path]!;
    if (typeof entry.linkId === 'string' && /^b_[0-9a-f]{32}$/.test(entry.linkId)) {
      const target = placeFromHash('#element=' + entry.linkId, doc.canvas);
      if (target?.kind === 'artboard' && target.path === path) return entry.linkId;
    }
    if (!create || doc.readOnly || doc.canvasError) return null;
    const id = 'b_' + crypto.randomUUID().replaceAll('-', '');
    doc.updateCanvas(canvas => ({ ...canvas, boards: { ...canvas.boards, [path]: { ...entry, linkId: id } } }), 'Assign artboard ID');
    return useDocument.getState().canvas.boards[path]?.linkId === id ? id : null;
  };
  const copySelectionId = async (id: string) => {
    try {
      await writeClipboardText(id, session().shell);
      announce('ID copied');
      toast.add({ title: 'Copied the ID' });
    } catch {
      announce('Could not copy ID');
      toast.add({ title: 'Couldn’t copy the ID' });
    }
  };
  const copySelectionLink = async (id: string) => {
    const shell = session().shell;
    if (shell?.artifactId) {
      shell.copyElementLink(id);
      return;
    }
    const url = `${location.origin}${location.pathname}#element=${encodeURIComponent(id)}`;
    try {
      await writeClipboardText(url, shell);
      announce('Link copied');
      toast.add({ title: 'Link copied' });
    } catch {
      announce('Could not copy link');
      toast.add({ title: 'Couldn’t copy the link' });
    }
  };
  const elementId = (create = false): string | null => {
    const active = useView.getState().selection;
    if (active.kind !== 'elements' || active.items.length !== 1 || active.items[0]!.instance !== 0) return null;
    const item = active.items[0]!;
    const doc = useDocument.getState();
    const source = doc.boards[active.board]?.source;
    if (!source) return null;
    const model = templateOf(source);
    const element = resolveElement(model, item.tid, item.path);
    if (!element) return null;
    const existing = authoredLinkId(element);
    if (existing) {
      const found = authoredSelection(existing);
      return found && found.board === active.board && found.item.tid === item.tid ? existing : null;
    }
    if (!create || doc.readOnly || !canAssignAuthoredLinkId(element)) return null;
    const id = 'e_' + crypto.randomUUID().replaceAll('-', '');
    const outcome = tryEdit(active.board, { kind: 'attr', target: addressOf(model, element), name: AUTHORED_LINK_ATTRIBUTE, value: id }, { ignoreLocks: true });
    if (outcome.kind !== 'done') return null;
    const found = authoredSelection(id);
    return found && found.board === active.board && found.item.tid === item.tid ? id : null;
  };
  const canLinkElement = (() => {
    if (selection.kind !== 'elements' || selection.items.length !== 1 || selection.items[0]!.instance !== 0) return false;
    if (elementId(false)) return true;
    if (readOnly) return false;
    const item = selection.items[0]!;
    const source = useDocument.getState().boards[selection.board]?.source;
    const element = source ? resolveElement(templateOf(source), item.tid, item.path) : null;
    return Boolean(element && !authoredLinkId(element) && canAssignAuthoredLinkId(element));
  })();
  const loosePiece = loneBoard !== null && Boolean(useDocument.getState().canvas.boards[loneBoard]?.frameless);
  return (
    <>
      <ChromeMenuItem shortcut="⌘X" disabled={readOnly || Boolean(lockedWhy)} title={lockedWhy} onSelect={() => copyToSystem(true)}>
        Cut
      </ChromeMenuItem>
      <ChromeMenuItem shortcut="⌘C" onSelect={() => copyToSystem(false)}>
        Copy
      </ChromeMenuItem>
      {canLinkElement ? (
        <>
          <ChromeMenuItem onSelect={() => { const id = elementId(true); if (id) void copySelectionLink(id); }}>Copy link to selection</ChromeMenuItem>
          <ChromeMenuItem onSelect={() => { const id = elementId(true); if (id) void copySelectionId(id); }}>Copy ID</ChromeMenuItem>
        </>
      ) : null}
      {noteId !== null && validNote(noteId) ? (
        <>
          <ChromeMenuItem onSelect={() => { if (validNote(noteId)) void copySelectionLink(noteId); }}>Copy link to selection</ChromeMenuItem>
          <ChromeMenuItem onSelect={() => validNote(noteId) && void copySelectionId(noteId)}>Copy ID</ChromeMenuItem>
        </>
      ) : null}
      {loneBoard && ((!readOnly && !useDocument.getState().canvasError) || boardId(loneBoard)) ? (
        <>
          <ChromeMenuItem onSelect={() => { const id = boardId(loneBoard, true); if (id) void copySelectionLink(id); }}>Copy link to selection</ChromeMenuItem>
          <ChromeMenuItem onSelect={() => { const id = boardId(loneBoard, true); if (id) void copySelectionId(id); }}>Copy ID</ChromeMenuItem>
        </>
      ) : null}
      {paste}
      {sectionActions}
      <ChromeMenuItem shortcut="⌘D" disabled={readOnly} onSelect={duplicateSelection}>
        Duplicate
      </ChromeMenuItem>
      <ChromeMenuItem shortcut="⌘L" disabled={readOnly || !lock.lockable} title={lock.lockable ? undefined : UNLOCKABLE_REASON} onSelect={toggleSelectionLock}>
        {lock.next === false ? 'Unlock' : 'Lock'}
      </ChromeMenuItem>
      {loneBoard ? (
        <>
          <ChromeMenuSeparator />
          <ChromeMenuItem disabled={readOnly || loosePiece} title={loosePiece ? LOOSE_PIECE_RENAME : undefined} onSelect={() => renameBoardOnCanvas(loneBoard)}>
            Rename
          </ChromeMenuItem>
        </>
      ) : null}
      {loneBoard && !loosePiece && !readOnly ? <ReviewItems path={loneBoard} /> : null}
      <ChromeMenuSeparator />
      {copyAsItems}
      {downloadSvgItem}
      {objects ? (
        <>
          <ChromeMenuSeparator />
          {propertyItems}
          <ChromeMenuSeparator />
          <StackingItems disabled={readOnly || objectsLocked} reason={objectsLocked ? LOCKED_REASON : undefined} />
          <ChromeMenuItem shortcut="⇧X" disabled={readOnly} onSelect={swapSelectionPaint}>
            Swap fill and stroke
          </ChromeMenuItem>
        </>
      ) : null}
      {objects && (canGroupNotes || canUngroupNotes) ? (
        <>
          <ChromeMenuSeparator />
          {canGroupNotes ? (
            <ChromeMenuItem shortcut="⌘G" disabled={readOnly || Boolean(lockedWhy)} title={lockedWhy} onSelect={() => groupSelectedNotes('group')}>
              Group
            </ChromeMenuItem>
          ) : null}
          {canUngroupNotes ? (
            <ChromeMenuItem shortcut="⇧⌘G" disabled={readOnly || Boolean(lockedWhy)} title={lockedWhy} onSelect={() => groupSelectedNotes('ungroup')}>
              Ungroup
            </ChromeMenuItem>
          ) : null}
        </>
      ) : null}
      {elements ? (
        <>
          {propertyItems}
          <ChromeMenuSeparator />
          <ChromeMenuItem shortcut="⇧X" disabled={readOnly} onSelect={swapSelectionPaint}>
            Swap fill and stroke
          </ChromeMenuItem>
          <ChromeMenuSeparator />
          <StackingItems disabled={blocked} reason={lockedWhy} flow={!positioned} />
          <ChromeMenuSeparator />
          <ChromeMenuItem shortcut="⌘G" disabled={blocked} title={lockedWhy} onSelect={groupSelection}>
            Group
          </ChromeMenuItem>
          <ChromeMenuItem shortcut="⇧⌘G" disabled={blocked} title={lockedWhy} onSelect={ungroupSelection}>
            Ungroup
          </ChromeMenuItem>
          <ChromeMenuItem shortcut="K" disabled={blocked} title={lockedWhy} onSelect={armScale}>
            Scale…
          </ChromeMenuItem>
          <ChromeMenuItem shortcut="⇧H" disabled={blocked} title={lockedWhy} onSelect={() => flipSelection('x')}>
            Flip horizontal
          </ChromeMenuItem>
          <ChromeMenuItem shortcut="⇧V" disabled={blocked} title={lockedWhy} onSelect={() => flipSelection('y')}>
            Flip vertical
          </ChromeMenuItem>
          <ChromeMenuSeparator />
          {detachable ? (
            <ChromeMenuItem disabled={blocked} title={lockedWhy} onSelect={() => void detachSelection()}>
              Detach instance
            </ChromeMenuItem>
          ) : null}
          <ChromeMenuItem shortcut="⇧A" disabled={blocked} title={lockedWhy} onSelect={() => wrapSelection('flex')}>
            Wrap in flex
          </ChromeMenuItem>
          <ChromeMenuItem disabled={blocked} title={lockedWhy} onSelect={() => wrapSelection('grid')}>
            Wrap in grid
          </ChromeMenuItem>
          <ChromeMenuItem shortcut="⌘A" onSelect={selectAll}>
            Select all
          </ChromeMenuItem>
        </>
      ) : null}
      <ChromeMenuSeparator />
      <ChromeMenuItem shortcut="⌫" danger disabled={readOnly || Boolean(deleteLocked)} title={deleteLocked} onSelect={deleteSelection}>
        Delete
      </ChromeMenuItem>
    </>
  );
}

/** An artboard's review status: mark it ready for review, approve it, or clear it. */
function ReviewItems({ path }: { path: string }) {
  const entry = useDocument((s) => s.canvas.boards[path]);
  const source = useDocument((s) => s.boards[path]?.source);
  if (!entry || source == null) return null;
  return (
    <>
      <ChromeMenuSeparator />
      {reviewMenu(boardReviewState(entry, source)).map((item) => (
        <ChromeMenuItem key={item.label} onSelect={() => setArtboardReview(path, item.status)}>
          {item.label}
        </ChromeMenuItem>
      ))}
    </>
  );
}
