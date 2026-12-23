/**
 * What a page's HTML loads from other sites (#114: no-build libraries in a page). A page runs with no build step, so a
 * library is a `<script>`, an ES module (by `src`, an import map or an `import` in an inline module) or a stylesheet.
 * One from another site loads on this computer only while it is online, and a site that hosts the page loads scripts
 * and stylesheets only from the CDNs its operator allows; an address with no exact version can change what the page
 * runs under it. This reads the HTML as text (no page is run) and finds the addresses; files beside the page are no
 * dependency.
 */

export type PageDependencyKind = 'script' | 'module' | 'stylesheet';

export interface PageDependency {
  url: string;
  kind: PageDependencyKind;
  /** `https://host` (a scheme-relative address is taken as https). */
  origin: string;
  /**
   * `exact`: a full `x.y.z` version (`name@1.2.3`, or a `/1.2.3/` path segment as cdnjs has); `floating`: a version
   * that moves (`@latest`, `@3`, `@3.1`, a range); `none`: no version in the address at all.
   */
  version: 'exact' | 'floating' | 'none';
  /** It carries a non-empty `integrity` attribute. */
  integrity: boolean;
}

const EXACT = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (!out.has(name)) out.set(name, (m[2] ?? m[3] ?? m[4] ?? '').trim());
  }
  return out;
}

/** The address as another site's, or null for a file beside the page (or `data:`, `blob:` and the like). */
function external(raw: string): { url: string; origin: string } | null {
  const text = raw.trim();
  if (!/^(?:https?:)?\/\//i.test(text)) return null;
  try {
    const parsed = new URL(text.startsWith('//') ? `https:${text}` : text);
    return parsed.host ? { url: text, origin: parsed.origin } : null;
  } catch {
    return null;
  }
}

function versionOf(url: string): PageDependency['version'] {
  let path: string;
  try {
    path = new URL(url.startsWith('//') ? `https:${url}` : url).pathname;
  } catch {
    return 'none';
  }
  const segments = path.split('/').map((s) => decodeURIComponentSafe(s));
  let found: PageDependency['version'] = 'none';
  for (const segment of segments) {
    const at = segment.lastIndexOf('@');
    if (at > 0) {
      if (!EXACT.test(segment.slice(at + 1))) return 'floating';
      found = 'exact';
    } else if (EXACT.test(segment)) found = 'exact';
  }
  return found;
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Every address the HTML loads from another site, in the order the document gives them, each once. */
export function pageDependencies(html: string): PageDependency[] {
  const out: PageDependency[] = [];
  const seen = new Set<string>();
  const add = (raw: string, kind: PageDependencyKind, integrity = false): void => {
    const found = external(raw);
    if (!found || seen.has(found.url)) return;
    seen.add(found.url);
    out.push({ url: found.url, kind, origin: found.origin, version: versionOf(found.url), integrity });
  };
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of text.matchAll(/<link\b([^>]*)>|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (m[1] !== undefined) {
      const attrs = attributes(m[1]);
      const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
      const href = attrs.get('href');
      if (!href) continue;
      if (rel.includes('stylesheet')) add(href, 'stylesheet', !!attrs.get('integrity'));
      else if (rel.includes('modulepreload')) add(href, 'module', !!attrs.get('integrity'));
      continue;
    }
    const attrs = attributes(m[2] ?? '');
    const type = (attrs.get('type') ?? '').toLowerCase();
    const src = attrs.get('src');
    if (src) {
      add(src, type === 'module' ? 'module' : 'script', !!attrs.get('integrity'));
      continue;
    }
    const body = m[3] ?? '';
    if (type === 'importmap') {
      let map: unknown;
      try {
        map = JSON.parse(body);
      } catch {
        continue;
      }
      const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
      const targets = [record(record(map).imports), ...Object.values(record(record(map).scopes)).map(record)];
      for (const one of targets) for (const value of Object.values(one)) if (typeof value === 'string') add(value, 'module');
    } else if (type === 'module') {
      for (const i of body.matchAll(/\bimport\s*(?:\(\s*["']([^"']+)["']\s*\)|(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+)["'])/g)) add(i[1] ?? i[2]!, 'module');
    }
  }
  return out;
}

const named = (urls: string[], max = 5): string => (urls.length > max ? `${urls.slice(0, max).join(', ')} and ${urls.length - max} more` : urls.join(', '));

/** What an agent is told about a page file's dependencies ({@link pageDependencies}); nothing when there are none. */
export function pageDependencyNotes(file: string, deps: readonly PageDependency[]): string[] {
  if (!deps.length) return [];
  const origins = [...new Set(deps.map((d) => d.origin))];
  const notes = [
    `${file} loads ${deps.length} file(s) from other sites (${named(origins)}): this computer loads them only while it is online, not offline, and a site that hosts the page loads scripts and stylesheets only from the CDNs its operator allows (OA_PAGE_CDN_ORIGINS). A copy beside the page (an exact version whose licence lets you ship it) always loads.`,
  ];
  const floating = deps.filter((d) => d.version !== 'exact').map((d) => d.url);
  if (floating.length) notes.push(`${file}: no exact version: ${named(floating)}. Pin one (name@1.2.3) so what the page runs does not change under it.`);
  return notes;
}
