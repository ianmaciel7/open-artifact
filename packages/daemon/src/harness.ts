/**
 * The Harness API: adapters (plugins inside agent harnesses) connect over a
 * WebSocket at `/__harness` and speak JSON-RPC 2.0 both ways; adapters that
 * cannot hold a socket long-poll over HTTP instead (protocol `POLL_ROUTES`).
 *
 * - adapter → daemon: `hello`, `session.attach`, `session.status`,
 *   `session.detach`, `session.rename`, `tools.list`, `tools.call`,
 *   `agent.wrote`, `artifact.open`, `inbox.take`, `inbox.wait`, `subscribe`;
 * - daemon → adapter: `wake.deliver`, `host.open`, `session.start`,
 *   `session.models`, and `event` notifications after `subscribe`.
 *
 * The hub also keeps the harness profiles (`harnesses/<name>.json`): what the
 * daemon knows about a harness before its adapter connects.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  HARNESS_MCP_CALL_TIMEOUT_MS,
  LEGACY_URL_SCHEME,
  LEGACY_WAKE_SOURCE_KIND,
  WAKE_SOURCE_KIND,
  currentArtifactsUrl,
  HARNESS_NAME,
  INBOX_RETURN_MAX,
  OpenArtifactsError,
  PendingCalls,
  RECENT_SESSIONS_MAX,
  RECENT_SESSION_WINDOW_MS,
  RPC_ERRORS,
  SESSION_MODELS_TIMEOUT_MS,
  SESSION_START_TIMEOUT_MS,
  rpcErrorCode,
  errorBody,
  hasScreen,
  type AdapterCaps,
  type AdapterInfo,
  type AdapterToDaemon,
  type AttachParams,
  type DaemonToAdapter,
  type HarnessEvent,
  type HarnessMcpCallToolParams,
  type PageMcpToolResult,
  type RecentSessionInfo,
  type HarnessSampleCreateParams,
  type HarnessSampleCreateResult,
  type HarnessInfo,
  type HarnessesResponse,
  type HelloParams,
  type HelloResult,
  type InboxMessage,
  type OwnerStatus,
  type RpcRequest,
  type RpcResponse,
  type SessionParams,
  type SessionMay,
  type SessionModelChoice,
  type SessionModelEffort,
  type SessionModelsResult,
  type SessionRef,
  type SessionStartParams,
  type SessionStartResult,
  type SessionStatus,
  type ToolCallResult,
  type ToolDefinition,
  type WakeDeliverResult,
  type WakeDeliverStatus,
  type WakePayload,
} from '@openartifactsai/protocol';
import type { Inbox } from './inbox.ts';
import { files, readJson, samePath, writeJson } from './paths.ts';
import { nudgeableSession } from './nudge.ts';
import { automaticOpening } from './orca-open.ts';
import { orcaPaneKey, sameOrcaPane } from './orca-cli.ts';
import { HARNESS_FEATURES, negotiateProtocol } from './harness-features.ts';
import { harnessProfile, saveAdapterProfile, sessionWorkspaceOf } from './harness-profiles.ts';
import { EMBED_METHODS, EmbedViews, handleEmbedCall } from './harness-embed.ts';
import { SKILL_METHODS, handleSkillCall } from './harness-skill.ts';
import { VIEW_METHODS, ViewContexts, handleViewCall } from './harness-view.ts';
import { sessionKeyOf } from './store.ts';
import type { WebSocketConnection } from '@openartifactsai/server-sdk/ws';

/** How long the daemon waits for an adapter to answer a call, ms. */
const CALL_TIMEOUT_MS = 30_000;
/** How long a polling adapter counts as live after its last wait ended, ms. */
const POLL_GRACE_MS = Number(process.env.OPEN_ARTIFACTS_POLL_GRACE_MS ?? 20_000);
/** The longest one poll is held open, ms. */
const POLL_MAX_MS = 60_000;
/** The longest `inbox.wait`, ms. */
const INBOX_WAIT_MAX_MS = 3_600_000;
/** The largest message `inbox.return` puts back, as JSON. */
const INBOX_RETURN_MESSAGE_MAX = 256 * 1024;

/** The messages of an `inbox.return` worth keeping: objects with `text`, given a `kind` and `at` when they lack one. */
function returnedMessages(raw: unknown): InboxMessage[] {
  if (!Array.isArray(raw)) throw new OpenArtifactsError('invalid_argument', 'inbox.return needs messages (an array).');
  const kept: InboxMessage[] = [];
  for (const item of raw.slice(0, INBOX_RETURN_MAX)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const message = item as Partial<InboxMessage>;
    if (typeof message.text !== 'string' || !message.text) continue;
    const filled: InboxMessage = {
      ...message,
      kind: typeof message.kind === 'string' && message.kind ? message.kind : 'wake',
      text: message.text,
      at: typeof message.at === 'string' && message.at ? message.at : new Date().toISOString(),
    };
    if (JSON.stringify(filled).length > INBOX_RETURN_MESSAGE_MAX) continue;
    kept.push(filled);
  }
  return kept;
}
/** The longest session id and workspace path a `session.start` answer may name; a longer one is left out. */
const STARTED_SESSION_MAX = 512;
const STARTED_WORKSPACE_MAX = 4096;

/** What a `session.models` answer is cut to: this many models, this many efforts a model, ids and names this long. */
const SESSION_MODELS_MAX = 200;
const SESSION_MODEL_EFFORTS_MAX = 20;
export const SESSION_MODEL_TEXT_MAX = 200;

/**
 * A `session.models` answer as the person's picker may show it, whatever the adapter said. Kept: the first
 * {@link SESSION_MODELS_MAX} models that are objects with an `id` of their own (a non-empty string of at most
 * {@link SESSION_MODEL_TEXT_MAX} characters with no space at either end, as `artifacts.start` hands it back; a second
 * model with an id already seen is dropped). `label` and `group` are cut to that length, and a missing or empty label
 * is the id. `efforts`: the first {@link SESSION_MODEL_EFFORTS_MAX} read by the same rule, left out when there are
 * none; `defaultEffort` only when it is one of them. `default` only when its `model` is one of the models kept, its
 * `effort` only when that model offers it. Anything else is left out, so an answer that is no object has no models.
 */
export function sessionModelsOf(raw: unknown): SessionModelsResult {
  const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  const idOf = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= SESSION_MODEL_TEXT_MAX && value === value.trim() ? value : null);
  const name = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, SESSION_MODEL_TEXT_MAX) : null);
  const said = record(raw) ?? {};
  const models: SessionModelChoice[] = [];
  const efforts = new Map<string, Set<string>>();
  for (const item of Array.isArray(said.models) ? said.models : []) {
    if (models.length >= SESSION_MODELS_MAX) break;
    const entry = record(item);
    const id = idOf(entry?.id);
    if (!entry || !id || efforts.has(id)) continue;
    const offered: SessionModelEffort[] = [];
    const ids = new Set<string>();
    for (const one of Array.isArray(entry.efforts) ? entry.efforts : []) {
      if (offered.length >= SESSION_MODEL_EFFORTS_MAX) break;
      const effort = record(one);
      const effortId = idOf(effort?.id);
      if (!effort || !effortId || ids.has(effortId)) continue;
      ids.add(effortId);
      offered.push({ id: effortId, label: name(effort.label) ?? effortId });
    }
    efforts.set(id, ids);
    const group = name(entry.group);
    models.push({
      id,
      label: name(entry.label) ?? id,
      ...(group ? { group } : {}),
      ...(offered.length ? { efforts: offered } : {}),
      ...(typeof entry.defaultEffort === 'string' && ids.has(entry.defaultEffort) ? { defaultEffort: entry.defaultEffort } : {}),
    });
  }
  const first = record(said.default);
  const model = typeof first?.model === 'string' && efforts.has(first.model) ? first.model : null;
  if (!model) return { models };
  return { models, default: { model, ...(typeof first!.effort === 'string' && efforts.get(model)!.has(first!.effort) ? { effort: first!.effort } : {}) } };
}

/** The longest an unattached hook turn stays active if its process dies without running `Stop`, ms. */
const HOOK_TURN_MAX_MS = 15 * 60_000;

/** How recently a hook or attach must have seen a session for a session-less MCP bridge to fall back to it, ms. */
const RECENT_SESSION_MS = 2 * 60 * 60_000;

