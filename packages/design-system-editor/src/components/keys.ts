/** Keyboard shortcuts of the page. */

import { isApplePlatform, isTextField } from '@openartifactsai/editor-kit';
import { isComposingKey, shortcutLetter } from '@openartifactsai/ui';
import { useView } from '../state/view.ts';
import { flush } from '../services/sync.ts';
import { runCollabShortcut } from '../services/collab.ts';
import { redo, undo } from '../services/edit.ts';

const IS_MAC = isApplePlatform();

/** Moves focus to the current section, including the dedicated Files view. */
export function focusSection(section: string): boolean {
  const sheet = Array.from(document.querySelectorAll<HTMLElement>('[data-system-section]'))
    .find((item) => item.dataset.systemSection === section && !item.hidden);
  if (!sheet) return false;
  sheet.focus();
  return document.activeElement === sheet;
}

/** Installs the shortcuts; returns the uninstaller. */
export function installKeyboard(): () => void {
  const onKey = (event: KeyboardEvent): void => {
    const mod = IS_MAC ? event.metaKey : event.ctrlKey;
    if (!event.defaultPrevented && !isComposingKey(event) && mod && !event.altKey && !event.shiftKey && event.key === 'F6') {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="dialog"]')) return;
      if (target?.closest('[data-ds-nav]')) {
        if (focusSection(useView.getState().section)) event.preventDefault();
      } else if (target?.closest('[data-ds-content]')) {
        const nav = document.querySelector('[data-ds-nav]');
        const button = Array.from(nav?.querySelectorAll<HTMLElement>('[aria-current="page"], [data-ds-nav-toggle], [data-search]') ?? [])
          .filter((item) => item.getClientRects().length > 0)
          .sort((a, b) => Number(b.hasAttribute('aria-current')) - Number(a.hasAttribute('aria-current')))[0];
        button?.focus();
        if (button && document.activeElement === button) event.preventDefault();
      }
      return;
    }
    const key = shortcutLetter(event);
    if (mod && (key === 's' || key === 'z' || key === 'y') && (event.defaultPrevented || isComposingKey(event) || event.altKey)) return;
    if (mod && !event.altKey && key === 's') {
      event.preventDefault();
      void flush();
      return;
    }
    if (mod && (key === 'k' || key === 'f') && !isTextField(event.target)) {
      event.preventDefault();
      document.querySelector<HTMLInputElement>('[data-search]')?.focus();
      return;
    }
    if (isTextField(event.target)) return;
    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (mod && key === 'y') {
      event.preventDefault();
      redo();
    } else if (key === 'escape') {
      const view = useView.getState();
      if (view.composer) view.closeComposer();
      else if (runCollabShortcut({ key: event.key })) return;
      else view.setFocus(null);
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
