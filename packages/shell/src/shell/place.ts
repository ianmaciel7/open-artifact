/**
 * The place of an artifact the host is told about and can send back: a
 * slide, a Docs tab or block, a sheet. Pure, so it runs under `node --test`.
 */

import { DOC_FRAGMENT, ELEMENT_FRAGMENT, SLIDE_FRAGMENT, type ChromeCommand, type PageToShell, type ShellBoot } from '@openartifactsai/protocol';
import { designPageFragment, sheetPageFragment } from './model.ts';

/** The fragment a page message reports as its place, or null when it reports none. */
export function placeOf(type: ShellBoot['type'], message: PageToShell): string | null {
  switch (message.openArtifacts) {
    case 'current_slide':
      return type === 'slides' && typeof message.hash === 'string' && SLIDE_FRAGMENT.test(message.hash) ? message.hash : null;
    case 'doc_place':
      return type === 'docs' && typeof message.hash === 'string' && DOC_FRAGMENT.test(message.hash) ? message.hash : null;
    case 'sheet_page':
      return type === 'sheets' && typeof message.page === 'string' && message.page ? '#' + new URLSearchParams({ page: message.page }).toString() : null;
    default:
      return null;
  }
}

/** What the page is told to show for a fragment the host sent, or null when the fragment is not a place of this type. */
export function gotoCommand(type: ShellBoot['type'], hash: unknown): ChromeCommand | null {
  if (typeof hash !== 'string' || hash.length > 1000) return null;
  if (type === 'slides') return SLIDE_FRAGMENT.test(hash) ? { cmd: 'goto_slide', hash } : null;
  if (type === 'whiteboard' || type === 'design') return ELEMENT_FRAGMENT.test(hash) ? { cmd: 'goto_element', id: hash.slice('#element='.length) } : null;
  if (type === 'docs') return DOC_FRAGMENT.test(hash) ? { cmd: 'goto_doc', hash } : null;
  if (type === 'sheets') {
    const page = new URLSearchParams(sheetPageFragment(hash).slice(1)).get('page');
    return page ? { cmd: 'goto_sheet', page } : null;
  }
  return null;
}

/** The permitted place of an artifact that can accompany a canonical share URL. */
export function shareFragment(type: ShellBoot['type'] | undefined, fragment: string): string {
  if (type === 'docs' && DOC_FRAGMENT.test(fragment)) return fragment;
  if (type === 'sheets') return sheetPageFragment(fragment);
  if ((type === 'design' || type === 'whiteboard') && ELEMENT_FRAGMENT.test(fragment)) return fragment;
  if (type === 'design') return designPageFragment(fragment);
  return type === 'slides' && SLIDE_FRAGMENT.test(fragment) ? fragment : '';
}

/** A reference, not an invitation: never mint a share grant or reuse its URL. */
export function selectionLink(boot: Pick<ShellBoot, 'type' | 'id' | 'typeServer'>, address: URL, fragment: string): string | null {
  if ((boot.type !== 'design' && boot.type !== 'whiteboard') || !ELEMENT_FRAGMENT.test(fragment)) return null;
  const pathname = boot.typeServer ? address.pathname : `/a/${encodeURIComponent(boot.id)}`;
  // An actual type-server canvas path already needs the normal owner/guest access.
  // Never paste a share form or guest invite path instead of that protected URL.
  if (boot.typeServer && !new RegExp(`^/${boot.type}/[^/]+/$`).test(pathname)) return null;
  return address.origin + pathname + fragment;
}
