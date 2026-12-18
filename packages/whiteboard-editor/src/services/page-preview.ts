/// <reference types="vite/client" />

import { DEFAULT_BOARD_PAGE_ID, elementsForBoardPage, type Board, type BoardContent } from '@openartifactsai/whiteboard-core';
import { create } from 'zustand';

/** Requires a dedicated build and an explicit per-load opt-in. Never changes a host permission. */
export const pagePreviewEnabled = import.meta.env?.VITE_WHITEBOARD_PAGE_PREVIEW === '1'
  && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('open_artifacts_page_preview') === '1';

export const pagePreviewEditRequested = pagePreviewEnabled
  && new URLSearchParams(window.location.search).get('open_artifacts_page_edit') === '1';

const PAGE_PARAM = 'open_artifacts_page';
const initialPage = pagePreviewEnabled ? new URLSearchParams(window.location.search).get(PAGE_PARAM) : null;
export const usePagePreview = create<{ pageId: string }>(() => ({ pageId: initialPage ?? DEFAULT_BOARD_PAGE_ID }));

export function resolvePreviewPageId(pages: NonNullable<BoardContent['pages']>['pages'] | undefined, preferred: string): string {
  return pages?.some((page) => page.id === preferred) ? preferred : DEFAULT_BOARD_PAGE_ID;
}

/** Updates the current authenticated frame URL; never copies or exposes it elsewhere. */
export function selectPreviewPage(pages: NonNullable<BoardContent['pages']>['pages'] | undefined, requested: string): void {
  if (!pagePreviewEnabled) return;
  const pageId = resolvePreviewPageId(pages, requested);
  try {
    const url = new URL(window.location.href);
    url.searchParams.set(PAGE_PARAM, pageId);
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // Some preview frames cannot rewrite their URL. Page switching still works.
  }
  usePagePreview.setState({ pageId });
}


export function projectPagePreview(board: Board, preferred: string): Board {
  const pageId = resolvePreviewPageId(board.content.pages?.pages, preferred);
  return { ...board, content: { ...board.content, elements: elementsForBoardPage(board.content, pageId) } };
}
