/**
 * Where a design-system comment sits. Pure (no stores), the counterpart of
 * the Design editor's `lib/comment-anchors.ts`.
 *
 * A thread's `anchor` (a JSON string the host stores as is) has the shape
 * of the view context's focus:
 *
 * - a token: `{"kind":"token","family":"color","name":"ink"}`
 * - a text style: `{"kind":"style","name":"body"}`
 * - a component: `{"kind":"component","name":"Button"}`
 * - an asset: `{"kind":"asset","name":"Logos/mark.svg"}`
 * - a brand-book section or an asset group's note: `{"kind":"section","name":"README.md"}`
 *   (`assets/<group>` for a group)
 * - a file: `{"kind":"file","name":"components/Button/README.md"}`
 * - the whole system: `{}` (or the empty string, or `null`, which the host stores for a comment made with no anchor)
 *
 * Anything else (damaged, or of a kind this version does not know) is `unavailable`: the thread keeps its stored text
 * and says its place cannot be shown, and is never taken for a comment on the whole system.
 */

import type { CommentThread } from '@openartifactsai/runtime';

/** What a comment can be on. Structurally the view's `Focus`. */
export interface SystemItem {
  kind: 'token' | 'style' | 'component' | 'asset' | 'section' | 'file' | 'cover';
  name: string;
  family?: string;
}

/** A stored anchor that names no item this version can read; `raw` is its text as stored. */
export interface UnavailableAnchor {
  kind: 'unavailable';
  raw: string;
}

/** Where a thread sits (`null`: the whole system). */
export type SystemAnchor = SystemItem | UnavailableAnchor | null;

const KINDS = new Set<SystemItem['kind']>(['token', 'style', 'component', 'asset', 'section', 'file', 'cover']);

/** Serializes an anchor (stable key order, so equal anchors compare equal; an unavailable one as it was stored). */
export function serializeAnchor(anchor: SystemAnchor): string {
  if (!anchor) return '{}';
  if (anchor.kind === 'unavailable') return anchor.raw;
  return JSON.stringify(anchor.family ? { kind: anchor.kind, family: anchor.family, name: anchor.name } : { kind: anchor.kind, name: anchor.name });
}

/** Whether `text` can go in a page address: half a surrogate pair cannot, and opening such an item would throw. */
function encodable(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/** Reads a stored anchor; one that names no item it can read is `unavailable`, not the whole system. */
export function parseAnchor(text: string): SystemAnchor {
  if (text === '') return null;
  const unavailable: UnavailableAnchor = { kind: 'unavailable', raw: text };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return unavailable;
  }
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return unavailable;
  if (Object.keys(value).length === 0) return null;
  const { kind, name, family } = value as Partial<SystemItem>;
  if (!KINDS.has(kind as SystemItem['kind']) || typeof name !== 'string' || name.length > 512 || !encodable(name)) return unavailable;
  // A family that cannot be read is not left out: a token without one is shown among the colors.
  if (family !== undefined && (typeof family !== 'string' || family === '' || family.length > 64 || !encodable(family))) return unavailable;
  return { kind: kind as SystemItem['kind'], name, ...(family === undefined ? {} : { family }) };
}

const KIND_LABEL: Record<SystemItem['kind'], string> = {
  token: 'Token',
  style: 'Text style',
  component: 'Component',
  asset: 'Asset',
  section: 'Section',
  file: 'File',
  cover: 'Cover',
};

/** A short label: `Color ink`, `Text style body`, `Component Button`. */
export function anchorLabel(anchor: SystemAnchor): string {
  if (!anchor) return 'Whole design system';
  if (anchor.kind === 'unavailable') return 'Location unavailable';
  if (anchor.kind === 'token' && anchor.family) return `${anchor.family.charAt(0).toUpperCase()}${anchor.family.slice(1)} ${anchor.name}`;
  if (anchor.kind === 'cover') return 'Cover';
  if (anchor.kind === 'section' && anchor.name.startsWith('assets/')) return `Asset group ${anchor.name.slice(7)}`;
  return `${KIND_LABEL[anchor.kind]} ${anchor.name}`;
}

/** Open (or, with `resolved`, all) threads per serialized anchor. */
export function threadsByAnchor(threads: readonly Pick<CommentThread, 'anchor' | 'status'>[], resolved = false): Map<string, CommentThread[]> {
  const out = new Map<string, CommentThread[]>();
  for (const thread of threads) {
    if (!resolved && thread.status !== 'open') continue;
    const key = serializeAnchor(parseAnchor(thread.anchor));
    out.set(key, [...(out.get(key) ?? []), thread as CommentThread]);
  }
  return out;
}

/** Open (unresolved) thread count. */
export function openCount(threads: readonly Pick<CommentThread, 'status'>[]): number {
  return threads.filter((t) => t.status === 'open').length;
}
