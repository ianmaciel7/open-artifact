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
  /** Remembers `choice`; `null` forgets it (back to the default). */
  write(choice: SystemChoice | null): void;
}

/** The remembered choice of the artifact `artifactId` on this device. */
export function systemChoiceMemory(artifactId: string, storage: () => Storage | undefined = () => globalThis.localStorage): SystemChoiceMemory {
  const stored = storedJson(systemChoiceKey(artifactId), parseSystemChoice, storage);
  return {
    read(installed) {
      const result = stored.readResult();
      // Nothing stored, or storage that cannot be read right now: the default applies and the key stays as it is,
      // so a choice behind a read that failed for a moment comes back once storage reads again.
      if (result.kind === 'absent' || result.kind === 'unavailable') return null;
      if (result.kind === 'value') {
        const choice = result.value;
        if (choice.kind === 'none' || installed.includes(choice.namespace)) return choice;
      }
      // A value that is not a choice, or names a system no longer installed, goes, so it cannot come back later.
      stored.clear();
      return null;
    },
    write(choice) {
      stored.write(choice ? parseSystemChoice(choice) : null);
    },
  };
}
