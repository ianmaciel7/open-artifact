/**
 * Version history on the page, for any editor: the panel (`HistoryPanel`
 * from the UI package) on the right, and the frame of a read-only preview
 * of a past version over the editor: its banner (restore it, back to the
 * latest), a pan-and-zoom surface fitted to what the editor draws, Esc to
 * leave. `VersionCompare` shows two versions the same way, side by side at
 * one place and scale.
 *
 * Editor-agnostic: the editor draws
 * the version's content in world px (`renderWorld`) and anything that
 * follows it on screen (`renderOverlay`).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { Columns2, History, Loader2, RotateCcw, X } from 'lucide-react';
import { Button, cn, ConfirmDialog, HistoryPanel, inVersionNameEditor, isComposingKey, SelectInput, versionLabel } from '@openartifactsai/ui';
import { isComparedSideReady, type CompareSide } from './compare-guard.ts';
import type { HistoryController } from './history.ts';
import type { Box, Camera } from './pins.ts';

/** The history panel, on the right. `compares`: the editor draws two versions side by side ({@link VersionCompare}). */
export function HistoryAside<P>({ history, viewerId, compares = false }: { history: HistoryController<P>; viewerId: string; compares?: boolean }): ReactNode {
  const previewing = history.store((s) => s.previewing);
  const comparing = history.store((s) => s.comparing);
  const capability = history.capability();
  if (!capability) return null;
  return (
    // Two versions need the room of a narrow window: the panel is back with "Back to latest".
    <aside className={cn('flex w-80 shrink-0 flex-col border-l border-line bg-surface', comparing && 'max-[720px]:hidden')} aria-label="Version history">
      <HistoryPanel
        className="min-h-0 flex-1"
        history={capability}
        viewerId={viewerId}
        previewing={previewing}
        onPreview={(n) => void history.preview(n)}
        comparing={comparing}
        onCompare={compares ? (pair) => void history.compare(pair) : undefined}
        onClose={() => history.toggle(false)}
      />
    </aside>
  );
}

/** Pixels around the fitted content. */
const FIT_MARGIN = 80;

/** A camera that shows `rect` whole (at most 100%) in a `w` × `h` viewport. */
export function fitCamera(rect: Box | null, w: number, h: number, margin = FIT_MARGIN): Camera {
  if (!rect) return { x: w / 2, y: h / 2, zoom: 1 };
  const zoom = Math.max(0.02, Math.min(1, (w - margin * 2) / Math.max(1, rect.w), (h - margin * 2) / Math.max(1, rect.h)));
  return { zoom, x: w / 2 - (rect.x + rect.w / 2) * zoom, y: h / 2 - (rect.y + rect.h / 2) * zoom };
}

/** Zooms `camera` by `factor`, keeping the world under the viewport point (`px`, `py`) in place. */
function zoomCamera(camera: Camera, factor: number, px: number, py: number): Camera {
  const zoom = Math.min(8, Math.max(0.02, camera.zoom * factor));
  return { zoom, x: px - ((px - camera.x) / camera.zoom) * zoom, y: py - ((py - camera.y) / camera.zoom) * zoom };
}

/** Wheel pans; Ctrl/⌘ (and pinch) zooms around the pointer. `mounted`: a key that changes when the surface comes or goes. */
function useWheelCamera(surface: RefObject<HTMLElement | null>, setCamera: Dispatch<SetStateAction<Camera>>, mounted: unknown): void {
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      const box = element.getBoundingClientRect();
      setCamera((c) =>
        event.ctrlKey || event.metaKey
          ? zoomCamera(c, Math.exp(-event.deltaY * unit * 0.0025), event.clientX - box.left, event.clientY - box.top)
          : { ...c, x: c.x - event.deltaX * unit, y: c.y - event.deltaY * unit },
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [surface, setCamera, mounted]);
}

