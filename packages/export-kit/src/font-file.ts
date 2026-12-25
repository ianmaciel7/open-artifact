/**
 * What a font file really is, read from its bytes before it is taken in.
 *
 * A file named `.woff2` can hold a TrueType font, a cut-off download, an
 * HTML error page or nothing at all. The browser finds out only when a page
 * asks for the face: it then drops it without a word and draws a fallback.
 * {@link inspectFontFile} reads the container's header and table directory
 * (no outlines are decoded) so an import can refuse such a file up front,
 * store it under the extension of what it holds, and honour its licence:
 *
 * - TrueType and OpenType (`sfnt`): the table directory must fit in the
 *   file, with `cmap`, `head`, `hhea`, `hmtx` and `maxp` present and `head`
 *   whole (54 bytes) and carrying its magic number;
 * - WOFF: its header's length must be the file's, and its table directory
 *   must fit;
 * - WOFF2: its header's length must be the file's;
 * - collections (`ttcf`): every face must pass the `sfnt` checks.
 *
 * The licence is the OS/2 `fsType` embedding flags, read by
 * {@link sfntCaptureEmbedding} (font-subset.ts), the same check captures use
 * before they inline a font: a face marked Restricted License or bitmap-only
 * is `'blocked'`. Its tables are compressed in WOFF and WOFF2 files, so there
 * it is `'unknown'`; {@link readFontFile} inflates a WOFF file's OS/2 table
 * to read it (WOFF2 stays `'unknown'`).
 *
 * Pure: no DOM, loads in `node --test`.
 */

import { fontCaptureEmbedding, sfntCaptureEmbedding } from './font-subset.ts';

/** The container a font file holds. */
export type FontContainer = 'truetype' | 'opentype' | 'woff' | 'woff2' | 'collection';

/** What {@link inspectFontFile} found. */
export type FontFileInspection =
  | {
      ok: true;
      container: FontContainer;
      /** The file extension, without the dot, that names this container. */
      extension: 'ttf' | 'otf' | 'woff' | 'woff2' | 'ttc';
      /** What the OS/2 `fsType` flags allow (see {@link sfntCaptureEmbedding}); `'unknown'` in WOFF and WOFF2 files. */
      embedding: 'blocked' | 'whole' | 'default' | 'unknown';
    }
  | { ok: false; problem: string };

const TRUETYPE = 0x00010000;
const TRUE = 0x74727565; // 'true' (old Apple TrueType)
const OTTO = 0x4f54544f; // 'OTTO' (CFF outlines)
const TTCF = 0x74746366; // 'ttcf'
const WOFF = 0x774f4646; // 'wOFF'
const WOFF2 = 0x774f4632; // 'wOF2'
const HEAD_MAGIC = 0x5f0f3cf5;
/** The size of a `head` table: a browser drops a font whose own is declared shorter. */
const HEAD_LENGTH = 54;
/** Tables every font a browser draws text with has. */
const REQUIRED = ['cmap', 'head', 'hhea', 'hmtx', 'maxp'];

class Bad extends Error {}

function reader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fits = (offset: number, size: number) => offset >= 0 && size >= 0 && offset + size <= bytes.byteLength;
  return {
    fits,
    u16(offset: number): number {
      if (!fits(offset, 2)) throw new Bad('cut off');
      return view.getUint16(offset);
    },
    u32(offset: number): number {
      if (!fits(offset, 4)) throw new Bad('cut off');
      return view.getUint32(offset);
    },
    tag(offset: number): string {
      if (!fits(offset, 4)) throw new Bad('cut off');
      return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
    },
  };
}

type Reader = ReturnType<typeof reader>;

