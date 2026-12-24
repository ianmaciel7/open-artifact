/**
 * Drawing a kept version of the design from that version's own files, and
 * what two versions side by side show: the page they have in common, and
 * which artboards only one of them has.
 */

import { boardsOnPage, notesOnPage, type Canvas } from '@openartifactsai/design-core';
import { API } from '@openartifactsai/runtime/http-api';

/**
 * Absolute URL of `project/` as version `n` left it (with trailing slash): the base of its artboards, so the styles,
 * tokens, fonts and pictures they name are that version's, never the current ones.
 */
export function versionProjectUrl(n: number, pageUrl: string): string {
  return new URL(`${API.historyTree}/${n}/project/`, pageUrl).toString();
}

/** What a version shows of a page: its artboards (back to front) and notes, by path and id. */
export interface PageContent {
  boards: string[];
  notes: string[];
}

export function pageContent(canvas: Canvas, page: string | null): PageContent {
  return { boards: boardsOnPage(canvas, page), notes: notesOnPage(canvas, page) };
}

/**
 * The one page both sides show: the viewer's page when either version has it, else the newer version's first. A side
 * that did not have that page is `null`; one with no pages at all shows everything it had as the first page.
 */
export function comparedPages(before: Canvas, after: Canvas, viewPage: string | null): { before: PageContent | null; after: PageContent | null } {
  const has = (canvas: Canvas, page: string | null): boolean => canvas.pages.some((p) => p.id === page);
  const first = after.pages[0]?.id ?? before.pages[0]?.id ?? null;
  const page = has(before, viewPage) || has(after, viewPage) ? viewPage : first;
  const side = (canvas: Canvas): PageContent | null => {
    if (!canvas.pages.length) return page === first ? pageContent(canvas, null) : null;
    return has(canvas, page) ? pageContent(canvas, page) : null;
  };
  return { before: side(before), after: side(after) };
}

/** How an artboard on one side is marked when the other version has no such artboard. */
export function boardMark(path: string, side: 'before' | 'after', other: Canvas): 'Removed' | 'Added' | null {
  if (other.boards[path]) return null;
  return side === 'before' ? 'Removed' : 'Added';
}
