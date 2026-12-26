/**
 * Regression and unit tests for `runSuite` and `killOwnedProcessTree` (#321).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { killOwnedProcessTree, runSuite } from './child-suite.ts';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return true;
  }
}

async function waitForPidFile(pidFile: string, timeoutMs = 5_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(pidFile)) {
      const text = readFileSync(pidFile, 'utf8').trim();
      const pid = Number(text);
      if (Number.isInteger(pid) && pid > 0) return pid;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for descendant PID file: ${pidFile}`);
}

async function waitForExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !isAlive(pid);
}

function forceKill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'oa-child-suite-'));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('runSuite kills a descendant process left alive after tests pass on timeout (#321)', async () => {
  await withTempDir(async (dir) => {
    const pidFile = join(dir, 'descendant.pid');
    const fixture = join(dir, 'hung-descendant.test.ts');
    writeFileSync(fixture, [
      `import { spawn } from 'node:child_process';`,
      `import { test } from 'node:test';`,
      `test('passes and spawns a lingering descendant', () => {`,
      `  const code = [`,
      `    "const { writeFileSync } = require('node:fs');",`,
      `    "process.on('SIGTERM', () => {});",`,
      `    "writeFileSync(" + JSON.stringify(${JSON.stringify(pidFile)}) + ", String(process.pid));",`,
      `    "setInterval(() => {}, 1000);",`,
      `  ].join('\\n');`,
      `  spawn(process.execPath, ['-e', code], { stdio: 'ignore' });`,
      `});`,
    ].join('\n'), 'utf8');

    const started = Date.now();
    const run = await runSuite(fixture, { cwd: dir, limitMs: 1_500 });
    const elapsed = Date.now() - started;

    const descendantPid = await waitForPidFile(pidFile, 1_000).catch(() => null);
    try {
      assert.equal(run.timedOut, true, run.output);
      assert.ok(descendantPid !== null, `descendant never wrote its PID file; output:\n${run.output}`);
      const exited = await waitForExit(descendantPid, 1_500);
      assert.equal(exited, true, `descendant PID ${descendantPid} survived timeout cleanup after ${elapsed}ms`);
    } finally {
      if (descendantPid !== null) forceKill(descendantPid);
    }
  });
});

test('runSuite kills a descendant that holds stdout open and returns promptly on timeout (#321)', async () => {
  await withTempDir(async (dir) => {
    const pidFile = join(dir, 'pipe-holder.pid');
    const fixture = join(dir, 'pipe-holder.test.ts');
    writeFileSync(fixture, [
      `import { spawn } from 'node:child_process';`,
      `import { test } from 'node:test';`,
      `test('passes and leaves a descendant holding stdout', () => {`,
      `  const code = [`,
      `    "const { writeFileSync } = require('node:fs');",`,
      `    "writeFileSync(" + JSON.stringify(${JSON.stringify(pidFile)}) + ", String(process.pid));",`,
      `    "setInterval(() => {}, 1000);",`,
      `  ].join('\\n');`,
      `  spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'inherit', 'inherit'] });`,
      `});`,
    ].join('\n'), 'utf8');

    const started = Date.now();
    const run = await runSuite(fixture, { cwd: dir, limitMs: 1_500 });
    const elapsed = Date.now() - started;

    const descendantPid = await waitForPidFile(pidFile, 1_000).catch(() => null);
    try {
      assert.equal(run.timedOut, true, run.output);
      assert.ok(elapsed < 8_000, `runSuite took too long to return after timeout: ${elapsed}ms`);
      assert.ok(descendantPid !== null, `descendant never wrote its PID file; output:\n${run.output}`);
      const exited = await waitForExit(descendantPid, 1_500);
      assert.equal(exited, true, `pipe-holding descendant PID ${descendantPid} survived timeout cleanup`);
    } finally {
      if (descendantPid !== null) forceKill(descendantPid);
    }
  });
});

test('runSuite returns exit 0 and timedOut=false for a normal passing suite', async () => {
  await withTempDir(async (dir) => {
    const fixture = join(dir, 'passing.test.ts');
    writeFileSync(fixture, `import { test } from 'node:test';\ntest('ok', () => {});\n`, 'utf8');
    const run = await runSuite(fixture, { cwd: dir, limitMs: 10_000 });
    assert.equal(run.timedOut, false, run.output);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /# pass 1/);
  });
});

test('runSuite kills a descendant that ignores SIGTERM on output cap overflow (#321)', async () => {
  await withTempDir(async (dir) => {
    const pidFile = join(dir, 'enobufs-descendant.pid');
    const fixture = join(dir, 'enobufs-descendant.test.ts');
    writeFileSync(fixture, [
      `import { spawn } from 'node:child_process';`,
      `import { once } from 'node:events';`,
      `import { existsSync } from 'node:fs';`,
      `import { test } from 'node:test';`,
      `test('spawns a SIGTERM-ignoring descendant then overflows stdout', async () => {`,
      `  const pidFile = ${JSON.stringify(pidFile)};`,
      `  const code = [`,
      `    "const { writeFileSync } = require('node:fs');",`,
      `    "process.on('SIGTERM', () => {});",`,
      `    "writeFileSync(" + JSON.stringify(pidFile) + ", String(process.pid));",`,
      `    "setInterval(() => {}, 1000);",`,
      `  ].join('\\n');`,
      `  spawn(process.execPath, ['-e', code], { stdio: 'ignore' });`,
      `  while (!existsSync(pidFile)) await new Promise((resolve) => setTimeout(resolve, 10));`,
      `  const chunk = Buffer.alloc(1024 * 1024, 0x61);`,
      `  chunk[chunk.byteLength - 1] = 0x0a;`,
      `  process.stdout.on('error', () => {});`,
      `  for (let i = 0; i < 66; i++) {`,
      `    if (!process.stdout.write(chunk)) await once(process.stdout, 'drain');`,
      `  }`,
      `  await new Promise(() => {});`,
      `});`,
    ].join('\n'), 'utf8');

    let caught: unknown;
    try {
      await runSuite(fixture, { cwd: dir, limitMs: 15_000 });
    } catch (error) {
      caught = error;
    }

    const descendantPid = await waitForPidFile(pidFile, 1_000).catch(() => null);
    try {
      assert.ok(caught instanceof Error, 'expected runSuite to reject on output cap overflow');
      assert.match(caught.message, /ENOBUFS/);
      assert.ok(descendantPid !== null, 'descendant never wrote its PID file');
      const exited = await waitForExit(descendantPid, 1_500);
      assert.equal(exited, true, `descendant PID ${descendantPid} survived ENOBUFS cleanup`);
    } finally {
      if (descendantPid !== null) forceKill(descendantPid);
    }
  });
});

test('killOwnedProcessTree invariants across Windows, POSIX, ESRCH, exited PIDs, and invalid PIDs', () => {
  // Deterministic LCG for generated positive PIDs (printed on failure).
  const seed = 321;
  let state = seed;
  const nextPid = (): number => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return 100 + (state % 50_000);
  };

  // Invalid PIDs never invoke kill or taskkill on any platform.
  for (const badPid of [undefined, 0, -0, -1, -42, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      let called = false;
      killOwnedProcessTree(badPid, 'SIGTERM', {
        platform,
        kill: () => { called = true; },
        execTaskkill: () => { called = true; return true; },
        fallbackKill: () => { called = true; },
      });
      assert.equal(called, false, `invalid pid ${String(badPid)} must be ignored on ${platform}`);
    }
  }

  for (let i = 0; i < 20; i++) {
    const pid = nextPid();
    const ctx = `seed=${seed} iter=${i} pid=${pid}`;

    // Windows live: runs taskkill and skips fallback on success.
    const winOk: number[] = [];
    let winFallback = 0;
    killOwnedProcessTree(pid, 'SIGKILL', {
      platform: 'win32',
      exited: false,
      execTaskkill: (target) => { winOk.push(target); return true; },
      fallbackKill: () => { winFallback++; },
    });
    assert.deepEqual(winOk, [pid], ctx);
    assert.equal(winFallback, 0, ctx);

    // Windows live with taskkill failure: falls back to live child handle SIGKILL.
    const winFallbackSignals: NodeJS.Signals[] = [];
    killOwnedProcessTree(pid, 'SIGTERM', {
      platform: 'win32',
      exited: false,
      execTaskkill: () => false,
      fallbackKill: (sig) => { winFallbackSignals.push(sig); },
    });
    assert.deepEqual(winFallbackSignals, ['SIGKILL'], ctx);

    // Windows exited: never invokes taskkill (PID reuse safety).
    let winExitedCalled = false;
    killOwnedProcessTree(pid, 'SIGKILL', {
      platform: 'win32',
      exited: true,
      execTaskkill: () => { winExitedCalled = true; return true; },
      fallbackKill: () => { winExitedCalled = true; },
    });
    assert.equal(winExitedCalled, false, ctx);

    // POSIX: always signals negative process group (-pid) first.
    const posixCalls: Array<[number, NodeJS.Signals]> = [];
    killOwnedProcessTree(pid, 'SIGTERM', {
      platform: 'linux',
      exited: false,
      kill: (target, sig) => { posixCalls.push([target, sig]); },
    });
    assert.deepEqual(posixCalls, [[-pid, 'SIGTERM']], ctx);

    // POSIX ESRCH: swallowed without falling back to positive PID.
    const esrchCalls: number[] = [];
    killOwnedProcessTree(pid, 'SIGTERM', {
      platform: 'darwin',
      exited: false,
      kill: (target) => {
        esrchCalls.push(target);
        const err = new Error('ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      },
    });
    assert.deepEqual(esrchCalls, [-pid], ctx);

    // POSIX non-ESRCH error while live: falls back to direct pid.
    const permCalls: number[] = [];
    killOwnedProcessTree(pid, 'SIGTERM', {
      platform: 'linux',
      exited: false,
      kill: (target) => {
        permCalls.push(target);
        if (target < 0) {
          const err = new Error('EPERM') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
      },
    });
    assert.deepEqual(permCalls, [-pid, pid], ctx);

    // POSIX non-ESRCH error after exit: never falls back to positive pid.
    const exitedPosixCalls: number[] = [];
    killOwnedProcessTree(pid, 'SIGKILL', {
      platform: 'linux',
      exited: true,
      kill: (target) => {
        exitedPosixCalls.push(target);
        const err = new Error('EPERM') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      },
    });
    assert.deepEqual(exitedPosixCalls, [-pid], ctx);
  }
});
