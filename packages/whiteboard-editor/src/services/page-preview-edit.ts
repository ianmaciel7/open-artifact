import { appendRawBoardPage, BOARD_PAGES_PATH, readBoardPages, renameBoardPage, reorderRawBoardPages, DEFAULT_BOARD_PAGE_ID, documentSha256, elementPath, elementsForBoardPage, MAX_TEXT_CHARS } from '@openartifactsai/whiteboard-core';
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


/** Changes only the chosen page title; no element writes or implicit legacy migration. */
export async function renamePreviewPage(id: string, expected: string, title: string): Promise<boolean> {
  const doc = liveBoard();
  const session = maybeSession();
  if (!doc || !session || !canEditPreviewNote()) return false;
  const isActive = () => liveBoard() === doc
    && resolvePreviewPageId(doc.content().pages?.pages, usePagePreview.getState().pageId) === id;
  if (!isActive()) return false;
  try {
    const raw = await session.db.get(BOARD_PAGES_PATH);
    if (!raw || !Array.isArray(raw.pages) || !canEditPreviewNote() || !isActive()) return false;
    const pages = readBoardPages(raw);
    if (!pages || pages.pages.find((page) => page.id === id)?.title !== expected) return false;
    const next = renameBoardPage(pages, id, title);
    if (next === pages) return false;
    // Preserve extension fields and untouched entries verbatim rather than serializing the normalized read model.
    const nextTitle = next.pages.find((page) => page.id === id)!.title;
    const patch = raw.pages.map((page) =>
      page !== null && typeof page === 'object' && !Array.isArray(page) && page.id === id
        ? { ...page, title: nextTitle }
        : page);
    await doc.writeNow([{ op: 'update', path: BOARD_PAGES_PATH, patch: { pages: patch }, ifMatch: documentSha256(raw) }]);
    return true;
  } catch {
    return false;
  }
}

/** Updates only the order of existing raw records, conditional on the current host bytes. */
export async function reorderPreviewPage(id: string, expected: readonly string[], step: -1 | 1): Promise<boolean> {
  const doc = liveBoard();
  const session = maybeSession();
  const isActive = () => doc && liveBoard() === doc && canEditPreviewNote()
    && resolvePreviewPageId(doc.content().pages?.pages, usePagePreview.getState().pageId) === id;
  if (!doc || !session || !isActive()) return false;
  try {
    const raw = await session.db.get(BOARD_PAGES_PATH);
    if (!raw || !Array.isArray(raw.pages) || !isActive()) return false;
    const pages = reorderRawBoardPages({ v: raw.v, pages: raw.pages }, expected, id, step);
    if (!pages) return false;
    await doc.writeNow([{ op: 'update', path: BOARD_PAGES_PATH, patch: { pages }, ifMatch: documentSha256(raw) }]);
    return true;
  } catch {
    return false;
  }
}

/** Adds one empty page to a valid manifest, without creating or rewriting any element record. */
export async function createPreviewPage(expected: readonly string[], title: string): Promise<boolean> {
  const doc = liveBoard();
  const session = maybeSession();
  const canWrite = () => doc && liveBoard() === doc && canEditPreviewNote();
  if (!doc || !session || !canWrite()) return false;
  try {
    const raw = await session.db.get(BOARD_PAGES_PATH);
    if (!raw || !Array.isArray(raw.pages) || !canWrite()) return false;
    const id = crypto.randomUUID();
    const pages = appendRawBoardPage({ v: raw.v, pages: raw.pages }, expected, id, title);
    if (!pages) return false;
    await doc.writeNow([{ op: 'update', path: BOARD_PAGES_PATH, patch: { pages }, ifMatch: documentSha256(raw) }]);
    return true;
  } catch {
    return false;
  }
}
