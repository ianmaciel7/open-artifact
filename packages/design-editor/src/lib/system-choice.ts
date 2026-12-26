/**
 * The Theme tab's design system picker (#60), pure part. The pick only tells
 * the agent which system to use: the Theme tab still lists every installed
 * system, and the swatches and Text style menus still offer them all.
 *
 * The pick is kept on this device, per artifact (`systemChoiceMemory` in
 * `@openartifactsai/editor-kit`). When there is one, what is sent to the agent
 * gains a line naming it; with none, nothing is added. The Theme tab and
 * what is sent read one pick per artifact from the same source
 * (`systemChoiceSource`), so what the picker shows is what the agent receives.
 */

import type { DesignSystemRecord } from '@openartifactsai/design-core';
import { DS_FOLDER_PATTERN, type SystemChoice, type SystemChoiceMemory } from '@openartifactsai/editor-kit';
import { fenceUntrusted } from '@openartifactsai/runtime';
import type { InstalledSystem } from './design-systems.ts';

/** The picker's value for no pick: every installed system applies. */
export const DEFAULT_CHOICE = 'default';
/** The picker's value for No design system. */
export const NO_SYSTEM_CHOICE = 'none';
const SYSTEM_PREFIX = 'ds:';

/** The picker's value of a choice. */
export function choiceValue(choice: SystemChoice | null): string {
  if (!choice) return DEFAULT_CHOICE;
  return choice.kind === 'none' ? NO_SYSTEM_CHOICE : `${SYSTEM_PREFIX}${choice.namespace}`;
}

/** The choice of a picked value (`null`: the default). */
export function choiceFromValue(value: string): SystemChoice | null {
  if (value === NO_SYSTEM_CHOICE) return { kind: 'none' };
  if (value.startsWith(SYSTEM_PREFIX)) {
    const namespace = value.slice(SYSTEM_PREFIX.length);
    if (DS_FOLDER_PATTERN.test(namespace)) return { kind: 'system', namespace };
  }
  return null;
}

/** Every namespace the canvas installs: the copies that read and those that failed to (so a copy being fixed keeps its pick). */
export function installedNamespaces(systems: readonly InstalledSystem[], missing: readonly string[]): string[] {
  return [...new Set([...systems.map((system) => system.namespace), ...missing])];
}

/**
 * Reconciles live `canvas.json` records against the last completed token read
 * so the picker and `sendToAgent` never keep a removed system or a stale name
 * while `tokens.json` reloads asynchronously.
 */
export function liveSystemList(
  records: readonly DesignSystemRecord[],
  loadedSystems: readonly InstalledSystem[],
  loadedMissing: readonly string[],
): { systems: InstalledSystem[]; missing: string[] } {
  const byNamespace = new Map(loadedSystems.map((system) => [system.namespace, system]));
  const missingSet = new Set(loadedMissing);
  const systems: InstalledSystem[] = [];
  const missing: string[] = [];
  for (const record of records) {
    const cached = byNamespace.get(record.namespace);
    const version = typeof record.version === 'string' ? record.version : null;
    const artifact = typeof record.artifact === 'string' ? record.artifact : '';
    const copiedAt = typeof record.copiedAt === 'string' ? record.copiedAt : '';
    if (cached && !missingSet.has(record.namespace)) {
      const sameCopy = cached.version === version && cached.artifact === artifact && cached.copiedAt === copiedAt;
      if (record.title || sameCopy) {
        const title = record.title || cached.title;
        systems.push(title === cached.title && sameCopy ? cached : { ...cached, title, version, artifact, copiedAt });
        continue;
      }
    }
    missing.push(record.namespace);
  }
  return { systems, missing };
}

/** The picker's options: the default, each installed system by its name (a copy that failed to read by its folder), and No design system. */
export function systemChoiceOptions(systems: readonly InstalledSystem[], missing: readonly string[]): { value: string; label: string }[] {
  const named = new Set(systems.map((system) => system.namespace));
  const unread = missing.filter((namespace) => !named.has(namespace));
  const first = 'Default (all installed)';
  const last = 'No design system';
  // How a label reads: case, width and spacing apart, two names that read alike cannot be told apart in the list.
  const reads = (label: string): string => label.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const shown = systems.map((system) => (system.title || system.namespace).trim() || system.namespace);
  const count = new Map<string, number>();
  for (const label of [first, last, ...shown, ...unread.map((namespace) => `ds/${namespace}`)]) count.set(reads(label), (count.get(reads(label)) ?? 0) + 1);
  return [
    { value: DEFAULT_CHOICE, label: first },
    // A name another option also shows gains its folder, the one thing that tells the copies apart.
    ...systems.map((system, i) => ({ value: `${SYSTEM_PREFIX}${system.namespace}`, label: (count.get(reads(shown[i]!)) ?? 0) > 1 ? `${shown[i]} (ds/${system.namespace})` : shown[i]! })),
    ...unread.map((namespace) => ({ value: `${SYSTEM_PREFIX}${namespace}`, label: `ds/${namespace}` })),
    { value: NO_SYSTEM_CHOICE, label: last },
  ];
}