/** A drag on the surface pans (not one that starts on a button). */
function dragCamera(event: ReactPointerEvent<HTMLElement>, camera: Camera, setCamera: (camera: Camera) => void): void {
  if ((event.target as HTMLElement).closest('button')) return;
  const start = { x: event.clientX, y: event.clientY };
  event.currentTarget.setPointerCapture(event.pointerId);
  const move = (e: PointerEvent): void => setCamera({ ...camera, x: camera.x + e.clientX - start.x, y: camera.y + e.clientY - start.y });
  const up = (): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

export interface VersionPreviewProps<P> {
  history: HistoryController<P>;
  /** The viewer cannot edit (no restore, no "go back to edit" hint). */
  readOnly: boolean;
  /** World bounds of what the preview shows (fitted when it changes), `null` when empty. */
  bounds(preview: P): Box | null;
  /** The version's content in world px. */
  renderWorld(preview: P): ReactNode;
  /** Screen-space content that follows the camera (labels, per-part restore buttons). */
  renderOverlay?(preview: P, camera: Camera, n: number, restorable: boolean): ReactNode;
  /** A key that refits when it changes (the page shown…). */
  fitKey?: unknown;
  /** What the preview says when there is nothing to draw. */
  emptyText?(n: number): string;
}

/** The read-only preview of a past version, over the editor. */
export function VersionPreview<P>({ history, readOnly, bounds, renderWorld, renderOverlay, fitKey, emptyText }: VersionPreviewProps<P>): ReactNode {
  const previewing = history.store((s) => s.previewing);
  const preview = history.store((s) => s.preview);
  const loading = history.store((s) => s.loading);
  const error = history.store((s) => s.error);
  const canRestore = history.store((s) => s.canRestore);
  const root = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [confirm, setConfirm] = useState(false);
  const fitted = preview ? bounds(preview) : null;

  // Fit when a version arrives.
  useLayoutEffect(() => {
    const element = root.current;
    if (!preview || !element) return;
    setCamera(fitCamera(fitted, element.clientWidth, element.clientHeight));
    // `fitted` is derived from `preview` and `fitKey`.
  }, [preview, fitKey]);

  useWheelCamera(root, setCamera, previewing);

  // Esc goes back to the current version. An input method's Escape only drops its candidate.
  useEffect(() => {
    if (previewing === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !confirm && !isComposingKey(event) && !inVersionNameEditor(event.target)) {
        event.stopPropagation();
        void history.preview(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [previewing, confirm, history]);

  if (previewing === null) return null;
  const restorable = canRestore && !readOnly;

  return (
    <div className="absolute inset-0 z-[30] flex flex-col bg-canvas" aria-label={`Version ${previewing}, read-only`}>
      <div role="status" className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 text-[13px] text-fg">
        <History className="size-4 text-fg-muted" />
        <span className="font-medium">Version {previewing}</span>
        <span className="text-fg-muted">Read-only preview{readOnly ? '' : ' · go back to the latest version to edit'}</span>
        <span className="flex-1" />
        {restorable ? (
          <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} onClick={() => setConfirm(true)}>
            Restore this version
          </Button>
        ) : null}
        <Button size="sm" variant="primary" icon={<X className="size-3.5" />} onClick={() => void history.preview(null)}>
          Back to latest
        </Button>
      </div>
      <div
        ref={root}
        className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden"
        onPointerDown={(event) => dragCamera(event, camera, setCamera)}
      >
        {loading || !preview ? (
          <div className="absolute inset-0 flex items-center justify-center text-[13px] text-fg-muted">
            {error ? `Version ${previewing} could not be read: ${error}` : <Loader2 className="size-5 animate-spin" aria-label="Loading the version" />}
          </div>
        ) : (
          <>
            <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}>
              {renderWorld(preview)}
            </div>
            {renderOverlay?.(preview, camera, previewing, restorable)}
            {!fitted ? (
              <div className="absolute inset-0 flex items-center justify-center text-[13px] text-fg-subtle">{emptyText?.(previewing) ?? `Nothing here in version ${previewing}.`}</div>
            ) : null}
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Restore version ${previewing}?`}
        description="Every file goes back to how this version left it. The current state stays in the history, so this can be undone by restoring it."
        confirmLabel="Restore"
        onConfirm={() => void history.restore(previewing)}
      />
    </div>
  );
}

/** Which side of a comparison: the older version, or the newer one. */
export type { CompareSide };

export interface VersionCompareProps<P> {
  history: HistoryController<P>;
  viewerId: string;
  /** World bounds of what the two show together (fitted when it changes), `null` when both are empty. */
  bounds(before: P, after: P): Box | null;
  /** One side's content in world px. `other` is the version beside it. */
  renderWorld(preview: P, other: P, side: CompareSide): ReactNode;
  /** One side's screen-space content that follows the camera (labels). */
  renderOverlay?(preview: P, other: P, side: CompareSide, camera: Camera): ReactNode;
  /** Why a side shows nothing, or `null` when it shows something. */
  emptyText(preview: P, other: P, side: CompareSide, n: number): string | null;
  /** A key that refits when it changes (the page shown…). */
  fitKey?: unknown;
}

/** Pixels around the fitted content of one side; its top holds a label. */
const COMPARE_MARGIN = 36;
/** One press of an arrow key, px. */
const PAN_STEP = 60;

const SIDE_TITLE = { before: 'Before', after: 'After' } as const;

/**
 * Two versions side by side (one above the other when narrow), read-only and sharing one camera, so the same place
 * shows at the same scale on both. Each side's heading is the picker of its version. It only reads.
 */
export function VersionCompare<P>(props: VersionCompareProps<P>): ReactNode {
  const open = props.history.store((s) => s.comparing !== null);
  return open ? <CompareView {...props} /> : null;
}

function CompareView<P>({ history, viewerId, bounds, renderWorld, renderOverlay, emptyText, fitKey }: VersionCompareProps<P>): ReactNode {
  const comparing = history.store((s) => s.comparing);
  const compared = history.store((s) => s.compared);
  const versions = history.store((s) => s.versions);
  const error = history.store((s) => s.error);
  const unread = history.store((s) => s.unread);
  const region = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const [camera, setCameraState] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const setCamera = useMemo<Dispatch<SetStateAction<Camera>>>(
    () => (next) => {
      moved.current = true;
      setCameraState(next);
    },
    [],
  );
  const fitted = compared ? bounds(compared.before.preview, compared.after.preview) : null;
  const latestFit = useRef(fitted);
  latestFit.current = fitted;
  const fit = useMemo(
    () => () => {
      const element = first.current;
      if (!element) return;
      moved.current = false;
      setCameraState(fitCamera(latestFit.current, element.clientWidth, element.clientHeight, COMPARE_MARGIN));
    },
    [],
  );

  // Fit when the first pair arrives and when the page changes; another version picked keeps the place being looked at.
  const loaded = compared !== null;
  useLayoutEffect(() => {
    if (loaded) fit();
  }, [loaded, fitKey, fit]);
  useLayoutEffect(() => {
    if (compared && !moved.current) fit();
  }, [compared, fit]);
  // The two sides are one size: a new one (a resized window) fits again unless the person moved the view.
  useEffect(() => {
    const element = first.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (!moved.current) fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);

  // The focus comes in, and goes back to what opened this.
  useEffect(() => {
    const opener = document.activeElement;
    region.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    };
  }, []);

  // Esc goes back to the current version; in an open list of versions it only closes the list.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isComposingKey(event) || inVersionNameEditor(event.target)) return;
      // A list that was closed stays in the page, hidden: only one that shows takes the key. A dialog takes it while the
      // focus is in it: one on the canvas under the comparison does not.
      const lists = [...document.querySelectorAll('[role="listbox"]')];
      if (lists.some((list) => list.getClientRects().length > 0) || document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return;
      event.stopPropagation();
      void history.compare(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [history]);

  if (!comparing) return null;

  const onSurfaceKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { clientWidth, clientHeight } = event.currentTarget;
    const pan = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] }[event.key];
    if (pan) setCamera((c) => ({ ...c, x: c.x + pan[0]!, y: c.y + pan[1]! }));
    else if (event.key === '+' || event.key === '=') setCamera((c) => zoomCamera(c, 1.25, clientWidth / 2, clientHeight / 2));
    else if (event.key === '-') setCamera((c) => zoomCamera(c, 0.8, clientWidth / 2, clientHeight / 2));
    else if (event.key === '0') fit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={region} tabIndex={-1} role="region" className="absolute inset-0 z-[30] flex flex-col bg-canvas outline-none" aria-label="Compare versions">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 text-[13px] text-fg">
        <Columns2 className="size-4 shrink-0 text-fg-muted" />
        <span role="status" className="min-w-0 truncate">
          <span className="font-medium">
            Version {comparing.before} and version {comparing.after}
          </span>{' '}
          <span className="text-fg-muted">Read-only</span>
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="primary" className="shrink-0" icon={<X className="size-3.5" />} onClick={() => void history.compare(null)}>
          Back to latest
        </Button>
      </div>
      <div className="@container/compare min-h-0 flex-1">
        <div className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-2 gap-px bg-line @2xl/compare:grid-cols-2 @2xl/compare:grid-rows-1">
          {(['before', 'after'] as const).map((side) => {
            const n = comparing[side];
            const other = side === 'before' ? 'after' : 'before';
            // The older version stays on the Before side: each list offers what keeps it so.
            const choices = versions.filter((v) => (side === 'before' ? v.n < comparing.after : v.n > comparing.before));
            return (
              <section key={side} data-compare={side} aria-label={`${SIDE_TITLE[side]}: version ${n}`} className="flex min-h-0 min-w-0 flex-col bg-canvas">
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 text-[12px]">
                  <span className="w-10 shrink-0 font-medium text-fg">{SIDE_TITLE[side]}</span>
                  <SelectInput
                    aria-label={`${SIDE_TITLE[side]} version`}
                    className="min-w-0 max-w-80 flex-1"
                    truncate
                    value={String(n)}
                    placeholder={`Version ${n}`}
                    options={choices.map((version) => ({ value: String(version.n), label: versionLabel(version, viewerId) }))}
                    onChange={(value) => void history.compare({ ...comparing, [side]: Number(value) })}
                  />
                </div>
                <CompareSurface surface={side === 'before' ? first : undefined} label={`Version ${n}, read-only. Arrow keys move both versions, plus and minus zoom, 0 fits.`} camera={camera} setCamera={setCamera} onKeyDown={onSurfaceKey}>
                  {!isComparedSideReady(comparing, compared, side) ? (
                    <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-[13px] text-fg-muted">
                      {error ? (n === unread ? `Version ${n} could not be read: ${error}` : `Not shown, since version ${unread} could not be read.`) : <Loader2 className="size-5 animate-spin" aria-label="Loading the version" />}
                    </div>
                  ) : (
                    <>
                      <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}>
                        {renderWorld(compared[side].preview, compared[other].preview, side)}
                      </div>
                      {renderOverlay?.(compared[side].preview, compared[other].preview, side, camera)}
                      <CompareEmpty text={emptyText(compared[side].preview, compared[other].preview, side, n)} />
                    </>
                  )}
                </CompareSurface>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function CompareEmpty({ text }: { text: string | null }): ReactNode {
  return text ? <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-[13px] text-fg-subtle">{text}</div> : null;
}

/** One side's pan-and-zoom surface. */
function CompareSurface({ surface, label, camera, setCamera, onKeyDown, children }: {
  surface?: RefObject<HTMLDivElement | null>;
  label: string;
  camera: Camera;
  setCamera: Dispatch<SetStateAction<Camera>>;
  onKeyDown(event: ReactKeyboardEvent<HTMLElement>): void;
  children: ReactNode;
}): ReactNode {
  const own = useRef<HTMLDivElement>(null);
  const root = surface ?? own;
  useWheelCamera(root, setCamera, null);
  return (
    <div
      ref={root}
      role="group"
      tabIndex={0}
      aria-label={label}
      className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      onKeyDown={onKeyDown}
      onPointerDown={(event) => dragCamera(event, camera, setCamera)}
    >
      {children}
    </div>
  );
}
