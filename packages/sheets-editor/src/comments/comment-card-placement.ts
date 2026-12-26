import type { AnchorState } from '@openartifactsai/editor-kit';
import type { PagePoint } from './page-comments.ts';

interface CommentViewFrame {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
}

/** A thread remains readable without a currently locatable grid marker; its fallback is never an anchor. */
export function commentCardViewPlacement(place: PagePoint | undefined, frame: CommentViewFrame): { corner: PagePoint; state: AnchorState } {
  return place === undefined
    ? { corner: { x: frame.width / 2, y: frame.height / 2 }, state: 'detached' }
    : { corner: { x: place.x - frame.scrollX, y: place.y - frame.scrollY }, state: 'ok' };
}

/** A missing on-screen position does not prove that the stored Sheets anchor was deleted. */
export function sheetCommentStateNote(state: AnchorState): string | null {
  if (state === 'detached') return "These cells cannot currently be located in the grid.";
  if (state === 'orphaned') return 'What this was on has been deleted.';
  return null;
}
