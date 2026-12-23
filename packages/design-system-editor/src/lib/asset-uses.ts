/**
 * Which files still name an asset (pure). Shown before the viewer removes the
 * asset, so the files whose references would break are known first.
 *
 * Only the working copies this page has read are looked at. Files the page
 * writes itself (`manifest.json`, `tokens.css`, `api/**` cards), the index,
 * `archived/` and the asset itself are left out: they list every asset or are
 * kept out of the system, and nothing breaks in them.
 */

import { isGeneratedPath, type AssetItem } from '@openartifactsai/design-system-core';

const INDEX = 'design-system.json';
/** A character that can continue a file name or a path before it. */
const NAME_CHAR = /[A-Za-z0-9_.%-]/;

/** The project path an asset is found at: its file, or an upload's logical path under its group. */
export function assetPathOf(item: Pick<AssetItem, 'group' | 'name' | 'path' | 'blob'>): string {
  return item.path ?? `assets/${item.group}/${item.name}`;
}

/** Whether `text` names `path` as a whole path (not part of a longer name). */
function names(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at >= 0; at = text.indexOf(path, at + 1)) {
    const before = at > 0 ? text[at - 1]! : '';
    const after = text[at + path.length] ?? '';
    if ((!before || !NAME_CHAR.test(before)) && (!after || !NAME_CHAR.test(after))) return true;
  }
  return false;
}

/** The files (paths, sorted) whose text names the asset at `path`, as written or URL-encoded. */
export function assetUses(texts: Readonly<Record<string, string | null | undefined>>, path: string): string[] {
  const forms = [...new Set([path, encodeURI(path)])];
  const out: string[] = [];
  for (const [file, text] of Object.entries(texts)) {
    if (typeof text !== 'string' || file === path || file === INDEX || file.startsWith('archived/') || isGeneratedPath(file)) continue;
    if (forms.some((form) => names(text, form))) out.push(file);
  }
  return out.sort();
}
