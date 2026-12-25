/**
 * Installed design systems, as the editor offers them (pure: no stores, no
 * session). A canvas keeps a copy of each system it uses under
 * `project/ds/<folder>/` and lists it in `canvas.json` (`designSystems`);
 * see artifact-types/design/reference/design-systems.md. Both must be there
 * for the system to be offered.
 *
 * From each copy's `tokens.json` the editor takes:
 *
 * - its colors, as swatches. A swatch writes `var(--<token>, <literal>)`:
 *   the artboard follows the system when it links the system's
 *   `tokens.css`, and still renders the literal when it does not. A token
 *   another installed system declares differently is written as the literal
 *   alone ({@link conflictingTokens});
 * - its type styles, as text styles: plain declarations (size, line height,
 *   weight, letter spacing, family), never a token reference
 *   (`styleDeclarations`, `@openartifactsai/design-system-core`);
 * - its font families, spacing and radius scales, for the Theme tab.
 */

import type { ThemeLook } from './theme-look.ts';
import { styleDeclarations, styleTag, type NormalizedStyle, type NormalizedTokens } from '@openartifactsai/design-system-core';
import { DS_FOLDER_PATTERN, type DesignSystemRecord } from '@openartifactsai/design-core';

/** Where installed systems live, as an artifact path (`@openartifactsai/editor-kit`). */
export { DS_DIR } from '@openartifactsai/editor-kit';

/** Most systems a canvas offers (design-systems.md: four at most). */
export const MAX_SYSTEMS = 4;

/** A color token, resolved to a literal. */
export interface SystemColor {
  /** Token name, without `--`. */
  name: string;
  /** The literal of the first theme. */
  value: string;
  usage?: string;
}

/** A type style, as declarations in px. */
export interface SystemTextStyle {
  /** Menu key: `ds:<namespace>:<n>`. */
  id: string;
  name: string;
  group: string;
  /** The system's title. */
  system: string;
  /** The heading level the style reads as (`p` for body styles). */
  tag: 'h1' | 'h2' | 'h3' | 'p';
  declarations: Record<string, string>;
  sample?: string;
}

/** A plain scale entry (spacing, radius). */
export interface SystemScaleEntry {
  name: string;
  value: string;
}

/** One installed system, as read. */
export interface InstalledSystem {
  namespace: string;
  title: string;
  /** Where it was copied from (an artifact address), as recorded. */
  artifact: string;
  version: string | null;
  copiedAt: string;
  colors: SystemColor[];
  looks: ThemeLook[];
  styles: SystemTextStyle[];
  /** Font stacks by family key. */
  families: { key: string; stack: string }[];
  spacing: SystemScaleEntry[];
  radius: SystemScaleEntry[];
}

/** Prefix of design-system text style ids. */
export const SYSTEM_STYLE_PREFIX = 'ds:';

/** A literal CSS color (no `var()`), or null. */
export function literalColor(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text || /var\(/i.test(text) || text.length > 120) return null;
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text)) return text.toLowerCase();
  if (/^(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\([^()]*\)$/i.test(text)) return text;
  if (/^[a-z]{3,20}$/i.test(text) && !/^(inherit|initial|unset|revert|none|currentcolor|auto)$/i.test(text)) return text.toLowerCase();
  return null;
}

/** Converts one type style; null when its size is not a length. */
function convertStyle(tokens: NormalizedTokens, style: NormalizedStyle, id: string, system: string): SystemTextStyle | null {
  const declarations = styleDeclarations(tokens, style);
  if (!declarations) return null;
  return { id, name: style.name, group: style.group, system, tag: styleTag(style), declarations, ...(style.sample ? { sample: style.sample } : {}) };
}

/** Reads a normalized tokens file into what the editor offers. */
export function systemFromTokens(record: Pick<DesignSystemRecord, 'namespace' | 'title'> & Partial<DesignSystemRecord>, tokens: NormalizedTokens): InstalledSystem {
  const theme = tokens.themes[0]?.id;
  const colors: SystemColor[] = [];
  const seen = new Set<string>();
  for (const token of tokens.colors) {
    const raw = (theme ? token.resolved[theme] : undefined) ?? Object.values(token.resolved)[0];
    const value = literalColor(raw);
    if (!value || seen.has(token.name)) continue;
    seen.add(token.name);
    colors.push({ name: token.name, value, ...(token.usage ? { usage: token.usage } : {}) });
  }
  const title = record.title || tokens.name || record.namespace;
  const styles: SystemTextStyle[] = [];
  for (const group of tokens.groups) {
    for (const style of group.styles) {
      const converted = convertStyle(tokens, style, `${SYSTEM_STYLE_PREFIX}${record.namespace}:${styles.length}`, title);
      if (converted) styles.push(converted);
    }
  }
  return {
    namespace: record.namespace,
    title,
    artifact: typeof record.artifact === 'string' ? record.artifact : '',
    version: typeof record.version === 'string' ? record.version : null,
    copiedAt: typeof record.copiedAt === 'string' ? record.copiedAt : '',
    colors,
    looks: tokens.themes.map(theme => ({
      id: theme.id, name: theme.name,
      colors: tokens.colors.flatMap(token => {
        const value = literalColor(token.resolved[theme.id]);
        return value ? [{ name: token.name, value, variants: Object.values(token.resolved).map(v => v.toLowerCase()) }] : [];
      }),
      body: styles.find(s => s.tag === 'p')?.declarations['font-family'] ?? Object.values(tokens.families)[0],
      heading: styles.find(s => s.tag === 'h1')?.declarations['font-family'],
    })),
    styles,
    families: Object.entries(tokens.families)
      .filter(([, stack]) => !stack.includes('var('))
      .map(([key, stack]) => ({ key, stack })),
    spacing: tokens.spacing.map(({ name, value }) => ({ name, value })),
    radius: tokens.radius.map(({ name, value }) => ({ name, value })),
  };
}

