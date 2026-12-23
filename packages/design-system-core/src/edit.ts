/**
 * Edits of a raw `tokens.json`, as the editor page makes them.
 *
 * The page edits the file the agent wrote, not the normalized model: keys
 * this page does not understand (`meta`, a family's `note`, a token's
 * extra fields) survive every edit. Each function returns a new object and
 * never mutates its input, so the caller can keep the old one for undo.
 */

import { TOKEN_LIMITS, aliasTarget, cleanName, normalizeTokens, storedTokenList, type ThemedValue } from './tokens.ts';

/** A parsed `tokens.json` (any JSON object). */
export type RawTokens = Record<string, unknown>;

/** Families whose tokens are `{name, value, usage}` lists. */
export type ListFamily = string;

/** A token entry as stored. */
export interface RawEntry {
  name: string;
  value?: unknown;
  usage?: string;
  [key: string]: unknown;
}

/** Parses `tokens.json`; an empty or missing file is an empty object. */
export function parseTokensFile(text: string | undefined): { raw: RawTokens; error: string | null } {
  if (text === undefined || !text.trim()) return { raw: {}, error: null };
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { raw: {}, error: 'tokens.json is not a JSON object.' };
    return { raw: value as RawTokens, error: null };
  } catch (error) {
    return { raw: {}, error: `tokens.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Writes `tokens.json` the way agents are asked to: two-space indent, trailing newline. */
export function serializeTokens(raw: RawTokens): string {
  return `${JSON.stringify(raw, null, 2)}\n`;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The token list of a family (empty when absent or malformed). */
export function familyEntries(raw: RawTokens, family: ListFamily): RawEntry[] {
  const node = raw[family];
  return (storedTokenList(family, node) ?? []).filter((entry): entry is RawEntry => isObject(entry) && typeof entry.name === 'string');
}

/** Replaces a family's token list, keeping the family's other keys. */
function withEntries(raw: RawTokens, family: ListFamily, update: (entries: unknown[]) => unknown[]): RawTokens {
  const node = isObject(raw[family]) ? (raw[family] as Record<string, unknown>) : {};
  const entries = storedTokenList(family, node) ?? [];
  const next = { ...node, tokens: update(entries) };
  if (family === 'color' && Array.isArray(node.groups)) delete (next as Record<string, unknown>).groups;
  return { ...raw, [family]: next };
}

/** The theme ids of the color family, first theme first. */
export function themeIds(raw: RawTokens): string[] {
  const color = raw.color;
  if (!isObject(color) || !Array.isArray(color.themes)) return [];
  return color.themes.flatMap((theme) => {
    const id = cleanName(isObject(theme) ? theme.id : theme)?.toLowerCase();
    return id ? [id] : [];
  });
}

/** Merges fields into one entry. A field set to `undefined` is removed. */
export function updateEntry(raw: RawTokens, family: ListFamily, name: string, fields: Partial<RawEntry>): RawTokens {
  return withEntries(raw, family, (entries) =>
    entries.map((entry) => {
      if (!isObject(entry) || cleanName(entry.name) !== name) return entry;
      const next: Record<string, unknown> = { ...entry, ...fields };
      for (const [key, value] of Object.entries(fields)) if (value === undefined) delete next[key];
      return next;
    }),
  );
}

/**
 * The value the first theme shows for a themed token, as stored text. A map
 * without a valid first-theme value borrows another theme's on read; that
 * borrowed value is what the first theme (and every theme that inherits it)
 * shows, so an edit of one theme must write it down before the map changes.
 */
function effectiveBase(raw: RawTokens, family: 'color' | 'shadow', name: string, map: Record<string, unknown>, themes: string[]): string | undefined {
  const { tokens } = normalizeTokens(raw);
  const token = (family === 'color' ? tokens.colors : tokens.shadows).find((candidate) => candidate.name === name);
  const first = themes[0]!;
  const own = map[first];
  const read = token?.declared[first];
  // Keep the stored text when it is what was read (`#FFF` stays `#FFF`).
  if (typeof own === 'string' && read !== undefined && (own.trim().toLowerCase() === read.toLowerCase() || (aliasTarget(own) !== null && aliasTarget(own) === aliasTarget(read)))) return own;
  if (read !== undefined) return read;
  if (typeof own === 'string') return own;
  return themes.map((id) => map[id]).find((v): v is string => typeof v === 'string');
}

/**
 * Sets a color or shadow value. With a theme id, only that theme changes:
 * a single value becomes a per-theme map (the old value stays the first
 * theme's), and a map whose themes all agree collapses back to one value.
 * A first-theme value that was only borrowed on read (missing or invalid)
 * is written down first, so the other themes keep what they showed.
 */
export function setThemedValue(raw: RawTokens, family: 'color' | 'shadow', name: string, value: string, theme: string | null): RawTokens {
  const entry = familyEntries(raw, family).find((candidate) => cleanName(candidate.name) === name);
  if (!entry) return raw;
  const themes = themeIds(raw);
  if (!theme || themes.length < 2) return updateEntry(raw, family, name, { value });
  const first = themes[0]!;
  const current = entry.value as ThemedValue | undefined;
  const map: Record<string, string> =
    typeof current === 'string' ? { [first]: current } : isObject(current) ? { ...(current as Record<string, string>) } : {};
  if (theme !== first && isObject(current)) {
    const base = effectiveBase(raw, family, name, current, themes);
    if (base !== undefined) map[first] = base;
  }
  map[theme] = value;
  const values = themes.map((id) => map[id] ?? map[first]);
  const collapsed = values.every((v) => v === values[0]) && Object.keys(map).every((key) => themes.includes(key));
  return updateEntry(raw, family, name, { value: collapsed ? values[0] : map });
}

/**
 * Why `setThemedValue` with these arguments would not be kept, or `null`
 * when it would. The file takes any text, but the page reads it through the
 * normalizer, which drops a value that is not a color (or, for a shadow,
 * that its plain-value check refuses), an alias of a missing token, of the
 * token itself, or one that closes a circle, and may drop the whole token
 * with it. So the edit is read back the same way and the value typed is
 * judged in the theme it lands in, even when the file already held it; a
 * wrong value elsewhere (another token, or another theme of this one) is
 * left as it is and not blamed on the edit, unless the edit adds a problem
 * there (as an alias closing a circle does).
 */
export function themedValueProblem(raw: RawTokens, family: 'color' | 'shadow', name: string, value: string, theme: string | null): string | null {
  const next = setThemedValue(raw, family, name, value, theme);
  if (next === raw) return null;
  const after = normalizeTokens(next);
  // A single stored value is read as the first theme's; a per-theme map keeps the theme edited.
  const stored = familyEntries(next, family).find((candidate) => cleanName(candidate.name) === name)?.value;
  const first = after.tokens.themes[0]?.id;
  const target = (theme && isObject(stored) ? theme : first)?.toLowerCase();
  const head = `${family}.${name}: `;
  const own = after.notes.find((note) => note.message.startsWith(head)
    && (note.message.includes(` for "${target}" dropped`) || note.message.includes(` in "${target}" does not resolve`)));
  if (own) return own.message;
  const before = new Set(normalizeTokens(raw).notes.map((note) => note.message));
  const added = after.notes.find((note) => !before.has(note.message));
  if (added) return added.message;
  const kept = (family === 'color' ? after.tokens.colors : after.tokens.shadows).some((token) => token.name === name);
  return kept ? null : `${family}.${name}: ${JSON.stringify(value)} would leave the token without a value.`;
}

/**
 * What a value of a list family accepts, said to the person whose value was
 * refused: the same rules the normalizer applies (`length`, the radius
 * reader, `plainValue`).
 */
function acceptedPlainValue(family: ListFamily): string {
  if (family === 'spacing') return 'A spacing must be a length such as 16px or 1.5rem, or 0.';
  if (family === 'radius') return 'A radius must be a length such as 16px or 1.5rem, 0, or full.';
  return `Values in ${JSON.stringify(family)} must be a number or plain text of up to ${TOKEN_LIMITS.plainValue} characters (letters, digits, spaces and # % ( ) , . / + _ -, with every parenthesis closed), and may not use var() or url().`;
}

/**
 * Why setting a list-family token (`spacing`, `radius`, `opacity`, …) to
 * `value` would not be kept, or `null` when it would. The normalizer drops an
 * entry whose value its family cannot use (a length that is not one, a
 * radius other than a length or `full`, a value with `var()`), and the token
 * with it, so the edit is read back the same way; when it would drop this
 * token, the reason says what the family accepts. `name` is the clean name
 * the page shows; the normalizer's note is matched by the entry the edit
 * changes, as stored (`--md`, `.md`, ` md `). A wrong value of another token
 * is not blamed on the edit.
 */
export function plainValueProblem(raw: RawTokens, family: ListFamily, name: string, value: unknown): string | null {
  if (family === 'color' || family === 'shadow' || family === 'type') return null;
  if (!familyEntries(raw, family).some((entry) => cleanName(entry.name) === name)) return null;
  const next = updateEntry(raw, family, name, { value });
  // The note names the entry as stored (`--md`, ` md `), and `updateEntry` changes every entry that cleans to `name`.
  const heads = familyEntries(next, family)
    .filter((entry) => cleanName(entry.name) === name)
    .map((entry) => `${family}: ${JSON.stringify(entry.name)} = `);
  return normalizeTokens(next).notes.some((note) => heads.some((head) => note.message.startsWith(head))) ? acceptedPlainValue(family) : null;
}

/** Restores inheritance for one secondary theme, keeping all other overrides. */
export function clearThemeOverride(raw: RawTokens, family: string, name: string, theme: string): RawTokens {
  const themes = themeIds(raw);
  const value = familyEntries(raw, family).find((entry) => cleanName(entry.name) === name)?.value;
  if (!isObject(value) || !themes.includes(theme) || theme === themes[0] || !Object.hasOwn(value, theme)) return raw;
  const copy = { ...value };
  // The first theme's value as read (it may have been borrowed from a later theme).
  if (family === 'color' || family === 'shadow') {
    const base = effectiveBase(raw, family, name, value, themes);
    if (base !== undefined) copy[themes[0]!] = base;
  } else {
    copy[themes[0]!] ??= themes.map((id) => copy[id]).find((v) => v !== undefined);
  }
  delete copy[theme];
  return updateEntry(raw, family, name, { value: Object.keys(copy).length === 1 ? copy[themes[0]!] : copy });
}

/** Adds a token at the end of a family (creating the family if needed). */
export function addEntry(raw: RawTokens, family: ListFamily, entry: RawEntry): RawTokens {
  let next = raw;
  if (family === 'color' && !isObject(raw.color)) next = { ...raw, color: { themes: [{ id: 'light', name: 'Light' }], tokens: [] } };
  return withEntries(next, family, (entries) => [...entries, entry]);
}

/** Removes a token. */
export function removeEntry(raw: RawTokens, family: ListFamily, name: string): RawTokens {
  return withEntries(raw, family, (entries) => entries.filter((entry) => !isObject(entry) || cleanName(entry.name) !== name));
}

/** Renames a token; color and shadow aliases (`{old}`) follow it. */
export function renameEntry(raw: RawTokens, family: ListFamily, from: string, to: string): RawTokens {
  let next = updateEntry(raw, family, from, { name: to });
  if (family !== 'color' && family !== 'shadow') return next;
  const rewrite = (value: unknown): unknown => {
    if (value === `{${from}}` || value === `{--${from}}`) return `{${to}}`;
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, rewrite(v)]));
    return value;
  };
  for (const themed of ['color', 'shadow'] as const) {
    if (!isObject(next[themed])) continue;
    next = withEntries(next, themed, (entries) => entries.map((entry) => (isObject(entry) ? { ...entry, value: rewrite(entry.value) } : entry)));
  }
  return next;
}

