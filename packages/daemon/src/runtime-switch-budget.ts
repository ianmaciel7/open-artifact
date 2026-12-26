/** A conservative per-home runtime-switch reservation. A missed attempt stays spent until the next slot. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SLOT_MS = 30 * 60_000;

/**
 * One reservation in each fixed 30-minute wall-clock slot. Reserving
 * before the handoff keeps the count across ordinary process restarts.
 * The exclusive directory creation arbitrates cooperating processes.
 * An unavailable filesystem or invalid clock refuses the attempt.
 */
export function reserveRuntimeSwitchSlot(home: string, now = Date.now()): boolean {
  if (!Number.isSafeInteger(now) || now < 0) return false;
  const root = join(home, 'runtime-switch-slots');
  const slot = Math.floor(now / SLOT_MS);
  try {
    mkdirSync(root, { recursive: true });
    mkdirSync(join(root, String(slot)));
    return true;
  } catch {
    return false;
  }
}
