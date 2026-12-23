/**
 * What a page's HTML loads from other sites (#114: no-build libraries in a page). A page runs with no build step, so a
 * library is a `<script>`, an ES module (by `src`, an import map, an `import` or `export … from` in an inline module)
 * or a stylesheet. One from another site loads on this computer only while it is online, and a site that hosts the page
 * loads scripts and stylesheets only from the CDNs its operator allows; an address with no exact version can change
 * what the page runs under it. This reads the HTML as text (no page is run) and finds the addresses; files beside the
 * page are no dependency.
 *
 * It is a conservative diagnostic, not an integrity check: an exact version in the address says nothing about the bytes
 * served (only an `integrity` hash the browser checks does), and a reading of text misses what code builds at run time
 * (a `<script>` added by code, `import()` of a variable, `fetch`), CSS `@import` and `url()`, fonts and images, and an
 * address inside a string or a regular expression in an inline module can be taken for an import. Addresses are named
 * by origin and path only: a query, a fragment or user info (which can carry a signature or a token) never reaches a
 * note, and a long path is cut.
 */

export type PageDependencyKind = 'script' | 'module' | 'stylesheet';

export interface PageDependency {
  /**
   * A label for the address, safe to show: origin and path (cut past 80 characters), `?…` when a query or fragment
   * was left out. Never the address as written.
   */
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

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', sol: '/', quest: '?', num: '#', equals: '=', period: '.' };

/** An attribute's value as the browser reads it: character references decoded. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));?/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    const code = dec !== undefined ? Number.parseInt(dec, 10) : hex !== undefined ? Number.parseInt(hex, 16) : NaN;
    if (!Number.isNaN(code)) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    return ENTITIES[name!.toLowerCase()] ?? whole;
  });
}

function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (!out.has(name)) out.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? '').trim());
  }
  return out;
}

const ABSOLUTE = /^(?:https?:)?\/\//i;

/**
 * The address as another site's, or null for a file beside the page (or `data:`, `blob:` and the like). A relative
 * address counts when the page's `<base href>` is on another site; an import specifier is relative only when it starts
 * with `/`, `./` or `../` (a bare one like `three` is no address).
 */
function external(raw: string, base: string | null, specifier: boolean): URL | null {
  const text = raw.trim();
  if (!text) return null;
  let parsed: URL;
  try {
    if (ABSOLUTE.test(text)) parsed = new URL(text.startsWith('//') ? `https:${text}` : text);
    else if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
    else if (!base || (specifier && !/^(?:\/|\.\.?\/)/.test(text))) return null;
    else parsed = new URL(text, base);
  } catch {
    return null;
  }
  return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host ? parsed : null;
}

const MAX_PATH = 80;

/** Origin and path, never the query, fragment or user info; a long path is cut. */
function label(url: URL): string {
  const path = url.pathname;
  if (path.length > MAX_PATH) return `${url.origin}${path.slice(0, MAX_PATH)}…`;
  return `${url.origin}${path}${url.search || url.hash ? '?…' : ''}`;
}

function versionOf(pathname: string): PageDependency['version'] {
  const segments = pathname.split('/').map((s) => decodeURIComponentSafe(s));
  let found: PageDependency['version'] = 'none';
  for (const segment of segments) {
    // `latest.js` or `latest/` under an exact version still moves.
    if (segment.split('.')[0]!.toLowerCase() === 'latest') return 'floating';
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

/**
 * A module's code with its `//` and `/* *\/` comments taken out, strings kept (a quote, backquote or regular expression
 * is told apart only roughly: a regular expression holding a quote can hide what follows it).
 */
function withoutComments(code: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (quote) {
      out += c;
      if (c === '\\') out += code[++i] ?? '';
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      i = end === -1 ? code.length : end - 1;
      continue;
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 1;
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

const IMPORTS =
  /\b(?:import\s*(?:\(\s*["']([^"']+)["']\s*\)|(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+)["'])|export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*["']([^"']+)["'])/g;

/** Every address the HTML loads from another site, in the order the document gives them, each once. */
export function pageDependencies(html: string): PageDependency[] {
  const out: PageDependency[] = [];
  const seen = new Set<string>();
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  // The first `<base href>` sets where relative addresses point; only one on another site makes them another site's.
  const baseHref = /<base\b([^>]*)>/i.exec(text)?.[1];
  const baseRaw = baseHref === undefined ? '' : (attributes(baseHref).get('href') ?? '');
  const base = ABSOLUTE.test(baseRaw) ? (external(baseRaw, null, false)?.href ?? null) : null;
  const add = (raw: string, kind: PageDependencyKind, integrity = false, specifier = false): void => {
    const found = external(raw, base, specifier);
    if (!found || seen.has(found.href)) return;
    seen.add(found.href);
    out.push({ url: label(found), kind, origin: found.origin, version: versionOf(found.pathname), integrity });
  };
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
      for (const one of targets) for (const value of Object.values(one)) if (typeof value === 'string') add(value, 'module', false, true);
    } else if (type === 'module') {
      for (const i of withoutComments(body).matchAll(IMPORTS)) add(i[1] ?? i[2] ?? i[3]!, 'module', false, true);
    }
  }
  return out;
}

const named = (urls: string[], max = 5): string => (urls.length > max ? `${urls.slice(0, max).join(', ')} and ${urls.length - max} more` : urls.join(', '));

/**
 * What an agent is told about a page file's dependencies ({@link pageDependencies}); nothing when there are none. On a
 * site (`site`: the CDN origins its operator allows, `OA_PAGE_CDN_ORIGINS`), the first note names those and the origins
 * that are not among them; otherwise it speaks of this computer.
 */
export function pageDependencyNotes(file: string, deps: readonly PageDependency[], site?: { cdnOrigins: readonly string[] }): string[] {
  if (!deps.length) return [];
  const origins = [...new Set(deps.map((d) => d.origin))];
  const loads = `${file} loads ${deps.length} file(s) from other sites (${named(origins)})`;
  const copy = 'A copy beside the page (an exact version whose licence lets you ship it) always loads.';
  const allowed = new Set(site?.cdnOrigins ?? []);
  const outside = origins.filter((origin) => !allowed.has(origin));
  const first = !site
    ? `${loads}: this computer loads them only while it is online, not offline, and a site that hosts the page loads scripts and stylesheets only from the CDNs its operator allows (OA_PAGE_CDN_ORIGINS). ${copy}`
    : outside.length
      ? `${loads}. This site loads a page's scripts, stylesheets and fonts from other sites only from the CDNs its operator allows (OA_PAGE_CDN_ORIGINS: ${site.cdnOrigins.length ? named([...site.cdnOrigins]) : 'none'}), or from any HTTPS origin where pages may reach one (OA_PAGE_NETWORK=https): ${named(outside)} ${outside.length === 1 ? 'is' : 'are'} not among the CDNs. ${copy}`
      : `${loads}, each from a CDN this site allows (OA_PAGE_CDN_ORIGINS). They still do not load offline, or on a computer or site that does not allow them. ${copy}`;
  const notes = [first];
  const floating = deps.filter((d) => d.version !== 'exact').map((d) => d.url);
  if (floating.length) notes.push(`${file}: no exact version: ${named(floating)}. Pin one (name@1.2.3) so what the page runs does not change under it.`);
  return notes;
}
