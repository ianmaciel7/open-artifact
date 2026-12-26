/**
 * The Design editor: canvas or focused view, floating bars, the composer
 * and the properties panel.
 */

import { Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBoardPaste, finishBoardPaste } from './services/clipboard.ts';
import { Button, Dialog, EmptyState } from '@openartifactsai/ui';
import { useDocument } from './state/document.ts';
import { useView } from './state/view.ts';
import { session, startSession } from './services/session.ts';
import { loadProject } from './services/sync.ts';
import { askAgentToFixIndex, startPresence } from './services/agent.ts';
import { startFollow } from './services/follow.ts';
import { startShowing } from './services/show.ts';
import { startAgentPictures } from './services/agent-picture.ts';
import { startShellBridge } from './services/shell.ts';
import { installKeyboard } from './keyboard.ts';
import { placeImages } from './services/images.ts';
import { placeVideos } from './services/videos.ts';
import { Canvas } from './components/Canvas.tsx';
import { FocusedView } from './components/FocusedView.tsx';
import { PrototypeToolbar } from './components/PrototypeToolbar.tsx';
import { ScreenFill } from './components/ScreenFill.tsx';
import { screenFills, startPrototype } from './services/prototype.ts';
import { EndCard, FootToolbar, StartCard } from './components/Toolbar.tsx';
import { TipGroup } from '@openartifactsai/editor-kit/react';
import { Composer } from './components/Composer.tsx';
import { PropertiesPanel } from './components/PropertiesPanel.tsx';
import { CrashBoundary } from './components/CrashBoundary.tsx';
import { FollowChip } from './components/FollowChip.tsx';
import { CollabAside, CollabCard, useCollabAside } from './components/Collab.tsx';
import { CommentList } from './components/comments/CommentList.tsx';
import { HistoryCompare, HistoryPreview } from './components/HistoryPreview.tsx';
import { VideoShrinkNotice } from '@openartifactsai/editor-kit/video-shrink/notice';
import { startCollab } from './services/collab.ts';
import { viewportCenter } from './services/commands.ts';
import { installClipboard } from './services/clipboard.ts';
import { startDesignSystems } from './services/design-systems.ts';
import { announce, startAnnouncer } from './services/announce.ts';
import { openPlaceInAddress, pageInAddress, startPageHistory } from './services/page-link.ts';
import { startRecovery } from './services/recovery.ts';
import { guardFileDrops } from '@openartifactsai/editor-kit';
import { Announcer } from '@openartifactsai/editor-kit/react';
import { FindBar } from './components/FindBar.tsx';
import { RecoveryBanner } from './components/RecoveryBanner.tsx';

/**
 * Turns to the page (or artboard) the design opens on. Runs as soon as the
 * project is loaded, before the canvas first renders, so its first fit frames
 * that page and not every page at once.
 */
function openLaunchView(): void {
  const { canvas } = useDocument.getState();
  const view = useView.getState();
  const launch = canvas.launch;
  const firstPage = canvas.pages[0]?.id ?? null;
  // A link to a place (`#artboard-<name>`, `#page-<id>`) or a page (`#page=<id>`) wins over the launch view.
  const linked = pageInAddress();
  if (!openPlaceInAddress()) {
    view.setPage(linked ?? (launch?.view === 'canvas' && launch.page && canvas.pages.some((p) => p.id === launch.page) ? launch.page : firstPage));
    if (!linked && launch?.view === 'focused' && canvas.boards[launch.file]) view.focus(launch.file);
  }
}

/** Connects, loads and applies the launch view. Runs once. */
async function boot(): Promise<void> {
  try {
    await startSession();
  } catch (error) {
    useDocument.getState().fail(error instanceof Error ? error.message : String(error));
    return;
  }
  await loadProject(openLaunchView);
  if (useDocument.getState().status !== 'ready') return;
  startPrototype();
  startPageHistory();
  startDesignSystems();
  startAnnouncer();
  startRecovery();
  startPresence();
  startFollow();
  startShowing();
  startAgentPictures();
  startCollab();
  startShellBridge();
  document.title = useDocument.getState().title || 'Design';
}

let booted = false;

/** A load still running after this long says so (screen readers hear it too). */
const SLOW_LOAD_MS = 20_000;

function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-canvas">
      <Loader2 className="size-5 animate-spin text-fg-subtle" aria-label="Loading" />
      <div role="status" className="text-[13px] text-fg-muted">
        {slow ? 'Still loading this design…' : ''}
      </div>
    </div>
  );
}

/** What is said when the saved layout stops (or starts again) being readable: the design is read-only meanwhile. */
export const LAYOUT_WORDS = {
  damaged: 'This design is read-only for now. Its saved layout has a problem. Ask the agent to fix the layout.',
  damagedForViewer: 'This design’s saved layout has a problem. Someone who can edit it can ask the agent to fix the layout.',
  fixed: 'Layout fixed. You can edit this design again.',
  fixedReadOnly: 'Layout fixed',
} as const;