function recentSessionMaxAgeMs(): number {
  const fromEnv = Number(process.env.OPEN_ARTIFACTS_RECENT_SESSION_MS);
  return Number.isFinite(fromEnv) && process.env.OPEN_ARTIFACTS_RECENT_SESSION_MS ? fromEnv : RECENT_SESSION_MS;
}

// ---- profiles ----------------------------------------------------------------------------------------------------

export { defaultProfile, harnessProfile, shippedProfilesDir } from './harness-profiles.ts';

/**
 * Opens a link in this computer's browser: `open` on macOS, the URL handler on Windows, `xdg-open` elsewhere. False where
 * there is no screen to open it on (Linux without a display), or `$OPEN_ARTIFACTS_BROWSER` is `none`, `off` or `0`
 * (nothing opens by itself). `orca` leaves it as it is: only agents' pages skip it then ({@link HarnessHub.show}).
 */
export function systemBrowse(url: string): boolean {
  if (automaticOpening(process.env) === 'off') return false;
  const platform = process.platform;
  const launch = browseCommand(platform, url);
  if (!launch) return false;
  if (!hasScreen(platform, process.env)) return false;
  try {
    const child = spawn(launch.command, launch.args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * The program and arguments that open `url` in the browser on `platform`, or null for anything but an http(s) link.
 * The link is always one argument of a program started directly: no command interpreter reads it, on any platform
 * (Windows hands it to the URL handler through `rundll32`, named by its full path in the system folder so that no
 * same-named file in the working folder is started, never through `cmd`). It is passed as the URL parser
 * writes it back (`href`), so spaces, quotes and control characters arrive percent-encoded.
 */
export function browseCommand(platform: NodeJS.Platform, url: string, systemRoot = process.env.SystemRoot): { command: string; args: string[] } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const href = parsed.href;
  if (platform === 'darwin') return { command: 'open', args: [href] };
  if (platform === 'win32') return { command: `${systemRoot || 'C:\\Windows'}\\System32\\rundll32.exe`, args: ['url.dll,FileProtocolHandler', href] };
  return { command: 'xdg-open', args: [href] };
}

/** The harness the Open Artifacts Desktop app connects as: the app {@link HarnessHubOptions.openInDesktop} hands pages to. */
export const DESKTOP_HARNESS = 'open-artifacts-desktop';
/** {@link DESKTOP_HARNESS} before the rename: an Open Artifact Desktop not updated yet still says this one. */
const LEGACY_DESKTOP_HARNESS = 'open-artifact-desktop';
const isDesktopHarness = (harness: string | null): boolean => harness === DESKTOP_HARNESS || harness === LEGACY_DESKTOP_HARNESS;

/**
 * A wake as a peer from before the rename expects it. An adapter that connected with the older subprotocol
 * (`open-artifact-harness`) or polls at the older paths (`/api/open-artifact.session.*`) was written against
 * `source.kind` `open-artifact.event`, which the integrator guide documented, so it gets that kind; everyone else gets
 * {@link WAKE_SOURCE_KIND}. Nothing else in the message changes.
 */
export function wakeForPeer<T extends { source?: unknown }>(conn: Pick<AdapterConnection, 'legacyNames'> | null | undefined, item: T): T {
  if (!conn?.legacyNames || !item.source || typeof item.source !== 'object') return item;
  const source = item.source as { kind?: unknown };
  return source.kind === WAKE_SOURCE_KIND ? { ...item, source: { ...source, kind: LEGACY_WAKE_SOURCE_KIND } } : item;
}

/**
 * A message as a kit from before the rename reads it: every `open-artifacts://` link spelled `open-artifact://`, the
 * scheme that kit's `owns()` and its integrators know (an agent passes the links it was given back in its tool calls).
 * The daemon takes either spelling in. Applied to the whole message text, so a file's content quoted in an answer reads
 * the same way; only for a connection that came in by the older names.
 */
export function linksForPeer(text: string): string {
  return text.includes('open-artifacts://') ? text.replaceAll('open-artifacts://', LEGACY_URL_SCHEME) : text;
}

/**
 * Starts the Open Artifacts Desktop app with an `open-artifacts://artifact/<id>` link, for when it is not connected:
 * `open <link>` on macOS, true when it exited 0 (the system has an app for the link). False elsewhere, and where
 * `$OPEN_ARTIFACTS_DESKTOP_LAUNCH` is `off`, `none`, `0` or `false` (tests).
 */
export function systemLaunchDesktop(url: string): Promise<boolean> {
  if (/^(none|off|0|false)$/i.test(process.env.OPEN_ARTIFACTS_DESKTOP_LAUNCH ?? '')) return Promise.resolve(false);
  if (process.platform !== 'darwin' || !/^open-artifacts:\/\/artifact\/[A-Za-z0-9_-]+$/.test(url)) return Promise.resolve(false);
  return new Promise((done) => {
    try {
      const child = spawn('open', [url], { stdio: 'ignore' });
      child.on('error', () => done(false));
      child.on('exit', (code) => done(code === 0));
    } catch {
      done(false);
    }
  });
}

// ---- connections -------------------------------------------------------------------------------------------------

/** `session.attach`'s `may`, kept when it is an object of booleans. */
function sessionMayOf(value: unknown): SessionMay | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const may: SessionMay = {};
  for (const key of ['create', 'modify', 'remove', 'reply'] as const) {
    const field = (value as Record<string, unknown>)[key];
    if (typeof field === 'boolean') may[key] = field;
  }
  return may;
}

/** A call's own wait (default {@link CALL_TIMEOUT_MS}), and a signal that stops waiting for its answer. */
export interface DaemonCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

type DaemonCall = <M extends keyof DaemonToAdapter>(method: M, params: DaemonToAdapter[M]['params'], options?: DaemonCallOptions) => Promise<DaemonToAdapter[M]['result']>;

/** An adapter's connection: a WebSocket or an HTTP poller. */
export interface AdapterConnection {
  readonly id: string;
  harness: string | null;
  caps: AdapterCaps;
  /** Said hello with the right token. */
  authed: boolean;
  /** Takes `event` notifications. */
  subscribed: boolean;
  readonly polling: boolean;
  /** Connected with the names from before the rename (see {@link wakeForPeer}). */
  readonly legacyNames?: boolean;
  /** Sessions attached through it, by key. */
  readonly sessions: Map<string, SessionRef>;
  /** Calls the adapter. */
  call: DaemonCall;
  /** Sends a notification. */
  notify(method: string, params: unknown): void;
  /** Fails pending calls and ends open waits. */
  close(): void;
  /** Closes the transport too. */
  terminate(code?: number): void;
}

/** A WebSocket adapter. */
class SocketConnection implements AdapterConnection {
  readonly id = randomBytes(6).toString('hex');
  harness: string | null = null;
  caps: AdapterCaps = {};
  authed = false;
  subscribed = false;
  readonly polling = false;
  readonly sessions = new Map<string, SessionRef>();
  readonly legacyNames: boolean;

  private readonly hub: HarnessHub;
  private readonly ws: WebSocketConnection;
  private readonly pending = new PendingCalls<string>();
  private nextId = 1;

  constructor(hub: HarnessHub, ws: WebSocketConnection, legacyNames = false) {
    this.hub = hub;
    this.ws = ws;
    this.legacyNames = legacyNames;
    ws.handlers = {
      message: (text) => void this.onMessage(text),
      close: () => this.hub.dropConnection(this),
    };
  }

  private send(message: RpcRequest | RpcResponse | { jsonrpc: '2.0'; id: null; error: { code: number; message: string } }): void {
    try {
      const text = JSON.stringify(message);
      this.ws.sendText(this.legacyNames ? linksForPeer(text) : text);
    } catch {
      /* the socket is going away; close handles it */
    }
  }

  call: DaemonCall = (method, params, options = {}) => {
    const id = `d${this.nextId++}`;
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(new OpenArtifactsError('cancelled', `${method} was cancelled`));
    const deadline = options.timeoutMs ?? CALL_TIMEOUT_MS;
    const answer = this.pending.wait(id, {
      // A deadline that is not a positive, finite number ends the call at once, as a timer of that length would.
      timeoutMs: deadline > 0 && Number.isFinite(deadline) ? deadline : 1,
      unref: true,
      onTimeout: () => new OpenArtifactsError('timeout', `${method} timed out`),
      ...(signal ? { signal, onAbort: () => new OpenArtifactsError('cancelled', `${method} was cancelled`) } : {}),
    });
    this.send({ jsonrpc: '2.0', id, method, params });
    return answer as Promise<DaemonToAdapter[typeof method]['result']>;
  };

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  private async onMessage(text: string): Promise<void> {
    let message: Partial<RpcRequest & RpcResponse>;
    try {
      message = JSON.parse(text);
    } catch {
      this.send({ jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.parse, message: 'Parse error' } });
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && !message.method) {
      const id = String(message.id);
      if (!this.pending.has(id)) return;
      if (message.error) this.pending.reject(id, Object.assign(new OpenArtifactsError(message.error.data?.code ?? String(message.error.code), message.error.message ?? 'error'), message.error.data ? { data: message.error.data } : {}));
      else this.pending.resolve(id, message.result);
      return;
    }
    if (typeof message.method !== 'string') return;
    try {
      const result = await this.hub.handle(this, message.method, (message.params ?? {}) as Record<string, unknown>);
      if (message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, result: result ?? null });
    } catch (error) {
      if (message.id === undefined) return;
      const body = errorBody(error);
      this.send({ jsonrpc: '2.0', id: message.id, error: { code: rpcErrorCode(body.code), message: body.message, data: body } });
    }
  }

  close(): void {
    this.pending.rejectAll(() => new OpenArtifactsError('disconnected', 'The adapter disconnected.'));
  }

  terminate(code = 1001): void {
    this.ws.close(code);
  }
}

