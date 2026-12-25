/**
 * The left navigation's search: tokens, text styles, components (by name,
 * catalog group, summary, card subtitle, and the props and variants their
 * type declares), brand-book sections, assets and files. Results whose name is the query come first,
 * then those whose name contains it, then those that only mention it; each
 * group keeps the catalog's order. At most {@link SEARCH_LIMIT} are listed,
 * and the total says how many matched.
 */

import { componentProps, familyTitle, type ComponentInfo } from '@openartifactsai/design-system-core';
import { catalogGroup } from './component-groups.ts';
import { controlFor } from './live-props.ts';
import type { SystemModel } from '../state/model.ts';
import { anchorId, type Focus, type SectionId } from '../state/view.ts';

/** The most results the list shows. */
export const SEARCH_LIMIT = 80;

/** A search hit. */
export interface Hit {
  section: SectionId;
  anchor: string;
  label: string;
  detail: string;
  focus: Focus | null;
}

/** The hits to list, and how many matched in all. */
export interface SearchResult {
  hits: Hit[];
  total: number;
}

/** Searches the system. */
export function searchSystem(model: SystemModel, query: string): SearchResult {
  const q = query.trim().toLowerCase();
  if (!q) return { hits: [], total: 0 };
  const hits: Hit[] = [];
  const match = (...texts: (string | undefined)[]): boolean => texts.some((text) => text?.toLowerCase().includes(q));
  const { tokens } = model;
  for (const color of tokens.colors) {
    if (match(color.name, color.usage, ...Object.values(color.declared)))
      hits.push({ section: 'colors', anchor: anchorId('token', color.name), label: color.name, detail: 'Color', focus: { kind: 'token', family: 'color', name: color.name } });
  }
  for (const group of tokens.groups) {
    for (const style of group.styles) {
      if (match(style.name, style.usage, group.name))
        hits.push({ section: 'typography', anchor: anchorId('style', style.name), label: style.name, detail: `Text style · ${group.name}`, focus: { kind: 'style', name: style.name } });
    }
  }
  const plain: [SectionId, string, { name: string; value?: string; usage?: string }[]][] = [
    ['spacing', 'spacing', tokens.spacing],
    ['radius', 'radius', tokens.radius],
    ['shadow', 'shadow', tokens.shadows],
    ...tokens.extras.map((family) => [`family:${family.key}` as SectionId, family.key, family.tokens] as [SectionId, string, { name: string; usage?: string }[]]),
  ];
  for (const [section, family, list] of plain) {
    for (const token of list) {
      if (match(token.name, token.usage, token.value))
        hits.push({ section, anchor: anchorId('token', token.name), label: token.name, detail: familyTitle(family), focus: { kind: 'token', family, name: token.name } });
    }
  }
  for (const component of model.components) {
    const group = catalogGroup(component);
    const shown = match(component.name, group, component.summary, component.marker?.subtitle);
    const through = shown ? null : declaredMatch(model, component, q);
    if (shown || through !== null)
      hits.push({ section: 'components', anchor: anchorId('component', component.name), label: component.name, detail: through ? `${group} · ${through}` : group, focus: { kind: 'component', name: component.name } });
  }
  for (const section of [model.readme, ...model.sections]) {
    if (!section) continue;
    const text = model.files.get(section.path) ?? '';
    if (match(section.title, text))
      hits.push({ section: 'overview', anchor: anchorId('section', section.path), label: section.title, detail: section.path, focus: { kind: 'section', name: section.path } });
  }
  for (const group of model.assets) {
    for (const item of group.items) {
      if (match(item.name, group.name))
        hits.push({ section: 'assets', anchor: anchorId('asset', `${item.group}/${item.name}`), label: item.name, detail: `Asset · ${group.name}`, focus: { kind: 'asset', name: `${item.group}/${item.name}` } });
    }
  }
  for (const path of [...model.files.keys(), ...model.uploads.keys()]) {
    if (match(path)) hits.push({ section: 'files', anchor: '', label: path.split('/').pop()!, detail: path, focus: { kind: 'file', name: path } });
  }
  // A stable sort: the exact name first, then names that contain the query.
  const rank = (hit: Hit): number => {
    const label = hit.label.toLowerCase();
    return label === q ? 0 : label.includes(q) ? 1 : 2;
  };
  const ranked = hits.map((hit, index) => ({ hit, index, rank: rank(hit) })).sort((a, b) => a.rank - b.rank || a.index - b.index).map((entry) => entry.hit);
  return { hits: ranked.slice(0, SEARCH_LIMIT), total: ranked.length };
}

/**
 * The prop or variant of a component's type declaration (its `.d.ts`, or
 * `components/index.d.ts`) that holds the query, as the hit's detail says it
 * (`variant: ghost`, `size`), or `null`. A variant is a literal of a prop's
 * union, as the live props popover offers it. Only declarations the page has
 * read are searched.
 */
function declaredMatch(model: SystemModel, component: ComponentInfo, q: string): string | null {
  const declared = componentProps((path) => model.files.get(path), component.name);
  for (const prop of declared?.props ?? []) {
    if (prop.name.toLowerCase().includes(q)) return prop.name;
    const control = controlFor(prop);
    const option = control?.kind === 'select' ? control.options.find((value) => String(value).toLowerCase().includes(q)) : undefined;
    if (option !== undefined) return `${prop.name}: ${String(option)}`;
  }
  return null;
}

/** What picking a hit needs from the view. */
export interface PickView {
  go(section: SectionId, anchor?: string | null): void;
  openFile(path: string | null): void;
  setFocus(focus: Focus | null): void;
}

/**
 * Opens a hit's section at its item and selects it. Returns the section
 * that keyboard focus should move into, or null for a pointer pick: the
 * result list is replaced by the sections once a hit is picked, so a
 * keyboard pick would otherwise leave focus on nothing.
 */
export function pickHit(view: PickView, hit: Hit, keyboard: boolean): SectionId | null {
  if (hit.section === 'files' && hit.focus) view.openFile(hit.focus.name);
  else view.go(hit.section, hit.anchor);
  view.setFocus(hit.focus);
  return keyboard ? hit.section : null;
}
