/**
 * Finding and starting the local daemon, and calling its Library API.
 *
 * One daemon runs per Open Artifacts home (`~/.agents/open-artifacts`, or `$OPEN_ARTIFACTS_HOME`); it writes where it
 * listens and its token to `daemon.json` there. Uses the global `fetch` (Node ≥ 22, Electron's Node).
 *
 * Which runtime starts it is chosen in `runtimes.ts` (design 10.1): the newest compatible one among the caller's own,
 * the ones adapters registered and the shared ones. `$OPEN_ARTIFACTS_DAEMON_BIN` and an explicit `bin` skip the choice.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { OpenArtifactsError, PROTOCOL_MAX, PROTOCOL_MIN, type DaemonHealth, type DaemonState, type ProtocolRange } from '@openartifactsai/protocol';
import { fetchCurrentOrLegacy, legacyUrl, markerOf, withLegacyHeaderNames, type PeerNames } from '@openartifactsai/protocol/legacy-wire';
import { adoptLegacyEnv, homeFromEnv, resolveHome, withLegacyEnv } from './legacy.ts';
import { compareVersions, rankRuntimes, readRuntimePin, realOrResolved, runtimeCandidates, runtimeEnv, within, type OwnRuntime, type RuntimeCandidate } from './runtimes.ts';

/**
 * The Open Artifacts home: `home` when given, else `$OPEN_ARTIFACTS_HOME`, else `~/.agents/open-artifacts`. A leading `~`
 * is the home folder. A home from before 0.23 (`~/.agents/open-artifact`) is moved there once (see `resolveHome`).
 */
export function openArtifactsHome(home?: string): string {
  return resolveHome(home ? { home } : {});
}

/**
 * The environment a daemon is started with: both spellings of every variable (the runtime may be older than 0.23),
 * and the old `OPEN_ARTIFACT_HOME` naming the home this kit found when no home is named, so an older runtime uses
 * that one too.
 */
function daemonEnv(env: NodeJS.ProcessEnv, home: string | undefined): NodeJS.ProcessEnv {
  const out = withLegacyEnv(home ? { ...env, OPEN_ARTIFACTS_HOME: home } : env);
  if (!homeFromEnv(out)) out.OPEN_ARTIFACT_HOME = resolveHome({ env: out });
  return out;
}

/** `env` with the old names of its variables adopted, as a copy (the caller's object is left alone). */
function adopted(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  adoptLegacyEnv(copy);
  return copy;
}

/**
 * Whether version `a` is older than `b`, by major.minor.patch only: a pre-release (a local build) is not replaced by
 * its own release. Choosing among runtimes uses full semver order (`compareVersions`).
 */
export function isOlderVersion(a: string, b: string): boolean {
  const core = (v: string): string => v.replace(/[-+].*$/, '');
  return compareVersions(core(a), core(b)) < 0;
}

/**
 * The `open-artifacts` entry to start when no daemon runs, as far as the kit knows it: `$OPEN_ARTIFACTS_DAEMON_BIN`.
 * `undefined` when it is not set; a host then passes `bin` (or `runtime.dir` to `createHarness`).
 */
export function defaultDaemonBin(): string | undefined {
  return process.env.OPEN_ARTIFACTS_DAEMON_BIN || undefined;
}

/** Linux /proc/PID/stat contains the command in parentheses; it may itself contain spaces or parentheses. */
export function procStatHasExited(stat: string): boolean {
  const end = stat.lastIndexOf(')');
  return end >= 0 && /^ [ZX] /.test(stat.slice(end + 1));
}

/** A process that can still execute. On Linux an exited, unreaped child (a zombie) still answers kill(pid, 0).
 * Some container init processes do not reap orphans promptly. Treat only an observed Z/X state as exited;
 * when procfs is unavailable or inaccessible, retain the conservative signal-probe result.
 */
export function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (process.platform === 'linux') {
    try {
      if (procStatHasExited(readFileSync(`/proc/${pid}/stat`, 'utf8'))) return false;
    } catch {
      // Procfs may be restricted or unavailable. Never mistake a possibly live process for a dead one.
    }
  }
  return true;
}

