/**
 * How `site.test.ts` runs a test file in a child process (`node --test`), and what it makes of the result (#321).
 *
 * A file that passed every test but did not exit is a failure like any other, and it says so: how many tests passed
 * before the limit, whether one was still running (`child-suite-reporter.ts`), and what was still open in the file's process (`site-app-hooks.ts` reports the kinds of Node's
 * active resources once the file has run for {@link OPEN_REPORT_ENV} ms). A hang is never taken for a pass.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { TEST_MARK } from './child-suite-reporter.ts';

// `--test-reporter` takes a URL: a Windows path is not one.
const testReporter = new URL('./child-suite-reporter.ts', import.meta.url).href;

/** The variable that sets when the file's process reports what is open, in ms (90 s by default; a test shortens it). */
export const OPEN_REPORT_ENV = 'OA_TEST_OPEN_REPORT_MS';
/** What starts that report (the runner relays it as a TAP comment, `# \# open-artifacts-open: …`). */
export const OPEN_REPORT_MARK = 'open-artifacts-open:';
/** When the file's process reports, by default: short of {@link SUITE_LIMIT_MS}. */
export const OPEN_REPORT_MS = 90_000;
/** How long a file may run. */
export const SUITE_LIMIT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const KILL_GRACE_MS = 250;
const CLOSE_GRACE_MS = 2_000;
const TASKKILL_TIMEOUT_MS = 5_000;

/** `Timeout=2 PipeWrap=1`: each kind of active resource and how many there are; the kinds only, no detail. */
export function openResources(kinds: readonly string[] = process.getActiveResourcesInfo()): string {
  const counts = new Map<string, number>();
  for (const kind of kinds) {
    const name = kind.replace(/[^\w.-]/g, '_').slice(0, 40) || '_';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].slice(0, 20).map(([kind, n]) => `${kind}=${n}`).join(' ') || 'none';
}

/** What a run of a test file came to. */
export interface SuiteRun {
  /** The exit code, or null when the process did not exit by itself. */
  status: number | null;
  signal: NodeJS.Signals | null;
  /** It was stopped at the limit. */
  timedOut: boolean;
  /** The limit it ran under, in ms. */
  limitMs: number;
  /** stdout then stderr. */
  output: string;
}

export interface RunOptions {
  /** `--import` URLs. */
  imports?: string[];
  /** Test names skipped, as `--test-skip-pattern` takes them. */
  skip?: string[];
  cwd?: string;
  limitMs?: number;
  /** Added to the environment. */
  env?: Record<string, string>;
}

/** Injectable dependencies for {@link killOwnedProcessTree} unit tests. */
export interface KillTreeDeps {
  platform?: NodeJS.Platform;
  exited?: boolean;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  execTaskkill?: (pid: number) => boolean;
  fallbackKill?: (signal: NodeJS.Signals) => void;
}

/**
 * Kills an owned spawned child process and its descendants:
 * - On Windows, runs `taskkill /T /F /PID <pid>` only while the child handle is still live (`!exited`), falling back
 *   to `fallbackKill('SIGKILL')` if `taskkill` fails or is unavailable.
 * - On POSIX, signals the detached process group (`-pid`), ignoring `ESRCH`, and only falls back to signaling `pid`
 *   when `!exited` and the group signal failed with a non-`ESRCH` error.
 */
