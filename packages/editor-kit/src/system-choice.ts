/**
 * Which design system the person chose for an artifact, remembered on this
 * device (#60): in the browser's `localStorage`, one key per artifact, never
 * on the server and never in the artifact's files, so another device or
 * another person starts from the default. Two artifacts never share a choice.
 *
 * A choice is one installed system (by its namespace, the folder under
 * `project/ds/`) or **No design system**; no stored choice means the default
 * applies. A choice whose system is no longer installed reads as the default
 * and its key is dropped, so installing that system again later does not
 * bring it back. Storage that is missing, full or blocked reads as no choice
 * and ignores writes: the editor carries on without remembering.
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
   * (its key is then dropped), or storage is unavailable; the default applies.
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
      const choice = stored.read();
      if (choice && (choice.kind === 'none' || installed.includes(choice.namespace))) return choice;
      // Nothing usable: a stale or unreadable value goes, so it cannot come back later.
      stored.clear();
      return null;
    },
    write(choice) {
      stored.write(choice ? parseSystemChoice(choice) : null);
    },
  };
}