/**
 * `daemon.json` of the home (see {@link openArtifactsHome}) when its process is alive and answers health; `null`
 * otherwise.
 */
export async function readDaemon(home?: string): Promise<DaemonState | null> {
  let state: DaemonState | null = null;
  try {
    state = JSON.parse(readFileSync(join(openArtifactsHome(home), 'daemon.json'), 'utf8')) as DaemonState;
  } catch {
    return null;
  }
  if (!state?.url || !state.pid || !processIsAlive(state.pid)) return null;
  try {
    const body = await daemonHealth(state, 1500);
    return markerOf(body) === 1 ? state : null;
  } catch {
    return null;
  }
}

/**
 * What each daemon this process talked to answers to (by address and process): a daemon from before 0.23 answers only
 * `/__open-artifact/*` and `/api/open-artifact.*`. Such a daemon is still found (so a newer runtime replaces it, as any
 * older daemon) and still called while it runs.
 */
const peers = new Map<string, PeerNames>();
function peerOf(state: DaemonState): PeerNames {
  const key = `${state.url} ${state.pid}`;
  let peer = peers.get(key);
  if (!peer) peers.set(key, (peer = {}));
  return peer;
}

/**
 * A fetch of the daemon at the path given, or at its name before 0.23 when that daemon is older; the older path is sent
 * the request headers by their older names too (`X-Open-Artifact-*`).
 */
function daemonFetch(state: DaemonState, url: string, init: RequestInit & { headers?: Record<string, string> }): Promise<Response> {
  return fetchCurrentOrLegacy(
    (target, options) => fetch(target, target === url ? options : { ...options, headers: withLegacyHeaderNames((options?.headers ?? {}) as Record<string, string>) }),
    url,
    init,
    peerOf(state),
    legacyUrl,
  );
}

/** The daemon's health answer (`/__open-artifacts/health`; a daemon before 0.23: `/__open-artifact/health`). */
export async function daemonHealth(state: DaemonState, timeoutMs = 3000): Promise<Partial<DaemonHealth>> {
  const response = await daemonFetch(state, `${state.url}/__open-artifacts/health`, { signal: AbortSignal.timeout(timeoutMs) });
  return (await response.json()) as Partial<DaemonHealth>;
}

/** Options of {@link ensureDaemon}. */
export interface EnsureDaemonOptions {
  /** How long to wait for the daemon to answer, ms. Default 15 s. */
  timeoutMs?: number;
  /** Environment of the started daemon. */
  env?: NodeJS.ProcessEnv;
  /**
   * The `open-artifacts` entry to run, skipping the choice of runtime (as `$OPEN_ARTIFACTS_DAEMON_BIN` does). Left out:
   * the newest compatible runtime starts (see {@link own}).
   */
  bin?: string;
  /**
   * The version `bin` (or {@link own}) starts. A running daemon older than it is replaced, so an upgraded harness gets
   * its own types and tools. Left out: any running daemon is used.
   */
  version?: string;
  /**
   * The caller's own runtime (`createHarness`: `runtime.dir`): one candidate among the registered and shared ones, the
   * newest compatible of which starts. A running daemon older than it is replaced.
   */
  own?: OwnRuntime;
  /** The Harness API versions the caller speaks (default this kit's): a runtime that speaks none of them is not started. */
  protocols?: ProtocolRange;
  /**
   * The Open Artifacts home (default `$OPEN_ARTIFACTS_HOME` of `env`, then of this process): a home of its own gives the
   * harness its own daemon and library.
   */
  home?: string;
  /**
   * Starts the daemon process instead of the kit, for a host that cannot run a script with its own executable (an
   * Electron app whose `RunAsNode` fuse is off: `utilityProcess.fork(start.bin, start.args, { env: start.env })`).
   * Called once per runtime tried; the kit still waits for the daemon to answer, checks its version, and tries the next
   * runtime when this one throws or ends without a daemon. See {@link DaemonSpawn}.
   */
  spawn?: DaemonSpawn;
}

