/**
 * Multi-selection helpers for the library page: selection keys, toggle, range, marquee, pruning,
 * bulk capability gating, and bulk Move options. Pure functions, no DOM or React.
 */
import type { FolderLimits, MoveRefusal } from '@openartifactsai/protocol';
import { artifactActs, folderActs } from './access.ts';
import { deleteBlocked } from './folder-sharing.ts';
import { moveOptions, type MoveOption } from './folders.ts';
import type { PageArtifact, PageFolder } from './library/routes.ts';

/** An item that can be selected on the library page. */
export interface SelectionSubject {
  kind: 'artifact' | 'folder';
  id: string;
}

/** Stable string key for a {@link SelectionSubject}. */
export const selectionKey = (subject: SelectionSubject): string => `${subject.kind}:${subject.id}`;

/** Parses a key created by {@link selectionKey}; null when malformed. */
export function parseSelectionKey(key: string): SelectionSubject | null {
  if (key.startsWith('artifact:')) {
    const id = key.slice('artifact:'.length);
    return id ? { kind: 'artifact', id } : null;
  }
  if (key.startsWith('folder:')) {
    const id = key.slice('folder:'.length);
    return id ? { kind: 'folder', id } : null;
  }
  return null;
}

/** Toggles `key` in `selected`, returning a deduplicated list. */
export function toggleSelection(selected: readonly string[], key: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let removed = false;
  for (const item of selected) {
    if (seen.has(item)) continue;
    seen.add(item);
    if (item === key) {
      removed = true;
      continue;
    }
    out.push(item);
  }
  if (!removed) out.push(key);
  return out;
}

/**
 * Selects a contiguous visual range between `anchorKey` and `targetKey` along `orderedKeys`
 * (folders and artifacts in the order rendered). When `additive` is true, unions the range with
 * `current`; otherwise replaces `current` with the range.
 */
export function rangeSelection(
  orderedKeys: readonly string[],
  anchorKey: string | null,
  targetKey: string,
  additive: boolean,
  current: readonly string[],
): string[] {
  const targetIdx = orderedKeys.indexOf(targetKey);
  if (targetIdx === -1) return [...new Set(current)];
  const anchorIdx = anchorKey !== null ? orderedKeys.indexOf(anchorKey) : -1;
  const range =
    anchorIdx === -1
      ? [targetKey]
      : orderedKeys.slice(Math.min(anchorIdx, targetIdx), Math.max(anchorIdx, targetIdx) + 1);
  if (!additive) return range;
  const merged = new Set(current);
  for (const key of range) merged.add(key);
  return [...merged];
}

/**
 * Computes the selection produced by a marquee drag hitting `hitKeys`:
 * - When `toggleMode` is false, replaces selection with `hitKeys`.
 * - When `toggleMode` is true (Ctrl/Cmd held), XOR-toggles `hitKeys` against `baseSelected`.
 */
export function marqueeSelection(
  baseSelected: readonly string[],
  hitKeys: readonly string[],
  toggleMode: boolean,
): string[] {
  const hits = new Set(hitKeys);
  if (!toggleMode) return [...hits];
  const base = new Set(baseSelected);
  const out: string[] = [];
  for (const key of base) {
    if (!hits.has(key)) out.push(key);
  }
  for (const key of hits) {
    if (!base.has(key)) out.push(key);
  }
  return out;
}

