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
   * `exact`: a full `x.y.z` version (`name@1.2.3`, a `/1.2.3/` path segment as cdnjs has, or Plotly's own CDN's
   * `plotly-1.2.3.min.js`); `floating`: a version
   * that moves (`@latest`, `@3`, `@3.1`, a range); `none`: no version in the address at all.
   */
  version: 'exact' | 'floating' | 'none';
  /** It carries a non-empty `integrity` attribute. */
  integrity: boolean;
}

const EXACT = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** The file names of Plotly's own CDN, which keeps the version there: `plotly-4.1.1.min.js`, `plotly-basic-4.1.1.js`. */
const PLOTLY_ORIGIN = 'https://cdn.plot.ly';
const PLOTLY_FILE = /^\/plotly-(?:[a-z0-9]+-)?\d+\.\d+\.\d+(?:\.min)?\.js$/;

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

function versionOf(url: URL): PageDependency['version'] {
  if (url.origin === PLOTLY_ORIGIN && PLOTLY_FILE.test(url.pathname)) return 'exact';
  const segments = url.pathname.split('/').map((s) => decodeURIComponentSafe(s));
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
  const n = code.length;
  let out = '';
  let from = 0;
  let quote = 0;
  for (let i = 0; i < n; i++) {
    const c = code.charCodeAt(i);
    if (quote) {
      if (c === 92) i++; // a backslash keeps the next character
      else if (c === quote) quote = 0;
      continue;
    }
    if (c === 34 || c === 39 || c === 96) quote = c;
    else if (c === 47 && code.charCodeAt(i + 1) === 47) {
      out += code.slice(from, i);
      const end = code.indexOf('\n', i);
      from = end === -1 ? n : end;
      i = from - 1;
    } else if (c === 47 && code.charCodeAt(i + 1) === 42) {
      out += `${code.slice(from, i)} `;
      const end = code.indexOf('*/', i + 2);
      from = end === -1 ? n : end + 2;
      i = from - 1;
    }
  }
  return out + code.slice(from);
}

/**
 * The first place at or after a position where a search finds something, remembered: the scans below ask from
 * positions that only move forward, so each part of the text is searched about once (no pattern here backtracks, and
 * nothing scans to the end of the text again for each tag or `import` that never closes: a hosted site reads every page
 * it is sent, in the request).
 */
function nextFinder(find: (from: number) => number): (from: number) => number {
  let asked = -1;
  let found = -1;
  return (from) => {
    if (asked !== -1 && from >= asked && (found === -1 || found >= from)) return found;
    asked = from;
    found = find(from);
    return found;
  };
}

/** The text with its `<!-- … -->` comments taken out (one with no `-->` after it hides nothing). */
function withoutHtmlComments(html: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = html.indexOf('<!--', at);
    if (open === -1) break;
    const close = html.indexOf('-->', open + 4);
    if (close === -1) break;
    out += html.slice(at, open);
    at = close + 3;
  }
  return out + html.slice(at);
}

