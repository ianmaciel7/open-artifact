/** Bounded, opt-in preflight over the proposed project revision. No scripts are run. */
import { checkFidelityContract, fidelityPaths, FIDELITY_FILE, parseFidelityContract, type FidelityFinding } from '@openartifactsai/design-core';

const CONTRACT = 'project/' + FIDELITY_FILE;
const MAX_TEXT = 1024 * 1024;
export type FidelityRead = (path: string) => Promise<string | undefined>;
export async function fidelityPreflight(read: FidelityRead, writes: ReadonlyMap<string, Uint8Array | null>): Promise<FidelityFinding[] | null> {
  if (![...writes.keys()].some(p => p === CONTRACT || p === 'project/canvas.json' || (p.startsWith('project/') && p.endsWith('.dc.html')))) return null;
  const old = await read(CONTRACT);
  const bytes = writes.get(CONTRACT);
  const next = writes.has(CONTRACT) ? bytes === null || bytes === undefined ? undefined : new TextDecoder().decode(bytes) : old;
  const enabled = (text: string | undefined): boolean => {
    if (text === undefined) return false;
    try { return parseFidelityContract(text).enforceOnWrite; } catch { return false; }
  };
  if (!enabled(old) && !enabled(next)) return null;
  // An explicit, standalone opt-out is allowed; don't accidentally disable a gate in a mixed edit.
  if (next === undefined || !enabled(next)) {
    if (writes.size === 1 && writes.has(CONTRACT)) return null;
    return [{ file: FIDELITY_FILE, level: 'error', message: 'FID-003: disable enforcement separately from content changes.' }];
  }
  const contract = parseFidelityContract(next);
  const files = new Map<string, string>([[FIDELITY_FILE, next]]);
  let total = next.length;
  for (const inner of fidelityPaths(contract)) {
    const path = 'project/' + inner;
    const value = writes.get(path);
    const text = writes.has(path) ? value === null || value === undefined ? undefined : new TextDecoder().decode(value) : await read(path);
    if (text === undefined) continue;
    total += text.length;
    if (text.length > MAX_TEXT || total > 16 * MAX_TEXT) return [{ file: inner, level: 'error', message: 'FID-003: input exceeds bounded size limits.' }];
    files.set(inner, text);
  }
  return checkFidelityContract(files);
}