/** Retains only keys in `selected` that exist in `visibleKeys`, preserving order without duplicates. */
export function pruneSelection(selected: readonly string[], visibleKeys: Iterable<string>): string[] {
  const visible = visibleKeys instanceof Set ? visibleKeys : new Set(visibleKeys);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of selected) {
    if (visible.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/** Bulk actions available for the current selection. */
export interface BulkCapabilities {
  count: number;
  canPin: boolean;
  pinTarget: boolean;
  canMove: boolean;
  canDelete: boolean;
}

/**
 * Computes which bulk actions are permitted for ALL selected folders and artifacts.
 * Pin is available whenever at least one item is selected (`pinTarget` is `false` only if every
 * selected item is already pinned). Move requires `hasFolders` and `move` permission on every item.
 * Delete requires `delete` permission on every item and excludes local shared folders (`deleteBlocked`).
 */
export function bulkCapabilities(
  selectedFolders: readonly PageFolder[],
  selectedArtifacts: readonly PageArtifact[],
  opts: { hasFolders: boolean; localFolders: boolean; allFolders: readonly PageFolder[] },
): BulkCapabilities {
  const count = selectedFolders.length + selectedArtifacts.length;
  if (count === 0) {
    return { count: 0, canPin: false, pinTarget: true, canMove: false, canDelete: false };
  }
  const allPinned = selectedFolders.every((f) => f.pinned) && selectedArtifacts.every((a) => a.pinned);
  const canPin = true;
  const pinTarget = !allPinned;
  const canMove =
    opts.hasFolders &&
    selectedArtifacts.every((a) => artifactActs(a).move) &&
    selectedFolders.every((f) => folderActs(f, { share: false, links: false }).move);
  const canDelete =
    selectedArtifacts.every((a) => artifactActs(a).delete) &&
    selectedFolders.every(
      (f) => folderActs(f, { share: false, links: false }).delete && !(opts.localFolders && deleteBlocked(opts.allFolders, f.id)),
    );
  return { count, canPin, pinTarget, canMove, canDelete };
}

/**
 * Move destinations offered for a multi-item selection: a destination is refused if ANY selected
 * item cannot move there, or marked `'here'` if EVERY selected item is already there.
 */
export function bulkMoveOptions(
  subjects: readonly SelectionSubject[],
  folders: readonly PageFolder[],
  artifacts: readonly PageArtifact[],
  limits: FolderLimits,
  options: { query?: string; noFolder: string; locale?: string },
): MoveOption[] {
  if (subjects.length === 0) return [];
  if (subjects.length === 1) return moveOptions(subjects[0]!, folders, artifacts, limits, options);
  const lists = subjects.map((subject) => moveOptions(subject, folders, artifacts, limits, options));
  const first = lists[0]!;
  return first.map((option, index) => {
    const refusals = lists.map((list) => list[index]?.refusal ?? null);
    let refusal: MoveRefusal | null = null;
    if (refusals.every((r) => r === 'here')) {
      refusal = 'here';
    } else {
      refusal = refusals.find((r) => r !== null && r !== 'here') ?? null;
    }
    return { ...option, refusal };
  });
}

/**
 * What a bulk action on `subjects` acts on: each item once, in the order given, without the items inside a selected
 * folder (they go wherever that folder goes, rather than being pulled out of it).
 */
export function outermostSubjects(
  subjects: readonly SelectionSubject[],
  folders: readonly PageFolder[],
  artifacts: readonly PageArtifact[],
): SelectionSubject[] {
  const parents = new Map(folders.map((f) => [f.id, f.parentId]));
  const chosen = new Set(subjects.filter((s) => s.kind === 'folder').map((s) => s.id));
  /** Whether a folder from `start` up holds a selected folder. */
  const inChosen = (start: string | null) => {
    const seen = new Set<string>();
    for (let at = start; at !== null && at !== undefined && !seen.has(at); at = parents.get(at) ?? null) {
      if (chosen.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const out: SelectionSubject[] = [];
  const keys = new Set<string>();
  for (const subject of subjects) {
    const key = selectionKey(subject);
    if (keys.has(key)) continue;
    keys.add(key);
    const above = subject.kind === 'folder' ? (parents.get(subject.id) ?? null) : (artifacts.find((a) => a.id === subject.id)?.folderId ?? null);
    if (!inChosen(above)) out.push({ kind: subject.kind, id: subject.id });
  }
  return out;
}
