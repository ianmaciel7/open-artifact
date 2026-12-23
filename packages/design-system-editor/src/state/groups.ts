/**
 * Which component groups are collapsed and whether the sidebar shows the
 * group tree, remembered per artifact in this browser.
 */

import { create } from 'zustand';
import { storedJson } from '@openartifactsai/editor-kit';

interface Saved {
  /** Collapsed group names: a group not listed, so also a new one, is expanded. */
  collapsed: string[];
  /** The sidebar lists the groups under Components. */
  open: boolean;
}

export interface GroupsState extends Saved {
  artifactId: string | null;
  load(artifactId: string): void;
  toggle(name: string, expanded?: boolean): void;
  setOpen(open: boolean): void;
  expandAll(): void;
  collapseAll(names: string[]): void;
}

function parse(value: unknown): Saved | null {
  const saved = value as Partial<Saved> | null;
  if (!saved || !Array.isArray(saved.collapsed)) return null;
  return { collapsed: saved.collapsed.filter((name): name is string => typeof name === 'string'), open: saved.open === true };
}

export function createGroupsStore(storage?: () => Storage | undefined) {
  const stored = (artifactId: string) => storedJson(`open-artifacts-design-system:groups:${artifactId}`, parse, storage);
  return create<GroupsState>()((set, get) => {
    const save = (change: Partial<Saved>): void => {
      set(change);
      const { artifactId, collapsed, open } = get();
      if (artifactId) stored(artifactId).write({ collapsed, open });
    };
    return {
      artifactId: null,
      collapsed: [],
      open: false,
      load(artifactId) {
        if (get().artifactId === artifactId) return;
        set({ artifactId, ...(stored(artifactId).read() ?? { collapsed: [], open: false }) });
      },
      toggle(name, expanded) {
        const { collapsed } = get();
        const open = expanded ?? collapsed.includes(name);
        if (open === !collapsed.includes(name)) return;
        save({ collapsed: open ? collapsed.filter((other) => other !== name) : [...collapsed, name] });
      },
      setOpen: (open) => save({ open }),
      expandAll: () => save({ collapsed: [] }),
      collapseAll: (names) => save({ collapsed: [...names] }),
    };
  });
}

export const useGroups = createGroupsStore();
