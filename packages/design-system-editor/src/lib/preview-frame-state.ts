/**
 * What a component card shows for its `preview.html`. An empty file, one of
 * only whitespace or one that holds nothing but the `@dsCard` marker has no
 * preview, like a missing file: the card says "No preview" at its minimum
 * height instead of a blank frame, and a height measured from markup that is
 * gone no longer holds the card open.
 */

/** A preview's own markup, without the `<!-- @dsCard … -->` marker on line 1. */
export function previewMarkup(preview: string): string {
  return preview.replace(/^\s*<!--\s*@dsCard[\s\S]*?-->\s*/, '');
}

export interface PreviewFrameState {
  /** The file has markup to show. */
  hasPreview: boolean;
  /** Its frame mounts now (it has markup and the card is near). */
  shouldMount: boolean;
  /** The card's height at the design width. */
  rowHeight: number;
}

/**
 * The state of one card. A preview that has markup but has not mounted yet
 * (scrolled away) keeps the height it measured, so the list does not jump.
 */
export function previewFrameState(preview: string | null | undefined, visible: boolean, minimumHeight: number, contentHeight: number): PreviewFrameState {
  const hasPreview = typeof preview === 'string' && previewMarkup(preview).trim() !== '';
  return {
    hasPreview,
    shouldMount: hasPreview && visible,
    rowHeight: Math.max(minimumHeight, hasPreview ? contentHeight : 0),
  };
}
