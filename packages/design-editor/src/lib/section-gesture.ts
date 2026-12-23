import { MAX_SECTION_SIZE, MIN_SECTION_SIZE, type DesignSection } from '@openartifactsai/design-core';
import { isComposingKey } from '@openartifactsai/ui/keys';

export type SectionHandleKind = 'move' | 'resize';

/** A press on a section's title (move) or corner (resize), from pointerdown to pointerup. */
export type SectionGesture = {
  id: string; kind: SectionHandleKind; pointer: number; x: number; y: number;
  worldX: number; worldY: number; zoom: number; started: boolean; item: DesignSection;
};

/** Screen pixels the pointer moves before a press becomes a drag. */
export const SECTION_DRAG_THRESHOLD = 4;

export const clampedSectionSize = (value: number): number => Math.min(MAX_SECTION_SIZE, Math.max(MIN_SECTION_SIZE, value));

/**
 * The pointer's screen offset once the press has become a drag, or null
 * while it has not. Marks the gesture as started.
 */
export function followSectionGesture(gesture: SectionGesture, clientX: number, clientY: number): { dx: number; dy: number } | null {
  const dx = clientX - gesture.x, dy = clientY - gesture.y;
  if (!gesture.started && Math.hypot(dx, dy) < SECTION_DRAG_THRESHOLD) return null;
  gesture.started = true;
  return { dx, dy };
}

/** The one section edit a released drag makes, or null when it makes none. */
export function releasedSectionEdit(gesture: SectionGesture, clientX: number, clientY: number):
  { kind: 'move'; id: string; dx: number; dy: number } | { kind: 'resize'; id: string; w: number; h: number } | null {
  if (!gesture.started) return null;
  const { id, item, zoom } = gesture;
  const dx = Math.round((clientX - gesture.x) / zoom), dy = Math.round((clientY - gesture.y) / zoom);
  if (!dx && !dy) return null;
  if (gesture.kind === 'move') return { kind: 'move', id, dx, dy };
  const w = clampedSectionSize(item.w + dx), h = clampedSectionSize(item.h + dy);
  return w === item.w && h === item.h ? null : { kind: 'resize', id, w, h };
}

type KeyLike = { type: string; key: string; isComposing?: boolean; keyCode?: number };

/**
 * What a key does to a section gesture. Escape cancels a running drag
 * (`cancel`: the key is taken, so it does not also clear the selection) and
 * drops a press that has not become one (`drop`: the key goes on to the
 * canvas). Either way the release that follows edits nothing.
 */
export function sectionGestureKey(gesture: SectionGesture | null, event: KeyLike): 'cancel' | 'drop' | 'ignore' {
  if (!gesture || event.type !== 'keydown' || event.key !== 'Escape' || isComposingKey(event)) return 'ignore';
  return gesture.started ? 'cancel' : 'drop';
}
