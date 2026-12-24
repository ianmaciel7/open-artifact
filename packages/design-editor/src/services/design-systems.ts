/**
 * Installed design systems, loaded and kept current (the pure reading is in
 * `lib/design-systems.ts`).
 *
 * `useDesignSystems` holds what every installed system offers. The Theme
 * tab lists them; the properties panel's color fields offer their colors as
 * swatches ({@link useSystemSwatches}) and its Text style menu their type
 * styles ({@link useSystemTextStyles}). Shared pickers plug in through the
 * same two hooks.
 *
 * Tokens are re-read when `designSystems` in canvas.json changes or when a
 * `tokens.json` under `project/ds/` changes.
 */

import { useMemo, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { createSystemsLoader, systemChoiceMemory, type SystemChoice } from '@openartifactsai/editor-kit';
import type { DesignSystemRecord } from '@openartifactsai/design-core';
import { useDocument } from '../state/document.ts';
import { DS_DIR, conflictingTokens, installedRecords, swatchValue, systemFromTokens, type InstalledSystem, type SystemColor, type SystemTextStyle } from '../lib/design-systems.ts';
import { installedNamespaces, systemChoiceSource, type SystemChoiceState } from '../lib/system-choice.ts';
import { session } from './session.ts';

export * from '../lib/design-systems.ts';

interface DesignSystemsState {
  systems: InstalledSystem[];
  /** Records listed in canvas.json whose copy could not be read (no tokens.json, or not JSON). */
  missing: string[];
  loaded: boolean;
}

/** The installed systems, as last read. */
export const useDesignSystems = create<DesignSystemsState>()(() => ({ systems: [], missing: [], loaded: false }));

/** A color a field can offer: the swatch's label, what it writes and what it shows. */
export interface Swatch {
  label: string;
  group: string;
  /** What picking it writes (`var(--token, literal)`, or the literal for a token another system declares differently). */
  value: string;
  /** The literal color drawn on the swatch. */
  color: string;
  token: string;
}

/** Swatches of every installed system's colors, grouped by system. */
export function swatchesOf(systems: readonly InstalledSystem[]): Swatch[] {
  const conflicting = conflictingTokens(systems);
  return systems.flatMap((system) => system.colors.map((color: SystemColor) => ({ label: color.name, group: system.title, value: swatchValue(color, conflicting), color: color.value, token: color.name })));
}

/** The installed systems' colors as swatches (for color fields and pickers). */
export function useSystemSwatches(): Swatch[] {
  const systems = useDesignSystems((s) => s.systems);
  return useMemo(() => swatchesOf(systems), [systems]);
}

/** The installed systems' type styles (for Text style menus). */
export function useSystemTextStyles(): SystemTextStyle[] {
  const systems = useDesignSystems((s) => s.systems);
  return useMemo(() => systems.flatMap((system) => system.styles), [systems]);
}

/* -------------------------------------------------------------------------- */
/* Loading                                                                     */
/* -------------------------------------------------------------------------- */

const loader = createSystemsLoader<DesignSystemRecord, InstalledSystem>({
  artifact: () => session().artifact,
  records: () => installedRecords(useDocument.getState().canvas.designSystems),
  subscribe: (listener) => useDocument.subscribe(listener),
  read: systemFromTokens,
  loaded: ({ systems, missing }) => useDesignSystems.setState({ systems, missing, loaded: true }),
});

/** Loads the installed systems and keeps them current (`createSystemsLoader`, `@openartifactsai/editor-kit`). Call once the canvas is loaded. */
export function startDesignSystems(): void {
  loader.start();
}

/** The address of an installed copy's README (shown read-only in the Theme tab). */
export const readmePath = (namespace: string): string => `${DS_DIR}${namespace}/README.md`;

/* -------------------------------------------------------------------------- */
/* The design system picked for the agent (#60)                                */
/* -------------------------------------------------------------------------- */

// One pick per artifact, shared by the Theme tab and what is sent to the agent: storage only tries to keep it.
const choices = systemChoiceSource((artifactId) => systemChoiceMemory(artifactId));

const installedNow = (): string[] => {
  const { systems, missing } = useDesignSystems.getState();
  return installedNamespaces(systems, missing);
};

/**
 * This artifact's pick, checked against the systems installed now (a pick
 * whose system is no longer installed is dropped). `null`: no pick, or the
 * systems are not read yet (nothing is dropped before they are). The Theme tab
 * is told of any change, so it shows what this returns.
 */
export function currentSystemChoice(): SystemChoice | null {
  if (!useDesignSystems.getState().loaded) return null;
  return choices.current(session().artifact.id, installedNow());
}

/** Picks `choice` for this artifact. `false`: kept until the page closes only (the browser refused to store it). */
export function pickSystemChoice(choice: SystemChoice | null): boolean {
  return choices.pick(session().artifact.id, installedNow(), choice);
}

/** The pick the Theme tab shows for this artifact (the one last read or made). */
export function useSystemChoice(): SystemChoiceState {
  const artifactId = session().artifact.id;
  return useSyncExternalStore(choices.subscribe, () => choices.getState(artifactId));
}
