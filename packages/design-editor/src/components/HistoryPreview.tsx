/**
 * Version history on the design: the shared panel and preview frame
 * (`@openartifactsai/editor-kit`, HistoryViews.tsx) with what the design draws of a version,
 * and two versions side by side (`HistoryCompare`).
 *
 * The preview draws the version's own canvas.json: its artboards rendered
 * from that version's files, their styles, tokens, fonts and pictures too
 * (static, no interaction), and its notes, on the
 * page the viewer is on (or the version's first page). Each artboard can
 * be restored on its own; the banner restores the whole version or goes
 * back to the current one.
 */

import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import { NoteStill } from './NotePicture.tsx';
import type { BoardBoot } from '@openartifactsai/dc';
import { unionRect, type BoardEntry, type Canvas, type CanvasNote } from '@openartifactsai/design-core';
import type { FileListing } from '@openartifactsai/runtime';
import { cn } from '@openartifactsai/ui';
import { HistoryAside as SharedAside, VersionCompare, VersionPreview } from '@openartifactsai/editor-kit/react';
import { frameDocument } from '../lib/frame.ts';
import { noteOpacity, reactStyle, shapeLook } from '../lib/note-look.ts';
import { DEFAULT_STICKY, noteBounds, noteColor, noteStroke } from '../lib/notes.ts';
import { noteRect } from '../lib/scene.ts';
import { boardMark, comparedPages, pageContent, versionProjectUrl, type PageContent } from '../lib/version-compare.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { designHistory, restoreBoard, versionSource, type VersionPreview as DesignVersion } from '../services/history.ts';
import { session } from '../services/session.ts';

/** The history panel, on the right. */
export function HistoryAside(): ReactNode {
  return <SharedAside history={designHistory} viewerId={session().viewer.id} compares />;
}

/** Absolute URLs the frame document of an artboard of version `n` needs: the runtime, and that version's `project/`. */
const urls = (n: number) => ({ runtime: new URL('support.js', location.href).toString(), project: versionProjectUrl(n, location.href) });

/** One artboard of a past version, rendered static. */
/** `uses`: the files it may read by their addresses (styles, pictures, artboards it imports); drawn again when they change. */
function PreviewBoard({ n, files, uses, path, source, entry }: { n: number; files: FileListing; uses: string; path: string; source: string; entry: BoardEntry }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    const boot: BoardBoot = { path, source, mode: 'static', props: {}, load: (target) => versionSource(n, target, files), report: () => undefined };
    iframe.__dcBoot = boot;
    iframe.srcdoc = frameDocument(path, source, urls(n), { canvas: true });
  }, [n, files, uses, path, source]);
  return <iframe ref={ref} title={`${path} (version ${n})`} sandbox="allow-scripts allow-same-origin" className="pointer-events-none block border-0 bg-white" style={{ width: entry.w, height: entry.h }} />;
}

