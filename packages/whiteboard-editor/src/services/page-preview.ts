/// <reference types="vite/client" />

import { DEFAULT_BOARD_PAGE_ID, elementsForBoardPage, type Board } from '@openartifactsai/whiteboard-core';
import { create } from 'zustand';

/** Requires a dedicated build and an explicit per-load opt-in. Never changes a host permission. */
export const pagePreviewEnabled = import.meta.env.VITE_WHITEBOARD_PAGE_PREVIEW === '1'
  && new URLSearchParams(window.location.search).get('open_artifacts_page_preview') === '1';

export const usePagePreview = create<{ pageId: string }>(() => ({ pageId: DEFAULT_BOARD_PAGE_ID }));

export function projectPagePreview(board: Board, preferred: string): Board {
  const pageId = board.content.pages?.pages.some((page) => page.id === preferred) ? preferred : DEFAULT_BOARD_PAGE_ID;
  return { ...board, content: { ...board.content, elements: elementsForBoardPage(board.content, pageId) } };
}