const SPACE = 1; // `\s`
const NAME = 2; // `[\w$]`
const CLAUSE = 4; // `[\w*{}\s,$]`, the characters of an import clause: `x`, `* as x`, `{ a, b as c }`, `x, { y }`
/** Those classes for each ASCII character. */
const ASCII = (() => {
  const table = new Uint8Array(128);
  for (const c of ' \t\n\v\f\r') table[c.charCodeAt(0)] = SPACE | CLAUSE;
  for (const c of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$') table[c.charCodeAt(0)] = NAME | CLAUSE;
  for (const c of '*{},') table[c.charCodeAt(0)] = CLAUSE;
  return table;
})();

/** The classes of a character code: past ASCII, only `\s`'s own spaces are in any. */
function classOf(c: number): number {
  if (c < 128) return ASCII[c]!;
  return c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff ? SPACE | CLAUSE : 0;
}

/**
 * The specifiers an inline module imports from, as `import 'x'`, `import … from 'x'`, `import('x')`, `export * from
 * 'x'`, `export * as n from 'x'` and `export { … } from 'x'` (comments already out), in order: the forms the pattern
 * this replaced read, now with tables built in one pass, so each `import` is looked at in constant time however long
 * the run of spaces or clause after it (a page of spaces, or of `import a import a`).
 */
function moduleImports(code: string): string[] {
  const word = /\b(?:import|export)/g;
  if (!word.test(code)) return [];
  word.lastIndex = 0;
  // One pass from the end: where each run of spaces, clause and name characters starting at a position ends, and the
  // next quote and `}`; then one from the start: the last character before a position that is not a space.
  const n = code.length;
  const space = new Int32Array(n + 1);
  const clause = new Int32Array(n + 1);
  const name = new Int32Array(n + 1);
  const nextQuote = new Int32Array(n + 1);
  const nextBrace = new Int32Array(n + 1);
  const lastSolid = new Int32Array(n + 1); // or -1
  space[n] = clause[n] = name[n] = nextQuote[n] = nextBrace[n] = n;
  for (let i = n - 1; i >= 0; i--) {
    const c = code.charCodeAt(i);
    const k = classOf(c);
    space[i] = k & SPACE ? space[i + 1]! : i;
    clause[i] = k & CLAUSE ? clause[i + 1]! : i;
    name[i] = k & NAME ? name[i + 1]! : i;
    nextQuote[i] = c === 34 || c === 39 ? i : nextQuote[i + 1]!;
    nextBrace[i] = c === 125 ? i : nextBrace[i + 1]!;
  }
  lastSolid[0] = -1;
  for (let i = 0; i < n; i++) lastSolid[i + 1] = space[i] === i ? i : lastSolid[i]!;
  /** A quoted specifier opening at `at` (either quote closes it, as the browser's own reading does not care here). */
  const quoted = (at: number): { spec: string; end: number } | null => {
    if (at >= n || (code[at] !== '"' && code[at] !== "'")) return null;
    const close = nextQuote[at + 1]!;
    return close < n && close > at + 1 ? { spec: code.slice(at + 1, close), end: close + 1 } : null;
  };
  /** `from` then a quoted specifier, spaces allowed around it. */
  const fromAt = (at: number): { spec: string; end: number } | null => (code.startsWith('from', at) ? quoted(space[at + 4]!) : null);
  const out: string[] = [];
  for (let m = word.exec(code); m; m = word.exec(code)) {
    const p = m.index;
    let hit: { spec: string; end: number } | null = null;
    if (m[0] === 'import') {
      const after = p + 6;
      const lead = space[after]!;
      if (code[lead] === '(') {
        const inner = quoted(space[lead + 1]!);
        if (inner && code[space[inner.end]!] === ')') hit = { spec: inner.spec, end: space[inner.end]! + 1 };
      } else {
        // `import x from 'y'`: the clause runs to a quote, and ends (spaces aside) with `from` that is not where it starts.
        const end = clause[after]!;
        if (end > after) {
          const solid = lastSolid[end]!;
          const from = solid - 3;
          if (from > after && code.startsWith('from', from)) hit = quoted(end);
        }
        hit ??= quoted(lead);
      }
    } else {
      const lead = space[p + 6]!;
      if (code[lead] === '*') {
        const as = space[lead + 1]!;
        if (code.startsWith('as', as) && space[as + 2]! > as + 2) {
          const id = space[as + 2]!;
          const idEnd = name[id]!;
          if (idEnd > id) {
            hit = fromAt(space[idEnd]!);
            // `* as xfrom 'y'`: the name may give its last letters back to `from`.
            if (!hit && idEnd - id > 4 && code.startsWith('from', idEnd - 4)) hit = quoted(space[idEnd]!);
          }
        }
        hit ??= fromAt(as);
      } else if (code[lead] === '{') {
        const close = nextBrace[lead + 1]!;
        if (close < n) hit = fromAt(space[close + 1]!);
      }
    }
    if (hit) {
      out.push(hit.spec);
      word.lastIndex = hit.end;
    } else word.lastIndex = p + 1;
  }
  return out;
}

/** Every address the HTML loads from another site, in the order the document gives them, each once. */
export function pageDependencies(html: string): PageDependency[] {
  const out: PageDependency[] = [];
  const seen = new Set<string>();
  const text = withoutHtmlComments(html);
  const nextGt = nextFinder((from) => text.indexOf('>', from));
  // The first `<base href>` sets where relative addresses point; only one on another site makes them another site's.
  let baseHref: string | undefined;
  const bases = /<base\b/gi;
  for (let m = bases.exec(text); m; m = bases.exec(text)) {
    const gt = nextGt(m.index + 5);
    if (gt === -1) break;
    baseHref = text.slice(m.index + 5, gt);
    break;
  }
  const baseRaw = baseHref === undefined ? '' : (attributes(baseHref).get('href') ?? '');
  const base = ABSOLUTE.test(baseRaw) ? (external(baseRaw, null, false)?.href ?? null) : null;
  const add = (raw: string, kind: PageDependencyKind, integrity = false, specifier = false): void => {
    const found = external(raw, base, specifier);
    if (!found || seen.has(found.href)) return;
    seen.add(found.href);
    out.push({ url: label(found), kind, origin: found.origin, version: versionOf(found), integrity });
  };
  const closer = /<\/script\s*>/gi;
  const nextClose = nextFinder((from) => {
    closer.lastIndex = from;
    const m = closer.exec(text);
    return m ? m.index : -1;
  });
  const tags = /<(link|script)\b/gi;
  for (let m = tags.exec(text); m; m = tags.exec(text)) {
    const open = m.index + m[0].length;
    const gt = nextGt(open);
    if (gt === -1) break; // no `>` here, so none further on either
    if (m[1]!.toLowerCase() === 'link') {
      tags.lastIndex = gt + 1;
      const attrs = attributes(text.slice(open, gt));
      const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
      const href = attrs.get('href');
      if (!href) continue;
      if (rel.includes('stylesheet')) add(href, 'stylesheet', !!attrs.get('integrity'));
      else if (rel.includes('modulepreload')) add(href, 'module', !!attrs.get('integrity'));
      continue;
    }
    const close = nextClose(gt + 1);
    if (close === -1) continue; // a `<script>` never closed is no element here; a `<link>` after it still is
    closer.lastIndex = close;
    tags.lastIndex = close + closer.exec(text)![0].length;
    const attrs = attributes(text.slice(open, gt));
    const type = (attrs.get('type') ?? '').toLowerCase();
    const src = attrs.get('src');
    if (src) {
      add(src, type === 'module' ? 'module' : 'script', !!attrs.get('integrity'));
      continue;
    }
    const body = text.slice(gt + 1, close);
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
      for (const spec of moduleImports(withoutComments(body))) add(spec, 'module', false, true);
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
  // The CDNs are HTTPS origins and OA_PAGE_NETWORK=https opens HTTPS only, so a plain http:// origin never loads on a site.
  const secure = outside.filter((origin) => origin.startsWith('https:'));
  const plain = outside.filter((origin) => !origin.startsWith('https:'));
  const unavailable = plain.length
    ? ` ${named(plain)} ${plain.length === 1 ? 'is not HTTPS, so it stays' : 'are not HTTPS, so they stay'} unavailable on this site, whatever OA_PAGE_NETWORK says: use an https:// address or a copy.`
    : '';
  const first = !site
    ? `${loads}: this computer loads them only while it is online, not offline, and a site that hosts the page loads scripts and stylesheets only from the CDNs its operator allows (OA_PAGE_CDN_ORIGINS). ${copy}`
    : outside.length
      ? `${loads}. This site loads a page's scripts, stylesheets and fonts from other sites only from the CDNs its operator allows (OA_PAGE_CDN_ORIGINS: ${site.cdnOrigins.length ? named([...site.cdnOrigins]) : 'none'}), or from any HTTPS origin where pages may reach one (OA_PAGE_NETWORK=https)${secure.length ? `: ${named(secure)} ${secure.length === 1 ? 'is' : 'are'} not among the CDNs.` : '.'}${unavailable} ${copy}`
      : `${loads}, each from a CDN this site allows (OA_PAGE_CDN_ORIGINS). They still do not load offline, or on a computer or site that does not allow them. ${copy}`;
  const notes = [first];
  const floating = deps.filter((d) => d.version !== 'exact').map((d) => d.url);
  if (floating.length) notes.push(`${file}: no exact version: ${named(floating)}. Pin one (name@1.2.3) so what the page runs does not change under it.`);
  return notes;
}
