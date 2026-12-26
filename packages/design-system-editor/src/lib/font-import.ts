/**
 * Which uploaded font files a Design System takes in, and where they go.
 *
 * A file is read before it is written (export-kit's `inspectFontFile`):
 *
 * - one that is no font a browser loads (damaged, cut off, an HTML page, a
 *   ZIP) is refused with the reason, instead of being listed in
 *   `type.fonts` and then drawn in a fallback without a word;
 * - one whose licence (OS/2 `fsType`) forbids embedding is refused too: a
 *   design system serves its fonts to every page that uses it and to the
 *   exports, which is embedding. Captures already leave such fonts out
 *   (font-embed.ts), so taking it in would only make previews and exports
 *   disagree;
 * - one whose licence cannot be read (a WOFF2 file: its tables are
 *   Brotli-compressed, and no decoder is shipped) is taken in only once the
 *   person confirms its licence (`confirmLicense`, which names the exact
 *   candidates the person was shown: their place and SHA-256); without it, it
 *   is listed in `unconfirmed` with the code `LICENSE_UNCONFIRMED`. Its licence stays
 *   `'unknown'`: the plan records that the person confirmed it
 *   (`licenseConfirmed`), which `type.fonts` keeps;
 * - one that holds the same bytes as a font already in `fonts/` (the
 *   listing's SHA-256), or as another file of the same upload, is not
 *   written again, whatever it is called;
 * - one whose extension does not name what it holds (a TrueType font named
 *   `.woff2`) is stored under the right one, so `tokens.css` gives its
 *   `@font-face` the right `format()`.
 *
 * Pure: loads in `node --test`.
 */

import { inspectFontFile, readFontFile, type FontFileInspection } from '@openartifactsai/export-kit';

/** A chosen font file, read. */
export interface FontCandidate {
  name: string;
  bytes: Uint8Array;
  /** Hex SHA-256 of `bytes`, as the file listing gives it. */
  sha256: string;
  /** What `readFontFile` found (it reads a WOFF file's licence too); read again with `inspectFontFile` when absent. */
  inspection?: FontFileInspection;
}

/** A font the person was shown and confirmed the licence of: its place among the candidates and its SHA-256. */
export interface LicenseApproval {
  index: number;
  sha256: string;
}

/** How {@link planFontImport} treats a font whose licence cannot be read. */
export interface FontImportOptions {
  /**
   * The fonts whose licence the person confirmed, exactly as they were shown
   * (an `unconfirmed` entry's `index` and `sha256`). Only a candidate at that
   * place with those bytes is taken in; any other font whose licence cannot
   * be read stays in `unconfirmed`, so the person is asked about it too.
   * Only an answer of theirs fills it.
   */
  confirmLicense?: readonly LicenseApproval[];
}

/** The code of a font left out because its licence cannot be read and was not confirmed. */
export const LICENSE_UNCONFIRMED = 'LICENSE_UNCONFIRMED';

/** What {@link planFontImport} decided. */
export interface FontImportPlan {
  /**
   * Files to write, at their project path; `index` is the file's place among the candidates, `sha256` its lowercase
   * hex digest, `embedding` what its licence flags allow (`'unknown'`: they cannot be read), and `licenseConfirmed`
   * that the person confirmed the licence of a font whose own cannot be read.
   */
  add: { name: string; path: string; index: number; sha256: string; embedding: 'whole' | 'default' | 'unknown'; licenseConfirmed?: true }[];
  /** Files already in the system (or earlier in this upload): `path` is where. */
  duplicates: { name: string; path: string }[];
  /** Files refused, and why. */
  rejected: { name: string; reason: string }[];
  /** Files left out until the person confirms their licence, which cannot be read; take them in again with `confirmLicense`. */
  unconfirmed: { name: string; index: number; sha256: string; code: typeof LICENSE_UNCONFIRMED; reason: string }[];
}

/** A project path under `fonts/` for a file name: no separators or spaces, and the extension of what it holds. */
function wantedPath(name: string, extension: string): string {
  const base = name.replace(/[/\\\s]+/g, '-').replace(/\.(woff2?|ttf|otf|ttc)$/i, '') || 'font';
  const own = /\.(woff2?|ttf|otf|ttc)$/i.exec(name)?.[1]?.toLowerCase();
  // `.otf` may hold TrueType outlines, and `.ttf` CFF ones: both are sfnt and load alike.
  const keep = own && (own === extension || (['ttf', 'otf'].includes(own) && ['ttf', 'otf'].includes(extension)));
  return `fonts/${base}.${keep ? name.slice(name.length - own.length) : extension}`;
}

/** Paths compared as file systems that fold case and Unicode forms do. */
const key = (path: string): string => path.normalize('NFC').toLowerCase();

