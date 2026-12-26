import { TEST_HOME } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { RuntimeManager, type RuntimeManagerOptions } from '../src/runtime.ts';
import { makeRuntime } from './runtime-fixtures.ts';
import { runtimeSwitchReservation } from '../src/runtime-switch-budget.ts';

const SLOT = 30 * 60_000;
const now = 1000 * SLOT;
const root = join(TEST_HOME, 'runtime-switch-slots');
beforeEach(() => {
  for (const name of ['runtime', 'runtimes.json', 'settings.json', 'runtime-switch-slots']) rmSync(join(TEST_HOME, name), {recursive:true, force:true});
  makeRuntime(join(TEST_HOME, 'runtime', '2.0.0'), '2.0.0');
});
function fixture(options: Partial<RuntimeManagerOptions> = {}) {
  const switches: string[] = [], logs: string[] = [];
  const manager = new RuntimeManager({version:'1.0.0', idle:()=>true, connected:()=>[], broadcast:()=>undefined,
    log:line=>logs.push(line), switchTo:c=>switches.push(c.version), ...options});
  return {manager, switches, logs};
}
const enabled = {switchBudget:'fixed-30m-review'} as const;
test('default unchanged: no accounting writes and successive eligible managers may hand off', () => {
  const first = fixture(), second = fixture();
  assert.equal(first.manager.maybeSwitch(now), true);
  assert.equal(second.manager.maybeSwitch(now), true);
  assert.deepEqual(first.switches, ['2.0.0']);
  assert.deepEqual(second.switches, ['2.0.0']);
  assert.equal(existsSync(root), false);
});
test('explicit opt-in: same slot defers and logs once, next slot can switch', () => {
  const first = fixture(enabled), second = fixture(enabled);
  assert.equal(first.manager.maybeSwitch(now), true);
  first.manager.close();
  assert.equal(second.manager.maybeSwitch(now), false);
  assert.equal(second.manager.maybeSwitch(now+1), false);
  assert.equal(second.logs.filter(x=>x.includes('slot-spent')).length, 1);
  assert.deepEqual(second.switches, []);
  assert.equal(second.manager.maybeSwitch(now+SLOT), true);
  assert.deepEqual(second.switches, ['2.0.0']);
});
test('busy manager never consumes, deterministic clock passed to reservation', () => {
  let idle = false;
  const x = fixture({...enabled, idle:()=>idle});
  assert.equal(x.manager.maybeSwitch(now), false);
  assert.equal(existsSync(root),false);
  idle = true;
  assert.equal(x.manager.maybeSwitch(now),true);
  assert.deepEqual(readdirSync(root), ['1000']);
});
test('unavailable ledger appears as typed reason, no synthetic handoff', () => {
  writeFileSync(root,'fixture');
  const x = fixture(enabled);
  assert.equal(x.manager.maybeSwitch(now),false);
  assert.equal(x.logs.filter(s=>s.includes('ledger-unavailable')).length,1);
  assert.deepEqual(x.switches,[]);
});
test('invalid clock refuses visibly, no accounting writes', () => {
  const x = fixture(enabled);
  assert.equal(x.manager.maybeSwitch(NaN),false);
  assert.equal(x.logs.filter(s=>s.includes('invalid-clock')).length,1);
  assert.equal(existsSync(root),false);
});
test('retention ceiling retains old markers and refuses new attempts until review', () => {
  mkdirSync(root);
  for(let i=0;i<1440;i++) mkdirSync(join(root,String(i)));
  const x = fixture(enabled);
  assert.equal(x.manager.maybeSwitch(1440*SLOT),false);
  assert.equal(x.logs.filter(s=>s.includes('review-required')).length,1);
  assert.deepEqual(x.switches,[]);
  assert.equal(readdirSync(root).length,1440);
  assert.deepEqual(runtimeSwitchReservation(TEST_HOME,0),{allowed:false,reason:'slot-spent'});
});
test('interrupted reservation lock or unexpected entry refuses without automatic removal', () => {
  mkdirSync(root); mkdirSync(join(root,'.reservation-lock'));
  assert.deepEqual(runtimeSwitchReservation(TEST_HOME, now),{allowed:false,reason:'ledger-unavailable'});
  assert.equal(existsSync(join(root,'.reservation-lock')),true);
  rmSync(join(root,'.reservation-lock'),{recursive:true});
  writeFileSync(join(root,'unexpected'),'fixture');
  assert.deepEqual(runtimeSwitchReservation(TEST_HOME,now),{allowed:false,reason:'review-required'});
  assert.equal(existsSync(join(root,'unexpected')),true);
});
