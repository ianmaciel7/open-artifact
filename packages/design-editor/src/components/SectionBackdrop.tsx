import { useEffect, useRef, useState, type CSSProperties, type ComponentPropsWithoutRef } from 'react';
import { editDesignSections, pageOf, readDesignSections, type DesignSection } from '@openartifactsai/design-core';
import { isComposingKey, toast } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { useOpenSectionSettings } from './CanvasMenu.tsx';
import { BOARD_THEME_COLORS, CONTAINER_TITLE_GAP_SCALED, containerTitleScaledGap, containerTitleScaleForZoom, hasRoomForContainerTitle, sectionFillColor, sectionInkColor, sectionLineColor, shapePathData } from '@openartifactsai/whiteboard-core';
import { useLiveCamera } from '../services/camera-frame.ts';
import { clampedSectionSize, followSectionGesture, releasedSectionEdit, sectionGestureKey, type SectionGesture, type SectionHandleKind } from '../lib/section-gesture.ts';
import './section-backdrop.css';

type Item = [id: string, item: DesignSection];

const theme = Object.fromEntries((['light', 'dark'] as const).flatMap(scheme => [
  [`--section-fill-${scheme}`, sectionFillColor('white', scheme)],
  [`--section-line-${scheme}`, sectionLineColor('white', scheme)],
  [`--section-ink-${scheme}`, sectionInkColor('white', scheme)],
  [`--section-paper-${scheme}`, BOARD_THEME_COLORS[scheme].paper],
])) as CSSProperties;

