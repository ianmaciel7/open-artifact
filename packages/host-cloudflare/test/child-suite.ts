/**
 * How `site.test.ts` runs a test file in a child process (`node --test`), and what it makes of the result (#321).
 *
 * A file that passed every test but did not exit is a failure like any other, and it says so: how many tests passed
 * before the limit, and what was still open in the file's process (`site-app-hooks.ts` reports the kinds of Node's
 * active resources once the file has run for {@link OPEN_REPORT_ENV} ms). A hang is never taken for a pass.
 */
import { spawnSync } from 'node:child_process';

/** The variable that sets when the file's process reports what is open, in ms (90 s by default; a test shortens it). */
export const OPEN_REPORT_ENV = 'OA_TEST_OPEN_REPORT_MS';
/** What starts that report (the runner relays it as a TAP comment, `# \# open-artifacts-open: …`). */
export const OPEN_REPORT_MARK = 'open-artifacts-open:';
/** When the file's process reports, by default: short of {@link SUITE_LIMIT_MS}. */
export const OPEN_REPORT_MS = 90_000;
/** How long a file may run. */
export const SUITE_LIMIT_MS = 120_000;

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

/** Runs `file` with `node --test` (TAP), without the parent's test context. */
export function runSuite(file: string, options: RunOptions = {}): SuiteRun {
  const limitMs = options.limitMs ?? SUITE_LIMIT_MS;
  const args = [...(options.imports ?? []).flatMap((url) => ['--import', url]), '--test', '--test-reporter=tap', ...(options.skip ?? []).map((name) => `--test-skip-pattern=^${name}$`), file];
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const child = spawnSync(process.execPath, args, { ...(options.cwd ? { cwd: options.cwd } : {}), encoding: 'utf8', env: { ...env, ...options.env }, timeout: limitMs, maxBuffer: 64 * 1024 * 1024 });
  const timedOut = (child.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (child.error && !timedOut) throw new Error(`The test file ${file} could not be run (${(child.error as NodeJS.ErrnoException).code ?? 'error'}).`);
  return { status: child.status, signal: child.signal, timedOut, limitMs, output: `${child.stdout ?? ''}\n${child.stderr ?? ''}` };
}

/** The TAP's top-level results: the trailer's counts when there is one, and the `ok` / `not ok` lines in any case. */
export function tapCounts(output: string): { pass: number | null; fail: number | null; ok: number; notOk: number } {
  const trailer = (name: string): number | null => {
    const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output);
    return match ? Number(match[1]) : null;
  };
  return { pass: trailer('pass'), fail: trailer('fail'), ok: (output.match(/^ok \d+ /gm) ?? []).length, notOk: (output.match(/^not ok \d+ /gm) ?? []).length };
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
  const tail = `\n--- the end of its output:\n${run.output.slice(-3000)}`;
  if (run.timedOut || run.status === null) {
    const seconds = Math.round(run.limitMs / 1000);
    const stopped = run.timedOut ? `did not exit within ${seconds} s and was stopped` : `was ended by ${run.signal ?? 'a signal'}`;
    const open = openReport(run.output);
    const what = open ? ` Still open in its process when it reported: ${open}.` : ' Its process gave no report of what was open (it reports after its own delay, short of the limit).';
    if (counts.notOk === 0 && counts.ok > 0) {
      return `The test file passed all ${counts.ok} of its tests that finished, then ${stopped}: something it left open kept it alive.${what}${tail}`;
    }
    return `The test file ${stopped}, with ${counts.ok} test(s) passed and ${counts.notOk} failed before that.${what}${tail}`;
  }
  if (counts.fail === null || counts.pass === null) return `The test file exited with ${run.status} but its TAP has no trailer (# pass, # fail).${tail}`;
  if (counts.fail !== 0) return `${counts.fail} test(s) failed.${tail}`;
  if (run.status !== 0) return `No test failed, but the test file exited with ${run.status}.${tail}`;
  if (counts.pass < least) return `Only ${counts.pass} test(s) passed, fewer than the ${least} expected.${tail}`;
  return null;
}
