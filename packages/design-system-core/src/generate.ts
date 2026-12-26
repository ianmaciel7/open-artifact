/**
 * Files the page generates on save, for agents that use the system:
 *
 * - `api/README.md` and cards under `api/`: tokens, each component, assets.
 *   Short, factual and in one place, so an agent designing with the system
 *   reads a few small files instead of the whole project.
 * - A "How to use this system" block at the end of `README.md`, between
 *   markers, rewritten when what it lists changes and hidden in the page.
 *
 * Agents never write these; a write by an agent is replaced on the next save.
 */

import { componentProps } from './props.ts';
import { parseTokensFile } from './edit.ts';
import { sha256Hex } from './sha256.ts';
import { buildManifest, COMPONENT_NAME, hasMarker, indexVersionProblem, listAssets, listComponents, listSections, parseCardMarker, normalizeSystemIndex, parseBundleHeader, type SystemIndex, type SystemManifest } from './system.ts';
import { compileTokensCss, normalizeTokens, type NormalizedTokens } from './tokens.ts';

/** Markers around the generated block of `README.md`. */
export const USAGE_START = '<!-- open-artifacts:usage (generated, do not edit) -->';
export const USAGE_END = '<!-- /open-artifacts:usage -->';
/**
 * The markers before the rename: a README generated then has its block found by these, and the next generate writes it
 * again between the new ones.
 */
const LEGACY_USAGE = { start: '<!-- open-artifact:usage (generated, do not edit) -->', end: '<!-- /open-artifact:usage -->' } as const;

const MARKERS = [
  { start: USAGE_START, end: USAGE_END },
  LEGACY_USAGE,
] as const;

/** A code fence's opening or closing line: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A line that can be a marker: up to three spaces before it, as four or a tab make it indented code. */
const MARKER_LINE = /^ {0,3}(\S.*?)\s*$/;
/** The rule and heading that start the generated tail of a published system's README, which has no markers. */
const LEGACY_RULE = /^---\s*$/;
const LEGACY_HEADING = /^ {0,3}## Consuming this system \(generated — do not edit\)\s*$/;
/** A level-one or level-two heading; in a published tail, one not marked generated is the author's again. */
const TOP_HEADING = /^ {0,3}#{1,2}(?:\s|$)/;
const GENERATED_HEADING = /\(generated — do not edit\)\s*$/;

interface UsageScan {
  /** The generated blocks, as `[from, to)` ranges. */
  blocks: Array<[number, number]>;
  /** Opening markers that never close. */
  unclosed: number;
  /** Whether the README ends inside a code fence that never closes. */
  openFence: boolean;
  /** Where a published system's markerless tail starts (its rule line), if there is one outside fences. */
  legacy: number | null;
  /** Where that tail ends: its first level-one or level-two heading, outside fences, not marked generated. */
  legacyEnd: number | null;
}

/**
 * The generated blocks of a README, as `[from, to)` ranges: an opening marker on a line of its own, outside any code
 * fence or indented code block, up to the first closing marker of the same pair after it with no other opening marker
 * between, also on a line of its own and outside code. An opening marker with no closing marker is not a block, so the
 * author's text after it is never cut; neither is a marker quoted in prose or in an example.
 */
