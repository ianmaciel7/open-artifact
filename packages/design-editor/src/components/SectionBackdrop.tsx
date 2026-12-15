import { useRef, useState, type CSSProperties } from 'react';
import { editDesignSections, pageOf, readDesignSections, type DesignSection } from '@openartifactsai/design-core';
import { toast } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { useOpenSectionSettings } from './CanvasMenu.tsx';
import { BOARD_THEME_COLORS, CONTAINER_TITLE_GAP_SCALED, containerTitleScaledGap, containerTitleScaleForZoom, hasRoomForContainerTitle, sectionFillColor, sectionInkColor, sectionLineColor, shapePathData } from '@openartifactsai/whiteboard-core';
import { useLiveCamera } from '../services/camera-frame.ts';
import './section-backdrop.css';

type Item = [id: string, item: DesignSection];

const theme = Object.fromEntries((['light', 'dark'] as const).flatMap(scheme => [
  [`--section-fill-${scheme}`, sectionFillColor('white', scheme)],
  [`--section-line-${scheme}`, sectionLineColor('white', scheme)],
  [`--section-ink-${scheme}`, sectionInkColor('white', scheme)],
  [`--section-paper-${scheme}`, BOARD_THEME_COLORS[scheme].paper],
])) as CSSProperties;

/** A section is a backdrop, never an invisible overlay over its artboards. */
export function SectionBackdrop({ items }: { items: readonly Item[] }) {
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
            <div className="design-section-title" dir="auto" style={{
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

/** Only the title has a hit area; the frame interior remains transparent to the editor. */
export function SectionHandles({ items, boardPaths }: { items: readonly Item[]; boardPaths: readonly string[] }) {
  const camera = useLiveCamera();
  const canvas = useDocument(s => s.canvas);
  const open = useOpenSectionSettings();
  const [ghost, setGhost] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; worldX: number; worldY: number; zoom: number; started: boolean; item: DesignSection } | null>(null);
  const ignoreClick = useRef(false);
  const scale = containerTitleScaleForZoom(camera.zoom);
  const visualScale = camera.zoom * scale;
  const reset = () => { drag.current = null; setGhost(null); };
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
        // A later artboard overlapping the title keeps its own pointer area.
        const blocked = boardPaths.some(path => {
          const b = canvas.boards[path];
          return b && camera.x + b.x * camera.zoom < left + width && camera.x + (b.x + b.w) * camera.zoom > left &&
            camera.y + b.y * camera.zoom < bottom && camera.y + (b.y + b.h) * camera.zoom > bottom - 22 * visualScale;
        });
        if (blocked) return null;
        return <button key={id} type="button" data-section-handle={id}
          className="design-section-handle" aria-label={`Manage ${item.title}`} title={`Drag to move · Click to manage ${item.title}`}
          style={{ left, top: bottom - 22 * visualScale, width, height: 22 * visualScale }}
          onPointerDown={e => {
            e.stopPropagation();
            if (e.button !== 0 || !e.isPrimary) return;
            ignoreClick.current = false;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, worldX: camera.x, worldY: camera.y, zoom: camera.zoom, started: false, item };
          }}
          onPointerMove={e => {
            const d = drag.current;
            if (d?.id !== id || d.pointer !== e.pointerId) return;
            e.stopPropagation();
            if (d.worldX !== camera.x || d.worldY !== camera.y || d.zoom !== camera.zoom) { ignoreClick.current = true; reset(); return; }
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (!d.started && Math.hypot(dx, dy) < 4) return;
            d.started = true;
            ignoreClick.current = true;
            setGhost({ id, dx, dy });
          }}
          onPointerUp={e => {
            const d = drag.current;
            if (d?.id !== id || d.pointer !== e.pointerId) return;
            e.stopPropagation();
            reset();
            if (!d.started) return;
            const doc = useDocument.getState();
            const view = useView.getState();
            const entries = readDesignSections(doc.canvas.sections)?.items;
            if (doc.readOnly || view.screen || view.tool !== 'select' || view.spacePan || !entries || entries[id] !== d.item ||
              pageOf(doc.canvas, d.item) !== view.page || d.worldX !== camera.x || d.worldY !== camera.y || d.zoom !== camera.zoom) return;
            const dx = (e.clientX - d.x) / d.zoom, dy = (e.clientY - d.y) / d.zoom;
            if (!dx && !dy) return;
            const next = editDesignSections(doc.canvas, { kind: 'move', id, dx, dy });
            if (!next) { toast.add({ title: 'Could not move this section. Check if a member is locked.' }); return; }
            doc.updateCanvas(() => next, 'Move section');
          }}
          onPointerCancel={reset} onLostPointerCapture={reset}
          onDoubleClick={e => e.stopPropagation()}
          onClick={e => {
            e.stopPropagation();
            if (ignoreClick.current && e.detail) { ignoreClick.current = false; return; }
            open(id);
          }}
        />;
      })}
      {ghost && items.map(([id, item]) => id === ghost.id ? <div key={id} aria-hidden="true" className="design-section-ghost"
        style={{ left: camera.x + item.x * camera.zoom + ghost.dx, top: camera.y + item.y * camera.zoom + ghost.dy, width: item.w * camera.zoom, height: item.h * camera.zoom }} /> : null)}
    </div>
  );
}