export function killOwnedProcessTree(pid: number | undefined, signal: NodeJS.Signals = 'SIGTERM', deps: KillTreeDeps = {}): void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
  const platform = deps.platform ?? process.platform;
  const exited = deps.exited ?? false;
  if (platform === 'win32') {
    if (exited) return;
    const runTaskkill = deps.execTaskkill ?? ((targetPid: number): boolean => {
      try {
        const result = spawnSync('taskkill', ['/T', '/F', '/PID', String(targetPid)], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: TASKKILL_TIMEOUT_MS,
        });
        return !result.error && result.status === 0;
      } catch {
        return false;
      }
    });
    if (!runTaskkill(pid)) {
      try {
        deps.fallbackKill?.('SIGKILL');
      } catch {
        // already gone
      }
    }
    return;
  }
  const kill = deps.kill ?? ((targetPid: number, sig: NodeJS.Signals) => { process.kill(targetPid, sig); });
  try {
    kill(-pid, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ESRCH' || exited) return;
    try {
      kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

function isGroupAlive(pid: number | undefined): boolean {
  if (process.platform === 'win32' || typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== 'ESRCH';
  }
}

const activeChildren = new Map<number, { child: ChildProcess; exited: boolean }>();
let exitHookInstalled = false;

function trackChild(child: ChildProcess): { exited: boolean } {
  const entry = { child, exited: false };
  const pid = child.pid;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return entry;
  activeChildren.set(pid, entry);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => {
      for (const [id, active] of activeChildren) {
        if (process.platform === 'win32') {
          if (!active.exited) {
            try {
              active.child.kill('SIGKILL');
            } catch {
              // already gone
            }
          }
        } else {
          killOwnedProcessTree(id, 'SIGKILL', { exited: active.exited });
        }
      }
    });
  }
  return entry;
}

/** Runs `file` with `node --test` (TAP), without the parent's test context, cleaning up its process tree on timeout. */
export function runSuite(file: string, options: RunOptions = {}): Promise<SuiteRun> {
  const limitMs = options.limitMs ?? SUITE_LIMIT_MS;
  const args = [...(options.imports ?? []).flatMap((url) => ['--import', url]), '--test', '--test-reporter=tap', '--test-reporter-destination=stdout', `--test-reporter=${testReporter}`, '--test-reporter-destination=stderr', ...(options.skip ?? []).map((name) => `--test-skip-pattern=^${name}$`), file];
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;

  return new Promise<SuiteRun>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, args, {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        env: { ...env, ...options.env },
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new Error(`The test file ${file} could not be run (${(error as NodeJS.ErrnoException).code ?? 'error'}).`));
      return;
    }

    const pid = child.pid;
    const entry = trackChild(child);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let timedOut = false;
    let settled = false;
    let closed = false;
    let sentKill = false;
    let failure: Error | null = null;
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      if (limitTimer) clearTimeout(limitTimer);
      if (killTimer) clearTimeout(killTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (closeTimer) clearTimeout(closeTimer);
      limitTimer = undefined;
      killTimer = undefined;
      pollTimer = undefined;
      closeTimer = undefined;
    };

    const untrack = (): void => {
      if (typeof pid === 'number') activeChildren.delete(pid);
    };

    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      untrack();
      if (failure) {
        reject(failure);
        return;
      }
      resolve({
        status: exitCode,
        signal: exitSignal,
        timedOut,
        limitMs,
        output: `${Buffer.concat(stdoutChunks).toString('utf8')}\n${Buffer.concat(stderrChunks).toString('utf8')}`,
      });
    };

    const fallbackKill = (sig: NodeJS.Signals): void => {
      if (!entry.exited) child.kill(sig);
    };

    const stopTree = (sig: NodeJS.Signals): void => {
      killOwnedProcessTree(pid, sig, { exited: entry.exited, fallbackKill });
    };

    const maybeFinishAfterClose = (): void => {
      if (!closed || settled) return;
      if (!sentKill || process.platform === 'win32' || !isGroupAlive(pid)) {
        finish();
        return;
      }
      // On POSIX, the direct child closed stdio after SIGTERM, but a descendant with ignored stdio is still alive in the group.
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          if (!isGroupAlive(pid)) finish();
        }, 15);
      }
    };

    const triggerStop = (isTimeout: boolean, error?: Error): void => {
      if (settled || sentKill) return;
      sentKill = true;
      if (isTimeout) timedOut = true;
      if (error) failure = error;
      if (limitTimer) {
        clearTimeout(limitTimer);
        limitTimer = undefined;
      }
      if (process.platform === 'win32') {
        stopTree('SIGKILL');
        closeTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish();
        }, CLOSE_GRACE_MS);
        return;
      }
      stopTree('SIGTERM');
      killTimer = setTimeout(() => {
        if (settled) return;
        if (isGroupAlive(pid)) stopTree('SIGKILL');
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = undefined;
        }
        let checks = 0;
        pollTimer = setInterval(() => {
          checks++;
          if (!isGroupAlive(pid) || checks >= 40) {
            child.stdout?.destroy();
            child.stderr?.destroy();
            finish();
          }
        }, 15);
      }, KILL_GRACE_MS);

      closeTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish();
      }, KILL_GRACE_MS + CLOSE_GRACE_MS);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled || failure) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        triggerStop(false, new Error(`The test file ${file} could not be run (ENOBUFS).`));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled || failure) return;
      stderrBytes += chunk.byteLength;
      if (stderrBytes > MAX_OUTPUT_BYTES) {
        triggerStop(false, new Error(`The test file ${file} could not be run (ENOBUFS).`));
        return;
      }
      stderrChunks.push(chunk);
    });

    child.once('error', (error) => {
      entry.exited = true;
      if (!failure) failure = new Error(`The test file ${file} could not be run (${(error as NodeJS.ErrnoException).code ?? 'error'}).`);
      finish();
    });

    child.once('exit', (code, sig) => {
      entry.exited = true;
      exitCode = code;
      exitSignal = sig;
    });

    child.once('close', (code, sig) => {
      entry.exited = true;
      closed = true;
      if (exitCode === null) exitCode = code;
      if (exitSignal === null) exitSignal = sig;
      maybeFinishAfterClose();
    });

    limitTimer = setTimeout(() => triggerStop(true), limitMs);
  });
}