type PollWaiter = (items: InboxMessage[]) => void;

/**
 * A `wake.deliver` answer as the wake router reads it. `pending`: the message waits in the daemon for a polling
 * adapter's next poll, so no session has it yet (the hub says when a poll takes it, `pollTook`).
 */
export type PendingAnswer = WakeDeliverResult & { pending?: true };

/**
 * An adapter that long-polls over HTTP: `POST /api/open-artifacts.session.attach`, then
 * `POST /api/open-artifacts.session.wait` again and again. It is one session's
 * connection: wakes wait in it until the next poll takes them, and go to the
 * inbox if it goes quiet.
 */
class PollConnection implements AdapterConnection {
  readonly id = `poll-${randomBytes(6).toString('hex')}`;
  harness: string | null;
  caps: AdapterCaps;
  authed = true;
  subscribed = false;
  readonly polling = true;
  readonly sessions = new Map<string, SessionRef>();
  /** Wakes not taken by a poll yet. */
  readonly queue: InboxMessage[] = [];
  /** The open poll's resolver. */
  waiter: PollWaiter | null = null;
  lastSeen = Date.now();
  /** A poll took these out of {@link queue}: only now does the session's adapter have them. */
  took: ((messages: InboxMessage[]) => void) | null = null;
  legacyNames: boolean;

  constructor(harness: string, caps: AdapterCaps, legacyNames = false) {
    this.harness = harness;
    this.legacyNames = legacyNames;
    this.caps = { ...caps, wake: caps.wake ?? {} };
  }

  notify(): void {
    /* polling adapters take no events */
  }

  call: DaemonCall = async (method, params) => {
    if (method !== 'wake.deliver') throw new OpenArtifactsError('unsupported', `${method} is not available to a polling adapter.`);
    const wake = params as DaemonToAdapter['wake.deliver']['params'];
    this.queue.push(wakeForPeer(this, { kind: 'wake', text: wake.text, source: wake.source, artifact: wake.artifact, artifactId: wake.artifactId, at: new Date().toISOString() }));
    const open = !!this.waiter;
    this.flush();
    // With no poll open it waits here, in the daemon, for the adapter's next poll: `pending` says so to the wake router.
    const answer: PendingAnswer = open ? { status: 'delivered' } : { status: 'queued', pending: true };
    return answer as never;
  };

  private hand(): InboxMessage[] {
    const messages = this.queue.splice(0);
    if (messages.length) this.took?.(messages);
    return messages;
  }

  private flush(): void {
    if (!this.waiter || !this.queue.length) return;
    const done = this.waiter;
    this.waiter = null;
    done(this.hand());
  }

  /** The next wakes, or `[]` after `timeoutMs`. One poll at a time: a new one ends the old with `[]`. */
  wait(timeoutMs: number): Promise<InboxMessage[]> {
    this.lastSeen = Date.now();
    this.waiter?.([]);
    if (this.queue.length) return Promise.resolve(this.hand());
    return new Promise((resolveWait) => {
      const finish: PollWaiter = (items) => {
        clearTimeout(timer);
        if (this.waiter === finish) this.waiter = null;
        this.lastSeen = Date.now();
        resolveWait(items);
      };
      const timer = setTimeout(() => finish([]), Math.max(1000, Math.min(timeoutMs, POLL_MAX_MS)));
      timer.unref?.();
      this.waiter = finish;
    });
  }

  /** Quiet past the grace period with no poll open: the session went away without saying so. */
  get stale(): boolean {
    return !this.waiter && Date.now() - this.lastSeen > POLL_GRACE_MS;
  }

  close(): void {
    this.waiter?.([]);
    this.waiter = null;
  }

  terminate(): void {
    this.close();
  }
}

// ---- the hub -----------------------------------------------------------------------------------------------------

/** What the hub needs from the agent tools. */
export interface ToolRunner {
  definitions(workspace?: string | null): ToolDefinition[];
  call(name: string, args: Record<string, unknown>, caller: SessionRef): Promise<ToolCallResult>;
  agentWrote(caller: SessionRef, paths: string[]): { artifacts: string[] };
}

/** Options of {@link HarnessHub}. */
export interface HarnessHubOptions {
  /** The daemon token adapters say in `hello`. */
  token: string;
  version: string;
  tools: ToolRunner;
  inbox: Inbox;
  log: (line: string) => void;
  /** `artifact.open`: show an artifact for a caller. */
  openArtifacts: (url: string, caller: SessionRef) => Promise<{ opened: boolean; view_url?: string }>;
  /** Opens a link in this computer's browser (for harnesses whose profile says `open: "browser"`); `null`: never. */
  browse?: ((url: string) => boolean) | null;
  /**
   * Whether the person has pages that would open in the browser handed to the Open Artifacts Desktop app instead
   * (`settings.json`'s `openInDesktop`). Unset or false: the browser step is as it was.
   */
  openInDesktop?: () => boolean;
  /** Starts the app with an `open-artifacts://` link when it is not connected ({@link systemLaunchDesktop}); `null`: never. */
  launchDesktop?: ((url: string) => Promise<boolean>) | null;
  /**
   * Shows a page in the Orca workspace that holds the session's folder (`orca-open.ts`), when the browser step did not
   * open it: on a computer without a screen, such as a Remote Orca Server, or with `$OPEN_ARTIFACTS_BROWSER` `orca`.
   */
  openInOrca?: ((workspace: string, url: string) => Promise<boolean>) | null;
  /**
   * Whether the Orca of a session's terminal is a server (`orca serve`), seen from a paired desktop: its person is not
   * at this computer, so the session's pages go to Orca, not to this computer's browser. Unset: never.
   */
  orcaServer?: (ref: SessionRef) => Promise<boolean>;
  /** A polling adapter's poll took messages that waited for it in the daemon: the session `key` has them now. */
  pollTook?: (key: string, messages: InboxMessage[]) => void;
  /** A turn of a session ended (it ran, and says it no longer does): what it took of the pages' requests is done. */
  turnEnded?: (session: SessionRef) => void;
  /** The runtime registry and updates (`runtime.ts`): `hello`'s `runtime`, and `runtime.status` / `runtime.update`. */
  runtime?: { hello(harness: string, params: Pick<HelloParams, 'protocols' | 'runtime'>): void; call(method: string, raw: Record<string, unknown>): Promise<unknown> };
}

/** A session the daemon saw attach. */
export interface LiveSession {
  ref: SessionRef;
  /** The connection it is attached through; `null` after it went away. */
  conn: AdapterConnection | null;
  status: SessionStatus | 'detached';
  attachedAt: string;
  /** What the session may do, as `session.attach` said, over its role's defaults (the tools refuse the rest; left out: everything). */
  may?: SessionMay;
  /** The session's role in the harness's policy (`policy.roles`), as `session.attach` said. */
  role?: string;
  /**
   * The artifacts this turn works on ({@link HarnessHub.touch}): their pages show the agent at work while the session
   * runs. Emptied when the turn ends.
   */
  touched?: Set<string>;
}

/** Remembered session data in `sessions.json`. */
interface KnownSession extends SessionRef {
  title?: string;
  seenAt: string;
  /** The Orca pane the session's agent runs in, as its latest hook said (`ORCA_PANE_KEY`): `orca-wake.ts` types into it. */
  orca?: { pane: string };
}

