/**
 * The page's menus: one that hangs from the button that opened it ({@link Menu}), a row with its choices beside it
 * ({@link SubMenu}), and the keys they share.
 */
import { type CSSProperties, type MouseEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, ICON } from '../look.tsx';
import { createDeferredClose, type DeferredCloseHandle } from './deferred-close.ts';

/** What a menu's items are. */
export const ITEMS = '[role^=menuitem]';

/** Up and down move among a menu's items; right and left go in and out of a submenu; Escape closes. */
export function menuKeys(event: ReactKeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)].filter((item) => item.closest('[role=menu]') === event.currentTarget);
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
}

export type MenuPoint = { x: number; y: number };

/** The same More button restores focus, even when the menu opens at the pointer. */
export function contextMenuAnchor(event: MouseEvent<HTMLElement>): [HTMLElement, MenuPoint | undefined] {
  event.preventDefault();
  const anchor = event.currentTarget.querySelector<HTMLElement>('button[aria-haspopup="menu"]') ?? event.currentTarget;
  return [anchor, event.button === 2 || event.clientX !== 0 || event.clientY !== 0 ? { x: event.clientX, y: event.clientY } : undefined];
}

/** A menu that hangs from the button that opened it, right edges together, or above it when there is no room below. */
export function Menu({ anchor, point, label, onClose, onKey, children }: { anchor: HTMLElement; point?: MenuPoint; label: string; onClose(): void; onKey?(key: string): boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const height = ref.current?.offsetHeight ?? 0;
    const width = ref.current?.offsetWidth ?? 0;
    if (point) {
      setPlace({
        left: Math.max(8, Math.min(point.x, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(point.y, window.innerHeight - height - 8)),
      });
      return;
    }
    const right = Math.max(8, window.innerWidth - box.right);
    const fits = box.bottom + 6 + height <= window.innerHeight - 8;
    setPlace({
      right: window.innerWidth - right - width < 8 ? window.innerWidth - width - 8 : right,
      ...(fits ? { top: box.bottom + 6 } : { bottom: Math.max(8, window.innerHeight - box.top + 6) }),
    });
  }, [anchor, point]);
  // Once it is placed (a hidden element takes no focus), so its keys work however it was opened.
  const placed = place.visibility !== 'hidden';
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>(ITEMS)?.focus({ preventScroll: true });
  }, [placed, anchor, point]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const gone = () => onClose();
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', gone);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', gone);
    };
  }, [anchor, onClose]);
  return (
    <div
      ref={ref}
      className="oa-menu"
      role="menu"
      aria-label={label}
      style={place}
      onKeyDown={(event) => {
        if (onKey && !event.metaKey && !event.ctrlKey && !event.altKey && onKey(event.key.toLowerCase())) {
          event.preventDefault();
          return;
        }
        menuKeys(event, () => {
          onClose();
          anchor.focus();
        });
      }}
    >
      {children}
    </div>
  );
}

/**
 * The first item of a menu: a real link to what the menu is about, opened in a new browser tab. The page stays as it
 * is. The menu closes after the click, not during it: a link taken off the page first is not followed.
 */
export function NewTabItem({ href, label, anchor, onClose, onEnter }: { href: string; label: string; anchor: HTMLElement; onClose(): void; onEnter?(): void }) {
  const deferred = useRef<DeferredCloseHandle | null>(null);
  if (!deferred.current) deferred.current = createDeferredClose();
  useLayoutEffect(() => () => deferred.current?.cancel(), [anchor, href, onClose]);
  return (
    <>
      <a
        className="oa-menu-item"
        role="menuitem"
        data-testid="open-new-tab"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onMouseEnter={onEnter}
        // A link takes Enter by itself; a menu item takes Space too.
        onKeyDown={(event) => {
          if (event.key !== ' ') return;
          event.preventDefault();
          event.currentTarget.click();
        }}
        onClick={() =>
          deferred.current!.schedule(() => {
            onClose();
            anchor.focus({ preventScroll: true });
          })
        }
      >
        <Icon d={ICON.external} />
        <span className="oa-menu-label">{label}</span>
      </a>
      <div className="oa-menu-rule" role="separator" />
    </>
  );
}

/** A row of the filter menu with its choices beside it: open while hovered or clicked. */
export function SubMenu({ id, label, value, open, setOpen, children, icon, testId, panelClass }: {
  id: string;
  label: string;
  value: string;
  open: string | null;
  setOpen(id: string | null): void;
  children: ReactNode;
  /** The row's icon (a 16×16 path), as a menu item has. */
  icon?: ReactNode | string;
  testId?: string;
  /** A class of the panel's own, beside `oa-submenu`. */
  panelClass?: string;
}) {
  const isOpen = open === id;
  const panel = useRef<HTMLDivElement>(null);
  const [flip, setFlip] = useState(false);
  useLayoutEffect(() => {
    if (isOpen && panel.current) setFlip(panel.current.getBoundingClientRect().right + (flip ? panel.current.offsetWidth : 0) > window.innerWidth - 8);
    // Only when it opens: flipping moves it, which would decide the other way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);
  return (
    <div className="oa-menu-row" onMouseEnter={() => setOpen(id)}>
      <button
        type="button"
        className="oa-menu-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-testid={testId}
        // Opens, never closes: the mouse on its way to the click has already opened it.
        onClick={() => setOpen(id)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen(id);
            requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(ITEMS)?.focus());
          }
        }}
      >
        {icon !== undefined && <Icon d={icon} />}
        <span className="oa-menu-label">{label}</span>
        {value && <span className="oa-menu-value">{value}</span>}
        <span className="oa-menu-chev">
          <Icon d={ICON.chevron} size={12} />
        </span>
      </button>
      {isOpen && (
        <div
          ref={panel}
          className={panelClass ? `oa-submenu ${panelClass}` : 'oa-submenu'}
          role="menu"
          aria-label={label}
          data-flip={flip}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(null);
              (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
              return;
            }
            menuKeys(event, () => setOpen(null));
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

