/**
 * Which design system the person chose for an artifact, remembered on this
 * device (#60): in the browser's `localStorage`, one key per artifact, never
 * on the server and never in the artifact's files, so another device, or
 * another browser profile on this one, starts from the default; anyone using
 * the same browser profile sees the same choice. Two artifacts never share a
 * choice.
 *
 * A choice is one installed system (by its namespace, the folder under
 * `project/ds/`) or **No design system**; no stored choice means the default
 * applies. A choice whose system is no longer installed reads as the default
 * and its key is dropped, so installing that system again later does not
 * bring it back. Storage that is missing, full or blocked reads as no choice
 * and ignores writes: the editor carries on without remembering. A read that
 * fails (storage blocked for a moment) never drops the key, so the choice is
 * back once storage reads again.
 *
 * Each memory holds an unpersisted choice when storage refuses a write, so the
 * page keeps showing and sending what the user picked until the page closes.
 * Persisted reads re-check `localStorage` and compare-and-clear against the raw
 * value just read, so a stale tab or an unpersisted pick never wipes a newer
 * pick written in another tab. A read that fails holds nothing new and never
 * drops the key, so the stored choice is read once storage recovers.
 * Pure (no DOM).
 */

import { DS_FOLDER_PATTERN } from './design-systems.ts';
import { storedJson } from './stash.ts';

/** One installed system, or No design system. */
export type SystemChoice = { kind: 'system'; namespace: string } | { kind: 'none' };

/** The prefix of every artifact's key (`open-artifacts.design-system.choice.<artifact id>`). */
export const SYSTEM_CHOICE_PREFIX = 'open-artifacts.design-system.choice.';

/** The `localStorage` key of an artifact's choice. */
export function systemChoiceKey(artifactId: string): string {
  return `${SYSTEM_CHOICE_PREFIX}${artifactId}`;
}

/** A stored value read back as a choice (`null`: not one). */
export function parseSystemChoice(value: unknown): SystemChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, namespace } = value as { kind?: unknown; namespace?: unknown };
  if (kind === 'none') return { kind: 'none' };
  if (kind === 'system' && typeof namespace === 'string' && DS_FOLDER_PATTERN.test(namespace)) return { kind: 'system', namespace };
  return null;
}

/** An artifact's remembered choice on this device. */
export interface SystemChoiceMemory {
  /**
   * The choice, checked against the namespaces the artifact installs now (its
   * `designSystems` records, including a copy that failed to read, so a copy
   * that is being fixed keeps its choice). Call it once those records are
   * loaded. `null`: nothing chosen, or the chosen system is no longer installed
   * or the stored value is not a choice (its key is then dropped only if it
   * still holds that raw value), or storage cannot be read (its key is kept);
   * the default applies.
   */
  read(installed: readonly string[]): SystemChoice | null;
  /**
   * Makes `choice` the current one; `null` forgets it (back to the default).
   * `false`: storage did not take it, so it holds only until the page closes.
   */
  write(choice: SystemChoice | null): boolean;
  /**
   * Drops any unpersisted local pick so the next read adopts what storage now
   * holds (for example after a `storage` event from another tab).
   */
  sync?(): void;
}

/** The remembered choice of the artifact `artifactId` on this device. */
export function systemChoiceMemory(artifactId: string, storage: () => Storage | undefined = () => globalThis.localStorage): SystemChoiceMemory {
  const stored = storedJson(systemChoiceKey(artifactId), parseSystemChoice, storage);
  // The current choice for this page, once known (read from storage, or written); `undefined`: not known yet.
  let held: SystemChoice | null | undefined;
  // True only when the last write() on this page failed to persist to storage.
  let unpersisted = false;
  const isInstalled = (choice: SystemChoice | null, installed: readonly string[]): boolean =>
    !choice || choice.kind === 'none' || installed.includes(choice.namespace);
  const readFromStorage = (installed: readonly string[]): SystemChoice | null => {
    const result = stored.readResult();
    if (result.kind === 'unavailable') {
      // Storage cannot be read right now: keep a previously known valid choice in memory,
      // drop one whose system is gone locally, and never touch the stored key.
      if (held !== undefined && !isInstalled(held, installed)) held = undefined;
      return held ?? null;
    }
    if (result.kind === 'absent') {
      held = null;
      return null;
    }
    if (result.kind === 'invalid') {
      // A value that is not a choice goes (if unchanged), so it cannot come back later.
      stored.clear(result.raw);
      held = null;
      return null;
    }
    if (!isInstalled(result.value, installed)) {
      // Drop only the stale raw value we just read, never a newer pick from another tab.
      stored.clear(result.raw);
      held = null;
      return null;
    }
    held = result.value;
    return result.value;
  };
  return {
    read(installed) {
      if (unpersisted) {
        // Keep the unpersisted pick while it is valid; if its system went, drop it locally
        // without clearing storage and re-read whatever storage actually holds.
        if (isInstalled(held ?? null, installed)) return held ?? null;
        held = undefined;
        unpersisted = false;
      }
      return readFromStorage(installed);
    },
    write(choice) {
      const next = choice ? parseSystemChoice(choice) : null;
      const saved = stored.write(next);
      held = next;
      unpersisted = !saved;
      return saved;
    },
    sync() {
      unpersisted = false;
      held = undefined;
    },
  };
}
