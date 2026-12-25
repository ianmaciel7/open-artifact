/**
 * One crumb control in `FolderPath` (#545): the root (`id === null`) stays a button, while visible ancestor folders
 * render through `ItemLink` (without `onSelect`) so hosts with a canonical folder address get native link behavior.
 *
 * Plain `createElement`, not JSX: the unit tests render it.
 */
import { createElement } from 'react';
import { ItemLink } from './item-link.ts';

export interface FolderCrumbProps {
  id: string | null;
  label: string;
  href?: string | null;
  onGo(id: string | null): void;
}

export function FolderCrumb({ id, label, href, onGo }: FolderCrumbProps) {
  if (id === null) {
    return createElement(
      'button',
      { type: 'button', className: 'oa-crumb-link', 'data-move-to': '', onClick: () => onGo(null) },
      label,
    );
  }
  return createElement(
    ItemLink,
    {
      href: href ?? null,
      className: 'oa-crumb-link',
      'data-move-to': id,
      disabled: false,
      onOpen: () => onGo(id),
    },
    label,
  );
}
