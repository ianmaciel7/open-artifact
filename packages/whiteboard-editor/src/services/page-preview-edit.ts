import { DEFAULT_BOARD_PAGE_ID, documentSha256, elementPath, elementsForBoardPage, MAX_TEXT_CHARS } from '@openartifactsai/whiteboard-core';
import { pagePreviewEditRequested, resolvePreviewPageId, usePagePreview } from './page-preview.ts';
import { maybeSession } from './session.ts';
import { liveBoard } from './sync.ts';

export function canEditPreviewNote(): boolean {
  return pagePreviewEditRequested && maybeSession()?.canEditPreview === true && liveBoard()?.canEdit() === true;
}

/** Patches one still-current note and refuses instead of overwriting a concurrent host edit. */
export async function savePreviewNote(id: string, expected: string, text: string): Promise<boolean> {
  const doc = liveBoard();
  const session = maybeSession();
  if (!doc || !session || !canEditPreviewNote() || text.length > MAX_TEXT_CHARS || expected === text) return false;
  const current = doc.content();
  const page = resolvePreviewPageId(current.pages?.pages, usePagePreview.getState().pageId);
  const note = elementsForBoardPage(current, page).find((element) => element.id === id);
  if (note?.type !== 'note' || note.locked || note.text !== expected) return false;
  const path = elementPath(note.id);
  try {
    const raw = await session.db.get(path);
    if (!raw || !canEditPreviewNote() || liveBoard() !== doc || resolvePreviewPageId(doc.content().pages?.pages, usePagePreview.getState().pageId) !== page) return false;
    if (raw.type !== 'note' || raw.locked === true || (raw.text ?? '') !== expected) return false;
    if ((raw.pageId ?? DEFAULT_BOARD_PAGE_ID) !== page) return false;
    await doc.writeNow([{ op: 'update', path, patch: { text, words: null }, ifMatch: documentSha256(raw) }]);
    return true;
  } catch {
    return false;
  }
}