/** A section is a backdrop, never an invisible overlay over its artboards. */
export function SectionBackdrop({ items, hoveredId }: { items: readonly Item[]; hoveredId: string | null }) {
  const { x, y, zoom } = useLiveCamera();
  const scale = containerTitleScaleForZoom(zoom);
  return (
    <div className="design-section-backdrop" style={{ ...theme, transform: `translate(${x}px, ${y}px) scale(${zoom})` }}>
      {items.map(([id, item]) => (
        <div key={id} data-design-section={id} className="design-section-frame" style={{ left: item.x, top: item.y, width: item.w, height: item.h }}>
          <svg width={item.w} height={item.h} viewBox={`0 0 ${item.w} ${item.h}`} aria-hidden="true">
            <path d={shapePathData('frame', item.w, item.h)} />
          </svg>
          {hasRoomForContainerTitle(item, zoom) ? (
            <div className="design-section-title" data-hovered={hoveredId === id || undefined} dir="auto" style={{
              scale: String(scale),
              maxWidth: Math.max(0, item.w / scale - 8),
              ...(zoom < 1 ? { bottom: `calc(100% + ${containerTitleScaledGap + CONTAINER_TITLE_GAP_SCALED}px)`, transformOrigin: '-4px calc(100% + 2px)' } : {}),
            }}>{item.title}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

type HandleKind = SectionHandleKind;
type SectionDrag = SectionGesture;
const clampedSize = clampedSectionSize;

/** Only title and corner controls have a hit area. Keep the frame interior transparent. */
export function SectionHandles({ items, boardPaths, onTitleHover }: { items: readonly Item[]; boardPaths: readonly string[]; onTitleHover: (id: string | null) => void }) {
  const camera = useLiveCamera();
  const canvas = useDocument(s => s.canvas);
  const open = useOpenSectionSettings();
  const [ghost, setGhost] = useState<{ id: string; kind: HandleKind; dx: number; dy: number } | null>(null);
  const drag = useRef<SectionDrag | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [titleEdit, setTitleEdit] = useState<{ id: string; original: string } | null>(null);
  const activeTitleEdit = useRef<typeof titleEdit>(null);

  function beginTitleEdit(id: string, title: string) {
    setSelected(id);
    onTitleHover(null);
    const edit = { id, original: title };
    activeTitleEdit.current = edit;
    setTitleEdit(edit);
  }

  function endTitleEdit(value: string, save: boolean) {
    const draft = activeTitleEdit.current;
    if (!draft) return;
    activeTitleEdit.current = null;
    setTitleEdit(null);
    const title = value.trim();
    if (!save || !title || title === draft.original) return;
    const doc = useDocument.getState();
    const view = useView.getState();
    const current = readDesignSections(doc.canvas.sections)?.items[draft.id];
    if (doc.readOnly || view.screen || view.tool !== 'select' || view.spacePan || !current ||
      pageOf(doc.canvas, current) !== view.page || current.title !== draft.original) return;
    const next = editDesignSections(doc.canvas, { kind: 'rename', id: draft.id, title });
    if (next) doc.updateCanvas(() => next, 'Rename section');
  }
  const ignoreClick = useRef(false);
  const scale = containerTitleScaleForZoom(camera.zoom);
  const visualScale = camera.zoom * scale;
  const reset = () => { drag.current = null; setGhost(null); };
  const cameraMatches = (d: SectionDrag) => d.worldX === camera.x && d.worldY === camera.y && d.zoom === camera.zoom;

  // Escape drops the section's own drag, as it drops a board drag: no ghost, and the release edits nothing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const action = sectionGestureKey(drag.current, event);
      if (action === 'ignore') return;
      ignoreClick.current = true;
      drag.current = null;
      setGhost(null);
      if (action === 'cancel') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const handlers = (id: string, item: DesignSection, kind: HandleKind): ComponentPropsWithoutRef<'button'> => ({
    onPointerDown: e => {
      e.stopPropagation();
      if (e.button !== 0 || !e.isPrimary) return;
      ignoreClick.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id, kind, pointer: e.pointerId, x: e.clientX, y: e.clientY, worldX: camera.x, worldY: camera.y, zoom: camera.zoom, started: false, item };
    },
    onPointerMove: e => {
      const d = drag.current;
      if (d?.id !== id || d.kind !== kind || d.pointer !== e.pointerId) return;
      e.stopPropagation();
      if (!cameraMatches(d)) { ignoreClick.current = true; reset(); return; }
      const offset = followSectionGesture(d, e.clientX, e.clientY);
      if (!offset) return;
      ignoreClick.current = true;
      setGhost({ id, kind, ...offset });
    },
    onPointerUp: e => {
      const d = drag.current;
      if (d?.id !== id || d.kind !== kind || d.pointer !== e.pointerId) return;
      e.stopPropagation();
      reset();
      if (!d.started) return;
      const doc = useDocument.getState();
      const view = useView.getState();
      const entries = readDesignSections(doc.canvas.sections)?.items;
      if (doc.readOnly || view.screen || view.tool !== 'select' || view.spacePan || !entries || entries[id] !== d.item ||
        pageOf(doc.canvas, d.item) !== view.page || !cameraMatches(d)) return;
      const edit = releasedSectionEdit(d, e.clientX, e.clientY);
      if (!edit) return;
      const next = editDesignSections(doc.canvas, edit);
      if (!next) {
        toast.add({ title: kind === 'move' ? 'Could not move this section. Check if a member is locked.' : 'Could not resize this section.' });
        return;
      }
      doc.updateCanvas(() => next, kind === 'move' ? 'Move section' : 'Resize section');
    },
    onPointerCancel: reset,
    onLostPointerCapture: reset,
    onDoubleClick: e => {
      e.stopPropagation();
      if (kind === 'move' && !ignoreClick.current) beginTitleEdit(id, item.title);
    },
    onClick: e => {
      e.stopPropagation();
      if (ignoreClick.current && e.detail) { ignoreClick.current = false; return; }
      if (kind === 'resize') open(id);
      else if (!e.detail) beginTitleEdit(id, item.title);
      else { setSelected(id); onTitleHover(null); }
    },
  });

  const overlapsBoard = (left: number, top: number, width: number, height: number): boolean => boardPaths.some(path => {
    const b = canvas.boards[path];
    return b && camera.x + b.x * camera.zoom < left + width && camera.x + (b.x + b.w) * camera.zoom > left &&
      camera.y + b.y * camera.zoom < top + height && camera.y + (b.y + b.h) * camera.zoom > top;
  });

  return (
    <div className="design-section-controls" style={theme}>
      {items.map(([id, item]) => {
        if (!hasRoomForContainerTitle(item, camera.zoom)) return null;
        const scaled = camera.zoom < 1;
        const gap = scaled ? containerTitleScaledGap + CONTAINER_TITLE_GAP_SCALED : 6;
        const anchor = scaled ? 24 : 28;
        const left = camera.x + (item.x + 4 * scale) * camera.zoom;
        const bottom = camera.y + (item.y - gap + (anchor - 22) * (1 - scale)) * camera.zoom;
        const width = Math.min(item.w * camera.zoom - 8, Math.max(32, (item.title.length * 9 + 12) * visualScale));
        const corner = 24;
        const right = camera.x + (item.x + item.w) * camera.zoom;
        const base = camera.y + (item.y + item.h) * camera.zoom;
        const cornerLeft = right - corner / 2, cornerTop = base - corner / 2;
        return <div key={id} className="design-section-control-group">
          {selected === id ? <div className="design-section-selected-frame" data-selected-section-frame={id}
            aria-hidden="true" style={{ left: camera.x + item.x * camera.zoom, top: camera.y + item.y * camera.zoom,
              width: item.w * camera.zoom, height: item.h * camera.zoom }} /> : null}
          {!overlapsBoard(left, bottom - 22 * visualScale, width, 22 * visualScale) ?
            titleEdit?.id === id ? <input
              key={`section-title-${id}`} className="design-section-title-input" data-section-title-input={id}
              aria-label="Section title" dir="auto" maxLength={200} defaultValue={titleEdit.original}
              style={{ left, top: bottom - 22 * visualScale, width: Math.min(item.w * camera.zoom - 8, Math.max(width, 160)),
                height: 22 * visualScale, fontSize: 16 * visualScale }}
              ref={input => { if (input && input !== document.activeElement) { input.focus(); input.select(); } }}
              onPointerDown={e => e.stopPropagation()}
              onDoubleClick={e => e.stopPropagation()}
              onBlur={e => endTitleEdit(e.currentTarget.value, true)}
              onKeyDown={e => {
                e.stopPropagation();
                if (isComposingKey(e.nativeEvent) || (e.key !== 'Enter' && e.key !== 'Escape')) return;
                e.preventDefault();
                endTitleEdit(e.currentTarget.value, e.key === 'Enter');
                queueMicrotask(() => document.querySelector<HTMLButtonElement>(`[data-section-handle="${CSS.escape(id)}"]:not([data-section-resize])`)?.focus());
              }} /> : <button
              type="button" data-section-handle={id} className="design-section-handle" aria-label={`Rename ${item.title}`}
              aria-pressed={selected === id}
              title={`Drag to move · Double-click to rename ${item.title}`}
              style={{ left, top: bottom - 22 * visualScale, width, height: 22 * visualScale }}
              onPointerEnter={e => { if (e.pointerType !== 'touch' && selected !== id) onTitleHover(id); }}
              onPointerLeave={() => onTitleHover(null)}
              onBlur={() => setSelected(current => current === id ? null : current)}
              {...handlers(id, item, 'move')} /> : null}
          {!overlapsBoard(cornerLeft, cornerTop, corner, corner) ? <button
            type="button" data-section-handle={id} data-section-resize="" className="design-section-handle design-section-resize"
            aria-label={`Resize ${item.title}`} title={`Drag to resize · Click for exact size`}
            style={{ left: cornerLeft, top: cornerTop, width: corner, height: corner }}
            {...handlers(id, item, 'resize')} /> : null}
        </div>;
      })}
      {ghost && items.map(([id, item]) => id === ghost.id ? <div key={id} aria-hidden="true" className="design-section-ghost"
        style={{
          left: camera.x + item.x * camera.zoom + (ghost.kind === 'move' ? ghost.dx : 0),
          top: camera.y + item.y * camera.zoom + (ghost.kind === 'move' ? ghost.dy : 0),
          width: clampedSize(item.w + (ghost.kind === 'resize' ? ghost.dx / camera.zoom : 0)) * camera.zoom,
          height: clampedSize(item.h + (ghost.kind === 'resize' ? ghost.dy / camera.zoom : 0)) * camera.zoom,
        }} /> : null)}
    </div>
  );
}