/** Fields a polling adapter sends with `session.*`. */
export interface PollParams extends AttachParams {
  harness?: string;
  agentName?: string;
  timeoutMs?: number;
}

/**
 * Sets a session's status; a turn's end forgets the artifacts it worked on (not a repeated idle: a wake that came while
 * the session was idle waits for the turn it starts).
 */
function setStatus(session: LiveSession, status: SessionStatus): boolean {
  const ended = status !== 'running' && session.status === 'running';
  if (ended) session.touched = undefined;
  session.status = status;
  return ended;
}

/** Adapters, attached sessions, and routing to them. Emits `changed` when any of it changes. */
export class HarnessHub extends EventEmitter<{ changed: [] }> {
  /** Every open connection. */
  readonly connections = new Set<AdapterConnection>();
  /** Attached sessions by key. */
  readonly sessions = new Map<string, LiveSession>();

  private readonly options: HarnessHubOptions;
  /** Process ids registered by hooks and attaches → their session, per harness. */
  private readonly pids = new Map<number, Map<string, SessionRef>>();
  private readonly known: Record<string, KnownSession>;
  /** Polling connections by session key. */
  private readonly polls = new Map<string, PollConnection>();
  /** Active turns of hook-driven sessions (no persistent adapter socket), by session key. */
  private readonly hookTurns = new Map<string, { at: number; touched: Set<string> }>();
  private readonly sweep: ReturnType<typeof setInterval>;
  /** Embedding: origins, host origins, top-level views (`harness-embed.ts`). */
  readonly embed: EmbedViews;
  /** `view.context` and its events (`harness-view.ts`). */
  readonly contexts: ViewContexts;
  /** `sample.create` rounds waiting for their answer, by round id: where their `sample.delta`s go. */
  private readonly sampleRounds = new Map<string, { conn: AdapterConnection; onDelta: (text: string) => void }>();

  constructor(options: HarnessHubOptions) {
    super();
    this.options = options;
    this.embed = new EmbedViews({ broadcast: (event) => this.broadcast(event), connections: () => this.connections, log: options.log });
    this.contexts = new ViewContexts({ broadcast: (event) => this.broadcast(event) });
    this.known = readJson<{ sessions?: Record<string, KnownSession> } | null>(files.sessions(), {})?.sessions ?? {};
    this.sweep = setInterval(() => {
      for (const conn of this.polls.values()) if (conn.stale) this.dropConnection(conn);
      const now = Date.now();
      let dropped = false;
      for (const [key, turn] of this.hookTurns) {
        if (now - turn.at > HOOK_TURN_MAX_MS) {
          if (turn.touched.size) dropped = true;
          this.hookTurns.delete(key);
        }
      }
      if (dropped) this.emit('changed');
    }, 5000);
    this.sweep.unref?.();
  }

  // ---- WebSocket adapters ----

  /** Takes an accepted WebSocket as an adapter connection. */
  accept(ws: WebSocketConnection, options: { legacyNames?: boolean } = {}): AdapterConnection {
    const conn = new SocketConnection(this, ws, options.legacyNames === true);
    this.connections.add(conn);
    return conn;
  }

  /** Forgets a connection; a poller's untaken wakes go to the inbox. */
  dropConnection(conn: AdapterConnection): void {
    if (!this.connections.has(conn)) return;
    conn.close();
    this.connections.delete(conn);
    this.embed.dropConnection(conn);
    if (conn instanceof PollConnection) {
      for (const [key, c] of this.polls) if (c === conn) this.polls.delete(key);
      const key = [...conn.sessions.keys()][0];
      for (const item of conn.queue.splice(0)) if (key) this.options.inbox.append(key, item);
    }
    for (const [key, session] of this.sessions) if (session.conn === conn) this.sessions.set(key, { ...session, conn: null, status: 'detached', touched: undefined });
    this.emit('changed');
    this.options.log(`adapter ${conn.harness ?? '?'} disconnected`);
  }

  // ---- polling adapters ----

  /** A polling adapter's session: its connection, made or found. What waited in the inbox goes with the answer. */
  pollAttach(params: PollParams, options: { legacyNames?: boolean } = {}): { key: string; inbox: InboxMessage[] } {
    const harness = String(params.harness ?? '');
    if (!HARNESS_NAME.test(harness)) throw new OpenArtifactsError('invalid_argument', 'harness: the harness name (body field or X-Open-Artifacts-Harness header).');
    const ref: SessionRef = { harness, session: params.session ?? null, workspace: params.workspace ?? null };
    if (!ref.session) throw new OpenArtifactsError('invalid_argument', 'session.attach needs session (and workspace).');
    const key = this.remember(ref, params.title ? { title: params.title } : {})!;
    let conn = this.polls.get(key);
    if (!conn) {
      conn = new PollConnection(harness, { wake: {}, ...(params.agentName ? { agentName: params.agentName } : {}) }, options.legacyNames === true);
      conn.took = (messages) => this.options.pollTook?.(key, messages);
      this.polls.set(key, conn);
      this.connections.add(conn);
      this.options.log(`adapter ${harness} polling for ${key}`);
    }
    conn.lastSeen = Date.now();
    // The latest attach says which names the poller speaks.
    conn.legacyNames = options.legacyNames === true;
    conn.sessions.set(key, ref);
    const may = sessionMayOf(params.may);
    const role = typeof params.role === 'string' && params.role ? params.role.slice(0, 64) : undefined;
    const status = params.status === 'running' ? 'running' : 'idle';
    const ended = this.endedByAttach(key, status);
    this.sessions.set(key, { ref, conn, status, attachedAt: new Date().toISOString(), ...(may ? { may } : {}), ...(role ? { role } : {}), ...this.touchedKept(key, status) });
    if (ended) this.options.turnEnded?.(ref);
    if (params.pid) this.registerPid(params.pid, ref);
    this.emit('changed');
    return { key, inbox: this.options.inbox.take(key).map((item) => wakeForPeer(conn, item)) };
  }

  private pollOf(params: PollParams): { key: string; conn: PollConnection } {
    const key = sessionKeyOf({ harness: String(params.harness ?? ''), session: params.session ?? null, workspace: params.workspace ?? null });
    const conn = key ? this.polls.get(key) : undefined;
    if (!key || !conn) throw new OpenArtifactsError('unknown_session', 'Attach the session first (POST /api/open-artifacts.session.attach).', { status: 404 });
    return { key, conn };
  }

  /** One long poll: the next wakes for the session, or `[]` after the timeout or when `signal` aborts. */
  async pollWait(params: PollParams, signal?: AbortSignal): Promise<{ messages: InboxMessage[] }> {
    const { conn } = this.pollOf(params);
    const waiting = conn.wait(Number(params.timeoutMs) || 25_000);
    // The caller hung up: end this poll (not a newer one), so a wake is not handed to a request nobody reads.
    const mine = conn.waiter;
    signal?.addEventListener('abort', () => (conn.waiter === mine ? mine?.([]) : undefined), { once: true });
    return { messages: await waiting };
  }

  /** A polling session's agent status. */
  pollStatus(params: PollParams): { ok: true } {
    const { key } = this.pollOf(params);
    const session = this.sessions.get(key);
    if (session && setStatus(session, params.status === 'running' ? 'running' : 'idle')) this.options.turnEnded?.(session.ref);
    this.emit('changed');
    return { ok: true };
  }

  /** A polling session ends. */
  pollDetach(params: PollParams): { ok: true } {
    try {
      this.dropConnection(this.pollOf(params).conn);
    } catch {
      /* already gone */
    }
    return { ok: true };
  }

  // ---- sessions ----

  private persist(): void {
    writeJson(files.sessions(), { sessions: this.known });
  }

  /**
   * Remembers a session in `sessions.json`; returns its key. `orca`: the Orca pane its hook said it runs in, or `null`
   * when its hook said none (it left Orca); left out, the pane known stays. A pane runs one agent at a time: the
   * session whose hook names it now has it, and any other that had it no longer does (its agent ended there, and a
   * line typed into the pane would reach this one).
   */
  remember(ref: SessionRef, extra: { title?: string; orca?: { pane: string } | null } = {}): string | null {
    const key = sessionKeyOf(ref);
    if (!key) return null;
    const before = this.known[key];
    const { orca, ...rest } = extra;
    // A call that does not know the folder keeps the one a hook said.
    const next: KnownSession = { ...(before ?? {}), ...ref, workspace: ref.workspace || before?.workspace || null, ...rest, seenAt: new Date().toISOString() };
    if (orca) {
      next.orca = { pane: orca.pane };
      for (const [other, session] of Object.entries(this.known)) {
        if (other === key || !session.orca || !sameOrcaPane(session.orca.pane, orca.pane)) continue;
        const left: KnownSession = { ...session };
        delete left.orca;
        this.known[other] = left;
        this.options.log(`session ${other} is no longer in the Orca pane ${orca.pane}: ${key} runs there now`);
      }
    } else if (orca === null) delete next.orca;
    this.known[key] = next;
    this.persist();
    return key;
  }

