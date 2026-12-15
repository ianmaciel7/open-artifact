import { arrowEndIds, ELEMENT_ID_PATTERN, isBoxElement, type BoardContent, type BoardElement } from './schema.ts';

/** Optional metadata document. Existing boards do not need a rewritten snapshot. */
export const BOARD_PAGES_PATH = 'board/pages';
export const DEFAULT_BOARD_PAGE_ID = 'page-1';
export const MAX_BOARD_PAGES = 40;
export const MAX_BOARD_PAGE_TITLE_LENGTH = 120;

export interface BoardPage {
  id: string;
  title: string;
}

export interface BoardPagesRecord {
  v: 1;
  pages: BoardPage[];
}

export function defaultBoardPages(): BoardPagesRecord {
  return { v: 1, pages: [{ id: DEFAULT_BOARD_PAGE_ID, title: 'Page 1' }] };
}

function validTitle(title: string): boolean {
  return title.length > 0 && title.length <= MAX_BOARD_PAGE_TITLE_LENGTH && title === title.trim();
}

function isBoardPage(value: unknown): value is BoardPage {
  if (value === null || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return typeof page.id === 'string' && ELEMENT_ID_PATTERN.test(page.id)
    && typeof page.title === 'string' && validTitle(page.title);
}

/**
 * Absence is the legacy format. Invalid or future records are rejected rather
 * than rewritten: callers must not overwrite them with defaults.
 */
export function readBoardPages(value: unknown): BoardPagesRecord | null {
  if (value === undefined) return defaultBoardPages();
  if (value === null || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || !Array.isArray(record.pages) || !record.pages.length || record.pages.length > MAX_BOARD_PAGES) return null;
  const ids = new Set<string>();
  const pages: BoardPage[] = [];
  for (const page of record.pages) {
    if (!isBoardPage(page) || ids.has(page.id)) return null;
    ids.add(page.id);
    pages.push({ id: page.id, title: page.title });
  }
  return ids.has(DEFAULT_BOARD_PAGE_ID) ? { v: 1, pages } : null;
}

export function addBoardPage(record: BoardPagesRecord, id: string, title: string): BoardPagesRecord {
  const page = { id, title: title.trim() };
  if (!isBoardPage(page) || record.pages.length >= MAX_BOARD_PAGES || record.pages.some((p) => p.id === id)) return record;
  return { ...record, pages: [...record.pages, page] };
}

export function renameBoardPage(record: BoardPagesRecord, id: string, title: string): BoardPagesRecord {
  title = title.trim();
  if (!validTitle(title) || !record.pages.some((p) => p.id === id && p.title !== title)) return record;
  return { ...record, pages: record.pages.map((p) => p.id === id ? { ...p, title } : p) };
}

/** Reorder by stable ids; null inserts at the start. Unknown ids are no-ops. */
export function moveBoardPage(record: BoardPagesRecord, id: string, afterId: string | null): BoardPagesRecord {
  const page = record.pages.find((p) => p.id === id);
  if (!page || id === afterId) return record;
  const pages = record.pages.filter((p) => p.id !== id);
  const index = afterId === null ? -1 : pages.findIndex((p) => p.id === afterId);
  if (afterId !== null && index < 0) return record;
  pages.splice(index + 1, 0, page);
  return pages.every((p, i) => p === record.pages[i]) ? record : { ...record, pages };
}


/**
 * The page an element is shown on: its `pageId` when that names one of the board's pages, else the default page (a
 * missing id is the legacy format, and an element whose page is gone stays visible there rather than hidden).
 */
export function elementPageId(element: Pick<BoardElement, 'pageId'>, pages: BoardPagesRecord = defaultBoardPages()): string {
  const id = element.pageId;
  return id !== undefined && pages.pages.some((page) => page.id === id) ? id : DEFAULT_BOARD_PAGE_ID;
}

/** Projects elements for page-aware clients without rewriting stored elements or other pages. */
export function elementsForBoardPage(content: BoardContent, pageId: string): BoardElement[] {
  const pages = content.pages ?? defaultBoardPages();
  if (!pages.pages.some((page) => page.id === pageId)) return [];
  const elements = content.elements.filter((element) => elementPageId(element, pages) === pageId);
  const boxes = new Set(elements.filter(isBoxElement).map((element) => element.id));
  return elements.filter((element) => element.type !== 'arrow' || arrowEndIds(element).every((id) => boxes.has(id)));
}
