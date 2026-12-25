/** The component groups the sidebar tree and the Components view share. */

import type { ComponentInfo } from '@openartifactsai/design-system-core';

export interface ComponentGroup {
  /** The `@dsCard group`, or the default group of an ungrouped component. */
  name: string;
  components: ComponentInfo[];
}

/** The group a component is listed under: its `@dsCard group`, else **Pages** for a page and **Components** for the rest. */
export function catalogGroup(component: Pick<ComponentInfo, 'group' | 'page'>): string {
  return component.group ?? (component.page ? 'Pages' : 'Components');
}

export function groupComponents(components: readonly ComponentInfo[]): ComponentGroup[] {
  const out = new Map<string, ComponentInfo[]>();
  for (const component of components) {
    const name = catalogGroup(component);
    const list = out.get(name);
    if (list) list.push(component);
    else out.set(name, [component]);
  }
  return [...out].map(([name, list]) => ({ name, components: list }));
}

/** The groups shown collapsed. A single group has nothing to collapse: a stored choice is kept but not applied. */
export function collapsedGroups(groups: readonly ComponentGroup[], stored: readonly string[]): readonly string[] {
  return groups.length > 1 ? stored : [];
}