  /**
   * The Orca pane session `ref`'s agent runs in: the one its latest hook said, or the session id itself for an `orca`
   * session (its MCP server takes the id from `ORCA_PANE_KEY`). `null` when it is not known to be in Orca.
   */
  orcaPaneOf(ref: SessionRef): string | null {
    if (ref.harness === 'orca') return orcaPaneKey(ref.session);
    const key = sessionKeyOf(ref);
    return orcaPaneKey(key ? this.known[key]?.orca?.pane : null);
  }

  /**
   * The folder session `ref` works in, when the call does not say: the one its hook said (`sessions.json`), else what
   * its profile's `sessionWorkspace` finds (Codex: the thread's own record).
   */
  workspaceOf(ref: SessionRef): string | null {
    if (ref.workspace) return ref.workspace;
    if (!ref.session) return null;
    const key = sessionKeyOf(ref);
    return (key ? this.known[key]?.workspace : null) ?? sessionWorkspaceOf(ref.harness)?.(ref.session) ?? null;
  }

  /** A session ref registered for one of these process ids (hooks, attaches). */
  byPid(pids: number[], harness?: string): SessionRef | null {
    const want = harness && harness !== 'mcp' && harness !== 'unknown' ? harness : null;
    for (const pid of pids) {
      const byHarness = this.pids.get(Number(pid));
      if (!byHarness) continue;
      if (want) {
        const ref = byHarness.get(want);
        if (ref) return ref;
      } else {
        let last: SessionRef | null = null;
        for (const ref of byHarness.values()) last = ref;
        if (last) return last;
      }
    }
    return null;
  }

  /**
   * The most recently seen session for `harness` in `sessions.json`, for MCP bridges that start before any session
   * exists and share no ancestor PID with hooks (e.g. Antigravity on Windows, detached language servers, or after a
   * daemon restart). When `workspace` is given, only sessions in that workspace match.
   */
  recentSession(harness: string, workspace?: string | null, maxAgeMs = recentSessionMaxAgeMs()): SessionRef | null {
    if (!harness || harness === 'mcp' || harness === 'unknown') return null;
    const cutoff = Date.now() - maxAgeMs;
    const candidates = Object.values(this.known)
      .filter((s) => {
        if (s.harness !== harness || !s.session) return false;
        const seen = Date.parse(s.seenAt);
        return Number.isFinite(seen) && seen >= cutoff;
      })
      .sort((a, b) => Date.parse(b.seenAt) - Date.parse(a.seenAt));
    if (!candidates.length) return null;
    if (workspace) {
      const match = candidates.find((s) => !!s.workspace && samePath(s.workspace, workspace));
      return match ? { harness: match.harness, session: match.session, workspace: match.workspace || workspace } : null;
    }
    const latest = candidates[0]!;
    return { harness: latest.harness, session: latest.session, workspace: latest.workspace || null };
  }

  /** Maps a process id to a session, so MCP calls from its children map to it. */
  registerPid(pid: number, ref: SessionRef): void {
    const num = Number(pid);
    if (num <= 1) return;
    let byHarness = this.pids.get(num);
    if (!byHarness) this.pids.set(num, (byHarness = new Map()));
    byHarness.delete(ref.harness);
    byHarness.set(ref.harness, ref);
  }

  /** What the harness calls its agent: the connected adapter's word, else the profile's. */
  agentNameOf(harness: string | null | undefined): string {
    if (!harness) return 'Agent';
    for (const conn of this.connections) {
      if (conn.authed && conn.harness === harness && typeof conn.caps.agentName === 'string' && conn.caps.agentName) return conn.caps.agentName;
    }
    return harnessProfile(harness).agentName || 'Agent';
  }

  /**
   * Whether the daemon can start a turn in an idle session of the harness: a connected adapter that takes wakes can,
   * else the profile says (`wakesIdle: false` for apps with no way in, such as Cursor).
   */
  wakesIdle(harness: string | null | undefined): boolean {
    if (!harness) return true;
    for (const conn of this.connections) if (conn.authed && conn.harness === harness && conn.caps.wake) return true;
    return harnessProfile(harness).wakesIdle !== false;
  }

  /**
   * A hook (`UserPromptSubmit` / `PreInvocation`, or `Stop` continuing with waiting messages) says an unattached
   * session is running a turn now: subsequent tool calls and inbox wakes in this turn mark their artifacts at work
   * until `Stop` runs with no waiting messages ({@link hookStopped}).
   */
  hookRunning(keys: readonly (string | null | undefined)[]): void {
    const now = Date.now();
    for (const key of keys) {
      if (!key || this.sessions.get(key)?.conn) continue;
      const existing = this.hookTurns.get(key);
      if (existing) existing.at = now;
      else this.hookTurns.set(key, { at: now, touched: new Set() });
    }
  }

  /** A `Stop` hook with nothing left to hand over ended the turn of `keys`. */
  hookStopped(keys: readonly (string | null | undefined)[]): void {
    let changed = false;
    for (const key of keys) {
      if (!key) continue;
      const turn = this.hookTurns.get(key);
      if (!turn) continue;
      if (turn.touched.size) changed = true;
      this.hookTurns.delete(key);
    }
    if (changed) this.emit('changed');
  }

  /**
   * The session works on artifact `artifactId` in this turn: an artifact tool named or made it, it wrote the
   * artifact's files, it opened it, or a wake for it reached the session. Tool calls and writes count while the session
   * runs; a wake counts at any time, since it starts the turn that answers it. The turn's end forgets them.
   */
  touch(ref: SessionRef | string | null | undefined, artifactId: string, how: 'call' | 'wake' = 'call'): void {
    const key = typeof ref === 'string' ? ref : sessionKeyOf(ref);
    const session = key ? this.sessions.get(key) : undefined;
    if (session?.conn) {
      if (how === 'call' && session.status !== 'running') return;
      if (session.touched?.has(artifactId)) return;
      (session.touched ??= new Set()).add(artifactId);
      if (session.status === 'running') this.emit('changed');
      return;
    }
    const turn = key ? this.hookTurns.get(key) : undefined;
    if (!turn) return;
    turn.at = Date.now();
    if (turn.touched.has(artifactId)) return;
    turn.touched.add(artifactId);
    this.emit('changed');
  }

  /** The session runs a turn that works on artifact `artifactId` ({@link touch}): its pages show the agent at work. */
  workingOn(ref: SessionRef | null | undefined, artifactId: string): boolean {
    const key = ref ? sessionKeyOf(ref) : null;
    const session = key ? this.sessions.get(key) : undefined;
    if (session?.conn) return session.status === 'running' && !!session.touched?.has(artifactId);
    const turn = key ? this.hookTurns.get(key) : undefined;
    if (!turn) return false;
    if (Date.now() - turn.at > HOOK_TURN_MAX_MS) {
      this.hookTurns.delete(key!);
      return false;
    }
    return turn.touched.has(artifactId);
  }

  /** On a fresh attach: whether the session ran a turn before and attaches as no longer running (the turn ended meanwhile). */
  private endedByAttach(key: string, status: SessionStatus): boolean {
    return status !== 'running' && this.sessions.get(key)?.status === 'running';
  }

  /** Whether the session with this key is attached through an adapter, which says when its turns start and end. */
  attached(key: string): boolean {
    return !!this.sessions.get(key)?.conn;
  }

  /** On a fresh attach: what the session's turn worked on, kept while it still runs (an adapter that reconnected mid-turn). */
  private touchedKept(key: string, status: SessionStatus): { touched?: Set<string> } {
    const before = this.sessions.get(key);
    return status === 'running' && before?.status === 'running' && before.touched ? { touched: before.touched } : {};
  }