/** The installed records the editor reads: a valid folder, once each, four at most. */
export function installedRecords(records: readonly DesignSystemRecord[] | undefined): DesignSystemRecord[] {
  const out: DesignSystemRecord[] = [];
  const seen = new Set<string>();
  for (const record of records ?? []) {
    if (!record || typeof record.namespace !== 'string' || !DS_FOLDER_PATTERN.test(record.namespace) || seen.has(record.namespace)) continue;
    seen.add(record.namespace);
    out.push(record);
    if (out.length >= MAX_SYSTEMS) break;
  }
  return out;
}

/**
 * What a swatch writes: the token with its literal as fallback, or the
 * literal alone for a token in `conflicting` ({@link conflictingTokens}).
 */
export function swatchValue(color: SystemColor, conflicting?: ReadonlySet<string>): string {
  if (conflicting?.has(color.name)) return color.value;
  return `var(--${color.name}, ${color.value})`;
}

/**
 * The color tokens two installed systems declare differently (any theme). Each
 * copy's `tokens.css` declares its variables on `:root` with no namespace, so
 * an artboard that links both resolves `var(--<token>)` to the copy linked
 * last, whichever system the swatch came from: a swatch of such a token
 * writes its literal instead (#69). A token one system has, or several
 * declare alike, keeps its reference.
 */
export function conflictingTokens(systems: readonly InstalledSystem[]): Set<string> {
  const seen = new Map<string, string>();
  const out = new Set<string>();
  for (const system of systems) {
    for (const color of system.colors) {
      const themes = system.looks.map((look) => [look.id, look.colors.find((c) => c.name === color.name)?.value ?? null]);
      const signature = JSON.stringify([color.value, themes]);
      const earlier = seen.get(color.name);
      if (earlier === undefined) seen.set(color.name, signature);
      else if (earlier !== signature) out.add(color.name);
    }
  }
  return out;
}

/** The token a written color names (`var(--x)` or `var(--x, …)`), or null. */
export function tokenOfValue(value: string | undefined): string | null {
  const match = /^\s*var\(\s*--([A-Za-z0-9_-]+)\s*(?:,[^)]*)?\)\s*$/.exec(value ?? '');
  return match ? match[1]! : null;
}

/** Declarations compared when telling which style a text element has. */
const MATCHED = ['font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform'] as const;