function scanUsage(readme: string): UsageScan {
  const blocks: Array<[number, number]> = [];
  let unclosed = 0;
  let fence: { char: string; size: number } | null = null;
  let open: { at: number; end: string } | null = null;
  let rule: number | null = null;
  let legacy: number | null = null;
  let legacyEnd: number | null = null;
  let at = 0;
  while (at < readme.length) {
    const next = readme.indexOf('\n', at);
    const lineEnd = next < 0 ? readme.length : next + 1;
    const line = readme.slice(at, lineEnd).replace(/\r?\n$/, '');
    const fenced = FENCE.exec(line);
    if (fence) {
      if (fenced && fenced[1]![0] === fence.char && fenced[1]!.length >= fence.size && !fenced[2]!.trim()) fence = null;
    } else if (fenced && !(fenced[1]![0] === '`' && fenced[2]!.includes('`'))) {
      fence = { char: fenced[1]![0]!, size: fenced[1]!.length };
      rule = null;
    } else {
      const text = MARKER_LINE.exec(line)?.[1] ?? null;
      const pair = text === null ? undefined : MARKERS.find((marker) => marker.start === text);
      // A later opening marker starts the block afresh: the one before it never closed, and stays the author's text.
      if (pair) {
        if (open) unclosed += 1;
        open = { at, end: pair.end };
      } else if (open && text === open.end) {
        blocks.push([open.at, at + line.length]);
        open = null;
      }
      if (legacy !== null && legacyEnd === null && TOP_HEADING.test(line) && !GENERATED_HEADING.test(line)) legacyEnd = at;
      if (LEGACY_RULE.test(line)) rule = at;
      else if (rule !== null && LEGACY_HEADING.test(line)) {
        legacy ??= rule;
        rule = null;
      } else if (line.trim()) rule = null;
    }
    at = lineEnd;
  }
  return { blocks, unclosed: unclosed + (open ? 1 : 0), openFence: fence !== null, legacy, legacyEnd };
}

/** The README's line ending, from its first line: generated text is written with it, so a CRLF file stays CRLF. */
function lineEnding(readme: string): string {
  const first = readme.indexOf('\n');
  return first > 0 && readme[first - 1] === '\r' ? '\r\n' : '\n';
}

/** How many opening markers of the README's generated block never close (the page leaves their text as written). */
export function unclosedUsageMarkers(readme: string): number {
  return scanUsage(readme).unclosed;
}

/**
 * Whether the README ends inside a code fence that never closes. The page then leaves the README as written, since a
 * block appended there would be part of the author's fence, and `check` warns until the fence is closed.
 */
export function unclosedCodeFence(readme: string): boolean {
  return scanUsage(readme).openFence;
}

/**
 * The README without its generated blocks. Text outside them is kept; a README whose only marker never closes comes
 * back exactly as it was.
 */
export function stripUsageBlock(readme: string): string {
  const { blocks, openFence, legacy, legacyEnd } = scanUsage(readme);
  const eol = lineEnding(readme);
  if (!blocks.length) {
    if (MARKERS.some((marker) => readme.includes(marker.start))) return readme;
    // Published systems delimit the generated tail with a rule and that heading. It runs to the first level-one or
    // level-two heading not marked generated (the author's notes after it are kept), else to the end. It is cut only
    // outside code, and only when its end is known: not when the README ends inside a fence that opened in the tail.
    if (legacy === null || (legacyEnd === null && openFence)) return readme;
    const before = readme.slice(0, legacy).trimEnd();
    if (legacyEnd === null) return `${before}${eol}`;
    return before ? `${before}${eol}${eol}${readme.slice(legacyEnd)}` : readme.slice(legacyEnd);
  }
  let out = readme.slice(0, blocks[0]![0]).trimEnd();
  blocks.forEach(([, to], i) => {
    // Only the blank lines before the notes go: the first line's indentation is kept, so an indented code block that
    // follows a generated block stays code.
    const rest = readme.slice(to, blocks[i + 1]?.[0] ?? readme.length).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
    if (rest) out += `${eol}${eol}${rest}`;
  });
  return `${out}${eol}`;
}

/**
 * The README with `block` as its generated block (replacing any previous one), written with the README's line ending. A README that ends inside a code fence
 * that never closes comes back as it was: the block would land inside the fence, and the fence is the author's to close.
 */
export function withUsageBlock(readme: string, block: string): string {
  if (unclosedCodeFence(readme)) return readme;
  const eol = lineEnding(readme);
  const body = stripUsageBlock(readme).trimEnd();
  const lines = [USAGE_START, ...block.trim().split(/\r?\n/), USAGE_END];
  return `${body ? `${body}${eol}${eol}` : ''}${lines.join(eol)}${eol}`;
}

