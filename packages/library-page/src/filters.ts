/**
 * Sorting, filtering and searching the list: pure functions of the artifacts and what the person picked.
 */
import { DATE_RANGES, inDateRange, NO_PROJECT, type DateRange, type Sharing } from '@openartifactsai/protocol';
import type { Translate } from './i18n.ts';
import type { PageArtifact } from './library/routes.ts';

export { NO_PROJECT, projectChoices, projectName, SHARINGS, type DateRange, type ProjectChoice, type Sharing } from '@openartifactsai/protocol';

/** What the list is sorted by. */
export type Sort = 'opened' | 'updated' | 'created' | 'name';

/** The filter menu's choices. */
export interface Filters {
  sort: Sort;
  /** Type ids; empty: all. */
  types: readonly string[];
  /** Project folders ({@link PageArtifact.project}; {@link NO_PROJECT} for artifacts of none); empty: all. */
  projects: readonly string[];
  date: DateRange;
  sharing: Sharing;
  /** With `sharing: 'shared'`: only those shared on this site (a {@link PageShare.site}); null: on any site. */
  site: string | null;
  pinned: boolean;
}

/** Nothing picked. */
export const NO_FILTERS: Filters = Object.freeze({ sort: 'opened', types: [], projects: [], date: 'any', sharing: 'any', site: null, pinned: false });
/** The sort choices, in menu order. */
export const SORTS: readonly Sort[] = ['opened', 'updated', 'created', 'name'];
/** The date choices (when an artifact was last opened), in menu order. */
export const DATES: readonly DateRange[] = DATE_RANGES;

/** Whether anything but the sort narrows the list. */
export function isFiltered(f: Filters): boolean {
  return f.types.length > 0 || f.projects.length > 0 || f.date !== 'any' || f.sharing !== 'any' || f.site !== null || f.pinned;
}

/**
 * The sites an artifact is shared on, by id, in the sites' order: its `shares` when the host gives them, else what the
 * older fields say (`local` for {@link PageArtifact.shared}, `web` for {@link PageArtifact.webShare}, whose site the
 * older answer does not name).
 */
export function sharedOn(a: Pick<PageArtifact, 'shared' | 'webShare' | 'shares'>): string[] {
  if (a.shares) return [...new Set(a.shares.map((share) => share.site))];
  return [...(a.shared ? [LOCAL] : []), ...(a.webShare ? [WEB] : [])];
}

/** The site id {@link sharedOn} gives a share on the web whose site an older answer does not name. */
export const WEB = 'web';
const LOCAL = 'local';

/** Whether an artifact is shared anywhere: this computer's network, or any site on the web. */
export const isShared = (a: Pick<PageArtifact, 'shared' | 'webShare' | 'shares'>): boolean => sharedOn(a).length > 0;

/** The sites any of the artifacts is shared on, each with how many, in the order first met (the sites' order). */
export function sharingSites(list: readonly PageArtifact[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of list) for (const site of sharedOn(a)) counts.set(site, (counts.get(site) ?? 0) + 1);
  // This network first, the built-in site next, as everywhere else.
  const rank = (site: string) => (site === LOCAL ? 0 : site === 'official' ? 1 : 2);
  return new Map([...counts].sort((x, y) => rank(x[0]) - rank(y[0])));
}

/**
 * What a list calls a site it names by id: this computer's network and the built-in site in the page's words, a site
 * an older answer does not name as "the web", an address by its host, else the name the person gave it.
 */
export function siteLabel(t: Translate, site: string): string {
  if (site === LOCAL) return t('site.local');
  if (site === 'official') return t('site.official');
  if (site === WEB) return t('site.web');
  if (/^https?:\/\//.test(site)) {
    try {
      return new URL(site).host;
    } catch {
      return site;
    }
  }
  return site;
}

/** Whether an ISO time falls in a range, as of `now`. */
export const inRange = inDateRange;

/** The artifacts in sort order; newest first for the times. */
export function sortArtifacts(list: readonly PageArtifact[], sort: Sort, locale: string): PageArtifact[] {
  if (sort === 'name') return [...list].sort((a, b) => a.title.localeCompare(b.title, locale));
  const key = sort === 'updated' ? 'updatedAt' : sort === 'created' ? 'createdAt' : 'openedAt';
  return [...list].sort((a, b) => (a[key] < b[key] ? 1 : a[key] > b[key] ? -1 : 0));
}

/** What {@link visibleArtifacts} filters by. */
export interface ListQuery {
  filters: Filters;
  /** The search box's text. */
  query: string;
  now: number;
  locale: string;
  /** A session's title, which the search also matches. */
  sessionTitle?: (sessionId: string) => string;
}

/** The artifacts the page lists: filtered, searched (title, session title, folder, project) and sorted. */
export function visibleArtifacts(list: readonly PageArtifact[], { filters, query, now, locale, sessionTitle }: ListQuery): PageArtifact[] {
  const q = query.trim().toLowerCase();
  const kept = list.filter((a) => {
    if (filters.types.length > 0 && !filters.types.includes(a.type)) return false;
    if (filters.projects.length > 0 && !filters.projects.includes(a.project ?? NO_PROJECT)) return false;
    if (filters.pinned && !a.pinned) return false;
    if (filters.sharing !== 'any' && isShared(a) !== (filters.sharing === 'shared')) return false;
    if (filters.sharing === 'shared' && filters.site !== null && !sharedOn(a).includes(filters.site)) return false;
    if (!inRange(a.openedAt, filters.date, now)) return false;
    if (!q) return true;
    const session = a.sessionId && sessionTitle ? sessionTitle(a.sessionId) : '';
    return a.title.toLowerCase().includes(q) || session.toLowerCase().includes(q) || a.root.toLowerCase().includes(q) || (a.project ?? '').toLowerCase().includes(q);
  });
  return sortArtifacts(kept, filters.sort, locale);
}

/** How many artifacts each type has. */
export function countByType(list: readonly PageArtifact[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of list) counts.set(a.type, (counts.get(a.type) ?? 0) + 1);
  return counts;
}

/**
 * The filters without the type, project and site choices that none of the artifacts has (the menu offers only what the
 * list holds, so a remembered choice that is gone could not be seen or unpicked). The same object when nothing goes.
 */
export function availableFilters(f: Filters, list: readonly PageArtifact[]): Filters {
  const types = new Set(list.map((a) => a.type));
  const projects = new Set(list.map((a) => a.project || NO_PROJECT));
  const sites = sharingSites(list);
  const keptTypes = f.types.filter((type) => types.has(type));
  const keptProjects = f.projects.filter((project) => projects.has(project));
  const site = f.site !== null && !sites.has(f.site) ? null : f.site;
  if (keptTypes.length === f.types.length && keptProjects.length === f.projects.length && site === f.site) return f;
  return { ...f, types: keptTypes, projects: keptProjects, site };
}
