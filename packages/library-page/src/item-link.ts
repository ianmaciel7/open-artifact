/**
 * The part of an artifact's or a folder's card (or row) that opens it (#240). Where the host has an address a browser
 * tab can open (the host's `newTabLink`) it is a real link to that address, so the browser's own ways of opening a link
 * work on it: a middle click opens it in a new tab, and a screen reader calls it a link. A plain click, Enter or Space
 * still open it in this page, as the button did. Where there is no address (inside an app that frames the page) it
 * stays a button.
 *
 * Ctrl, Cmd and Shift with a click select, where the page selects (as before): with selection, the browser does not see
 * those clicks. The page's own menu (right click) stays the page's.
 *
 * Plain `createElement`, not JSX: the unit tests render it.
 */
import { createElement, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { PAGE_MOVE_TYPE } from './import-link.ts';

/** What a click on a card or a row does: open it in this page, select it, leave it to the browser, or nothing. */
export type ItemClickAct = 'open' | 'select' | 'native' | 'none';

/**
 * What a click does. `link`: it is a link; `select`: the page selects with Ctrl, Cmd and Shift; `busy`: one is opening.
 * Any button but the main one is the browser's (a link's middle click opens a new tab).
 */
export function itemClick(
  event: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  { link, select, busy }: { link: boolean; select: boolean; busy: boolean },
): ItemClickAct {
  if (event.button !== 0) return 'native';
  if (busy) return 'none';
  if (event.ctrlKey || event.metaKey || event.shiftKey) return select ? 'select' : link ? 'native' : 'open';
  return 'open';
}

export interface ItemLinkProps {
  /** Its address for a browser tab; none: a button. */
  href: string | null | undefined;
  className: string;
  role?: 'menuitem';
  title?: string;
  'aria-label'?: string;
  'data-type'?: string;
  'data-move-to'?: string;
  /** This one is opening. */
  busy?: boolean;
  /** One is opening: a click does nothing in the page. */
  disabled: boolean;
  onOpen(): void;
  /** With Ctrl, Cmd or Shift: select (the page's selection). */
  onSelect?(event: ReactMouseEvent<HTMLElement>): void;
  children?: ReactNode;
}

export function ItemLink({ href, className, title, busy = false, disabled, onOpen, onSelect, children, ...rest }: ItemLinkProps) {
  const onClick = (event: ReactMouseEvent<HTMLElement>) => {
    const act = itemClick(event, { link: !!href, select: !!onSelect, busy: disabled });
    if (act === 'native') return;
    event.preventDefault();
    if (act === 'select') onSelect!(event);
    else if (act === 'open') onOpen();
  };
  const common = { className, title, role: rest.role, 'aria-label': rest['aria-label'], 'aria-busy': busy, 'data-type': rest['data-type'], 'data-move-to': rest['data-move-to'], onClick };
  if (!href) return createElement('button', { ...common, type: 'button', disabled }, children);
  return createElement(
    'a',
    {
      ...common,
      href,
      'aria-disabled': disabled ? 'true' : undefined,
      // A link takes Enter by itself; Space opened the button, so it opens the link too.
      onKeyDown: (event: ReactKeyboardEvent<HTMLAnchorElement>) => {
        if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        if (!disabled && !event.repeat) onOpen();
      },
      // The browser's own drag of a link carries its address: marked as the page's own, so this page does not offer to
      // import it. Where the card moves into folders, the item's own drag (on its `li`, after this) replaces the data.
      onDragStart: (event: ReactDragEvent<HTMLAnchorElement>) => {
        event.dataTransfer.setData(PAGE_MOVE_TYPE, '');
      },
    },
    children,
  );
}