/** What {@link EnsureDaemonOptions.spawn} is given: one daemon to start. */
export interface DaemonStart {
  /** The `open-artifacts` entry script to run (`scripts/open-artifacts.mjs` of a runtime). */
  bin: string;
  /** What follows the entry on the command line: `['daemon', 'run']`. */
  args: string[];
  /**
   * The environment to start it with: the kit's choice for this runtime (`OPEN_ARTIFACTS_HOME` included when a home was
   * given). `ELECTRON_RUN_AS_NODE` is not in it: a host that runs `bin` with Node by other means does not need it.
   */
  env: NodeJS.ProcessEnv;
  /** `<home>/logs/daemon.out`, where the kit's own start appends the daemon's output (the host may do the same). */
  logFile: string;
}

/**
 * Starts one daemon (see {@link EnsureDaemonOptions.spawn}). It may return the started process (anything with
 * `once('exit', …)`, such as Electron's `UtilityProcess` or a `ChildProcess`): then a runtime that ends without
 * starting is given up at once and the next one tried; otherwise the kit waits for it until its timeout.
 */
export type DaemonSpawn = (start: DaemonStart) => void | DaemonExitSource | Promise<void | DaemonExitSource>;

/** A started daemon process, as far as the kit watches it: its end. */
export interface DaemonExitSource {
  once(event: 'exit', listener: (...args: unknown[]) => void): unknown;
}

/** What {@link ensureDaemon} would start, in order of preference. */
export interface DaemonStartPlan {
  /** The runtimes to try, best first (the next one when one exits without starting). */
  tries: Array<{ bin: string; version?: string; env: NodeJS.ProcessEnv; candidate?: RuntimeCandidate }>;
  /** A running daemon older than this is replaced; `undefined`: any running daemon is used. */
  floor?: string;
  /** Whether the choice was overridden (`bin`, `$OPEN_ARTIFACTS_DAEMON_BIN`). */
  override: boolean;
}

/** The entry override in `env`, unless it is the caller's own runtime (a launcher names itself there). */
function envOverride(env: NodeJS.ProcessEnv, own: OwnRuntime | undefined): string | undefined {
  const named = env.OPEN_ARTIFACTS_DAEMON_BIN;
  if (!named) return undefined;
  if (own?.bin && realOrResolved(own.bin) === realOrResolved(named)) return undefined;
  if (own?.dir && within(own.dir, named)) return undefined;
  return named;
}

/**
 * What {@link ensureDaemon} starts for these options: the override when there is one, else the compatible runtimes
 * of the home, newest first (`runtimes.ts`).
 */
export function daemonStartPlan(options: EnsureDaemonOptions = {}): DaemonStartPlan {
  const env = adopted(options.env ?? process.env);
  const home = openArtifactsHome(options.home ?? env.OPEN_ARTIFACTS_HOME ?? undefined);
  const override = options.bin ?? envOverride(env, options.own);
  if (override) {
    const version = options.version ?? (options.own?.bin && realOrResolved(options.own.bin) === realOrResolved(override) ? options.own.version : undefined);
    return { tries: [{ bin: override, ...(version ? { version } : {}), env }], ...(version ? { floor: version } : {}), override: true };
  }
  const candidates = runtimeCandidates(home, options.own);
  const ranked = rankRuntimes(candidates, { protocols: options.protocols ?? { min: PROTOCOL_MIN, max: PROTOCOL_MAX }, pin: readRuntimePin(home) });
  const floor = options.own?.version ?? options.version;
  return {
    tries: ranked.slice(0, 3).map((candidate) => ({ bin: candidate.bin, version: candidate.version, env: runtimeEnv(env, candidate, candidates), candidate })),
    ...(floor ? { floor } : {}),
    override: false,
  };
}

