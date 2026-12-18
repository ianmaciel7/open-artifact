/**
 * Native Design sections are index metadata, not artboards or Canvas notes.
 * Membership lives on the board so a board can belong to at most one section.
 */
import { ID_PATTERN, pageOf, type BoardEntry, type Canvas } from './canvas.ts';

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

/**
 * The section a board belongs to, or `undefined` when its `section` names no
 * section on the board's page. Concurrent edits (one person removes a section
 * while another assigns a board to it) can leave such a stale id behind; it
 * means no membership rather than a broken document.
 */
export function sectionOfBoard(canvas: Canvas, board: { section?: unknown; page?: string }): string | undefined {
  if (typeof board.section !== 'string') return undefined;
  const sections = readDesignSections(canvas.sections);
  const item = sections ? get(sections.items, board.section) : undefined;
  return item && pageOf(canvas, item) === pageOf(canvas, board) ? board.section : undefined;
}

/** Boards whose string `section` names no section on their page. An
 * unsupported section format is reported by the check instead. */
export function danglingSectionMembers(canvas: Canvas): string[] {
  if (canvas.sections !== undefined && !readDesignSections(canvas.sections)) return [];
  return Object.entries(canvas.boards)
    .filter(([, board]) => typeof board.section === 'string' && !sectionOfBoard(canvas, board))
    .map(([path]) => path);
}

/** The canvas without stale memberships; the same object when there are none. */
export function withoutDanglingSections(canvas: Canvas): Canvas {
  const stale = danglingSectionMembers(canvas);
  if (!stale.length) return canvas;
  const boards = { ...canvas.boards };
  for (const path of stale) {
    const { section: _section, ...rest } = boards[path]!;
    boards[path] = rest;
  }
  return { ...canvas, boards };
}

/** A copy of `entry` that stays on its page of `canvas` (a duplicate): it
 * keeps its section only when that section exists there. */
export function copiedBoardMembership<T extends BoardEntry>(canvas: Canvas, entry: T): T {
  if (entry.section === undefined || sectionOfBoard(canvas, entry)) return entry;
  const { section: _section, ...rest } = entry;
  return rest as T;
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

/** Read-only listing of section geometry and valid artboard membership. */
export function listDesignSections(canvas: Canvas) {
  const sections = readDesignSections(canvas.sections);
  if (canvas.sections !== undefined && !sections) throw new Error('Unsupported or malformed Design sections.');
  const members = new Map<string, string[]>();
  for (const [path, board] of Object.entries(canvas.boards)) {
    const id = sectionOfBoard(canvas, board);
    if (!id) continue;
    const list = members.get(id) ?? [];
    list.push(path);
    members.set(id, list);
  }
  return Object.entries(sections?.items ?? {}).map(([id, item]) => ({
    id, title: item.title, page: pageOf(canvas, item), x: item.x, y: item.y, w: item.w, h: item.h,
    artboards: members.get(id) ?? [],
  }));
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
    // A string naming no section on the board's page is a stale membership,
    // read as none (see danglingSectionMembers); only a malformed value fails.
    if (board.section !== undefined && (typeof board.section !== 'string' || !validId(board.section))) {
      problems.push(`Board "${path}" has an invalid section id.`);
    }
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

export function editDesignSections(original: Canvas, edit: SectionEdit): Canvas | undefined {
  if (checkDesignSections(original).length) return undefined;
  // An edit also drops stale memberships, so a removed section's id can't come back to life.
  const canvas = withoutDanglingSections(original);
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
