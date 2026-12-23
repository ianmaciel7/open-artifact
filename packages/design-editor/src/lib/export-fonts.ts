import { decodeEntities } from '@openartifactsai/dc';
import { blockUnicodeRange, cssUrls, fontCaptureEmbedding, fontFaceBlocks, parseUnicodeRange, rangeCovers } from '@openartifactsai/export-kit';
import { dataUrl } from './export-html.ts';

/**
 * A downloaded font file that its OS/2 flags do not let an export embed, or that cannot be read. `families` names the
 * `font-family` of each `@font-face` block whose file it was, once the stylesheet is read.
 */
class NotEmbeddable extends Error {
  readonly families: string[];
  constructor(families: string[] = []) {
    super('Font does not allow embedding');
    this.families = families;
  }
}

/** The `font-family` an `@font-face` block declares, unquoted. */
function blockFamily(block: string): string | undefined {
  return /font-family\s*:\s*(?:'([^']*)'|"([^"]*)"|([^;}]*))/i.exec(block)?.slice(1).find(value => value !== undefined)?.trim() || undefined;
}

interface Notices { texts: [string, string][]; families: Record<string, [number, string]> }

/** Copyright and license texts from google/fonts. Loaded only for an export that embeds fonts. */
async function fontNotices(): Promise<Notices> {
  const { default: archive } = await import('../data/google-fonts-notices.json', { with: { type: 'json' } });
  const bytes = Uint8Array.from(atob(archive.gzip), c => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
}

/** Font downloads and notices shared across the artboards in one export. */
export class ExportFonts {
  private sheets = new Map<string, Promise<string>>();
  private binaries = new Map<string, Promise<string>>();
  private families = new Set<string>();
  /**
   * Families left linked because their font could not be downloaded, or because their stylesheet link also names a
   * family in {@link notEmbeddable}: the export needs a network connection for them.
   */
  readonly missing = new Set<string>();
  /**
   * Families left linked because a font file's embedding flags (Restricted License, bitmap only) forbid embedding it,
   * or the file cannot be read: the export loads them from Google Fonts too, and the notice does not list them.
   * Only TTF, OTF and WOFF files are read: WOFF2 files, which Google Fonts serves to current browsers, are embedded
   * without this check, so a family lands here only when its file is one of the other formats.
   */
  readonly notEmbeddable = new Set<string>();
  /** Hosts that sent no response in time. Later fonts from them fail at once instead of waiting again. */
  private silentHosts = new Set<string>();

  private readonly request: typeof fetch;
  private readonly timeout: number;

  constructor(request: typeof fetch = fetch, timeout = 12000) {
    this.request = request;
    this.timeout = timeout;
  }

  /** The response, whose body must arrive within what is left of the same timeout. */
  private async load(url: string): Promise<Response> {
    const host = new URL(url).origin;
    if (this.silentHosts.has(host)) throw new Error('Font host did not respond');
    const signal = AbortSignal.timeout(this.timeout);
    let response: Response;
    try {
      response = await this.request(url, { credentials: 'omit', redirect: 'error', signal });
    } catch (error) {
      if (signal.aborted) this.silentHosts.add(host);
      throw error;
    }
    if (!response.ok) throw new Error('Font unavailable');
    return response;
  }

  private async css(url: string, points: Set<number>): Promise<string> {
    let sheet = this.sheets.get(url);
    if (!sheet) {
      sheet = this.load(url).then(r => r.text());
      this.sheets.set(url, sheet);
    }
    const blocks = fontFaceBlocks(await sheet).filter(block => rangeCovers(parseUnicodeRange(blockUnicodeRange(block)), points));
    if (!blocks.length) throw new Error('No matching font faces');
    // Every block settles before any answer: a failed download in one block must not hide another block's known
    // reason (a file that forbids embedding), so that family is still named as not embeddable rather than missing.
    const settled = await Promise.allSettled(blocks.map(async block => {
      let rule = block;
      for (const { url, match } of cssUrls(block)) {
        if (!url.startsWith('https://fonts.gstatic.com/')) throw new Error('Unknown font host');
        let data = this.binaries.get(url);
        if (!data) {
          data = this.load(url).then(async response => {
            const bytes = new Uint8Array(await response.arrayBuffer());
            // The same check as a capture's (export-kit): flags are evidence of the font's licence, not the licence itself.
            // fontCaptureEmbedding does not read WOFF2 (it answers 'default'), so a WOFF2 file is embedded unchecked.
            if ((await fontCaptureEmbedding(bytes)) === 'blocked') throw new NotEmbeddable();
            return dataUrl(new URL(url).pathname, bytes);
          });
          this.binaries.set(url, data);
        }
        let embedded: string;
        try {
          embedded = await data;
        } catch (error) {
          if (error instanceof NotEmbeddable) return { blocked: blockFamily(block) ?? '' };
          throw error;
        }
        rule = rule.replace(match, () => 'url("' + embedded + '")');
      }
      return rule;
    }));
    const blocked = settled.flatMap(result => result.status === 'fulfilled' && typeof result.value !== 'string' ? [result.value.blocked] : []);
    if (blocked.length) throw new NotEmbeddable(blocked);
    const failed = settled.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return settled.map(result => (result as PromiseFulfilledResult<string>).value).join('\n');
  }

  async inline(source: string, points: Set<number>): Promise<string> {
    const links = [...source.matchAll(/<link\b[^>]*\bhref\s*=\s*["'](https:\/\/fonts\.googleapis\.com\/css2?\?[^"']+)["'][^>]*>|@import\s+(?:url\(\s*)?["'](https:\/\/fonts\.googleapis\.com\/css2?\?[^"']+)["']\s*\)?\s*;/gi)];
    for (const [tag, link, imported] of links) {
      const url = decodeEntities(link ?? imported!);
      const families = new URL(url).searchParams.getAll('family').flatMap(value => value.split('|').map(f => f.split(':')[0]!));
      try {
        const css = await this.css(url, points);
        source = source.replace(tag, () => link ? '<style>' + css + '</style>' : css);
        for (const family of families) this.families.add(family);
      } catch (error) {
        if (!(error instanceof NotEmbeddable)) {
          for (const family of families) this.missing.add(family);
          continue;
        }
        // Name only the families whose own file was blocked; if the blocks name none of the link's families, name them all.
        const blocked = new Set(error.families.map(family => family.toLowerCase()));
        const named = families.filter(family => blocked.has(family.toLowerCase()));
        for (const family of families) (!named.length || named.includes(family) ? this.notEmbeddable : this.missing).add(family);
      }
    }
    return source;
  }

  async notice(): Promise<string> {
    if (!this.families.size) return '';
    const catalog = await fontNotices();
    const lines = ['Embedded Google Fonts. Check their licenses before redistributing.'];
    const licenses = new Set<string>();
    for (const family of this.families) {
      lines.push(family);
      const item = Object.hasOwn(catalog.families, family) && catalog.families[family];
      if (item) {
        lines.push(item[1], catalog.texts[item[0]]![0]);
        licenses.add(catalog.texts[item[0]]![1]);
      } else lines.push('License and attribution: https://fonts.google.com/specimen/' + encodeURIComponent(family) + '/license');
    }
    return '<!--\n' + [...lines, ...licenses].join('\n\n').replace(/--/g, '—').replace(/</g, '&lt;') + '\n-->\n';
  }
}