/** Checks one `sfnt` table directory at `start`; throws {@link Bad} with what is wrong. */
function checkSfnt(r: Reader, start: number): void {
  const signature = r.u32(start);
  if (signature !== TRUETYPE && signature !== TRUE && signature !== OTTO) throw new Bad('a face in it is not a TrueType or OpenType font');
  const count = r.u16(start + 4);
  if (!count) throw new Bad('it lists no tables');
  if (!r.fits(start + 12, count * 16)) throw new Bad('it is cut off: its table directory runs past the end of the file');
  const tables = new Map<string, { offset: number; length: number }>();
  for (let at = start + 12; at < start + 12 + count * 16; at += 16) {
    const tag = r.tag(at);
    const offset = r.u32(at + 8);
    const length = r.u32(at + 12);
    if (!r.fits(offset, length)) throw new Bad(`it is cut off: its '${tag.trim()}' table runs past the end of the file`);
    tables.set(tag, { offset, length });
  }
  const missing = REQUIRED.filter((tag) => !tables.has(tag));
  if (missing.length) throw new Bad(`it has no ${missing.map((tag) => `'${tag}'`).join(', ')} table${missing.length === 1 ? '' : 's'}`);
  const head = tables.get('head')!;
  if (head.length < HEAD_LENGTH || r.u32(head.offset + 12) !== HEAD_MAGIC) throw new Bad("its 'head' table is damaged");
}

/**
 * Reads what a font file holds and whether a browser can load it, from its
 * header and table directory. Never throws.
 */
export function inspectFontFile(bytes: Uint8Array): FontFileInspection {
  const r = reader(bytes);
  if (bytes.byteLength < 12) return { ok: false, problem: bytes.byteLength ? 'it is too short to be a font' : 'it is empty' };
  const signature = r.u32(0);
  try {
    if (signature === TRUETYPE || signature === TRUE || signature === OTTO) {
      checkSfnt(r, 0);
      const embedding = sfntCaptureEmbedding(bytes);
      return signature === OTTO ? { ok: true, container: 'opentype', extension: 'otf', embedding } : { ok: true, container: 'truetype', extension: 'ttf', embedding };
    }
    if (signature === TTCF) {
      const faces = r.u32(8);
      if (!faces || faces > 1024) throw new Bad('it lists no faces');
      for (let i = 0; i < faces; i++) checkSfnt(r, r.u32(12 + i * 4));
      return { ok: true, container: 'collection', extension: 'ttc', embedding: sfntCaptureEmbedding(bytes) };
    }
    if (signature === WOFF || signature === WOFF2) {
      const header = signature === WOFF ? 44 : 48;
      if (bytes.byteLength < header) throw new Bad('it is cut off inside its header');
      if (r.u32(8) !== bytes.byteLength) throw new Bad(`it is cut off or padded: its header says ${r.u32(8)} bytes, the file has ${bytes.byteLength}`);
      const count = r.u16(12);
      if (!count) throw new Bad('it lists no tables');
      if (signature === WOFF) {
        if (!r.fits(header, count * 20)) throw new Bad('it is cut off: its table directory runs past the end of the file');
        for (let at = header; at < header + count * 20; at += 20) {
          if (!r.fits(r.u32(at + 4), r.u32(at + 8))) throw new Bad(`it is cut off: its '${r.tag(at).trim()}' table runs past the end of the file`);
        }
        return { ok: true, container: 'woff', extension: 'woff', embedding: 'unknown' };
      }
      return { ok: true, container: 'woff2', extension: 'woff2', embedding: 'unknown' };
    }
  } catch (error) {
    if (error instanceof Bad) return { ok: false, problem: error.message };
    throw error;
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().toLowerCase();
  if (head.startsWith('<')) return { ok: false, problem: 'it is a web page or XML, not a font (a failed download?)' };
  if (signature >>> 16 === 0x504b) return { ok: false, problem: 'it is a ZIP archive: unzip it and choose the font files inside' };
  return { ok: false, problem: 'it is not a TrueType, OpenType, WOFF or WOFF2 font' };
}

/**
 * {@link inspectFontFile}, with a WOFF 1.0 file's licence read too: its OS/2
 * table is inflated ({@link fontCaptureEmbedding}), so a WOFF font marked
 * Restricted License or bitmap-only is `'blocked'` as the same font as a TTF
 * is. WOFF2 stays `'unknown'`. Never throws.
 */
export async function readFontFile(bytes: Uint8Array): Promise<FontFileInspection> {
  const found = inspectFontFile(bytes);
  if (!found.ok || found.container !== 'woff') return found;
  return { ...found, embedding: await fontCaptureEmbedding(bytes) };
}