/**
 * What a choice adds to a message for the agent: nothing without a choice, or
 * when no system is installed (the picker is not shown then); otherwise one
 * line naming the system by its folder, which the agent can resolve, followed
 * by its name fenced as artifact text, or a line saying none.
 */
export function preferredSystemParts(choice: SystemChoice | null, systems: readonly InstalledSystem[], missing: readonly string[]): string[] {
  const installed = installedNamespaces(systems, missing);
  if (!choice || installed.length === 0) return [];
  if (choice.kind === 'none') return ['Preferred design system: none (the viewer picked No design system in the Theme tab).'];
  if (!installed.includes(choice.namespace)) return [];
  const folder = `project/ds/${choice.namespace}/`;
  const title = systems.find((system) => system.namespace === choice.namespace)?.title;
  if (!title) return [`Preferred design system: ${folder} (the viewer picked it in the Theme tab).`];
  return [`Preferred design system: ${folder} (the viewer picked it in the Theme tab; its name follows).`, fenceUntrusted(title, { label: 'design system name', maxLength: 120 })];
}

/** The pick of one artifact as the Theme tab shows it. `unsaved`: the browser refused to keep the last pick. */
export interface SystemChoiceState {
  choice: SystemChoice | null;
  unsaved: boolean;
}

/** One source of each artifact's pick, read by the Theme tab and by what is sent to the agent. */
export interface SystemChoiceSource {
  /** The pick, checked against `installed` (see `SystemChoiceMemory.read`); listeners hear of any change. */
  current(artifactId: string, installed: readonly string[]): SystemChoice | null;
  /** Makes `choice` the pick. `false`: kept for this page only (the browser refused to store it). */
  pick(artifactId: string, installed: readonly string[], choice: SystemChoice | null): boolean;
  /** Adopts a newer external storage change (e.g. from another tab's `storage` event). */
  sync(artifactId: string, installed: readonly string[]): SystemChoice | null;
  /** What the Theme tab shows for `artifactId`: the pick last read or made. */
  getState(artifactId: string): SystemChoiceState;
  subscribe(listener: () => void): () => void;
}

const NO_PICK: SystemChoiceState = { choice: null, unsaved: false };

/** A source holding one memory per artifact (`memoryFor`, e.g. `systemChoiceMemory`). */
export function systemChoiceSource(memoryFor: (artifactId: string) => SystemChoiceMemory): SystemChoiceSource {
  const memories = new Map<string, SystemChoiceMemory>();
  const states = new Map<string, SystemChoiceState>();
  const listeners = new Set<() => void>();
  const memory = (artifactId: string): SystemChoiceMemory => {
    let found = memories.get(artifactId);
    if (!found) memories.set(artifactId, (found = memoryFor(artifactId)));
    return found;
  };
  const getState = (artifactId: string): SystemChoiceState => states.get(artifactId) ?? NO_PICK;
  const publish = (artifactId: string, choice: SystemChoice | null, unsaved: boolean): void => {
    const before = getState(artifactId);
    if (before.unsaved === unsaved && choiceValue(before.choice) === choiceValue(choice)) return;
    states.set(artifactId, { choice, unsaved });
    for (const listener of listeners) listener();
  };
  return {
    current(artifactId, installed) {
      const before = getState(artifactId);
      const choice = memory(artifactId).read(installed);
      const unsaved = before.unsaved && choiceValue(before.choice) === choiceValue(choice);
      publish(artifactId, choice, unsaved);
      return choice;
    },
    pick(artifactId, installed, choice) {
      const saved = memory(artifactId).write(choice);
      publish(artifactId, memory(artifactId).read(installed), !saved);
      return saved;
    },
    sync(artifactId, installed) {
      const target = memory(artifactId);
      target.sync?.();
      const choice = target.read(installed);
      publish(artifactId, choice, false);
      return choice;
    },
    getState,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
