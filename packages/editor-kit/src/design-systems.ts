/**
 * Loading the design systems an artifact installed (Design, Slides): each
 * copy lives under `project/ds/<folder>/`; its `tokens.json` is read,
 * normalized and handed to the editor, which turns it into what its menus
 * offer. The copies are read again when the installed list changes or a
 * `tokens.json` under `project/ds/` changes; an older read that finishes
 * late is dropped. Each folder is read once, for the first record that
 * names it, and a namespace that is not a folder name is not read at all.
 * Pure (no DOM).
 */

import { installedKey, normalizeTokens, type NormalizedTokens } from '@openartifactsai/design-system-core';
import type { ArtifactCapability } from '@openartifactsai/runtime';

/** Where installed systems live, as an artifact path. */
export const DS_DIR = 'project/ds/';

/** A design system's folder name under {@link DS_DIR} (as the Design and Slides checks require). */
export const DS_FOLDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * The records the loader reads: one per folder (the first that names it, so
 * a duplicated record does not offer the same system twice) and only those
 * whose namespace is a folder name (never `''` or a path like `../x`).
 */
export function recordsToRead<R extends InstalledRecord>(records: readonly R[]): R[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    if (typeof record.namespace !== 'string' || !DS_FOLDER_PATTERN.test(record.namespace) || seen.has(record.namespace)) return false;
    seen.add(record.namespace);
    return true;
  });
}

/** An installed copy as an artifact's index records it. */
export interface InstalledRecord {
  namespace: string;
  version?: string | null;
  copiedAt: string;
}

/** What one read of every copy found. */
export interface SystemsRead<S> {
  systems: S[];
  /** Namespaces whose copy could not be read (no tokens.json, or not JSON). */
  missing: string[];
}

/** What an editor supplies to {@link createSystemsLoader}. */
export interface SystemsLoaderAdapter<R extends InstalledRecord, S> {
  /** The artifact to read from (`null`: not connected yet, nothing is read). */
  artifact(): ArtifactCapability | null;
  /** The installed records now. */
  records(): readonly R[];
  /** Calls `listener` whenever the editor's document changes (the loader checks whether the records did). */
  subscribe(listener: () => void): unknown;
  /** Reads a copy's normalized tokens into what the editor offers. */
  read(record: R, tokens: NormalizedTokens): S;
  /** Stores a finished read. */
  loaded(result: SystemsRead<S>): void;
}

/** A loader made by {@link createSystemsLoader}. */
export interface SystemsLoader {
  /** Re-reads every copy now. */
  reload(): Promise<void>;
  /** Reads the copies and keeps them current. Later calls do nothing. */
  start(): void;
}

/** The loader of an editor's installed design systems. */
export function createSystemsLoader<R extends InstalledRecord, S>(adapter: SystemsLoaderAdapter<R, S>): SystemsLoader {
  let generation = 0;
  let started = false;

  async function reload(): Promise<void> {
    const artifact = adapter.artifact();
    if (!artifact) return;
    const run = ++generation;
    const records = recordsToRead(adapter.records());
    const results = await Promise.all(
      records.map(async (record) => {
        const text = await artifact.readText(`${DS_DIR}${record.namespace}/tokens.json`).catch(() => null);
        if (text === null) return { record, system: null };
        try {
          return { record, system: adapter.read(record, normalizeTokens(JSON.parse(text)).tokens) };
        } catch {
          // Not JSON: the system offers nothing until it is fixed.
          return { record, system: null };
        }
      }),
    );
    if (run !== generation) return;
    adapter.loaded({
      systems: results.flatMap((r) => (r.system === null ? [] : [r.system])),
      missing: results.flatMap((r) => (r.system === null ? [r.record.namespace] : [])),
    });
  }

  function start(): void {
    const artifact = adapter.artifact();
    if (started || !artifact) return;
    started = true;
    void reload();
    let key = installedKey(adapter.records());
    adapter.subscribe(() => {
      const next = installedKey(adapter.records());
      if (next === key) return;
      key = next;
      void reload();
    });
    artifact.onChange((event) => {
      if (Object.keys(event.changes).some((path) => path.startsWith(DS_DIR) && path.endsWith('/tokens.json'))) void reload();
    });
  }

  return { reload, start };
}

/** A font stack as compared: quotes, spaces and case aside. */
const stackKey = (value: string | undefined): string =>
  (value ?? '')
    .split(',')
    .map((name) => name.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .join(',');

/**
 * Which of the installed styles whose measures a text carries is named (Design, Slides): the only one, or, when
 * several share their measures (two systems with a 40 px heading), the only one in the text's typeface and slant.
 * Where that still leaves none or more than one, none is named: the install order never decides (#69).
 */
export function settleStyleMatch<S extends { readonly declarations: Readonly<Record<string, string | undefined>> }>(
  matches: readonly S[],
  inline: Readonly<Record<string, string | undefined>>,
): S | undefined {
  if (matches.length <= 1) return matches[0];
  const alike = matches.filter(
    (candidate) =>
      stackKey(inline['font-family']) === stackKey(candidate.declarations['font-family']) &&
      (inline['font-style'] ?? 'normal') === (candidate.declarations['font-style'] ?? 'normal'),
  );
  return alike.length === 1 ? alike[0] : undefined;
}