/** Moves a token to `index` within its family. */
export function moveEntry(raw: RawTokens, family: ListFamily, name: string, index: number): RawTokens {
  return withEntries(raw, family, (entries) => {
    const from = entries.findIndex((entry) => isObject(entry) && cleanName(entry.name) === name);
    if (from < 0) return entries;
    const list = [...entries];
    const [moved] = list.splice(from, 1);
    list.splice(Math.max(0, Math.min(index, list.length)), 0, moved);
    return list;
  });
}

/* -------------------------------------------------------------------------- */
/* Type styles                                                                 */
/* -------------------------------------------------------------------------- */

/** Merges fields into a type style found by name. A field set to `undefined` is removed. */
export function updateStyle(raw: RawTokens, name: string, fields: Record<string, unknown>): RawTokens {
  const type = raw.type;
  if (!isObject(type) || !Array.isArray(type.groups)) return raw;
  const groups = type.groups.map((group) => {
    if (!isObject(group) || !Array.isArray(group.styles)) return group;
    return {
      ...group,
      styles: group.styles.map((style) => {
        if (!isObject(style) || style.name !== name) return style;
        const next: Record<string, unknown> = { ...style, ...fields };
        for (const [key, value] of Object.entries(fields)) if (value === undefined) delete next[key];
        return next;
      }),
    };
  });
  return { ...raw, type: { ...type, groups } };
}

/** Sets a family note (the text above a family's section). */
export function setFamilyNote(raw: RawTokens, family: ListFamily, note: string): RawTokens {
  const node = isObject(raw[family]) ? (raw[family] as Record<string, unknown>) : { tokens: [] };
  const next: Record<string, unknown> = { ...node, note };
  if (!note.trim()) delete next.note;
  return { ...raw, [family]: next };
}

/** A token name not yet used in `family`, built from `stem`. */
export function freeTokenName(raw: RawTokens, family: ListFamily, stem: string): string {
  const families = new Set([family, ...Object.keys(raw).filter((key) => key !== 'type')]);
  const taken = new Set([...families].flatMap((key) => familyEntries(raw, key).map((entry) => cleanName(entry.name))));
  for (let n = 1; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`;
    if (!taken.has(name)) return name;
  }
}
