import { escapeText } from '@openartifactsai/dc';
import type { CanvasNote, Rect } from '@openartifactsai/design-core';
import { noteTransformCss } from './note-html.ts';
import { noteBounds } from './notes.ts';

/** Numeric-only geometry for export, matching the native object's default footprint. */
export function htmlEmbedBounds(note: CanvasNote): Rect {
  const value = noteBounds(note);
  const coordinate = (n: number) => typeof n === 'number' && Number.isFinite(n) ? n : 0;
  const dimension = (n: number, fallback: number) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : fallback;
  return { x: coordinate(value.x), y: coordinate(value.y), w: dimension(value.w, 360), h: dimension(value.h, 160) };
}

/** Never reads source/state or starts an iframe: export an inert, labelled box at the canvas position. */
export function figmaHtmlEmbedPlaceholder(note: CanvasNote, origin: { x: number; y: number }): string {
  const { x, y, w, h } = htmlEmbedBounds(note);
  const rotation = typeof note.rotate === 'number' && Number.isFinite(note.rotate) ? note.rotate : undefined;
  const transform = noteTransformCss({ x, y, rotate: rotation, flipX: note.flipX === true, flipY: note.flipY === true });
  const title = typeof note.title === 'string' && note.title.trim() ? note.title : 'HTML embed';
  return `<section data-html-embed-placeholder style="position:absolute;left:${x - origin.x}px;top:${y - origin.y}px;width:${w}px;height:${h}px;box-sizing:border-box;overflow:hidden;border:1px solid #d4d4d4;border-radius:8px;background:white;color:#262626;padding:12px;${transform}"><strong>${escapeText(title)}</strong><p style="margin:4px 0 0">Interactive HTML not included in this export.</p></section>`;
}
