/**
 * The left navigation and search. Search runs over tokens, text styles,
 * components, brand-book sections, assets and files; picking a result
 * opens its section and scrolls to it.
 */

import { Blocks, BookOpen, ChevronRight, Circle, Files, Image, Layers, Palette, Ruler, Search, Square, Type, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { cn, isComposingKey } from '@openartifactsai/ui';
import { useModel, type SystemModel } from '../state/model.ts';
import { useView, type SectionId } from '../state/view.ts';
import { pickHit, searchSystem } from '../lib/search.ts';
import { focusSection } from './keys.ts';
import { ComponentTree } from './ComponentTree.tsx';
import { useGroups } from '../state/groups.ts';
import { maybeSession } from '../services/session.ts';
import { MOD } from '@openartifactsai/editor-kit';

interface NavItem {
  id: SectionId;
  label: string;
  icon: ReactNode;
  count?: number;
}

/** The sections the system has (plus the ones always shown). */
function navItems(model: SystemModel): NavItem[] {
  const { tokens } = model;
  const items: NavItem[] = [
    { id: 'overview', label: 'Overview', icon: <BookOpen className="size-4" /> },
    { id: 'colors', label: 'Colors', icon: <Palette className="size-4" />, count: tokens.colors.length },
    { id: 'typography', label: 'Typography', icon: <Type className="size-4" />, count: tokens.groups.reduce((n, g) => n + g.styles.length, 0) },
    { id: 'spacing', label: 'Spacing', icon: <Ruler className="size-4" />, count: tokens.spacing.length },
    { id: 'radius', label: 'Corner radius', icon: <Square className="size-4" />, count: tokens.radius.length },
    { id: 'shadow', label: 'Shadows', icon: <Layers className="size-4" />, count: tokens.shadows.length },
  ];
  for (const family of tokens.extras) items.push({ id: `family:${family.key}`, label: family.title, icon: <Circle className="size-4" />, count: family.tokens.length });
  items.push(
    { id: 'components', label: 'Components', icon: <Blocks className="size-4" />, count: model.components.length },
    { id: 'assets', label: 'Assets', icon: <Image className="size-4" />, count: model.assets.reduce((n, g) => n + g.items.length, 0) },
    { id: 'files', label: 'Files', icon: <Files className="size-4" />, count: model.files.size + model.uploads.size },
  );
  return items;
}

export function Nav() {
  const model = useModel();
  const section = useView((s) => s.section);
  const query = useView((s) => s.search);
  const { go, setSearch, setFocus, openFile } = useView.getState();
  const items = useMemo(() => navItems(model), [model]);
  const { hits, total } = useMemo(() => searchSystem(model, query), [model, query]);

  const [expanded, setExpanded] = useState(false);
  const results = useRef<HTMLDivElement>(null);
  const listId = 'ds-nav-items';
  const close = () => setExpanded(false);
  const treeOpen = useGroups((s) => s.open);
  const artifactId = maybeSession()?.artifact.id;
  useEffect(() => {
    if (artifactId) useGroups.getState().load(artifactId);
  }, [artifactId]);

  return (
    <nav data-ds-nav aria-label="Sections" className="relative z-20 flex shrink-0 flex-col border-b border-line bg-surface md:w-60 md:border-r md:border-b-0">
      <div className="flex items-center">
        <button data-ds-nav-toggle className="ml-2 rounded border border-line px-2 py-1 text-sm md:hidden" aria-controls={listId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Sections</button>
        <div className="relative flex-1 p-2">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <input
          data-search
          value={query}
          onChange={(event) => { setSearch(event.target.value); setExpanded(true); }}
          onKeyDown={(event) => {
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === 'Escape') { setSearch(''); close(); }
            if (query && hits.length && (event.key === 'ArrowDown' || event.key === 'Enter')) {
              event.preventDefault();
              const first = results.current?.querySelector('button');
              if (event.key === 'Enter') first?.click();
              else first?.focus();
            }
          }}
          placeholder={`Search  ${MOD}K`}
          aria-label="Search the design system"
          className="h-8 w-full rounded-control border border-line bg-surface-2 pl-7 pr-7 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
        />
        {query ? (
          <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="absolute right-4 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg">
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      </div>
      <div id={listId} ref={results}
        onKeyDown={(event) => {
          const buttons = Array.from(results.current?.querySelectorAll('button') ?? []);
          const i = buttons.indexOf(event.target as HTMLButtonElement);
          if (i < 0) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            buttons[(i + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
          } else if (event.key === 'Escape') {
            close();
            setSearch('');
            document.querySelector<HTMLInputElement>('[data-search]')?.focus();
          }
        }}
        className={cn('min-h-0 overflow-y-auto bg-surface px-2 pb-3 md:static md:block md:flex-1',
          expanded ? 'absolute inset-x-0 top-full max-h-[60vh] border-b border-line md:max-h-none md:border-0' : 'hidden')}>
        {query.trim() ? (
          hits.length ? (
            <ul className="flex flex-col gap-px">
              {hits.map((hit, index) => (
                <li key={`${hit.section}:${hit.anchor}:${index}`}>
                  <button
                    type="button"
                    onClick={(event) => {
                      const into = pickHit({ go, openFile, setFocus }, hit, event.detail === 0);
                      close();
                      if (into) requestAnimationFrame(() => focusSection(into));
                    }}
                    className="flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-hover"
                  >
                    <span className="truncate text-[13px] text-fg">{hit.label}</span>
                    <span className="truncate text-[11px] text-fg-subtle">{hit.detail}</span>
                  </button>
                </li>
              ))}
              {total > hits.length ? <li className="px-2 py-1.5 text-[11px] text-fg-subtle">Showing {hits.length} of {total} results. Type more to narrow them.</li> : null}
            </ul>
          ) : (
            <p className="px-2 py-4 text-[12px] text-fg-subtle">Nothing matches “{query}”.</p>
          )
        ) : (
          <ul className="flex flex-col gap-px">
            {items.map((item) => (
              <li key={item.id} className="relative">
                <button
                  type="button"
                  onClick={(event) => {
                    go(item.id);
                    close();
                    // Keyboard and assistive activation move into the selected section.
                    if (event.detail === 0) requestAnimationFrame(() => focusSection(item.id));
                  }}
                  aria-current={section === item.id ? 'page' : undefined}
                  className={cn(
                    'flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-hover hover:text-fg',
                    section === item.id && 'bg-hover font-medium text-fg',
                  )}
                >
                  <span className="text-fg-subtle">{item.icon}</span>
                  <span className="flex-1 truncate text-left">{item.label}</span>
                  {item.id === 'files' && item.count ? <span className="text-[11px] tabular-nums text-fg-subtle">{item.count}</span> : null}
                </button>
                {item.id === 'components' && item.count ? (
                  <>
                    <button
                      type="button"
                      data-ds-tree-toggle
                      aria-label="Component groups"
                      aria-expanded={treeOpen}
                      onClick={() => useGroups.getState().setOpen(!treeOpen)}
                      onKeyDown={(event) => {
                        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                        event.preventDefault();
                        useGroups.getState().setOpen(event.key === 'ArrowRight');
                      }}
                      className="absolute right-1 top-1 flex size-6 items-center justify-center rounded text-fg-subtle hover:text-fg"
                    >
                      <ChevronRight aria-hidden="true" className={cn('size-3.5', treeOpen && 'rotate-90')} />
                    </button>
                    {treeOpen ? (
                      <ComponentTree
                        components={model.components}
                        onPick={(anchor, keyboard) => {
                          // Render the section first, so keyboard activation can move focus into it.
                          flushSync(() => go('components', anchor));
                          if (keyboard) document.getElementById(anchor)?.focus({ preventScroll: true });
                          close();
                        }}
                      />
                    ) : null}
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}
