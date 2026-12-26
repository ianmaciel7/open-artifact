import { arrowEndIds, ELEMENT_ID_PATTERN, isBoxElement, type BoardContent, type BoardElement, type NoteElement } from './schema.ts';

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

/** Append to a valid existing manifest without stripping fields from its raw entries. */
export function appendRawBoardPage<T>(raw: { v: unknown; pages: T[] }, expected: readonly string[], id: string, title: string): (T | BoardPage)[] | null {
  const pages = readBoardPages(raw);
  if (!pages || expected.length !== pages.pages.length || !pages.pages.every((page, i) => page.id === expected[i])) return null;
  const next = addBoardPage(pages, id, title);
  return next === pages ? null : [...raw.pages, next.pages[next.pages.length - 1]!];
}

/** Move one step from the witnessed order, retaining each raw record and its extension fields. */
export function reorderRawBoardPages<T>(raw: { v: unknown; pages: T[] }, expected: readonly string[], id: string, step: -1 | 1): T[] | null {
  const pages = readBoardPages(raw);
  if (!pages || expected.length !== pages.pages.length || !pages.pages.every((page, i) => page.id === expected[i])) return null;
  const index = expected.indexOf(id);
  const target = index + step;
  if (index < 0 || target < 0 || target >= expected.length) return null;
  const next = raw.pages.slice();
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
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

/**
 * The notes a page preview may offer for editing: unlocked notes shown on `pageId` whose stored page is that page. An
 * orphan (its page is gone) or, on a board without pages metadata, a note naming another page is shown on the default
 * page but is not stored there, so a save on that page would be refused; it is left out rather than offered.
 */
export function editableNotesForBoardPage(content: BoardContent, pageId: string): NoteElement[] {
  return elementsForBoardPage(content, pageId).filter((element): element is NoteElement =>
    element.type === 'note' && !element.locked && (element.pageId ?? DEFAULT_BOARD_PAGE_ID) === pageId);
}

/**
 * Apply an element-only edit to a projected page. The recipe never sees inactive elements.
 * Refuse id collisions and cross-page anchors atomically. This is an editor integration primitive;
 * it does not enable page-id persistence in formats that do not support it yet.
 */
export function changeBoardPageElements(
  content: BoardContent,
  pageId: string,
  recipe: (elements: readonly BoardElement[]) => readonly BoardElement[],
): BoardContent {
  const pages = content.pages ?? defaultBoardPages();
  if (!pages.pages.some((p) => p.id === pageId)) return content;
  const visible = elementsForBoardPage(content, pageId);
  const active = new Map(visible.map((element) => [element.id, element]));
  const inactive = new Set(content.elements.filter((element) => !active.has(element.id)).map((element) => element.id));
  const edited = recipe(visible);
  if (edited.length === visible.length && edited.every((e, i) => e === visible[i])) return content;

  const ids = new Set<string>();
  const boxes = new Set(edited.filter(isBoxElement).map((element) => element.id));
  const next: BoardElement[] = [];
  for (const element of edited) {
    if (!ELEMENT_ID_PATTERN.test(element.id) || inactive.has(element.id) || ids.has(element.id)) return content;
    if (element.type === 'arrow' && !arrowEndIds(element).every((id) => boxes.has(id))) return content;
    ids.add(element.id);
    const original = active.get(element.id);
    // Retain original ownership, including legacy omissions and recoverable orphan references.
    const owner = original ? original.pageId : pageId === DEFAULT_BOARD_PAGE_ID ? undefined : pageId;
    if (element.pageId === owner && (owner !== undefined || !('pageId' in element))) {
      next.push(element);
    } else {
      const { pageId: _ignored, ...rest } = element;
      next.push(owner === undefined ? rest : { ...rest, pageId: owner });
    }
  }
  let i = 0;
  const elements: BoardElement[] = [];
  for (const element of content.elements) {
    if (inactive.has(element.id)) elements.push(element);
    else if (i < next.length) elements.push(next[i++]!);
  }
  elements.push(...next.slice(i));
  return { ...content, elements };
}