  /** Live state of a session. */
  statusOf(ref: SessionRef | null | undefined): { live: boolean; status: OwnerStatus; wakeMode?: 'draft'; harnessTitle?: string } {
    const session = ref ? this.sessions.get(sessionKeyOf(ref) ?? '') : undefined;
    // A harness that drafts what it is sent: the Shell's Send button says so up front.
    const draft = ref && this.wakeModeOf(ref.harness) === 'draft' ? { wakeMode: 'draft' as const } : {};
    // The name the Shell shows a person; none when the profile gives no title of its own.
    const harnessTitle = ref ? this.titleOf(ref.harness) : undefined;
    const named = { ...draft, ...(harnessTitle ? { harnessTitle } : {}) };
    if (!session?.conn) return { live: false, status: 'offline', ...named };
    return { live: true, status: session.status === 'running' ? 'running' : 'idle', ...named };
  }

  /** A harness's display name from its profile, or `undefined` when the profile gives none (its title is its id). */
  titleOf(harness: string): string | undefined {
    const title = harnessProfile(harness).title;
    return title && title !== harness ? title : undefined;
  }

  /**
   * The sessions seen lately (`sessions.json`, {@link RECENT_SESSION_WINDOW_MS}) that are not attached now, of the
   * harnesses `ready` says can be nudged now: the most recently seen first, at most {@link RECENT_SESSIONS_MAX} a
   * harness. `ready` is asked once a harness.
   */
  recentSessions(ready: (harness: string) => boolean, now = Date.now()): RecentSessionInfo[] {
    const can = new Map<string, boolean>();
    const count = new Map<string, number>();
    const out: RecentSessionInfo[] = [];
    const seen = Object.entries(this.known)
      .map(([key, s]) => ({ key, s, at: Date.parse(s.seenAt) }))
      .filter(({ at }) => Number.isFinite(at) && at >= now - RECENT_SESSION_WINDOW_MS)
      .sort((a, b) => b.at - a.at);
    for (const { key, s } of seen) {
      if (!nudgeableSession(s.session) || s.harness === 'mcp' || s.harness === 'unknown' || this.sessions.get(key)?.conn) continue;
      if (!can.has(s.harness)) can.set(s.harness, ready(s.harness));
      const listed = count.get(s.harness) ?? 0;
      if (!can.get(s.harness) || listed >= RECENT_SESSIONS_MAX) continue;
      count.set(s.harness, listed + 1);
      const harnessTitle = this.titleOf(s.harness);
      out.push({ key, harness: s.harness, ...(harnessTitle ? { harnessTitle } : {}), session: s.session, workspace: s.workspace || null, ...(s.title ? { title: s.title } : {}), seenAt: s.seenAt });
    }
    return out;
  }

  /** The folders known sessions worked in (`sessions.json`), the most recently seen first. */
  workspaces(limit = 20): string[] {
    const seen = Object.values(this.known)
      .filter((s) => !!s.workspace)
      .sort((a, b) => (Date.parse(b.seenAt) || 0) - (Date.parse(a.seenAt) || 0))
      .map((s) => s.workspace!);
    return [...new Set(seen)].slice(0, limit);
  }

  /** `GET /api/open-artifacts.harnesses`. */
  info(): HarnessesResponse {
    const adapters: AdapterInfo[] = [...this.connections]
      .filter((c) => c.authed && c.harness)
      .map((c) => ({ id: c.id, harness: c.harness!, caps: c.caps, sessions: [...c.sessions.keys()], polling: c.polling }));
    const sessions: HarnessesResponse['sessions'] = [...this.sessions.entries()].map(([key, s]) => {
      const title = this.known[key]?.title;
      return {
        key,
        ...s.ref,
        status: s.conn ? (s.status === 'running' ? 'running' : 'idle') : 'offline',
        live: !!s.conn,
        ...(title ? { title } : {}),
      };
    });
    const names = new Set<string>([...adapters.map((a) => a.harness), ...sessions.map((s) => s.harness)]);
    const harnesses: HarnessInfo[] = [...names].sort().map((name) => {
      const profile = harnessProfile(name);
      return {
        name,
        title: profile.title,
        agentName: this.agentNameOf(name),
        connected: adapters.some((a) => a.harness === name),
        sessions: sessions.filter((s) => s.harness === name).map(({ live: _live, ...s }) => s),
      };
    });
    return { harnesses, adapters, sessions };
  }

  /** The connection that can act for `ref` now. */
  connectionFor(ref: SessionRef): AdapterConnection | null {
    const session = this.sessions.get(sessionKeyOf(ref) ?? '');
    if (session?.conn) return session.conn;
    // The harness's adapter is up but the session is not attached: an adapter that can resume sessions takes it.
    for (const conn of this.connections) if (conn.authed && conn.harness === ref.harness && conn.caps.wake?.resume) return conn;
    return null;
  }

  /** Live delivery: the adapter's answer, or `null` when no adapter can take it. */
  async deliver(ref: SessionRef, payload: WakePayload): Promise<PendingAnswer | WakeDeliverStatus | null> {
    const conn = this.connectionFor(ref);
    if (!conn?.caps.wake) return null;
    // The whole answer: the wake router checks it, and a `session` in it hands the artifact over (`wake.ts`).
    const result = (await conn.call('wake.deliver', wakeForPeer(conn, { session: ref.session ?? null, workspace: ref.workspace ?? null, ...payload }))) as unknown;
    // `pending` is the daemon's own word (a poller's queue): an adapter's answer never carries it.
    if (!(conn instanceof PollConnection) && result && typeof result === 'object') delete (result as PendingAnswer).pending;
    return (result as PendingAnswer | WakeDeliverStatus | null | undefined) ?? null;
  }

  /** When a hook, call or attach last saw `ref`'s session (`sessions.json`), ms since the epoch, or `null`. */
  seenAt(ref: SessionRef | null | undefined): number | null {
    const key = sessionKeyOf(ref);
    const seen = key ? Date.parse(this.known[key]?.seenAt ?? '') : NaN;
    return Number.isFinite(seen) ? seen : null;
  }

  /**
   * Whether a session of the harness that is not attached can still be reached: an adapter of it that resumes
   * sessions is connected, or its profile says it does (`caps.wake.resume`). Offline is then not gone.
   */
  resumes(harness: string): boolean {
    for (const conn of this.connections) if (conn.authed && conn.harness === harness && conn.caps.wake?.resume) return true;
    return harnessProfile(harness).caps?.wake?.resume === true;
  }

  /** How the harness's adapter takes wakes: `draft` when it puts them in the session's draft for the person to send. */
  wakeModeOf(harness: string | null | undefined): 'auto' | 'draft' {
    if (!harness) return 'auto';
    for (const conn of this.connections) if (conn.authed && conn.harness === harness && conn.caps.wake) return conn.caps.wake.mode === 'draft' ? 'draft' : 'auto';
    return harnessProfile(harness).caps?.wake?.mode === 'draft' ? 'draft' : 'auto';
  }

  /** Whether the caller's harness can show an artifact (`host.open`). */
  canOpen(ref: SessionRef | null): boolean {
    return !!ref && !!this.connectionFor(ref)?.caps.open;
  }

  /** Whether the caller's profile has pages shown in this computer's browser when its app cannot show them. */
  private browserFor(ref: SessionRef | null): boolean {
    return !!ref && !!this.options.browse && harnessProfile(ref.harness).open === 'browser';
  }

  /** Whether the daemon can show an artifact for the caller: in its app, or in the browser its profile names. */
  canShow(ref: SessionRef | null): boolean {
    return this.canOpen(ref) || this.browserFor(ref);
  }

  /**
   * Shows an artifact for the caller, for the agent: in its app (`host.open`), else in this computer's browser when
   * the harness's profile says `open: "browser"`, else (no screen here, `$OPEN_ARTIFACTS_BROWSER` `orca`, or the session
   * is in a terminal of an Orca server) in the Orca workspace that holds the session's folder. Not for the person's own clicks, whose page is already in front of
   * them. `null` when it was shown nowhere.
   */
  async show(ref: SessionRef | null, params: { url: string; view_url: string; title?: string }): Promise<'app' | 'desktop' | 'browser' | 'orca' | null> {
    if (await this.hostOpen(ref, params)) return 'app';
    if (!this.browserFor(ref)) return null;
    // A session in a terminal of an Orca server: its person is at the paired desktop, not at this computer's screen
    // (which a server with a remote desktop session has); its pages go to Orca there.
    const elsewhere = !!ref && !!this.orcaPaneOf(ref) && !!this.options.orcaServer && (await this.options.orcaServer(ref).catch(() => false));
    // The person's setting: the step that would open the browser goes to the Open Artifacts Desktop app.
    if (!elsewhere && this.options.openInDesktop?.() && (await this.desktopOpen(params))) return 'desktop';
    // `$OPEN_ARTIFACTS_BROWSER` `orca`: agents' pages go to Orca, not the browser (a sign-in link still opens there).
    if (!elsewhere && automaticOpening(process.env) !== 'orca' && this.options.browse?.(params.view_url)) return 'browser';
    const orca = this.options.openInOrca;
    if (ref?.workspace && orca && (await orca(ref.workspace, params.view_url).catch(() => false))) {
      this.options.log(`open ${params.url}: shown in Orca`);
      return 'orca';
    }
    return null;
  }

