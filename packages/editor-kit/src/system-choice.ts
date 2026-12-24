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
 * Each memory also holds the current choice for the page (storage is only an
 * attempt to keep it for the next visit): once a choice is read or written,
 * that is what every later read returns, even where storage refused the write,
 * so whatever shows the choice and whatever sends it always agree. A read that
 * failed holds nothing, so the stored choice is read once storage recovers.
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
   * or the stored value is not a choice (its key is then dropped), or storage
   * cannot be read (its key is kept); the default applies.
   */
  read(installed: readonly string[]): SystemChoice | null;
  /**
   * Makes `choice` the current one; `null` forgets it (back to the default).
   * `false`: storage did not take it, so it holds only until the page closes.
   */
  write(choice: SystemChoice | null): boolean;
}

/** The remembered choice of the artifact `artifactId` on this device. */
export function systemChoiceMemory(artifactId: string, storage: () => Storage | undefined = () => globalThis.localStorage): SystemChoiceMemory {
  const stored = storedJson(systemChoiceKey(artifactId), parseSystemChoice, storage);
  // The current choice for this page, once known (read from storage, or written); `undefined`: not known yet.
  let held: SystemChoice | null | undefined;
  const fromStorage = (): SystemChoice | null | undefined => {
    const result = stored.readResult();
    // Storage that cannot be read right now: the default applies, nothing is held and the key stays as it is,
    // so a choice behind a read that failed for a moment comes back once storage reads again.
    if (result.kind === 'unavailable') return undefined;
    if (result.kind === 'absent') return null;
    if (result.kind === 'value') return result.value;
    // A value that is not a choice goes, so it cannot come back later.
    stored.clear();
    return null;
  };
  return {
    read(installed) {
      if (held === undefined) held = fromStorage();
      if (held === undefined) return null;
      // A choice that names a system no longer installed goes, from the page and from storage, so it cannot come back.
      if (held && held.kind === 'system' && !installed.includes(held.namespace)) {
        held = null;
        stored.clear();
      }
      return held;
    },
    write(choice) {
      held = choice ? parseSystemChoice(choice) : null;
      return stored.write(held);
    },
  };
}
