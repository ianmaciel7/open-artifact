import { assertMayExport, saveFile } from '@openartifactsai/editor-kit';
import { exportBoardFile } from '../export/board-file.ts';
import { useBoard } from '../state/board.ts';
import { currentMeasures } from '../state/measures.ts';
import { pagePreviewEnabled, resolvePreviewPageId, usePagePreview } from './page-preview.ts';
import { maybeSession } from './session.ts';

export function canExportPagePreview(): boolean {
  return pagePreviewEnabled && maybeSession()?.downloads != null;
}

/** Builds the portable native JSON from the already projected editor snapshot. Never falls back around host policy. */
export async function exportPagePreview(): Promise<void> {
  const downloads = maybeSession()?.downloads;
  if (!pagePreviewEnabled || !downloads) throw new Error('This host has not granted downloads.');
  const { board } = useBoard.getState();
  const pages = board.content.pages?.pages;
  const pageId = resolvePreviewPageId(pages, usePagePreview.getState().pageId);
  const page = pages?.find((item) => item.id === pageId);
  const title = [page?.title ?? 'Page 1', board.title].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  const elements = board.content.elements.map(({ pageId: _page, ...element }) => {
    if (element.type !== 'html') return element;
    const { state: _state, ...portable } = element;
    return portable;
  });
  const measures = currentMeasures();
  await assertMayExport(downloads);
  const { name, data } = await exportBoardFile({ board: { title, content: { elements } }, ...(measures ? { measures } : {}) });
  await saveFile(downloads, name, data);
}