/** What the generators read. */
export interface GenerateInput {
  index: SystemIndex;
  tokens: NormalizedTokens;
  /** Text files by project path (binary files may be present with any content). */
  files: ReadonlyMap<string, string>;
}

/** The global the bundle assigns, if there is a bundle. */
function bundleNamespace({ index, files }: GenerateInput): string | null {
  const bundle = files.get('components/bundle.js');
  if (bundle === undefined) return null;
  return index.namespace || parseBundleHeader(bundle)?.namespace || null;
}

const MALFORMED_BUNDLE_NOTE = 'The bundle header could not be parsed. Runtime exports are not verified.';

/** An explicit malformed header is not a legacy headerless bundle. */
function runtimeBundleHeader(files: ReadonlyMap<string, string>) {
  const bundle = files.get('components/bundle.js');
  if (bundle === undefined) return null;
  // The header is on the first line; avoid splitting the bundle body for every card.
  const end = bundle.indexOf('\n');
  const firstLine = end === -1 ? bundle : bundle.slice(0, end);
  const header = parseBundleHeader(firstLine);
  const malformed = header === null && /^\s*\/\*\s*@ds-bundle\b(?!-)/.test(firstLine);
  return { header, malformed };
}

/** The bundle header lists its exports. Older headerless bundles keep their existing behavior. */
function runtimeExport(files: ReadonlyMap<string, string>, name: string): boolean {
  const info = runtimeBundleHeader(files);
  return info !== null && !info.malformed && (info.header === null || info.header.components.some((component) => component.name === name));
}

/** The "How to use this system" block. */
export function usageBlock(input: GenerateInput, cards = buildApiCards(input)): string {
  const { tokens } = input;
  const lines = ['## Consuming this system (generated — do not edit)', ''];
  lines.push('Load the compiled tokens; every token is a CSS custom property and every text style a class:', '');
  lines.push('```html', '<link rel="stylesheet" href="tokens.css">', '```', '');
  if (tokens.themes.length > 1) {
    lines.push(
      `Themes: ${tokens.themes.map((theme) => `\`${theme.id}\``).join(', ')}. The first applies by default; set \`data-theme="<id>"\` on any element to switch its subtree.`,
      '',
    );
  }
  const examples = [tokens.colors[0], tokens.spacing[0], tokens.radius[0]].filter(Boolean).map((token) => `\`var(--${token!.name})\``);
  if (examples.length) lines.push(`For example ${examples.join(', ')}.`, '');
  const style = tokens.groups[0]?.styles[0];
  if (style) lines.push(`Text styles are classes: \`<h1 class="${style.name}">\`.`, '');
  const namespace = bundleNamespace(input);
  // The cover is a picture of the system, not a component to use.
  const components = listComponents(input.files).filter((component) => !component.page && component.name !== 'Cover' && runtimeExport(input.files, component.name));
  const react = input.index.libraries.some((library) => /^react(-dom)?$/i.test(library.name));
  if (runtimeBundleHeader(input.files)?.malformed) lines.push(MALFORMED_BUNDLE_NOTE, '');
  if (namespace && components.length) {
    lines.push(
      `Components are ${react ? 'React components' : 'exports'} on \`window.${namespace}\` after loading \`components/bundle.js\`${input.files.has('components/bundle.css') ? ' and `components/bundle.css`' : ''}:`,
      '',
      '```js',
      `const { ${components.slice(0, 3).map((component) => component.name).join(', ')} } = window.${namespace};`,
      '```',
      '',
    );
  }
  for (const font of tokens.fonts) lines.push(`- ${font.family} (${font.weight}, ${font.style}): \`${font.file}\`.`);
  lines.push('', '## Index (generated — do not edit)', '');
  for (const path of Object.keys(cards)) {
    const title = cards[path]!.split('\n', 1)[0]!.replace(/^#\s*/, '');
    lines.push(`- \`${path}\` — ${title}`);
  }
  return lines.join('\n');
}

/** Escapes a table cell. */
const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n+/g, ' ');

