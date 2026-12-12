/**
 * Running a `generate` command for one round: no shell, its own process group / Windows Job (so a cancel ends the children it
 * started too), standard output handed on as it arrives up to a cap, only the end of standard error kept, and a time
 * limit of its own besides the caller's signal.
 */

import { execFile, spawn } from 'node:child_process';
import { windowsJobCommand } from './windows-job.ts';

/** {@link runCli}'s options. */
export interface CliRunOptions {
  command: string;
  args: string[];
  /** What goes to standard input (then it is closed); absent: standard input is closed at once. */
  input?: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** The run is ended after this long, ms. */
  timeoutMs: number;
  /** Standard output beyond this many bytes ends the run. */
  maxStdoutBytes: number;
  /** The last this many bytes of standard error are kept. */
  maxStderrBytes: number;
  /** How long a process asked to end has before it is killed, ms. */
  killGraceMs: number;
  onStdout(chunk: Uint8Array): void;
}

/** How a run ended. */
export interface CliRunOutcome {
  /** `exit`: it ended by itself; the others: it was ended (`overflow`: too much output), or never started. */
  reason: 'exit' | 'aborted' | 'timeout' | 'overflow' | 'spawn_error';
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The end of standard error. */
  stderr: string;
  /** Why it did not start. */
  error?: Error;
}

/** Ends a process and everything it started: its process group on POSIX, its tree on Windows. */
export function killTree(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

/**
 * Ends what is left of a process group whose leader has exited: helpers a command line started in its group that do
 * not hold its output open (Cursor's `worker-server`) would otherwise outlive the run. Only the group is signalled,
 * never the leader's own process id (which may already belong to another program); a group with nobody left is
 * nothing to do. POSIX only: on Windows the tree of an exited process cannot be found by its id.
 */
export function endGroup(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform === 'win32') return;
  try {
    process.kill(-pid, signal);
  } catch {
    // nobody left in the group
  }
}

/**
 * Active runs, keyed by their leader's id and retaining the live child handle: ended with the
 * daemon, which they would otherwise outlive.
 */
const running = new Map<number, { child: ReturnType<typeof spawn>; exited: boolean }>();
let exitHook = false;

function track(child: ReturnType<typeof spawn>): void {
  if (child.pid === undefined) return;
  running.set(child.pid, { child, exited: false });
  if (exitHook) return;
  exitHook = true;
  process.once('exit', () => {
    for (const [id, { child, exited }] of running) {
      // Node owns this live process handle. Never look up an exited Windows PID with taskkill.
      if (process.platform === 'win32') { if (!exited) child.kill('SIGKILL'); }
      else (exited ? endGroup : killTree)(id, 'SIGKILL');
    }
  });
}

export function runCli(options: CliRunOptions): Promise<CliRunOutcome> {
  // Cancelled before it started: nothing to start.
  if (options.signal.aborted) return Promise.resolve({ reason: 'aborted', code: null, signal: null, stderr: '' });
  return new Promise((resolve) => {
    let ended: CliRunOutcome['reason'] | null = null;
    let stdoutBytes = 0;
    let stderr = Buffer.alloc(0);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let linger: ReturnType<typeof setTimeout> | undefined;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;

    let child: ReturnType<typeof spawn>;
    try {
      const launch = process.platform === 'win32' ? windowsJobCommand(options.command, options.args) : options;
      child = spawn(launch.command, launch.args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        // Its own process group, so that ending it ends what it started.
        detached: process.platform !== 'win32',
        stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      // Some failures to start (a file that is not a program) throw at once rather than as an `error` event.
      resolve({ reason: 'spawn_error', code: null, signal: null, error: error as Error, stderr: '' });
      return;
    }

    const finish = (outcome: Omit<CliRunOutcome, 'stderr'>): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (linger) clearTimeout(linger);
      options.signal.removeEventListener('abort', onAbort);
      if (child.pid !== undefined) {
        running.delete(child.pid);
        // It ended by itself: what it started in its group and left running goes with it.
        if (outcome.reason === 'exit') endGroup(child.pid);
      }
      resolve({ ...outcome, stderr: stderr.toString('utf8') });
    };
    // Once the leader has exited, only what is left of its group is signalled: its own id may already be another program's.
    const kill = (signal: NodeJS.Signals): void => {
      if (process.platform === 'win32') { if (!exit) child.kill(signal); }
      else if (child.pid !== undefined) (exit ? endGroup : killTree)(child.pid, signal);
    };
    const end = (why: CliRunOutcome['reason']): void => {
      if (ended || settled) return;
      ended = why;
      if (child.pid === undefined) return;
      kill('SIGTERM');
      grace = setTimeout(() => {
        kill('SIGKILL');
        // A process that does not die (or children holding its output open): stop waiting.
        grace = setTimeout(() => finish({ reason: why, code: exit?.code ?? null, signal: exit?.signal ?? null }), options.killGraceMs);
      }, options.killGraceMs);
    };
    const onAbort = (): void => end('aborted');
    track(child);

    child.on('error', (error) => {
      if (child.pid === undefined) finish({ reason: 'spawn_error', code: null, signal: null, error });
    });
    child.stdout!.on('data', (chunk: Buffer) => {
      if (ended) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxStdoutBytes) return end('overflow');
      options.onStdout(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]);
      if (stderr.length > options.maxStderrBytes) stderr = stderr.subarray(stderr.length - options.maxStderrBytes);
    });
    child.on('exit', (code, signal) => {
      exit = { code, signal };
      if (child.pid !== undefined) {
        const tracked = running.get(child.pid);
        if (tracked) tracked.exited = true;
      }
      // Children that keep its output open: give them a moment, then end them.
      linger = setTimeout(() => {
        kill('SIGKILL');
        finish({ reason: ended ?? 'exit', code, signal });
      }, Math.max(options.killGraceMs, 500));
    });
    child.on('close', (code, signal) => finish({ reason: ended ?? 'exit', code: exit?.code ?? code, signal: exit?.signal ?? signal }));

    if (child.stdin) {
      // A command that does not read its input closes the pipe: not a failure of the run.
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input ?? '');
    }
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => end('timeout'), options.timeoutMs);
  });
}
