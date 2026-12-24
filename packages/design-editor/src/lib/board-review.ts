/**
 * An artboard's review status in the editor: the mark beside its title and
 * the items its menu offers. The status itself lives in canvas.json
 * (design-core `review.ts`); an edit after an approval reads as changed since.
 */

import { BOARD_REVIEW_LABELS, type BoardReviewState, type BoardReviewStatus } from '@openartifactsai/design-core';

/** One menu item: the status it sets (null clears it). */
export interface ReviewMenuItem {
  status: BoardReviewStatus | null;
  label: string;
}

const READY: ReviewMenuItem = { status: 'ready', label: 'Mark ready for review' };
const APPROVE: ReviewMenuItem = { status: 'approved', label: 'Approve' };
const CLEAR: ReviewMenuItem = { status: null, label: 'Clear review status' };

/** The items an artboard's menu offers for its current state. */
export function reviewMenu(state: BoardReviewState): ReviewMenuItem[] {
  switch (state) {
    case 'none':
      return [READY, APPROVE];
    case 'ready':
      return [APPROVE, CLEAR];
    case 'approved':
      return [READY, CLEAR];
    case 'changed':
      return [{ status: 'approved', label: 'Approve again' }, READY, CLEAR];
  }
}

/** The mark beside the title, or null for none. */
export function reviewMark(state: BoardReviewState): { label: string; tone: 'pending' | 'approved' | 'changed' } | null {
  if (state === 'none') return null;
  return { label: BOARD_REVIEW_LABELS[state], tone: state === 'ready' ? 'pending' : state };
}

/** The undo step's name for setting a status. */
export function reviewUndoLabel(status: BoardReviewStatus | null): string {
  return status === null ? 'Clear review status' : status === 'ready' ? 'Mark ready for review' : 'Approve artboard';
}
