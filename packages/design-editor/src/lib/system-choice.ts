/**
 * The Theme tab's design system picker (#60), pure part. The pick only tells
 * the agent which system to use: the Theme tab still lists every installed
 * system, and the swatches and Text style menus still offer them all.
 *
 * The pick is kept on this device, per artifact (`systemChoiceMemory` in
 * `@openartifactsai/editor-kit`). When there is one, what is sent to the agent
 * gains a line naming it; with none, nothing is added.
 */

import { DS_FOLDER_PATTERN, type SystemChoice } from '@openartifactsai/editor-kit';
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

/** The picker's options: the default, each installed system by its name (a copy that failed to read by its folder), and No design system. */
export function systemChoiceOptions(systems: readonly InstalledSystem[], missing: readonly string[]): { value: string; label: string }[] {
  const named = new Set(systems.map((system) => system.namespace));
  return [
    { value: DEFAULT_CHOICE, label: 'Default (all installed)' },
    ...systems.map((system) => ({ value: `${SYSTEM_PREFIX}${system.namespace}`, label: system.title || system.namespace })),
    ...missing.filter((namespace) => !named.has(namespace)).map((namespace) => ({ value: `${SYSTEM_PREFIX}${namespace}`, label: `ds/${namespace}` })),
    { value: NO_SYSTEM_CHOICE, label: 'No design system' },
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