/** The TAP's top-level results: the trailer's counts when there is one, and the `ok` / `not ok` lines in any case. */
export function tapCounts(output: string): { pass: number | null; fail: number | null; ok: number; notOk: number } {
  const trailer = (name: string): number | null => {
    const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output);
    return match ? Number(match[1]) : null;
  };
  return { pass: trailer('pass'), fail: trailer('fail'), ok: (output.match(/^ok \d+ /gm) ?? []).length, notOk: (output.match(/^not ok \d+ /gm) ?? []).length };
}

/**
 * How many tests the file started and did not finish: by `child-suite-reporter.ts`'s lines, or by the TAP, where a
 * test that has subtests is announced (`# Subtest: …`) before its result; whichever shows more.
 */
export function unfinishedTests(output: string): number {
  const marked = (word: string): number => (output.match(new RegExp(`^${TEST_MARK} ${word}$`, 'gm')) ?? []).length;
  const announced = (output.match(/^ *# Subtest: /gm) ?? []).length;
  const results = (output.match(/^ *(?:not )?ok \d+ /gm) ?? []).length;
  return Math.max(marked('started') - marked('finished'), announced - results, 0);
}

/** The last report of what was open, as the file's process gave it (`Timeout=2 PipeWrap=1`), or null. */
export function openReport(output: string): string | null {
  const lines = [...output.matchAll(new RegExp(`${OPEN_REPORT_MARK} ([\\w.=\\- ]{1,600})$`, 'gm'))];
  return lines.length ? lines[lines.length - 1]![1]!.trim() : null;
}

/**
 * Null when the run is a pass (it exited with 0, its TAP trailer says no test failed and at least `least` passed);
 * otherwise what went wrong, in a sentence or two, then the end of the output.
 */
export function suiteProblem(run: SuiteRun, least: number): string | null {
  const counts = tapCounts(run.output);
  // The reporter's lines say nothing a person needs, and would push the TAP's last lines out of the tail.
  const shown = run.output.replace(new RegExp(`^${TEST_MARK} \\w+\\n?`, 'gm'), '');
  const tail = `\n--- the end of its output:\n${shown.slice(-3000)}`;
  if (run.timedOut || run.status === null) {
    const seconds = Math.round(run.limitMs / 1000);
    const stopped = run.timedOut ? `did not exit within ${seconds} s and was stopped` : `was ended by ${run.signal ?? 'a signal'}`;
    const open = openReport(run.output);
    const what = open ? ` Still open in its process when it reported: ${open}.` : ' Its process gave no report of what was open (it reports after its own delay, short of the limit).';
    if (counts.notOk === 0 && counts.ok > 0) {
      const why = unfinishedTests(run.output) > 0 ? 'it was still running a test, or something it left open kept it alive' : 'something it left open kept it alive';
      return `The test file passed all ${counts.ok} of its tests that finished, then ${stopped}: ${why}.${what}${tail}`;
    }
    return `The test file ${stopped}, with ${counts.ok} test(s) passed and ${counts.notOk} failed before that.${what}${tail}`;
  }
  if (counts.fail === null || counts.pass === null) return `The test file exited with ${run.status} but its TAP has no trailer (# pass, # fail).${tail}`;
  if (counts.fail !== 0) return `${counts.fail} test(s) failed.${tail}`;
  if (run.status !== 0) return `No test failed, but the test file exited with ${run.status}.${tail}`;
  if (counts.pass < least) return `Only ${counts.pass} test(s) passed, fewer than the ${least} expected.${tail}`;
  return null;
}
