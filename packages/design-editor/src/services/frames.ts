/**
 * Registry of mounted artboard frames, so canvas code can reach a board's
 * runtime (`window.__dc` inside the frame) by path.
 */

import type { BoardApi } from '@openartifactsai/dc';
import type { ViewportEvidence } from '@openartifactsai/design-core';
import { classifyOverflow, type OverflowFinding } from '../lib/layout-overflow.ts';

const frames = new Map<string, HTMLIFrameElement>();

/** Records the frame of an artboard (the canvas and the focused view each mount one; the last wins). */
export function registerFrame(path: string, iframe: HTMLIFrameElement): () => void {
  frames.set(path, iframe);
  return () => {
    if (frames.get(path) === iframe) frames.delete(path);
  };
}

/** The frame element of an artboard. */
export function frameOf(path: string): HTMLIFrameElement | null {
  return frames.get(path) ?? null;
}

/** The runtime API of an artboard, once it booted. */
export function boardApi(path: string): BoardApi | null {
  try {
    return frames.get(path)?.contentWindow?.__dc ?? null;
  } catch {
    return null;
  }
}

/** Tells every mounted board that some artboards changed (for `<dc-import>` children). */
export function invalidateAll(paths: readonly string[]): void {
  for (const path of frames.keys()) boardApi(path)?.invalidate(paths);
}

/** Read-only viewport overflow evidence from an already mounted, accessible artboard.
 * Null means unavailable, not a successful check. No frame is mounted or resized here.
 */
export function boardViewportOverflow(path: string): OverflowFinding[] | null {
  return boardViewportEvidence(path)?.findings ?? null;
}

export function boardViewportEvidence(path: string): ViewportEvidence | null {
  try {
    const doc = frameOf(path)?.contentDocument;
    const view = doc?.defaultView;
    const root = doc?.scrollingElement;
    if (!doc || !view || !root || !boardApi(path) || root.clientWidth <= 0 || root.clientHeight <= 0) return null;
    const style = view.getComputedStyle(root);
    return { width: root.clientWidth, findings: classifyOverflow({
      clientWidth: root.clientWidth,
      clientHeight: root.clientHeight,
      scrollWidth: root.scrollWidth,
      scrollHeight: root.scrollHeight,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
    }) };
  } catch {
    return null;
  }
}
