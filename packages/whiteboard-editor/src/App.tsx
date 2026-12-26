/**
 * The Whiteboard editor: connects to the host, starts live sync, and lays
 * out the board surface with its floating chrome.
 *
 * ```
 * .wb-root
 *   BoardContextMenu                 right-click / long-press menus
 *     BoardSurface
 *       camera layer (board units)   ElementsLayer, UploadPlaceholders, CollabBoardLayer, NextItemOffer
 *       overlay (screen units)       SelectionOverlay, CollabOverlay
 *   TimerEndGlow, BoardPill, BoardFoot, SelectionBar, LinkCard, CollabChrome,
 *   FollowAgentBanner, FindBar, GestureNotice,
 *   VideoShrinkNotice                the toast while videos over the limit are shrunk
 *   VersionHistory                   the history panel and a past version's preview
 * .wb-veil                           over the board until its first view settles
 * ```
 */

import { useEffect, useState } from 'react';
import { editableNotesForBoardPage, MAX_BOARD_PAGES, MAX_BOARD_PAGE_TITLE_LENGTH, MAX_TEXT_CHARS, type BoardPage, type NoteElement } from '@openartifactsai/whiteboard-core';
import { VideoShrinkNotice } from '@openartifactsai/editor-kit/video-shrink/notice';
import { EmptyState } from '@openartifactsai/ui';
import { LoaderCircle, TriangleAlert } from 'lucide-react';
import { BoardSurface } from './canvas/BoardSurface.tsx';
import { CollabBoardLayer, CollabChrome, CollabOverlay, UploadPlaceholders } from './collab/index.ts';
import { JumpFlash } from './ui/JumpChrome.tsx';
import { ZoomSheet } from './canvas/ZoomSheet.tsx';
import { ElementsLayer } from './elements/ElementsLayer.tsx';
import { FindBar } from './find/FindBar.tsx';
import { NextItemOffer } from './selection/NextItemOffer.tsx';
import { SelectionOverlay } from './selection/SelectionOverlay.tsx';
import { useBoardRecovery, showBoardMedia } from './services/load-recovery.ts';
import { pagePreviewEnabled, resolvePreviewPageId, selectPreviewPage, usePagePreview } from './services/page-preview.ts';
import { canEditPreviewNote, createPreviewPage, renamePreviewPage, reorderPreviewPage, savePreviewNote } from './services/page-preview-edit.ts';
import { canExportPagePreview, exportPagePreview } from './services/page-preview-export.ts';
import { startBoard } from './services/boot.ts';
import { waitForViewportReady } from './services/reveal.ts';
import { setBoardRevealed, useBoard } from './state/board.ts';
import { BoardPill } from './ui/BoardPill.tsx';
import { FollowAgentBanner } from './ui/FollowAgentBanner.tsx';
import { GestureNotice } from './ui/GestureNotice.tsx';
import { BoardContextMenu } from './ui/ContextMenu.tsx';
import { LinkCard } from './ui/LinkCard.tsx';
import { SelectionBar } from './ui/SelectionBar.tsx';
import { TimerEndGlow } from './ui/Timer.tsx';
import { BoardFoot } from './ui/Toolbar.tsx';
import { VersionHistory } from './ui/VersionHistory.tsx';
import './tools/index.ts';

type Phase = { kind: 'starting' } | { kind: 'ready' } | { kind: 'failed'; message: string };

/**
 * The running board. Starting it wires page-wide singletons (the session,
 * the sync engine, input listeners), so it starts once per page: React's
 * development double mount (unmount, then mount again at once) keeps the
 * same run instead of tearing it down under the second mount.
 */
let run: { ready: Promise<() => void>; holders: number; stopTimer: ReturnType<typeof setTimeout> | undefined } | null = null;

/** Starts the board, or joins the run already started. */
function holdBoard(): Promise<unknown> {
  run ??= { ready: startBoard(), holders: 0, stopTimer: undefined };
  clearTimeout(run.stopTimer);
  run.stopTimer = undefined;
  run.holders += 1;
  return run.ready;
}

/** Leaves the run; the last holder stops it, unless the editor mounts again right away. */
function releaseBoard(): void {
  const current = run;
  if (!current) return;
  current.holders -= 1;
  if (current.holders > 0) return;
  current.stopTimer = setTimeout(() => {
    if (run !== current || current.holders > 0) return;
    run = null;
    current.ready.then(
      (stop) => stop(),
      () => {},
    );
  }, 0);
}

