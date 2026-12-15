/**
 * Browser-local library view preferences. Keep these separate from transient page state (search, menus, dialogs).
 */
import { DATES, NO_FILTERS, SHARINGS, SORTS, type Filters } from './filters.ts';
import type { Layout } from './store.ts';

export type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

const FILTERS_KEY = 'open-artifacts.filters.v1';
const LAYOUT_KEY = 'open-artifacts.view';
const SITE_VIEW_KEY = 'open-artifacts.site-view';

/**
 * The preferences scope for a site's viewer: `user:<id>` only for a non-empty account id, else `visitor`, so an account
 * whose id is missing or empty never shares another identity's namespace.
 */
export function viewScope(userId: unknown): string {
  return typeof userId === 'string' && userId.length > 0 ? `user:${userId}` : 'visitor';
}

/** A site uses one namespace per signed-in identity (and another for visitors), never the unscoped legacy values. */
export function scopedViewStorage(storage: ViewStorage | null, scope: string): ViewStorage | null {
  if (!storage) return null;
  const prefix = `open-artifacts.library:${encodeURIComponent(scope)}:`;
  return {
    getItem: (key) => storage.getItem(prefix + key),
    setItem: (key, value) => storage.setItem(prefix + key, value),
  };
}

function choice<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return typeof value === 'string' && choices.includes(value as T) ? value as T : fallback;
}

function strings(value: unknown, allowEmpty = false): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && (allowEmpty || entry.length > 0)))]
    : [];
}

/** Older or malformed stored fields cannot break the menu or its filtering functions. */
export function validFilters(value: unknown): Filters {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ...NO_FILTERS };
  const f = value as Record<string, unknown>;
  const sharing = choice(f.sharing, SHARINGS, NO_FILTERS.sharing);
  return {
    sort: choice(f.sort, SORTS, NO_FILTERS.sort),
    types: strings(f.types),
    projects: strings(f.projects, true), // the empty string is the sentinel for "No project"
    date: choice(f.date, DATES, NO_FILTERS.date),
    sharing,
    site: sharing === 'shared' && typeof f.site === 'string' && f.site.length > 0 ? f.site : null,
    pinned: f.pinned === true,
  };
}

export function readFilters(storage: ViewStorage | null | undefined): Filters {
  try {
    const saved = storage?.getItem(FILTERS_KEY);
    if (saved != null) return validFilters(JSON.parse(saved));
    // Upgrade the local library's previously remembered "Shared on <site>" choice.
    const site = storage?.getItem(SITE_VIEW_KEY);
    return site ? { ...NO_FILTERS, sharing: 'shared', site } : { ...NO_FILTERS };
  } catch {
    return { ...NO_FILTERS };
  }
}

export function rememberFilters(storage: ViewStorage | null | undefined, filters: Filters): void {
  try {
    storage?.setItem(FILTERS_KEY, JSON.stringify(validFilters(filters)));
    // Keep the old site-only key in sync for older versions of a local host.
    storage?.setItem(SITE_VIEW_KEY, filters.sharing === 'shared' ? filters.site ?? '' : '');
  } catch {
    // Storage refused: the choice lasts this visit.
  }
}

export function readLayout(storage: ViewStorage | null | undefined): Layout {
  try {
    return storage?.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export function rememberLayout(storage: ViewStorage | null | undefined, layout: Layout): void {
  try {
    storage?.setItem(LAYOUT_KEY, layout);
  } catch {
    // Storage refused: the choice lasts this visit.
  }
}
