import { boardReviewState, type BoardReviewState, type Rect } from '@openartifactsai/design-core';
import { toScreen, type Camera } from '../state/view.ts';

export function projectBox(camera: Camera, { x, y, w, h }: Rect) {
  const point = toScreen(camera, x, y);
  return { left: point.x, top: point.y, width: w * camera.zoom, height: h * camera.zoom };
}

/** Keep chrome for artboards within 240 screen pixels of the viewport. */
export function boardChromeBox(camera: Camera, rect: Rect, viewport: { width: number; height: number }) {
  const box = projectBox(camera, rect);
  const margin = 240;
  if (box.width < 24 || box.left > viewport.width + margin || box.top > viewport.height + margin || box.left + box.width < -margin || box.top + box.height < -margin) return null;
  return box;
}

/** Readiness is recorded in the canvas; do not show an approval mark until the source has loaded. */
export function boardReviewBadgeState(entry: object | undefined, source: string | null | undefined): BoardReviewState {
  const state = boardReviewState(entry, source ?? undefined);
  return source == null && state !== 'ready' ? 'none' : state;
}
