/** Optional conservative per-home runtime-switch reservation. */
import { mkdirSync, readdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

const SLOT_MS = 30 * 60_000;
// Proposed ceiling only: retain all spent slots, never reclaim automatically.
// At capacity or interrupted lock, require an explicit reviewed recovery policy.
const MAX_SLOTS = 1440;

export type SwitchBudgetDecision =
  | { allowed: true }
  | { allowed: false; reason: 'invalid-clock' | 'slot-spent' | 'ledger-unavailable' | 'review-required' };

/** No marker removal or automatic recovery; retain conservative accounting on ambiguity. */
export function runtimeSwitchReservation(home: string, now = Date.now()): SwitchBudgetDecision {
  if (!Number.isSafeInteger(now) || now < 0) return { allowed: false, reason: 'invalid-clock' };
  const root = join(home, 'runtime-switch-slots');
  const lock = join(root, '.reservation-lock');
  const slot = String(Math.floor(now / SLOT_MS));
  try {
    mkdirSync(root, { recursive: true });
    mkdirSync(lock);
  } catch {
    return { allowed: false, reason: 'ledger-unavailable' };
  }
  let decision: SwitchBudgetDecision = { allowed: false, reason: 'ledger-unavailable' };
  try {
    const slots = readdirSync(root, { withFileTypes: true }).filter(e => e.name !== '.reservation-lock');
    if (slots.some(e => !e.isDirectory() || !/^(0|[1-9][0-9]*)$/.test(e.name))) {
      decision = { allowed: false, reason: 'review-required' };
    } else if (slots.some(e => e.name === slot)) {
      decision = { allowed: false, reason: 'slot-spent' };
    } else if (slots.length >= MAX_SLOTS) {
      decision = { allowed: false, reason: 'review-required' };
    } else {
      mkdirSync(join(root, slot));
      decision = { allowed: true };
    }
  } catch {
    // Keep any committed marker; no handoff on ambiguous I/O.
  } finally {
    try { rmdirSync(lock); }
    catch { decision = { allowed: false, reason: 'ledger-unavailable' }; }
  }
  return decision;
}

/** Existing low-level fixture compatibility. */
export function reserveRuntimeSwitchSlot(home: string, now = Date.now()): boolean {
  return runtimeSwitchReservation(home, now).allowed;
}