  /**
   * Hands a page to the Open Artifacts Desktop app: through its adapter when it is connected (`host.open`, no session),
   * else (not running) by starting it with the artifact's `open-artifacts://` link. False when neither showed it, or
   * the running app declined it (the browser then).
   */
  private async desktopOpen(params: { url: string; view_url: string; title?: string }): Promise<boolean> {
    let asked = false;
    for (const conn of this.connections) {
      if (!conn.authed || !isDesktopHarness(conn.harness) || !conn.caps.open) continue;
      asked = true;
      const extras = this.embed.openExtras(conn, null, params.url);
      const result = await conn.call('host.open', { session: null, ...params, ...extras }).catch(() => null);
      if (result?.opened) {
        this.options.log(`open ${params.url}: shown in Open Artifacts Desktop`);
        return true;
      }
    }
    // The app is running and declined (it could not show this page): starting it again would not help; the browser.
    if (asked) {
      this.options.log(`open ${params.url}: Open Artifacts Desktop did not show it; the browser instead`);
      return false;
    }
    const launch = this.options.launchDesktop;
    if (!launch || !/^open-artifacts:\/\/artifact\//.test(currentArtifactsUrl(params.url))) return false;
    const launched = await launch(params.url).catch(() => false);
    this.options.log(`open ${params.url}: ${launched ? 'started Open Artifacts Desktop with the link' : 'Open Artifacts Desktop could not be started; the browser instead'}`);
    return launched;
  }

  /** Asks the caller's harness to show an artifact (`host.open`), when it can. */
  async hostOpen(ref: SessionRef | null, params: { url: string; view_url: string; title?: string }): Promise<boolean> {
    const conn = ref ? this.connectionFor(ref) : null;
    if (!ref || !conn?.caps.open) return false;
    const extras = this.embed.openExtras(conn, ref.session ?? null, params.url);
    const result = await conn.call('host.open', { session: ref.session ?? null, ...params, ...extras }).catch(() => null);
    return !!result?.opened;
  }

  /** The connections that answer `sample.create`: WebSocket adapters that said hello with `caps.sample` (a poller cannot be called). */
  samplers(): AdapterConnection[] {
    return [...this.connections].filter((c) => c.authed && !!c.harness && !c.polling && !!c.caps.sample && typeof c.caps.sample === 'object');
  }

  /**
   * One model round on an adapter (`sample.create`): its `sample.delta`s go to `onDelta`, the answer resolves. When
   * `signal` aborts, or `timeoutMs` passes, the adapter is sent `sample.cancel` and the round rejects (`cancelled`,
   * `timeout`); a connection that drops rejects it `disconnected`; an adapter's refusal rejects with its `data.code`.
   */
  async sampleRound(
    conn: AdapterConnection,
    params: HarnessSampleCreateParams,
    options: { onDelta: (text: string) => void; signal: AbortSignal; timeoutMs: number },
  ): Promise<HarnessSampleCreateResult> {
    const id = params.id;
    if (this.sampleRounds.has(id)) throw new OpenArtifactsError('conflict', `The round ${id} is running already.`);
    this.sampleRounds.set(id, { conn, onDelta: options.onDelta });
    const cancel = (): void => {
      if (this.connections.has(conn)) conn.notify('sample.cancel', { id });
    };
    options.signal.addEventListener('abort', cancel, { once: true });
    try {
      return await conn.call('sample.create', params, { timeoutMs: options.timeoutMs, signal: options.signal });
    } catch (error) {
      if ((error as OpenArtifactsError)?.code === 'timeout') cancel();
      throw error;
    } finally {
      options.signal.removeEventListener('abort', cancel);
      this.sampleRounds.delete(id);
    }
  }

  /** The connections that lend their app's MCP servers (`caps.mcp`, feature `mcp.proxy`): WebSocket adapters only. */
  mcpProxies(): AdapterConnection[] {
    return [...this.connections].filter((c) => c.authed && !!c.harness && !c.polling && c.caps.mcp === true);
  }

  /**
   * One page's tool call on an adapter (`mcp.callTool`). When `signal` aborts or the time passes, the adapter is sent
   * `mcp.cancel` and the call rejects (`cancelled`, `timeout`).
   */
  async mcpCall(conn: AdapterConnection, params: HarnessMcpCallToolParams, signal: AbortSignal): Promise<PageMcpToolResult> {
    const cancel = (): void => {
      if (this.connections.has(conn)) conn.notify('mcp.cancel', { id: params.id });
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await conn.call('mcp.callTool', params, { timeoutMs: HARNESS_MCP_CALL_TIMEOUT_MS, signal });
    } catch (error) {
      if ((error as OpenArtifactsError)?.code === 'timeout') cancel();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  /**
   * The connection `id` (as {@link info} lists it in `adapters[].id`) when its app can start a session: a WebSocket
   * adapter that said hello with `caps.sessions.start` (a poller cannot be called). `null` when there is none.
   */
  sessionStarter(id: string): AdapterConnection | null {
    for (const conn of this.connections) if (conn.id === id && conn.authed && !!conn.harness && !conn.polling && conn.caps.sessions?.start === true) return conn;
    return null;
  }

  /**
   * Has the app of adapter `adapterId` start a new session (`session.start`). `null` when no such adapter is
   * connected or it does not declare `caps.sessions.start`. The answer is read strictly: `started` only when the
   * adapter said `true`, `session` and `workspace` only when they are non-empty strings of a sane length. A call that
   * fails (no answer in {@link SESSION_START_TIMEOUT_MS}, the adapter disconnected, or it answered an error) rejects.
   */
  async startSession(adapterId: string, params: SessionStartParams): Promise<{ harness: string; result: SessionStartResult } | null> {
    const conn = this.sessionStarter(adapterId);
    if (!conn) return null;
    const harness = conn.harness!;
    const raw = (await conn.call('session.start', params, { timeoutMs: SESSION_START_TIMEOUT_MS })) as unknown;
    const said = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() && value.length <= max ? value : null);
    const session = text(said.session, STARTED_SESSION_MAX);
    const workspace = text(said.workspace, STARTED_WORKSPACE_MAX);
    const started = said.started === true;
    return { harness, result: { started, ...(started && session ? { session } : {}), ...(started && workspace ? { workspace } : {}) } };
  }

  /**
   * The models a new session of adapter `adapterId`'s app can run on (`session.models`), read by
   * {@link sessionModelsOf} before anyone sees them. Only an adapter {@link sessionStarter} finds, whose caps also say
   * `sessions.models`, is asked. `{ models: [] }`, never a throw, for any other adapter and for a call that fails (no
   * answer in {@link SESSION_MODELS_TIMEOUT_MS}, the adapter disconnected, or it answered an error): the person then
   * starts the session on the app's default.
   */
  async sessionModels(adapterId: string): Promise<SessionModelsResult> {
    const conn = this.sessionStarter(adapterId);
    if (!conn || conn.caps.sessions?.models !== true) return { models: [] };
    try {
      return sessionModelsOf(await conn.call('session.models', {}, { timeoutMs: SESSION_MODELS_TIMEOUT_MS }));
    } catch (error) {
      const { code, message } = errorBody(error);
      this.options.log(`session.models on ${conn.harness} failed (${code}): ${message}`);
      return { models: [] };
    }
  }

  /** Sends an event to every subscribed adapter. */
  broadcast(event: HarnessEvent): void {
    for (const conn of this.connections) if (conn.authed && conn.subscribed) conn.notify('event', event);
  }

  private callerOf(conn: AdapterConnection, params: SessionParams & { caller?: SessionParams }): SessionRef {
    const caller = params.caller ?? {};
    return {
      harness: conn.harness ?? 'unknown',
      session: caller.session ?? params.session ?? null,
      workspace: caller.workspace ?? params.workspace ?? null,
    };
  }

  /** Answers one adapter call. */
  async handle(conn: AdapterConnection, method: string, raw: Record<string, unknown>): Promise<unknown> {
    if (method === 'hello') {
      const params = raw as unknown as HelloParams;
      if (params.token !== this.options.token) throw new OpenArtifactsError('unauthorized', 'Bad token: read it from daemon.json.');
      if (typeof params.harness !== 'string' || !HARNESS_NAME.test(params.harness)) throw new OpenArtifactsError('invalid_argument', 'hello needs a harness name.');
      const protocol = negotiateProtocol(params.protocols);
      conn.authed = true;
      conn.harness = params.harness;
      conn.caps = params.caps ?? {};
      const kit = params.kit && typeof params.kit.name === 'string' ? ` via ${params.kit.name}@${params.kit.version}` : '';
      this.options.log(`adapter ${conn.harness} connected${kit} (protocol ${protocol}, ${JSON.stringify(conn.caps)})`);
      if (params.profile !== undefined) this.saveProfile(params.harness, params.profile);
      try {
        this.options.runtime?.hello(params.harness, params);
      } catch (error) {
        this.options.log(`runtime: recording ${params.harness}'s runtime failed: ${(error as Error)?.message ?? error}`);
      }
      this.emit('changed');
      const hello: HelloResult = { protocol, daemon: this.options.version, connection: conn.id, features: [...HARNESS_FEATURES] };
      return hello;
    }
    if (!conn.authed || !conn.harness) throw new OpenArtifactsError('unauthorized', 'Say hello first.');
    const harness = conn.harness;
    if (method === 'sample.delta') {
      // A notification: more text of a round this connection was sent; anything else is dropped.
      const round = typeof raw.id === 'string' ? this.sampleRounds.get(raw.id) : undefined;
      if (round && round.conn === conn && typeof raw.text === 'string' && raw.text) round.onDelta(raw.text);
      return null;
    }
    switch (method as keyof AdapterToDaemon) {
      case 'session.attach': {
        const params = raw as AttachParams;
        const ref: SessionRef = { harness, session: params.session ?? null, workspace: params.workspace ?? null };
        const key = this.remember(ref, params.title ? { title: params.title } : {});
        if (!key) throw new OpenArtifactsError('invalid_argument', 'session.attach needs session or workspace.');
        const may = sessionMayOf(params.may);
        const role = typeof params.role === 'string' && params.role ? params.role.slice(0, 64) : undefined;
        const status = params.status === 'running' ? 'running' : 'idle';
        const ended = this.endedByAttach(key, status);
        this.sessions.set(key, { ref, conn, status, attachedAt: new Date().toISOString(), ...(may ? { may } : {}), ...(role ? { role } : {}), ...this.touchedKept(key, status) });
        if (ended) this.options.turnEnded?.(ref);
        conn.sessions.set(key, ref);
        if (params.pid) this.registerPid(params.pid, ref);
        this.emit('changed');
        // What waited for this session goes with the answer.
        return { key, inbox: this.options.inbox.take(key).map((item) => wakeForPeer(conn, item)) };
      }
      case 'session.status': {
        const params = raw as unknown as SessionParams & { status: SessionStatus };
        const session = this.sessions.get(sessionKeyOf({ harness, session: params.session ?? null, workspace: params.workspace ?? null }) ?? '');
        if (session && setStatus(session, params.status === 'running' ? 'running' : 'idle')) this.options.turnEnded?.(session.ref);
        this.emit('changed');
        return { ok: true };
      }
      case 'session.detach': {
        const params = raw as unknown as SessionParams;
        const key = sessionKeyOf({ harness, session: params.session ?? null, workspace: params.workspace ?? null });
        if (key) {
          this.sessions.delete(key);
          conn.sessions.delete(key);
        }
        this.emit('changed');
        return { ok: true };
      }
      case 'session.rename': {
        const params = raw as unknown as SessionParams & { title: string };
        this.remember({ harness, session: params.session ?? null, workspace: params.workspace ?? null }, { title: String(params.title ?? '') });
        this.emit('changed');
        return { ok: true };
      }
      case 'tools.list':
        return { tools: this.options.tools.definitions(this.callerOf(conn, raw as SessionParams).workspace) };
      case 'tools.call': {
        const params = raw as unknown as AdapterToDaemon['tools.call']['params'];
        return this.options.tools.call(String(params.name), params.arguments ?? {}, this.callerOf(conn, params));
      }
      case 'agent.wrote': {
        const params = raw as unknown as AdapterToDaemon['agent.wrote']['params'];
        const paths = Array.isArray(params.paths) ? params.paths.filter((p): p is string => typeof p === 'string') : [];
        return { ok: true, ...this.options.tools.agentWrote(this.callerOf(conn, params), paths) };
      }
      case 'artifact.open': {
        const params = raw as unknown as AdapterToDaemon['artifact.open']['params'];
        return this.options.openArtifacts(String(params.url), this.callerOf(conn, params));
      }
      case 'inbox.take': {
        const key = sessionKeyOf(this.callerOf(conn, raw));
        return { messages: key ? this.options.inbox.take(key).map((item) => wakeForPeer(conn, item)) : [] };
      }
      case 'inbox.wait': {
        const params = raw as AdapterToDaemon['inbox.wait']['params'];
        const key = sessionKeyOf(this.callerOf(conn, params));
        if (!key) throw new OpenArtifactsError('invalid_argument', 'inbox.wait needs session or workspace.');
        const timeout = Math.min(Number(params.timeoutMs) || 600_000, INBOX_WAIT_MAX_MS);
        return { messages: (await this.options.inbox.wait(key, timeout)).map((item) => wakeForPeer(conn, item)) };
      }
      case 'inbox.return': {
        // Only this connection's own harness: an adapter puts back what it took for its sessions.
        const params = raw as unknown as AdapterToDaemon['inbox.return']['params'];
        const key = sessionKeyOf(this.callerOf(conn, params));
        if (!key) throw new OpenArtifactsError('invalid_argument', 'inbox.return needs session or workspace.');
        const messages = returnedMessages(params.messages);
        this.options.inbox.giveBack(key, messages);
        if (messages.length) this.options.log(`adapter ${harness}: ${messages.length} message(s) for ${key} put back in its inbox`);
        return { ok: true, returned: messages.length };
      }
      case 'subscribe':
        conn.subscribed = (raw as { on?: boolean }).on !== false;
        return { ok: true };
      // Each answered by its own module (`harness-skill.ts`, `harness-embed.ts`, `harness-view.ts`), listed in features.
      case 'skill.get':
      case 'commands.list':
        return handleSkillCall(method as (typeof SKILL_METHODS)[number], raw, { harness, caller: this.callerOf(conn, raw), caps: conn.caps, version: this.options.version, tools: this.options.tools });
      case 'embed.origins':
      case 'shell.command':
      case 'view.open':
        return handleEmbedCall(method as (typeof EMBED_METHODS)[number], raw, { harness, caller: this.callerOf(conn, raw), conn, views: this.embed });
      case 'view.context':
        return handleViewCall(method as (typeof VIEW_METHODS)[number], raw, { harness, caller: this.callerOf(conn, raw), contexts: this.contexts });
      case 'runtime.status':
      case 'runtime.update':
        if (!this.options.runtime) throw new OpenArtifactsError('method_not_found', `Unknown method ${method}.`);
        return this.options.runtime.call(method, raw);
      default:
        throw new OpenArtifactsError('method_not_found', `Unknown method ${method}.`);
    }
  }

  /** Keeps the profile an adapter reported in `hello` (see `saveAdapterProfile`); a failure only logs. */
  private saveProfile(harness: string, profile: unknown): void {
    try {
      const result = saveAdapterProfile(harness, profile);
      if (result.dropped.length) this.options.log(`adapter ${harness} profile: left out ${result.dropped.join(', ')}`);
      if (result.saved) this.options.log(`adapter ${harness} profile saved`);
      else if (result.reason === 'user_file') this.options.log(`adapter ${harness} profile not saved: the person's own profile is in place`);
    } catch (error) {
      this.options.log(`adapter ${harness} profile not saved: ${(error as Error).message}`);
    }
  }

  /** Closes every connection. */
  close(): void {
    clearInterval(this.sweep);
    this.embed.close();
    this.contexts.close();
    for (const conn of this.connections) {
      conn.close();
      conn.terminate(1001);
    }
    this.connections.clear();
  }
}
