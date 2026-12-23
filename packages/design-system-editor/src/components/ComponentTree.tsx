/** The `@dsCard` groups under Components in the sidebar, each with its components. */

import { ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import type { ComponentInfo } from '@openartifactsai/design-system-core';
import { cn } from '@openartifactsai/ui';
import { collapsedGroups, groupComponents } from '../lib/component-groups.ts';
import { useGroups } from '../state/groups.ts';
import { anchorId, useView } from '../state/view.ts';

const ROW = 'rounded-md text-[13px] text-fg-muted hover:bg-hover hover:text-fg';

export function ComponentTree({ components, onPick }: { components: ComponentInfo[]; onPick(anchor: string, keyboard: boolean): void }) {
  const groups = useMemo(() => groupComponents(components), [components]);
  const stored = useGroups((s) => s.collapsed);
  const collapsed = collapsedGroups(groups, stored);
  // With a single group there is nothing to collapse, and nothing here may change the stored choice.
  const collapsible = groups.length > 1;
  const focus = useView((s) => s.focus);
  const { toggle, expandAll, collapseAll } = useGroups.getState();
  return (
    <div className="ml-4 border-l border-line pl-1">
      {collapsible ? (
        <div className="flex gap-2 px-1 py-1 text-[11px] text-fg-subtle">
          <button type="button" className="rounded hover:text-fg" onClick={expandAll}>Expand all</button>
          <button type="button" className="rounded hover:text-fg" onClick={() => collapseAll(groups.map((group) => group.name))}>Collapse all</button>
        </div>
      ) : null}
      <ul aria-label="Component groups" className="flex flex-col gap-px">
        {groups.map((group) => {
          const open = !collapsed.includes(group.name);
          const arrows = (event: React.KeyboardEvent<HTMLElement>): void => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            // ← on a component goes back to its group, as in a tree.
            // The group's first button: its chevron, or its row when there is none.
            const parent = event.currentTarget.closest('[data-tree-group]')!.querySelector<HTMLElement>('button')!;
            if (event.currentTarget.hasAttribute('data-tree-item')) {
              if (event.key === 'ArrowLeft') parent.focus();
            } else if (collapsible) toggle(group.name, event.key === 'ArrowRight');
          };
          return (
            <li key={group.name} data-tree-group={group.name}>
              <div className="flex items-center">
                {collapsible ? (
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${group.name} group`}
                    onClick={() => toggle(group.name)}
                    onKeyDown={arrows}
                    className="flex size-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:text-fg"
                  >
                    <ChevronRight aria-hidden="true" className={cn('size-3.5', open && 'rotate-90')} />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={(event) => {
                    if (collapsible) toggle(group.name, true);
                    // A single group has no heading in the view: go to its first component.
                    const anchor = collapsible ? anchorId('group', group.name) : anchorId('component', group.components[0]!.name);
                    onPick(anchor, event.detail === 0);
                  }}
                  onKeyDown={arrows}
                  className={cn(ROW, 'flex h-7 min-w-0 flex-1 items-center gap-2 px-1')}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{group.name}</span>
                  <span className="text-[11px] tabular-nums text-fg-subtle">{group.components.length}</span>
                </button>
              </div>
              {open ? (
                <ul>
                  {group.components.map((component) => (
                    <li key={component.name}>
                      <button
                        type="button"
                        data-tree-item
                        aria-current={focus?.kind === 'component' && focus.name === component.name ? 'true' : undefined}
                        onClick={(event) => {
                          useView.getState().setFocus({ kind: 'component', name: component.name });
                          onPick(anchorId('component', component.name), event.detail === 0);
                        }}
                        onKeyDown={arrows}
                        className={cn(ROW, 'block h-7 w-full truncate pl-7 pr-1 text-left aria-[current]:bg-hover aria-[current]:text-fg')}
                      >
                        {component.name}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