/** The editor root. */
export function App() {
  const paused = useBoardRecovery((state) => state.paused);
  const loaded = useBoard((state) => state.status !== 'loading');
  const revealed = useBoard((state) => state.revealed);
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });

  useEffect(() => {
    let cancelled = false;
    holdBoard()
      .then(() => {
        if (!cancelled) setPhase({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (!cancelled) setPhase({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
      releaseBoard();
    };
  }, []);

  // The board is shown once loaded and its first view has settled (see services/reveal.ts).
  useEffect(() => {
    if (phase.kind !== 'ready' || !loaded || revealed) return;
    const controller = new AbortController();
    void waitForViewportReady(controller.signal).then(() => {
      if (!controller.signal.aborted) setBoardRevealed(true);
    });
    return () => controller.abort();
  }, [phase.kind, loaded, revealed]);

  if (phase.kind === 'failed') {
    return (
      <EmptyState icon={<TriangleAlert className="size-6" />} title="This board could not open">
        {phase.message}
      </EmptyState>
    );
  }

  if (pagePreviewEnabled) return <ReadOnlyPagePreview />;
  const ready = phase.kind === 'ready';
  return (
    <div className="wb-root">
      <div inert={!revealed} className="contents">
        <BoardContextMenu>
          <BoardSurface
            overlay={ready ? <><SelectionOverlay /><CollabOverlay /><JumpFlash /><ZoomSheet /></> : null}
            elements={<ElementsLayer />}
          >
            {ready && <UploadPlaceholders />}
            {ready && <CollabBoardLayer />}
            {ready && <NextItemOffer />}
          </BoardSurface>
        </BoardContextMenu>
        {ready && (
          <>
            {paused && <div role="status" className="wb-recovery">
              Pictures and embeds are paused because the last load was interrupted.
              <button type="button" onClick={() => void showBoardMedia()}>Show pictures and embeds</button>
            </div>}
            <TimerEndGlow />
            <BoardPill />
            <BoardFoot />
            <SelectionBar />
            <LinkCard />
            <CollabChrome />
            <FollowAgentBanner />
            <FindBar />
            <GestureNotice />
            <VideoShrinkNotice />
            <VersionHistory />
          </>
        )}
      </div>
      {!revealed && (
        <div className="wb-veil" data-wb-veil="" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          <span>Opening the board…</span>
        </div>
      )}
    </div>
  );
}


/** Dedicated preview surface: no element context menu, collaboration, history or edit tools. */
function ReadOnlyPagePreview() {
  const content = useBoard((state) => state.board.content);
  const pages = content.pages?.pages;
  const [noteId, setNoteId] = useState('');
  const pageId = usePagePreview((state) => state.pageId);
  const previewPageId = resolvePreviewPageId(pages, pageId);
  const activePage = pages?.find((page) => page.id === previewPageId);
  // Only notes stored on the shown page: a save refuses any other, so they are not offered.
  const notes = editableNotesForBoardPage(content, previewPageId);
  const note = notes.find((item) => item.id === noteId) ?? notes[0];
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const exportPage = async () => {
    setExporting(true);
    setExportStatus('');
    try {
      await exportPagePreview();
      setExportStatus('Page exported.');
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : 'Page export failed.');
    } finally {
      setExporting(false);
    }
  };
  return <div className="wb-root">
    <BoardSurface elements={<ElementsLayer />} />
    <div style={{ position: 'absolute', top: 12, left: 12, zIndex: 10 }} className="rounded-md border bg-background p-2 text-foreground">
      <label>{canEditPreviewNote() ? 'Page (limited editing preview)' : 'Page (read-only preview)'} <select className="bg-background" value={resolvePreviewPageId(pages, pageId)}
        onChange={(event) => selectPreviewPage(pages, event.currentTarget.value)}>
        {pages?.map((page) => <option key={page.id} value={page.id}>{page.title}</option>)}
      </select></label>
      {canExportPagePreview() && <button type="button" disabled={exporting || !pages?.length} className="ml-2 rounded border px-2"
        onClick={() => void exportPage()}>Export this page (JSON)</button>}
      {exportStatus && <div role="status">{exportStatus}</div>}
      {canEditPreviewNote() && activePage && pages && <div key={activePage.id}><PreviewPageRename page={activePage} /><PreviewPageOrder page={activePage} pages={pages} /></div>}
      {canEditPreviewNote() && pages && <PreviewPageCreate pages={pages} />}
      {canEditPreviewNote() && note && <div className="mt-2">
        <label>Note on this page <select value={note.id} onChange={(event) => setNoteId(event.currentTarget.value)}>
          {notes.map((item) => <option key={item.id} value={item.id}>{item.text.trim().slice(0, 40) || item.id}</option>)}
        </select></label>
        <PreviewNoteForm key={note.id} note={note} />
      </div>}
    </div>
  </div>;
}


/** Deliberately exposes one scoped operation, not the normal writable canvas. */
function PreviewNoteForm({ note }: { note: NoteElement }) {
  const [base, setBase] = useState(note.text);
  const [draft, setDraft] = useState(note.text);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  return <form onSubmit={async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    if (await savePreviewNote(note.id, base, draft)) {
      setBase(draft);
      setMessage('Note saved.');
    } else setMessage('Note changed elsewhere or the write was refused. Reload the note before retrying.');
    setSaving(false);
  }}>
    <label>Note text <textarea maxLength={MAX_TEXT_CHARS} value={draft} onChange={(event) => setDraft(event.currentTarget.value)} /></label>
    <button type="submit" disabled={saving || base === draft || base !== note.text}>Save note</button>
    {base !== note.text && <button type="button" onClick={() => { setBase(note.text); setDraft(note.text); setMessage(''); }}>Reload note</button>}
    {message && <div role="status">{message}</div>}
  </form>;
}


function PreviewPageRename({ page }: { page: BoardPage }) {
  const [draft, setDraft] = useState(page.title);
  const [base, setBase] = useState(page.title);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  return <form onSubmit={async (event) => {
    event.preventDefault();
    if (saving || base !== page.title || draft.trim() === '' || draft.trim() === base) return;
    setSaving(true);
    const title = draft.trim();
    if (await renamePreviewPage(page.id, base, title)) {
      setBase(title);
      setDraft(title);
      setMessage('Page renamed.');
    } else setMessage('Page rename refused. Reload its title before retrying.');
    setSaving(false);
  }}>
    <label>Page name <input maxLength={MAX_BOARD_PAGE_TITLE_LENGTH} value={draft} onChange={(event) => setDraft(event.currentTarget.value)} /></label>
    <button type="submit" disabled={saving || base !== page.title || draft.trim() === '' || draft.trim() === base}>Rename page</button>
    {base !== page.title && <button type="button" onClick={() => { setBase(page.title); setDraft(page.title); setMessage(''); }}>Reload page name</button>}
    {message && <div role="status">{message}</div>}
  </form>;
}

function PreviewPageOrder({ page, pages }: { page: BoardPage; pages: readonly BoardPage[] }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const index = pages.findIndex(({ id }) => id === page.id);
  const move = async (step: -1 | 1) => {
    if (saving) return;
    setSaving(true);
    const moved = await reorderPreviewPage(page.id, pages.map(({ id }) => id), step);
    setMessage(moved ? 'Page moved.' : 'Page move refused. Check the current order before retrying.');
    setSaving(false);
  };
  return <div aria-label="Page order" role="group">
    <button type="button" disabled={saving || index <= 0} onClick={() => void move(-1)}>Move page earlier</button>
    <button type="button" disabled={saving || index < 0 || index >= pages.length - 1} onClick={() => void move(1)}>Move page later</button>
    {message && <div role="status">{message}</div>}
  </div>;
}

function PreviewPageCreate({ pages }: { pages: readonly BoardPage[] }) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const full = pages.length >= MAX_BOARD_PAGES;
  return <form onSubmit={async (event) => {
    event.preventDefault();
    if (full || saving || !draft.trim()) return;
    setSaving(true);
    const created = await createPreviewPage(pages.map(({ id }) => id), draft);
    if (created) setDraft('');
    setMessage(created ? 'Page created. Select it from the page list.' : 'Page creation refused. Check the page list before retrying.');
    setSaving(false);
  }}>
    <label>New page name <input maxLength={MAX_BOARD_PAGE_TITLE_LENGTH} value={draft} disabled={saving || full}
      onChange={(event) => setDraft(event.currentTarget.value)} /></label>
    <button type="submit" disabled={saving || full || !draft.trim()}>Create page</button>
    {full ? <div role="status">Page limit reached.</div> : message && <div role="status">{message}</div>}
  </form>;
}