/** The token card. */
function tokensCard({ tokens }: GenerateInput): string {
  const lines = ['# Tokens', '', 'Every token is a CSS custom property defined by `tokens.css`.', ''];
  if (tokens.colors.length) {
    lines.push('## Colors', '');
    if (tokens.themes.length > 1) lines.push(`Themes: ${tokens.themes.map((t) => `\`${t.id}\` (${t.name})`).join(', ')}.`, '');
    lines.push(`| Token | ${tokens.themes.map((t) => t.name).join(' | ')} | Usage |`, `|---|${tokens.themes.map(() => '---|').join('')}---|`);
    for (const color of tokens.colors) {
      lines.push(`| \`--${color.name}\` | ${tokens.themes.map((t) => `\`${cell(color.declared[t.id] ?? color.declared[tokens.themes[0]!.id] ?? '')}\``).join(' | ')} | ${cell(color.usage ?? '')} |`);
    }
    lines.push('');
  }
  if (tokens.groups.length) {
    lines.push('## Text styles', '', '| Class | Family | Size / line height | Weight | Usage |', '|---|---|---|---|---|');
    for (const group of tokens.groups) {
      for (const style of group.styles) {
        lines.push(
          `| \`.${style.name}\` | ${cell(style.familyKey ? `var(--font-${style.familyKey})` : style.family ?? '')} | ${style.fontSize}${style.lineHeight ? ` / ${style.lineHeight}` : ''} | ${style.fontWeight ?? ''} | ${cell(style.usage ?? '')} |`,
        );
      }
    }
    lines.push('');
  }
  const families = Object.entries(tokens.families);
  if (families.length) lines.push('## Font families', '', ...families.map(([key, stack]) => `- \`--font-${key}\`: ${stack}`), '');
  if (tokens.fonts.length) {
    lines.push('## Font files', '', '| Family | File | Weight | Style |', '|---|---|---|---|');
    for (const font of tokens.fonts) lines.push(`| ${cell(font.family)} | \`${cell(font.file)}\` | ${font.weight} | ${font.style} |`);
    lines.push('');
  }
  if (tokens.shadows.length) {
    lines.push('## Shadows', '', `| Token | ${tokens.themes.map((t) => cell(t.name)).join(' | ')} | Usage |`,
      `|---|${tokens.themes.map(() => '---|').join('')}---|`);
    for (const shadow of tokens.shadows) {
      const first = tokens.themes[0]!.id;
      lines.push(`| \`--${shadow.name}\` | ${tokens.themes.map((t) => cell(shadow.declared[t.id] ?? shadow.declared[first]!)).join(' | ')} | ${cell(shadow.usage ?? '')} |`);
    }
    lines.push('');
  }
  const plain: [string, { name: string; value: string; usage?: string }[]][] = [
    ['Spacing', tokens.spacing],
    ['Radius', tokens.radius],
    ...tokens.extras.map((family) => [family.title, family.tokens] as [string, { name: string; value: string; usage?: string }[]]),
  ];
  for (const [title, list] of plain) {
    if (!list.length) continue;
    lines.push(`## ${title}`, '', '| Token | Value | Usage |', '|---|---|---|');
    for (const token of list) lines.push(`| \`--${token.name}\` | \`${cell(token.value)}\` | ${cell(token.usage ?? '')} |`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** One component card. */
function componentCard(input: GenerateInput, name: string): string {
  const { files } = input;
  const namespace = bundleNamespace(input);
  const readme = files.get(`components/${name}/README.md`)?.trim();
  const declared = componentProps((path) => files.get(path), name);
  const lines = [`# ${name}`, ''];
  const preview = files.get(`components/${name}/preview.html`);
  const page = preview && parseCardMarker(preview)?.page;
  const available = namespace && runtimeExport(files, name);
  if (available && !page) {
    lines.push(`\`const { ${name} } = window.${namespace};\``, '', '~~~jsx', `<${namespace}.${name} />`, '~~~', '',
      '~~~html', `<x-import component-from-global-scope="${namespace}.${name}"></x-import>`, '~~~', '');
  }
  if (!available && !page) lines.push(runtimeBundleHeader(files)?.malformed
    ? MALFORMED_BUNDLE_NOTE + ' Use its documented guidelines.'
    : namespace
      ? 'The bundle does not declare an export for this component. Use its documented guidelines.'
      : 'This component has no runtime bundle. Use its documented guidelines to implement it.', '');
  if (declared) {
    const { props, dts } = declared;
    if (props?.length) {
      lines.push('## Props', '', '| Prop | Type | Default | Description |', '|---|---|---|---|');
      for (const prop of props) {
        lines.push(`| \`${prop.name}${prop.optional ? '?' : ''}\` | \`${cell(prop.type)}\` | ${prop.defaultValue ? `\`${cell(prop.defaultValue)}\`` : ''} | ${cell(prop.doc ?? '')} |`);
      }
      lines.push('');
    } else {
      lines.push('## Declaration', '', '```ts', dts.trim(), '```', '');
    }
  }
  if (readme) lines.push('## Notes', '', readme.replace(/^#\s+[^\n]*\n+/, ''), '');
  if (preview !== undefined) lines.push(`Preview: \`components/${name}/preview.html\`.`);
  return `${lines.join('\n').trimEnd()}\n`;
}

/** The assets card. */
function assetsCard({ index, files }: GenerateInput): string {
  const lines = ['# Assets', ''];
  for (const group of listAssets(index, files.keys())) {
    lines.push(`## ${group.name}`, '');
    const note = files.get(`assets/${group.name}/README.md`)?.trim();
    if (note) lines.push(note.replace(/^#\s+[^\n]*\n+/, ''), '');
    for (const item of group.items) lines.push(`- ${item.path ? `\`${item.path}\`` : `\`/_blob/${item.blob}\` (${item.name})`}`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** The file name, without `.md`, of an asset group's card under `api/assets/` (a later group of the same name adds `-2`, `-3`…). */
function assetCardSlug(name: string): string {
  return name.replace(/[^A-Za-z0-9_.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'group';
}

/** The token card's project path. */
const TOKENS_CARD = 'api/tokens.md';

/** Generates every `api/` card, keyed by project path. */
export function buildApiCards(input: GenerateInput): Record<string, string> {
  const cards: Record<string, string> = {};
  const components = listComponents(input.files).filter((component) => component.name !== 'Cover');
  const groups = listAssets(input.index, input.files.keys()).filter((group) => group.items.length);
  const hasAssets = groups.length > 0;
  cards[TOKENS_CARD] = tokensCard(input);
  for (const component of components) cards[`api/components/${component.name}.md`] = componentCard(input, component.name);
  if (hasAssets) cards['api/assets.md'] = assetsCard(input);
  const groupPaths = new Set<string>();
  for (const group of groups) {
    const slug = assetCardSlug(group.name);
    let path = `api/assets/${slug}.md`;
    for (let n = 2; groupPaths.has(path.toLowerCase()); n++) path = `api/assets/${slug}-${n}.md`;
    groupPaths.add(path.toLowerCase());
    const lines = [`# ${group.name}`, '', input.files.get(`assets/${group.name}/README.md`)?.trim() ?? '', '', '| File | Read |', '| --- | --- |'];
    for (const item of group.items) {
      lines.push(`| ${cell(item.name)} | \`${cell(item.path ?? '/_blob/' + item.blob)}\` |`);
    }
    cards[path] = lines.join('\n') + '\n';
  }
  const iconType = /\btype\s+IconName\s*=\s*((?:\s*\|?\s*["'][^"'\n]+["']\s*)+)/.exec(input.files.get('components/index.d.ts') ?? '');
  if (iconType) {
    const names = [...iconType[1]!.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]!).sort();
    cards['api/icons.md'] = ['# Icons', '', ...names.map((name) => `- \`${name}\``), ''].join('\n');
  }

  const readme = [`# ${input.index.title || 'Design system'} — agent reference`, ''];
  readme.push('Generated by the design system page on save. Read these instead of the whole project.', '');
  if (runtimeBundleHeader(input.files)?.malformed) readme.push(MALFORMED_BUNDLE_NOTE, '');
  readme.push('- `api/tokens.md`: every token and text style with its usage.');
  if (hasAssets) readme.push('- `api/assets.md`: logos, icons and images by group.');
  for (const path of Object.keys(cards).filter((path) => path.startsWith('api/assets/') || path === 'api/icons.md')) {
    readme.push(`- \`${path}\`: ${cards[path]!.split('\n', 1)[0]!.slice(2)}.`);
  }
  if (components.length) {
    readme.push('- Components:');
    for (const component of components) readme.push(`  - \`api/components/${component.name}.md\`${component.summary ? ` — ${component.summary}` : ''}`);
  }
  cards['api/README.md'] = `${readme.join('\n')}\n`;
  return cards;
}

/* -------------------------------------------------------------------------- */
/* All generated files                                                         */
/* -------------------------------------------------------------------------- */

/** The `api/` cards with fixed names. */
const FIXED_CARDS = new Set(['api/README.md', 'api/tokens.md', 'api/assets.md', 'api/icons.md']);

/**
 * True for a path {@link generateSystemFiles} may write: `tokens.css`, `manifest.json` and the names of the `api/`
 * cards it makes (fixed cards, `api/components/<Comp>.md`, `api/assets/<group>.md`). Any other file under `api/`
 * (notes brought with an imported system, a picture) is a person's: never regenerated, never removed. A name alone
 * does not make a file the generator's: a stale card at such a name is removed only as
 * {@link generateSystemFiles} says.
 */
export function isGeneratedPath(path: string): boolean {
  if (path === 'tokens.css' || path === 'manifest.json' || FIXED_CARDS.has(path)) return true;
  const component = /^api\/components\/([^/]+)\.md$/.exec(path);
  if (component) return COMPONENT_NAME.test(component[1]!);
  return /^api\/assets\/[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?\.md$/.test(path);
}

/** True for a card named after the system (`api/components/<Comp>.md`, `api/assets/<group>.md`), not a fixed one. */
function isNamedCard(path: string): boolean {
  return /^api\/(?:components|assets)\/[^/]+\.md$/.test(path);
}

/** The named cards among `cards`, each with the SHA-256 of what was written: `manifest.json`'s `cards`. */
function cardRecord(cards: Record<string, string>): Record<string, string> {
  const record: Record<string, string> = {};
  for (const path of Object.keys(cards).filter(isNamedCard).sort()) record[path] = sha256Hex(cards[path]!);
  return record;
}

/**
 * Whether a stale card may be removed. A fixed card (`api/assets.md`, `api/icons.md`…) is always the generator's. A
 * card named after a component or asset group is removed only when the previous `manifest.json` recorded it in
 * `cards` (the generator wrote it) and its text is still what was written then: its SHA-256 is that record's, read
 * from `files` or, for a path listed but not read, from `hashes`. Anything else at such a name (notes an import put
 * there, `api/assets/Logos-2.md` the generator never produced, a card a person edited, a card a manifest from before
 * `cards` named only by its component or group) is kept: nothing proves it is the generator's.
 */
function removableStaleCard(
  previous: Partial<SystemManifest> | undefined,
  files: ReadonlyMap<string, string>,
  hashes: Readonly<Record<string, string>>,
): (path: string) => boolean {
  const record = previous?.cards && typeof previous.cards === 'object' && !Array.isArray(previous.cards) ? previous.cards : {};
  return (path) => {
    if (!isNamedCard(path)) return true;
    const written = Object.hasOwn(record, path) ? record[path] : undefined;
    if (typeof written !== 'string') return false;
    const text = files.get(path);
    const now = text !== undefined ? sha256Hex(text) : Object.hasOwn(hashes, path) ? hashes[path] : undefined;
    return typeof now === 'string' && now.toLowerCase() === written.toLowerCase();
  };
}

/**
 * True when the parsed index is a system kept in files that the generator may write over: it has the marker,
 * this version with layout `"files"` ({@link indexVersionProblem}) and no content envelope still to unpack.
 * Anything else is left as it is, as the page leaves it read-only: a legacy or partly converted index, and
 * an index of a later version than this one reads, since what it means by its files is not known here.
 */
export function isGeneratableIndex(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasMarker(raw)) return false;
  const fields = raw as Record<string, unknown>;
  const envelope = fields.content !== null && typeof fields.content === 'object' && !Array.isArray(fields.content);
  return indexVersionProblem(raw) === null && !envelope;
}

/** What {@link generateSystemFiles} reads. */
export interface GenerateFilesInput {
  /** Project files by path: text files with their text; binary files may map to any string. */
  files: ReadonlyMap<string, string>;
  /** Title used when the index has none (the folder name). */
  fallbackTitle?: string;
  /**
   * Paths known to exist whose text `files` may lack (the page lists every
   * file but reads `api/` cards only when opened). Stale `api/` cards among
   * them are removed too, when {@link GenerateFilesInput.hashes} proves them
   * unchanged.
   */
  listed?: Iterable<string>;
  /** SHA-256 (hex) of listed files whose text `files` lacks, as the listing gives them. */
  hashes?: Readonly<Record<string, string>>;
}

/**
 * Every generated file as it should be now: `tokens.css`, `manifest.json`,
 * the `api/` cards and the README with its usage block. `null` removes a
 * file (an `api/` card of a component or asset group that is gone, which
 * the previous `manifest.json` recorded in `cards` as written and which is
 * unchanged since; other files under `api/` are left alone, see
 * {@link isGeneratedPath}). `manifest.json` comes last. Returns
 * nothing when there is no readable index, when the index is not yet a
 * system kept in files, or when it is of a later version than this one
 * reads ({@link isGeneratableIndex}): nothing is written over a legacy
 * system before its clean-up, nor over a newer one.
 *
 * While `tokens.json` does not parse, the files that document it
 * (`tokens.css`, `api/tokens.md`, the README with its usage block) are left
 * out, so they keep describing the last tokens that did instead of none.
 *
 * The page calls this on every save; `open-artifacts generate` calls it for
 * agents that edited files with the page closed. Both write the same bytes.
 */
export function generateSystemFiles({ files, fallbackTitle, listed = [], hashes = {} }: GenerateFilesInput): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const indexText = files.get('design-system.json');
  if (indexText === undefined) return out;
  let index: SystemIndex;
  try {
    const raw: unknown = JSON.parse(indexText);
    if (!isGeneratableIndex(raw)) return out;
    index = normalizeSystemIndex(raw);
  } catch {
    return out;
  }
  if (!index.title && fallbackTitle) index = { ...index, title: fallbackTitle };

  const { raw, error } = parseTokensFile(files.get('tokens.json'));
  const { tokens } = normalizeTokens(raw);
  const input: GenerateInput = { index, tokens, files };

  if (files.has('tokens.json') && !error) out['tokens.css'] = compileTokensCss(tokens, { title: index.title });

  let previous: Partial<SystemManifest> | undefined;
  try {
    previous = (JSON.parse(files.get('manifest.json') ?? 'null') as Partial<SystemManifest> | null) ?? undefined;
  } catch {
    previous = undefined;
  }
  const cards = buildApiCards(input);
  // Written last, in this order: a run stopped part way keeps the previous manifest, which still records the stale
  // cards the generator wrote, so running it again removes them.
  const manifest = `${JSON.stringify({ ...buildManifest(index, files, previous), cards: cardRecord(cards) }, null, 2)}\n`;

  const removable = removableStaleCard(previous, files, hashes);
  for (const path of [...files.keys(), ...listed]) {
    if (isGeneratedPath(path) && path.startsWith('api/') && !(path in cards) && removable(path)) out[path] = null;
  }
  Object.assign(out, cards);
  if (error) {
    delete out[TOKENS_CARD];
  } else {
    const { readme } = listSections(files);
    if (readme) out[readme.path] = withUsageBlock(files.get(readme.path) ?? '', usageBlock(input, cards));
  }
  out['manifest.json'] = manifest;
  return out;
}
