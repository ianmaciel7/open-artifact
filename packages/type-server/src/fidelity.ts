/** Bounded, opt-in preflight over the proposed project revision. No scripts are run. */
import { checkFidelityContract, fidelityPaths, FIDELITY_FILE, parseFidelityContract, type FidelityFinding } from '@openartifactsai/design-core';

const CONTRACT = 'project/' + FIDELITY_FILE;
const MAX_TEXT = 1024 * 1024;
const utf8Encoder = new TextEncoder();
const utf8Bytes = (text: string): number => utf8Encoder.encode(text).byteLength;
const hasEnforceOnWrite = (text: string | undefined): boolean => {
  if (text === undefined) return false;
  try {
    const raw: unknown = JSON.parse(text);
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).enforceOnWrite === true;
  } catch {
    return false;
  }
};
export type FidelityRead = (path: string) => Promise<string | undefined>;
export async function fidelityPreflight(read: FidelityRead, writes: ReadonlyMap<string, Uint8Array | null>): Promise<FidelityFinding[] | null> {
  if (![...writes.keys()].some(p => p === CONTRACT || p === 'project/canvas.json' || (p.startsWith('project/') && p.endsWith('.dc.html')))) return null;
  const old = await read(CONTRACT);
  const hasContractWrite = writes.has(CONTRACT);
  const bytes = writes.get(CONTRACT);
  const next = hasContractWrite ? bytes === null || bytes === undefined ? undefined : new TextDecoder().decode(bytes) : old;
  const contractSize = hasContractWrite
    ? bytes === null || bytes === undefined ? 0 : bytes.byteLength
    : old === undefined ? 0 : utf8Bytes(old);
  const enabled = (text: string | undefined): boolean => {
    if (text === undefined) return false;
    try { return parseFidelityContract(text).enforceOnWrite; } catch { return false; }
  };
  const oldEnabled = enabled(old);
  const nextEnabled = enabled(next);
  if (contractSize > MAX_TEXT && (oldEnabled || nextEnabled || hasEnforceOnWrite(next))) {
    return [{ file: FIDELITY_FILE, level: 'error', message: 'FID-003: input exceeds bounded size limits.' }];
  }
  if (!oldEnabled && !nextEnabled) return null;
  // An explicit, standalone opt-out is allowed; don't accidentally disable a gate in a mixed edit.
  if (next === undefined || !nextEnabled) {
    if (writes.size === 1 && hasContractWrite) return null;
    return [{ file: FIDELITY_FILE, level: 'error', message: 'FID-003: disable enforcement separately from content changes.' }];
  }
  const contract = parseFidelityContract(next);
  const files = new Map<string, string>([[FIDELITY_FILE, next]]);
  let total = contractSize;
  for (const inner of fidelityPaths(contract)) {
    const path = 'project/' + inner;
    const hasWrite = writes.has(path);
    const value = writes.get(path);
    const text = hasWrite ? value === null || value === undefined ? undefined : new TextDecoder().decode(value) : await read(path);
    if (text === undefined) continue;
    const size = hasWrite && value !== null && value !== undefined ? value.byteLength : utf8Bytes(text);
    total += size;
    if (size > MAX_TEXT || total > 16 * MAX_TEXT) return [{ file: inner, level: 'error', message: 'FID-003: input exceeds bounded size limits.' }];
    files.set(inner, text);
  }
  return checkFidelityContract(files);
}
