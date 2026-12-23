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

/** An asset as the Remove dialog knows it: its file, or an upload's group, name and id. */
export type AssetRef = Pick<AssetItem, 'group' | 'name' | 'path' | 'blob'>;

/** The project path an asset is found at: its file, or an upload's logical path under its group. */
export function assetPathOf(item: AssetRef): string {
  return item.path ?? `assets/${item.group}/${item.name}`;
}

/**
 * How a match may start. `path`: a project path, which may follow `/` (as in
 * `../../assets/…`). `root`: an address starting with `/` (`/_blob/<id>`), which
 * may follow a host. `relative`: a path relative to the file's own folder, which
 * must not follow another folder (`old/mark.svg` is another file), except `./`.
 */
type Start = 'path' | 'root' | 'relative';

function startsOk(text: string, at: number, start: Start): boolean {
  if (start === 'root' || at === 0) return true;
  const before = text[at - 1]!;
  if (NAME_CHAR.test(before)) return false;
  if (start === 'path' || before !== '/') return true;
  // `./name`: the `.` must not itself end a name or `..`.
  if (text[at - 2] !== '.') return false;
  const prior = at > 2 ? text[at - 3]! : '';
  return !prior || (!NAME_CHAR.test(prior) && prior !== '/');
}

/** Whether a match ends the name: no name character follows, or only a `.` that ends a sentence. */
function endsOk(text: string, end: number): boolean {
  const after = text[end] ?? '';
  if (!after) return true;
  if (after === '.') return !NAME_CHAR.test(text[end + 1] ?? '');
  return !NAME_CHAR.test(after);
}

/** Whether `text` names `form` as a whole path (not part of a longer name). */
function names(text: string, form: string, start: Start): boolean {
  for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
    if (startsOk(text, at, start) && endsOk(text, at + form.length)) return true;
  }
  return false;
}

/** `path` written relative to the folder `dir` ('' for the project root). */
function relativeTo(dir: string, path: string): string {
  const from = dir ? dir.split('/') : [];
  const to = path.split('/');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  return [...from.slice(common).map(() => '..'), ...to.slice(common)].join('/');
}

/** Each text once, with the URL-encoded spelling beside it. */
function spellings(form: string, start: Start, encode: (s: string) => string): [string, Start][] {
  return [...new Set([form, encode(form)])].map((text) => [text, start]);
}

/**
 * The files (paths, sorted) whose text names the asset, as written or
 * URL-encoded: by its project path, by a path relative to the file's own
 * folder, or, for an upload, by its `/_blob/<id>` address. Pass a path to look
 * for that path alone.
 */
export function assetUses(texts: Readonly<Record<string, string | null | undefined>>, asset: string | AssetRef): string[] {
  const path = typeof asset === 'string' ? asset : assetPathOf(asset);
  const blob = typeof asset === 'string' ? undefined : asset.blob;
  const shared: [string, Start][] = [
    ...spellings(path, 'path', encodeURI),
    ...(blob ? spellings(`/_blob/${blob}`, 'root', () => `/_blob/${encodeURIComponent(blob)}`) : []),
  ];
  const out: string[] = [];
  for (const [file, text] of Object.entries(texts)) {
    if (typeof text !== 'string' || file === path || file === INDEX || file.startsWith('archived/') || isGeneratedPath(file)) continue;
    const relative = relativeTo(file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '', path);
    const forms = relative === path ? shared : [...shared, ...spellings(relative, 'relative', encodeURI)];
    if (forms.some(([form, start]) => names(text, form, start))) out.push(file);
  }
  return out.sort();
}
