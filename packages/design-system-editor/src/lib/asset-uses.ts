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
import { encodeProjectPath } from './color.ts';

const INDEX = 'design-system.json';
/** A character that can continue a file name, in any script (letters, digits, marks, `_ . % -`). */
const NAME_CHAR = /^[\p{L}\p{N}\p{M}_.%-]$/u;
/** A character of a path or URL written before a match (`../../`, `https://host/project/`). */
const PATH_CHAR = /^[\p{L}\p{N}\p{M}_.%:@~+-]$/u;

/** The whole character (a surrogate pair counts as one) that ends just before `at`. */
function charBefore(text: string, at: number): string {
  if (at <= 0) return '';
  const low = text.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff && at >= 2 ? text.slice(at - 2, at) : text[at - 1]!;
}

/** The whole character that starts at `at`. */
function charAt(text: string, at: number): string {
  const code = text.codePointAt(at);
  return code === undefined ? '' : String.fromCodePoint(code);
}

const isName = (char: string): boolean => NAME_CHAR.test(char);

/**
 * An asset as the Remove dialog knows it: its file, or an upload's group, name
 * and id. An upload's `/_blob/<id>` address is not looked for: removing the
 * asset only drops its record, so that address keeps working (deleting the
 * upload itself is a separate step, refused while anything still names it).
 */
export type AssetRef = Pick<AssetItem, 'group' | 'name' | 'path' | 'blob'>;

/** The project path an asset is found at: its file, or an upload's logical path under its group. */
export function assetPathOf(item: AssetRef): string {
  return item.path ?? `assets/${item.group}/${item.name}`;
}

/** How a match may start. `path`: a project path. `relative`: a path relative to the file's own folder. */
type Start = 'path' | 'relative';

/** Where the asset is looked for: the file's folder ('' for the root) and the asset's project path. */
interface Context {
  dir: string;
  path: string;
}

/** Decodes a URL-encoded segment; the segment itself when it is not valid encoding. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** `ref` resolved against the folder `dir`, as a project path (`..` above the root stays at the root). */
function resolve(dir: string, ref: string): string {
  const parts: string[] = [];
  for (const part of `${ref.startsWith('/') ? '' : dir}/${ref}`.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(decodeSegment(part));
  }
  return parts.join('/');
}

/**
 * Whether the match of `form` at `at` starts a reference to the asset. A match
 * right after a name character is part of a longer name. A match right after
 * `/` is the end of a longer path, which counts only when the whole path,
 * resolved against the file's folder, is the asset (`../../assets/…`, not
 * `assets/Other/assets/…` or `old/mark.svg`); in a URL, only the editor's own
 * `…/project/<path>` form counts.
 */
function startsOk(text: string, at: number, form: string, start: Start, context: Context): boolean {
  if (at === 0) return true;
  const before = charBefore(text, at);
  if (isName(before)) return false;
  if (before !== '/') return true;
  let from = at;
  for (let char = charBefore(text, from); char && (char === '/' || PATH_CHAR.test(char)); char = charBefore(text, from)) from -= char.length;
  const prefix = text.slice(from, at);
  if (prefix.includes('://') || prefix.startsWith('//')) return start === 'path' && prefix.endsWith('/project/');
  return resolve(context.dir, prefix + form) === context.path;
}

/** Whether a match ends the name: no name character follows, or only a `.` that ends a sentence. */
function endsOk(text: string, end: number): boolean {
  const after = charAt(text, end);
  if (!after) return true;
  if (after === '.') return !isName(charAt(text, end + 1));
  return !isName(after);
}

/** Whether `text` names the asset by `form` as a whole path (not part of a longer name or path). */
function names(text: string, form: string, start: Start, context: Context): boolean {
  for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
    if (startsOk(text, at, form, start, context) && endsOk(text, at + form.length)) return true;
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

/**
 * Each text once, with its URL-encoded spellings beside it: as `encodeURI`
 * writes it, and one segment at a time as the page itself writes URLs
 * (`encodeProjectPath`, so `A&B.svg` is also looked for as `A%26B.svg`).
 */
function spellings(form: string, start: Start): [string, Start][] {
  return [...new Set([form, encodeURI(form), encodeProjectPath(form)])].map((text) => [text, start]);
}

/**
 * The files (paths, sorted) whose text names the asset, as written or
 * URL-encoded: by its project path, by a path relative to the file's own
 * folder. An upload is looked for by its logical path only, not by its
 * `/_blob/<id>` address, which removing the asset leaves working. Pass a path
 * to look for that path alone.
 */
export function assetUses(texts: Readonly<Record<string, string | null | undefined>>, asset: string | AssetRef): string[] {
  const path = typeof asset === 'string' ? asset : assetPathOf(asset);
  const shared = spellings(path, 'path');
  const out: string[] = [];
  for (const [file, text] of Object.entries(texts)) {
    if (typeof text !== 'string' || file === path || file === INDEX || file.startsWith('archived/') || isGeneratedPath(file)) continue;
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    const relative = relativeTo(dir, path);
    const forms = relative === path ? shared : [...shared, ...spellings(relative, 'relative')];
    if (forms.some(([form, start]) => names(text, form, start, { dir, path }))) out.push(file);
  }
  return out.sort();
}
