import { setBoardReview, type BoardReviewStatus, type Canvas } from '@openartifactsai/design-core';

/** Small command boundary: no UI or persistence is implied by a local canvas update. */
export interface ReviewDocument {
  readonly readOnly: boolean;
  readonly canvasError: string | null;
  readonly canvas: Canvas;
  readonly boards: Readonly<Record<string, { source?: string | null } | undefined>>;
  updateCanvas(recipe: (canvas: Canvas) => Canvas, label?: string): void;
}

export type ReviewCommandResult = 'read-only' | 'unavailable-canvas' | 'missing-artboard' | 'unloaded-artboard' | 'unchanged' | 'changed';

/** Report a change only if updateCanvas actually changed the local canvas. */
export function applyArtboardReview(getDocument: () => ReviewDocument, path: string, status: BoardReviewStatus | null, label: string): ReviewCommandResult {
  const doc = getDocument();
  if (doc.readOnly) return 'read-only';
  if (doc.canvasError) return 'unavailable-canvas';
  if (!doc.canvas.boards[path]) return 'missing-artboard';
  const source = doc.boards[path]?.source;
  if (status === 'approved' && source == null) return 'unloaded-artboard';
  const before = doc.canvas;
  doc.updateCanvas((canvas) => setBoardReview(canvas, path, status, source ?? undefined), label);
  return getDocument().canvas === before ? 'unchanged' : 'changed';
}