/** Stops a running daemon and waits until it has gone, so a new one can take its port. */
async function replaceDaemon(state: DaemonState, timeoutMs: number): Promise<void> {
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (processIsAlive(state.pid) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
  // Windows gives an ended process its exit code before it lets go of its port: a daemon started then would find the
  // port taken and listen on the next one.
  if (process.platform === 'win32' && !processIsAlive(state.pid)) {
    while (!(await portFree(state.port)) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
  }
}

/** Whether the daemon's loopback port can be listened on (as the daemon listens: `127.0.0.1`). */
function portFree(port: number | undefined): Promise<boolean> {
  if (!port) return Promise.resolve(true);
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
}

/**
 * Starts `bin daemon run` in the background for a home, its output appended to `<home>/logs/daemon.out`. Runs with
 * this process's executable (`ELECTRON_RUN_AS_NODE` lets an Electron host's run plain Node).
 */
export function startDaemonProcess(bin: string, options: { env?: NodeJS.ProcessEnv; home?: string } = {}): ChildProcess {
  const env = adopted(options.env ?? process.env);
  const logs = join(openArtifactsHome(options.home ?? env.OPEN_ARTIFACTS_HOME ?? undefined), 'logs');
  mkdirSync(logs, { recursive: true });
  const fd = openSync(join(logs, 'daemon.out'), 'a');
  try {
    const child = spawn(process.execPath, [bin, 'daemon', 'run'], {
      detached: true,
      stdio: ['ignore', fd, fd],
      env: { ...daemonEnv(env, options.home), ELECTRON_RUN_AS_NODE: '1' },
    });
    child.on('error', () => undefined);
    child.unref();
    return child;
  } finally {
    closeSync(fd);
  }
}

/**
 * The running daemon, started in the background when there is none. The runtime that starts is the newest one
 * compatible with the caller (see {@link daemonStartPlan}); when it exits without starting, the next one is tried. A
 * running daemon older than the caller's own runtime (`own`, or `version` with `bin`) is replaced; the harnesses
 * connected to it reconnect. A newer runtime that is only on disk does not replace a running daemon: the daemon
 * switches to it by itself once idle.
 */
export async function ensureDaemon(options: EnsureDaemonOptions = {}): Promise<DaemonState> {
  const { timeoutMs = 15_000 } = options;
  const env = adopted(options.env ?? process.env);
  const home = options.home ?? env.OPEN_ARTIFACTS_HOME ?? undefined;
  const running = await readDaemon(home);
  const plan = daemonStartPlan({ ...options, env });
  if (running && (!plan.floor || !isOlderVersion(running.version ?? '0.0.0', plan.floor))) return running;
  if (!plan.tries.length) {
    throw new OpenArtifactsError('no_daemon', 'No open-artifacts daemon is running, and there is no runtime to start one.', {
      fix: 'Set OPEN_ARTIFACTS_DAEMON_BIN to the open-artifacts entry, or pass bin (createHarness: runtime.dir).',
    });
  }
  if (running) await replaceDaemon(running, 5_000);
  const logFile = join(openArtifactsHome(home), 'logs', 'daemon.out');
  const deadline = Date.now() + timeoutMs;
  // What the host's own start threw, per runtime: the error names them when no daemon came up.
  const thrown: string[] = [];
  for (const attempt of plan.tries) {
    let exited = false;
    const onExit = (): void => {
      exited = true;
    };
    if (options.spawn) {
      const start: DaemonStart = { bin: attempt.bin, args: ['daemon', 'run'], env: daemonEnv(attempt.env, home), logFile };
      delete start.env.ELECTRON_RUN_AS_NODE;
      try {
        mkdirSync(join(openArtifactsHome(home), 'logs'), { recursive: true });
        const started = await options.spawn(start);
        if (started && typeof started.once === 'function') started.once('exit', onExit);
      } catch (error) {
        thrown.push(`${attempt.bin}: ${(error as Error)?.message ?? String(error)}`);
        continue;
      }
    } else {
      startDaemonProcess(attempt.bin, { env: attempt.env, ...(home ? { home } : {}) }).once('exit', onExit);
    }
    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 150));
      const state = await readDaemon(home);
      if (state) return state;
      // It ended without a daemon (a broken runtime): the next one; one that lost a race to another starter is found above.
      if (exited) break;
    }
    if (!exited) break;
  }
  const state = await readDaemon(home);
  if (state) return state;
  const why = thrown.length ? ` The host's start failed: ${thrown.join('; ')}.` : '';
  throw new OpenArtifactsError('daemon_failed', `The open-artifacts daemon did not start; see ${logFile}.${why}`);
}