/** A path not in `taken`, `-2`, `-3`… before the extension. */
function freePath(taken: ReadonlySet<string>, path: string): string {
  const has = (candidate: string) => taken.has(key(candidate));
  if (!has(path)) return path;
  const dot = path.lastIndexOf('.');
  for (let n = 2; ; n++) {
    const next = `${path.slice(0, dot)}-${n}${path.slice(dot)}`;
    if (!has(next)) return next;
  }
}

/** Reads chosen files (bytes and SHA-256) and plans their import against the listing. */
export async function prepareFontImport(files: readonly File[], listing: Readonly<Record<string, { hash?: string | null }>>, options: FontImportOptions = {}): Promise<FontImportPlan> {
  return planFontImport(await readFontCandidates(files), listing, options);
}

/** Reads chosen files: bytes, SHA-256 and what they hold. */
export async function readFontCandidates(files: readonly File[]): Promise<FontCandidate[]> {
  return Promise.all(
    files.map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      return { name: file.name, bytes, sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''), inspection: await readFontFile(bytes) };
    }),
  );
}

/**
 * Plans an upload, asking the person about every font whose licence cannot
 * be read before it is taken in. Each question names only fonts not asked
 * about yet; a yes approves exactly those (place and SHA-256), and the plan
 * is made again against the listing as it is then. A font that only now needs
 * confirming (one that was a duplicate until its copy left the listing while
 * the question was open) is asked about in turn, never taken in on an earlier
 * yes. A no, or `stop()` turning true while a question was open, ends the
 * asking: what was not approved stays in `unconfirmed`.
 */
export async function confirmFontImport(
  candidates: readonly FontCandidate[],
  listing: () => Readonly<Record<string, { hash?: string | null }>>,
  ask: (names: readonly string[]) => Promise<boolean>,
  stop: () => boolean = () => false,
): Promise<FontImportPlan> {
  const approved: LicenseApproval[] = [];
  const asked = new Set<string>();
  const id = ({ index, sha256 }: LicenseApproval): string => `${index}:${sha256.toLowerCase()}`;
  let plan = planFontImport(candidates, listing());
  for (;;) {
    const fresh = plan.unconfirmed.filter((entry) => !asked.has(id(entry)));
    if (!fresh.length) return plan;
    for (const entry of fresh) asked.add(id(entry));
    if (!(await ask(fresh.map(({ name }) => name)))) {
      if (stop()) return { ...plan, add: [] };
      return planFontImport(candidates, listing(), { confirmLicense: approved });
    }
    if (stop()) return { ...plan, add: [] };
    approved.push(...fresh.map(({ index, sha256 }) => ({ index, sha256 })));
    plan = planFontImport(candidates, listing(), { confirmLicense: approved });
  }
}

/**
 * Decides which candidates to write and where, against the project's file
 * listing (path to SHA-256).
 */
export function planFontImport(candidates: readonly FontCandidate[], listing: Readonly<Record<string, { hash?: string | null }>>, options: FontImportOptions = {}): FontImportPlan {
  const plan: FontImportPlan = { add: [], duplicates: [], rejected: [], unconfirmed: [] };
  const byHash = new Map<string, string>();
  for (const [path, file] of Object.entries(listing)) if (path.startsWith('fonts/') && file.hash) byHash.set(file.hash.toLowerCase(), path);
  const taken = new Set(Object.keys(listing).map(key));
  for (const [index, candidate] of candidates.entries()) {
    const found = candidate.inspection ?? inspectFontFile(candidate.bytes);
    if (!found.ok) {
      plan.rejected.push({ name: candidate.name, reason: found.problem });
      continue;
    }
    if (found.embedding === 'blocked') {
      plan.rejected.push({ name: candidate.name, reason: 'its licence (OS/2 fsType) does not allow embedding it in pages or exports' });
      continue;
    }
    const hash = candidate.sha256.toLowerCase();
    const existing = byHash.get(hash);
    if (existing) {
      plan.duplicates.push({ name: candidate.name, path: existing });
      continue;
    }
    if (found.embedding === 'unknown' && !options.confirmLicense?.some((entry) => entry.index === index && entry.sha256.toLowerCase() === hash)) {
      plan.unconfirmed.push({
        name: candidate.name,
        index,
        sha256: hash,
        code: LICENSE_UNCONFIRMED,
        reason: `its licence cannot be read from a ${found.container.toUpperCase()} file: confirm that its licence lets it be used and embedded in pages and exports`,
      });
      continue;
    }
    const path = freePath(taken, wantedPath(candidate.name, found.extension));
    taken.add(key(path));
    byHash.set(hash, path);
    plan.add.push({ name: candidate.name, path, index, sha256: hash, embedding: found.embedding, ...(found.embedding === 'unknown' ? { licenseConfirmed: true as const } : {}) });
  }
  return plan;
}