/** Announces a damaged canvas index once it is seen, and that it is fixed once it reads again. */
function useLayoutProblemAnnouncement(ready: boolean, canvasError: string | null, readOnly: boolean): void {
  const announced = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (canvasError) {
      announced.current = true;
      const canRepair = !readOnly && Boolean(session().agent) && session().viewer.role === 'owner';
      announce(canRepair ? LAYOUT_WORDS.damaged : LAYOUT_WORDS.damagedForViewer);
      return;
    }
    if (!announced.current) return;
    announced.current = false;
    announce(readOnly ? LAYOUT_WORDS.fixedReadOnly : LAYOUT_WORDS.fixed);
  }, [ready, canvasError, readOnly]);
}

export function App() {
  const status = useDocument((s) => s.status);
  const error = useDocument((s) => s.error);
  const readOnly = useDocument(s => s.readOnly);
  const pendingPaste = useBoardPaste(s => s.pending);
  const canvasError = useDocument((s) => s.canvasError);
  const title = useDocument((s) => s.title);
  const mode = useView((s) => s.mode);
  const focused = useView((s) => s.focused);
  const panelOpen = useView((s) => s.panelOpen);
  const toolbarTop = useView((s) => s.toolbarTop);
  // In Prototype view a playing screen in Fill takes the canvas's place.
  const fills = useView(screenFills);
  const screen = useView((s) => s.screen?.file ?? null);
  const aside = useCollabAside();
  useLayoutProblemAnnouncement(status === 'ready', canvasError, readOnly);

  useEffect(() => {
    if (!booted) {
      booted = true;
      void boot();
    }
    const offKeys = installKeyboard();
    const offDrops = guardFileDrops(window);
    return () => {
      offKeys();
      offDrops();
    };
  }, []);

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  // Copy, cut and paste; pasted images become image notes at the viewport center.
  useEffect(
    () =>
      installClipboard((files) => {
        const images = files.filter((file) => file.type.startsWith('image/'));
        const videos = files.filter((file) => !file.type.startsWith('image/'));
        if (images.length) void placeImages(images, viewportCenter());
        if (videos.length) void placeVideos(videos, viewportCenter(), 'pasted');
      }),
    [],
  );

  if (status === 'loading') return <Loading />;
  if (status === 'error') {
    return (
      <div className="h-full bg-canvas">
        <EmptyState icon={<TriangleAlert className="size-6" />} title="This design could not be opened">
          {error}
        </EmptyState>
      </div>
    );
  }

  // A render error shows a reload card instead of a blank page.
  return (
    <CrashBoundary>
      <div className="flex h-full bg-canvas text-fg">
        <main className="relative min-w-0 flex-1">
          {mode === 'focused' && focused ? <FocusedView path={focused} /> : fills && screen ? <ScreenFill path={screen} /> : <Canvas />}
          {mode === 'canvas' ? (
            <TipGroup>
              {screen ? <PrototypeToolbar compact={toolbarTop} /> : (
                <div data-focus-region="top" className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-24px)] gap-2">
                  <StartCard compact={toolbarTop} />
                </div>
              )}
              <div data-focus-region="top" className="pointer-events-none absolute right-3 top-3 flex gap-2">
                <CollabCard />
                <EndCard />
              </div>
              {/* Below the corner cards: the toolbar when it sits at the top, find, the restore offer. */}
              <div className="pointer-events-none absolute inset-x-0 top-[56px] flex flex-col items-center gap-2 px-2">
                <div data-focus-region="find" className="contents">
                  <FindBar />
                </div>
                <RecoveryBanner />
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-2 pb-3">
                <FollowChip />
                <div data-focus-region="composer" className="contents">
                  <Composer />
                </div>
                {toolbarTop || fills ? null : <FootToolbar />}
              </div>
            </TipGroup>
          ) : (
            <>
              <div className="pointer-events-none absolute inset-x-0 top-[56px] flex flex-col items-center gap-2 px-2">
                <RecoveryBanner />
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                <Composer />
              </div>
            </>
          )}
          {canvasError ? (
            <div className="absolute inset-x-0 top-16 mx-auto w-fit max-w-[90%] rounded-lg bg-danger px-3 py-2 text-[12px] text-white shadow">
              canvas.json could not be read ({canvasError}). The editor will not change it until it is fixed.
              {!readOnly && session().agent && session().viewer.role === 'owner' ? <button className="ml-2 underline" onClick={() => void askAgentToFixIndex(canvasError)}>Ask agent to fix</button> : null}
            </div>
          ) : null}
          {pendingPaste ? <Dialog open title="Paste artboards from another canvas?" description="Their component code will run in the pasted artboards." onOpenChange={open => { if (!open) finishBoardPaste(false); }}
            footer={<><Button onClick={() => finishBoardPaste(false)}>Cancel</Button><Button onClick={() => finishBoardPaste(true)}>Paste with code</Button></>}>
            {pendingPaste.boards.map(board => board.entry.title).join(', ')}
          </Dialog> : null}
          <HistoryPreview />
          <HistoryCompare />
          <CommentList />
          <Announcer />
          <VideoShrinkNotice />
        </main>
        <div data-focus-region="panel" className="contents">
          {aside ? <CollabAside /> : panelOpen && mode === 'canvas' ? <PropertiesPanel /> : null}
        </div>
      </div>
    </CrashBoundary>
  );
}