/** Options of {@link stopDaemon}. */
export interface StopDaemonOptions {
  /** The Open Artifacts home (default `$OPEN_ARTIFACTS_HOME` of `env`, then of this process). */
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** How long to wait for the running daemon to exit, ms. Default 10 s. */
  stopTimeoutMs?: number;
}

/**
 * Stops the home's daemon (`SIGTERM`, as `open-artifacts daemon stop`) and waits until its process has exited (on
 * Windows, until its port is free too, so a daemon started next listens where it did). Resolves with the daemon it stopped, or `null` when none ran. Only a daemon that answers health is stopped; one that
 * runs in this very process is refused (`invalid_argument`), and one that does not exit in time fails
 * (`daemon_failed`). Starts nothing: whoever needs a daemon next (any app's kit, a command line) starts one.
 */
export async function stopDaemon(options: StopDaemonOptions = {}): Promise<DaemonState | null> {
  const home = options.home ?? homeFromEnv(options.env ?? process.env);
  const running = await readDaemon(home);
  if (!running) return null;
  if (running.pid === process.pid) throw new OpenArtifactsError('invalid_argument', 'The daemon runs in this process: it cannot be stopped from here.');
  await replaceDaemon(running, options.stopTimeoutMs ?? 10_000);
  if (processIsAlive(running.pid)) {
    throw new OpenArtifactsError('daemon_failed', `The open-artifacts daemon (pid ${running.pid}) did not exit in time.`, { fix: 'Run `open-artifacts daemon status`, then try again.' });
  }
  return running;
}

/** Options of {@link restartDaemon}. */
export interface RestartDaemonOptions extends EnsureDaemonOptions {
  /** How long to wait for the running daemon to exit, ms. Default 10 s. */
  stopTimeoutMs?: number;
}

/** What {@link restartDaemon} did: the daemon it stopped (`null`: none ran) and the one running now. */
export interface RestartDaemonResult {
  stopped: DaemonState | null;
  daemon: DaemonState;
}

/**
 * Restarts the home's daemon: stops the running one (`SIGTERM`, as `open-artifacts daemon stop`), waits until its
 * process has exited, then starts one as {@link ensureDaemon} does (the newest compatible runtime). With no daemon
 * running it only starts one. The harnesses connected to the old one reconnect to the new one. Only a daemon that
 * answers health is stopped; one that runs in this very process is refused (`invalid_argument`), and one that does not
 * exit in time fails (`daemon_failed`) without starting another.
 */
export async function restartDaemon(options: RestartDaemonOptions = {}): Promise<RestartDaemonResult> {
  const { stopTimeoutMs, ...ensure } = options;
  const stopped = await stopDaemon({ ...(options.home ? { home: options.home } : {}), ...(options.env ? { env: options.env } : {}), ...(stopTimeoutMs ? { stopTimeoutMs } : {}) });
  return { stopped, daemon: await ensureDaemon(ensure) };
}

/** Options of {@link api}. */
export interface ApiOptions {
  /** Defaults to `GET` without a body and `POST` with one. */
  method?: 'GET' | 'POST' | 'DELETE';
  /** Query parameters. */
  query?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** More request headers (the CLI says who it is: `X-Open-Artifacts-Client`, `X-Open-Artifacts-Agent`). */
  headers?: Record<string, string>;
}

/**
 * One Library API call (`/api/open-artifacts.<name>`) with the daemon token. Returns the parsed JSON body. A daemon from
 * before 0.23 still running is called at `/api/open-artifact.<name>`.
 */
export async function api<T = unknown>(state: DaemonState, name: string, body?: unknown, options: ApiOptions = {}): Promise<T> {
  const url = new URL(`/api/open-artifacts.${name}`, state.url);
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
  const response = await daemonFetch(state, url.href, {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...options.headers, Authorization: `Bearer ${state.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return (await response.json()) as T;
}