/** A note of a past version: its box, text and stroke, simplified. */
function PreviewNote({ note }: { note: CanvasNote }) {
  const line = noteStroke(note);
  const stroke = noteColor(line.color, 'stroke', '#1f1f1f');
  if ((note.kind === 'pen' || note.kind === 'line' || note.kind === 'arrow') && note.points?.length) {
    const b = noteBounds(note);
    const points = note.points.map(([x, y]) => `${note.x + x - b.x},${note.y + y - b.y}`).join(' ');
    return (
      <svg className="pointer-events-none absolute overflow-visible" style={{ left: b.x, top: b.y, width: Math.max(1, b.w), height: Math.max(1, b.h), opacity: noteOpacity(note) }}>
        <polyline points={points} fill="none" stroke={stroke} strokeWidth={line.width} strokeDasharray={line.dash?.join(' ')} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  const r = noteRect(note);
  if (note.kind === 'image' && note.src) {
    const turn = note.rotate || note.flipX || note.flipY ? `rotate(${note.rotate ?? 0}deg) scale(${note.flipX ? -1 : 1},${note.flipY ? -1 : 1})` : undefined;
    return (
      <div className="pointer-events-none absolute" style={{ left: r.x, top: r.y, width: r.w, height: r.h, transform: turn }}>
        <NoteStill note={note} />
      </div>
    );
  }
  // A shape's look may be all in its css; a text note's `color` is its ink.
  const shape = note.kind === 'rect' || note.kind === 'oval' ? (reactStyle(shapeLook(note).dom) as CSSProperties) : null;
  const title = note.kind === 'title1';
  return (
    <div
      className={cn('pointer-events-none absolute overflow-hidden whitespace-pre-wrap break-words p-2 text-[14px] leading-snug text-[#1f1f1f]', title && 'p-0 text-[28px] font-semibold')}
      style={{
        left: r.x,
        top: r.y,
        width: r.w,
        minHeight: title ? undefined : r.h,
        ...(shape ?? { color: noteColor(note.color, 'stroke', '#1f1f1f'), background: title ? undefined : noteColor(note.fill, 'sticky', DEFAULT_STICKY) }),
      }}
    >
      {note.text}
    </div>
  );
}

/** The page of a version to show: the viewer's page if that version has it, else its first. */
function pageIn(canvas: Canvas, viewPage: string | null): string | null {
  return canvas.pages.some((p) => p.id === viewPage) ? viewPage : (canvas.pages[0]?.id ?? null);
}

/** An artboard's name over it. */
const boardName = (path: string, entry: BoardEntry): string => entry.title || path.replace(/\.dc\.html$/, '');

/** Where everything a version shows of a page is, in world px. */
const contentRects = (version: DesignVersion, shown: PageContent) => [
  ...shown.boards.map((path) => version.canvas.boards[path]!),
  ...shown.notes.map((id) => noteRect(version.canvas.notes[id]!)),
];

/** What a version shows of a page: its artboards, then its notes. */
function VersionContent({ version, shown }: { version: DesignVersion; shown: PageContent }) {
  return (
    <>
      {shown.boards.map((path) => {
        const entry = version.canvas.boards[path]!;
        const source = version.boards[path];
        return (
          <div
            key={path}
            className="absolute overflow-hidden bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.08),0_2px_8px_rgba(0,0,0,0.06)]"
            style={{ left: entry.x, top: entry.y, width: entry.w, height: entry.h, borderRadius: entry.radius }}
          >
            {source != null ? <PreviewBoard n={version.n} files={version.files} uses={/<dc-import|<x-import/i.test(source) ? version.parts : version.assets} path={path} source={source} entry={entry} /> : <div className="flex size-full items-center justify-center text-xs text-fg-subtle">No file in this version</div>}
          </div>
        );
      })}
      {shown.notes.map((id) => (
        <PreviewNote key={id} note={version.canvas.notes[id]!} />
      ))}
    </>
  );
}

/** The read-only preview of a past version, over the canvas: that version's artboards and notes on the viewer's page. */
export function HistoryPreview(): ReactNode {
  const readOnly = useDocument((s) => s.readOnly);
  const currentBoards = useDocument((s) => s.canvas.boards);
  const viewPage = useView((s) => s.page);
  const preview = designHistory.store((s) => s.preview);
  const shown = useMemo(() => {
    if (!preview) return { boards: [], notes: [] } satisfies PageContent;
    return pageContent(preview.canvas, pageIn(preview.canvas, viewPage));
  }, [preview, viewPage]);

  return (
    <VersionPreview<DesignVersion>
      history={designHistory}
      readOnly={readOnly}
      fitKey={shown}
      bounds={(p) => unionRect(contentRects(p, shown))}
      emptyText={(n) => `This page was empty in version ${n}.`}
      renderWorld={(p) => <VersionContent version={p} shown={shown} />}
      renderOverlay={(p, camera, n, restorable) =>
        shown.boards.map((path) => {
          const entry = p.canvas.boards[path]!;
          return (
            <div key={path} className="absolute flex max-w-[60vw] items-center gap-1.5 text-[12px] text-fg-muted" style={{ left: entry.x * camera.zoom + camera.x, top: entry.y * camera.zoom + camera.y - 24 }}>
              <span className="truncate">{boardName(path, entry)}</span>
              {!currentBoards[path] ? <span className="rounded bg-warning/15 px-1 text-[11px] text-warning">deleted since</span> : null}
              {restorable && p.boards[path] != null ? (
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent/10"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => void restoreBoard(n, path)}
                >
                  Restore artboard
                </button>
              ) : null}
            </div>
          );
        })
      }
    />
  );
}

/** Two versions of the viewer's page side by side, over the canvas. It only reads: restoring stays in the panel. */
export function HistoryCompare(): ReactNode {
  const viewPage = useView((s) => s.page);
  const compared = designHistory.store((s) => s.compared);
  const shown = useMemo(
    () => (compared ? comparedPages(compared.before.preview.canvas, compared.after.preview.canvas, viewPage) : { before: null, after: null }),
    [compared, viewPage],
  );

  return (
    <VersionCompare<DesignVersion>
      history={designHistory}
      viewerId={session().viewer.id}
      fitKey={viewPage}
      bounds={(before, after) => unionRect([...(shown.before ? contentRects(before, shown.before) : []), ...(shown.after ? contentRects(after, shown.after) : [])])}
      emptyText={(_version, _other, side, n) => {
        const content = shown[side];
        if (!content) return `This page was not in version ${n}.`;
        return content.boards.length || content.notes.length ? null : `This page was empty in version ${n}.`;
      }}
      renderWorld={(version, _other, side) => (shown[side] ? <VersionContent version={version} shown={shown[side]} /> : null)}
      renderOverlay={(version, other, side, camera) =>
        shown[side]?.boards.map((path) => {
          const entry = version.canvas.boards[path]!;
          const mark = boardMark(path, side, other.canvas);
          return (
            <div
              key={path}
              className="pointer-events-none absolute flex items-center gap-1.5 text-[12px] text-fg-muted"
              style={{ left: entry.x * camera.zoom + camera.x, top: entry.y * camera.zoom + camera.y - 22, maxWidth: Math.max(72, entry.w * camera.zoom) }}
            >
              <span className="truncate">{boardName(path, entry)}</span>
              {mark ? <span className={cn('shrink-0 rounded px-1 text-[11px]', mark === 'Added' ? 'bg-success/15 text-success' : 'bg-danger/15 text-danger')}>{mark}</span> : null}
            </div>
          );
        })
      }
    />
  );
}
