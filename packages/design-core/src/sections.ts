/**
 * Native Design sections are index metadata, not artboards or Canvas notes.
 * Membership lives on the board so a board can belong to at most one section.
 */
import { ID_PATTERN, pageOf, type Canvas } from './canvas.ts';

export const DESIGN_SECTIONS_VERSION = 1;
export const MIN_SECTION_SIZE = 48;
export const MAX_SECTION_SIZE = 100_000;
export const MAX_SECTIONS = 256;
const MAX_COORD = 10_000_000;
const MAX_TITLE = 200;

export interface DesignSection {
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  page?: string;
  [key: string]: unknown;
}

export interface DesignSections {
  v: 1;
  items: Record<string, DesignSection>;
  [key: string]: unknown;
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const coord = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORD;
const size = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= MIN_SECTION_SIZE && value <= MAX_SECTION_SIZE;
const validId = (id: string): boolean => ID_PATTERN.test(id) && !Object.hasOwn(Object.prototype, id);
const validTitle = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= MAX_TITLE;
const get = <T>(items: Readonly<Record<string, T>>, id: string): T | undefined => Object.hasOwn(items, id) ? items[id] : undefined;

/** Never rewrite or adopt unknown formats. A normal read/serialize preserves the extension data. */
export function readDesignSections(value: unknown): DesignSections | undefined {
  if (!record(value) || value.v !== DESIGN_SECTIONS_VERSION || !record(value.items)) return undefined;
  const entries = Object.entries(value.items);
  if (entries.length > MAX_SECTIONS) return undefined;
  for (const [id, item] of entries) {
    if (!validId(id) || !record(item) || !validTitle(item.title) || !coord(item.x) || !coord(item.y) ||
      !size(item.w) || !size(item.h) || (item.page !== undefined && (typeof item.page !== 'string' || !validId(item.page)))) return undefined;
  }
  return value as unknown as DesignSections;
}

/** Removes only the known section frames on a page being deleted. Other pages
 * and future section formats are preserved; callers remove the page's artboards
 * in the same transaction. Resolve implicit page membership before deleting it.
 */
export function sectionsAfterDeletingPage(canvas: Canvas, page: string): Canvas {
  const sections = readDesignSections(canvas.sections);
  if (!sections) return canvas;
  const entries = Object.entries(sections.items).filter(([, section]) => pageOf(canvas, section) !== page);
  if (entries.length === Object.keys(sections.items).length) return canvas;
  return { ...canvas, sections: { ...sections, items: Object.fromEntries(entries) } };
}

/** Returns all issues without changing the index. Shared by the CLI, MCP and editor. */
export function checkDesignSections(canvas: Canvas): string[] {
  const problems: string[] = [];
  const sections = readDesignSections(canvas.sections);
  if (canvas.sections !== undefined && !sections) problems.push(`"sections" must use version 1 with up to ${MAX_SECTIONS} valid entries, each with a title and finite bounds.`);
  for (const [id, item] of Object.entries(sections?.items ?? {})) {
    if (item.page !== undefined && !canvas.pages.some(p => p.id === item.page)) {
      problems.push(`Section "${id}" names unknown page "${item.page}".`);
    }
  }
  for (const [path, board] of Object.entries(canvas.boards)) {
    if (board.section === undefined) continue;
    const item = typeof board.section === 'string' && sections ? get(sections.items, board.section) : undefined;
    if (!item) problems.push(`Board "${path}" names a missing or unsupported section.`);
    else if (pageOf(canvas, item) !== pageOf(canvas, board)) problems.push(`Board "${path}" and its section must be on the same page.`);
  }
  return problems;
}

/**
 * Returns one immutable canvas edit; the caller can record it as one undo
 * step. Operations refuse invalid or locked changes instead of splitting a
 * section or moving only some of its members. `undefined` means no edit.
 */
type SectionEdit =
  | { kind: 'create'; id: string; item: DesignSection }
  | { kind: 'rename'; id: string; title: string }
  | { kind: 'resize'; id: string; w: number; h: number }
  | { kind: 'move'; id: string; dx: number; dy: number }
  | { kind: 'remove'; id: string }
  | { kind: 'assign'; path: string; id: string | null };

export function editDesignSections(canvas: Canvas, edit: SectionEdit): Canvas | undefined {
  if (checkDesignSections(canvas).length) return undefined;
  const current = readDesignSections(canvas.sections) ?? { v: 1, items: {} };
  const items = { ...current.items };
  const boards = { ...canvas.boards };
  const existing = edit.id === null ? undefined : get(items, edit.id);
  if (edit.kind === 'create') {
    if (existing || !validId(edit.id)) return undefined;
    items[edit.id] = { ...edit.item };
  } else if (edit.kind === 'assign') {
    const board = get(boards, edit.path);
    if (!board || board.locked || (edit.id !== null && (!existing || pageOf(canvas, board) !== pageOf(canvas, existing)))) return undefined;
    if (board.section === (edit.id ?? undefined)) return undefined;
    const next = { ...board };
    if (edit.id === null) delete next.section;
    else next.section = edit.id;
    boards[edit.path] = next;
  } else {
    if (!existing) return undefined;
    switch (edit.kind) {
      case 'rename':
        if (!validTitle(edit.title) || edit.title.trim() === existing.title) return undefined;
        items[edit.id] = { ...existing, title: edit.title.trim() };
        break;
      case 'resize':
        if (!size(edit.w) || !size(edit.h) || (edit.w === existing.w && edit.h === existing.h)) return undefined;
        items[edit.id] = { ...existing, w: edit.w, h: edit.h };
        break;
      case 'move': {
        if (!coord(edit.dx) || !coord(edit.dy) || (!edit.dx && !edit.dy)) return undefined;
        const members = Object.entries(boards).filter(([, b]) => b.section === edit.id);
        if (members.some(([, b]) => b.locked || !coord(b.x + edit.dx) || !coord(b.y + edit.dy))) return undefined;
        items[edit.id] = { ...existing, x: existing.x + edit.dx, y: existing.y + edit.dy };
        for (const [path, b] of members) boards[path] = { ...b, x: b.x + edit.dx, y: b.y + edit.dy };
        break;
      }
      case 'remove':
        delete items[edit.id];
        for (const [path, b] of Object.entries(boards)) {
          if (b.section === edit.id) {
            const next = { ...b };
            delete next.section;
            boards[path] = next;
          }
        }
        break;
    }
  }
  const next = { ...canvas, sections: { ...current, items }, boards };
  return checkDesignSections(next).length ? undefined : next;
}