/** A font stack as compared: quotes, spaces and case aside. */
const stackKey = (value: string | undefined): string => (value ?? '').split(',').map((name) => name.trim().replace(/^["']|["']$/g, '').toLowerCase()).join(',');

/**
 * The installed style whose declarations an element's inline style carries, if any. Where styles share their measures
 * (two systems with a 40 px heading), the one in the element's typeface and slant is meant. Where that still leaves
 * none or more than one, no style is named: the install order never decides.
 */
export function matchSystemStyle(systems: readonly InstalledSystem[], inline: Readonly<Record<string, string>>): SystemTextStyle | undefined {
  const matches = systems.flatMap((system) => system.styles).filter((candidate) => MATCHED.every((key) => (inline[key] ?? undefined) === candidate.declarations[key]));
  const alike = (candidate: SystemTextStyle): boolean =>
    stackKey(inline['font-family']) === stackKey(candidate.declarations['font-family']) && (inline['font-style'] ?? 'normal') === (candidate.declarations['font-style'] ?? 'normal');
  if (matches.length <= 1) return matches[0];
  const settled = matches.filter(alike);
  return settled.length === 1 ? settled[0] : undefined;
}

/** The style patch that applies a system text style (clearing what it does not set). */
export function systemStylePatch(style: SystemTextStyle): Record<string, string | null> {
  const patch: Record<string, string | null> = { 'line-height': null, 'letter-spacing': null, 'font-weight': null, 'font-style': null, 'text-transform': null };
  return { ...patch, ...style.declarations };
}

/** Finds a style by its menu id. */
export function styleById(systems: readonly InstalledSystem[], id: string): SystemTextStyle | undefined {
  for (const system of systems) {
    const found = system.styles.find((style) => style.id === id);
    if (found) return found;
  }
  return undefined;
}

/** What the Theme tab's Sync shows before it copies anything: the source folder and system the files come from. */
export interface SyncConfirmation {
  title: string;
  description: string;
  /** The source system's title, as its own design-system.json gives it. */
  system: string;
  /** The source folder on this computer. */
  folder: string;
  /** The files gone from the source, which the sync leaves in the copy, when there are any. */
  note?: string;
}

/**
 * The confirmation for syncing `ds/<namespace>/`, or null when no source folder (and its token) was found.
 * Its counts are the status's, which its token covers: a sync whose changes differ from them copies nothing.
 */
export function syncConfirmation(namespace: string, status: { changed: number; removed?: number; source?: string; sourceTitle?: string; sourceToken?: string }): SyncConfirmation | null {
  if (!status.source || !status.sourceToken) return null;
  const removed = status.removed ?? 0;
  return {
    title: 'Sync from source?',
    description: `Copies ${status.changed} changed file${status.changed === 1 ? '' : 's'} into project/ds/${namespace}/ from this design system:`,
    system: status.sourceTitle || 'Untitled design system',
    folder: status.source,
    ...(removed > 0 ? { note: `${removed} file${removed === 1 ? '' : 's'} gone from the source ${removed === 1 ? 'stays' : 'stay'} in the copy.` } : {}),
  };
}

/**
 * The Theme tab's line for an installed copy (`status` as the page's
 * `systemCopy` gives it, or null while it is checked), and whether it
 * offers Sync. A copy whose changed source `.json` files do not parse
 * (`invalid`) is held: the line names them, and Sync is not offered, as a
 * sync would copy nothing until they parse.
 */
export function copyStatusLine(status: { state: string; changed: number; removed?: number; invalid?: readonly string[] } | null): { text: string; canSync: boolean } {
  if (!status) return { text: 'Checking source…', canSync: false };
  if (status.state === 'current') return { text: 'Up to date', canSync: false };
  if (status.state === 'missing') return { text: 'Installed copy missing', canSync: false };
  if (status.state !== 'behind') return { text: 'Source not found', canSync: false };
  const invalid = status.invalid ?? [];
  const removed = status.removed ?? 0;
  const held = invalid.length > 0;
  const first = held
    ? `${invalid.join(', ')} ${invalid.length === 1 ? 'does' : 'do'} not parse in the source, so Sync waits for ${invalid.length === 1 ? 'it' : 'them'}`
    : status.changed ? 'Behind source' : '';
  const text = [first, removed ? `${removed} removed from source` : ''].filter(Boolean).join(' · ');
  return { text, canSync: status.changed > 0 && !held };
}

/** The last thing that went wrong for an installed copy's line: a check, a sync whose source changed since it was checked, or another failed sync. */
export type CopyStatusError = '' | 'check' | 'conflict' | 'sync';

const COPY_ERRORS: Record<Exclude<CopyStatusError, ''>, string> = {
  check: 'Could not check the source.',
  conflict: 'The source changed since it was checked. Sync again to check it.',
  sync: 'Could not sync this copy.',
};

/**
 * What the Theme tab shows for an installed copy: `copyStatusLine`, or the
 * last error over it. The conflict's "Sync again" stands only while the
 * line still offers Sync: once the check after it finds the copy held (or
 * up to date), that line says why there is no Sync.
 */
export function copyStatusView(status: Parameters<typeof copyStatusLine>[0], error: CopyStatusError): { text: string; canSync: boolean } {
  const line = copyStatusLine(status);
  if (!error || (error === 'conflict' && !line.canSync)) return line;
  return { text: COPY_ERRORS[error], canSync: line.canSync };
}

/**
 * Whether an open Sync confirmation (`asked`, the check it was opened from)
 * still stands against the newest check (`latest`): only while that check
 * still offers Sync and names the same source (`sourceToken`). A newer check
 * that finds the source held, up to date or changed closes the dialog, so
 * its Sync never sends a token the page already knows is old.
 */
export function confirmationStands(asked: { sourceToken?: string }, latest: Parameters<typeof copyStatusLine>[0] & { sourceToken?: string } | null): boolean {
  return latest !== null && copyStatusLine(latest).canSync && latest.sourceToken === asked.sourceToken;
}

/**
 * Hands out one ticket per request; a ticket reads true only while no newer
 * request has started, so an older answer that arrives late is dropped
 * rather than shown over a newer one.
 */
export function latestRequest(): () => () => boolean {
  let latest = 0;
  return () => {
    const ticket = ++latest;
    return () => ticket === latest;
  };
}
