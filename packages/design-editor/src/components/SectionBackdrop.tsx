import type { CSSProperties } from 'react';
import type { DesignSection } from '@openartifactsai/design-core';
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
