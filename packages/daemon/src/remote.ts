/**
 * Cloud remotes: the hosts this daemon is linked to (`remotes.json`, mode 0600) and a client for each host's Link API
 * (`/api/open-artifacts.link.*`, see the protocol's `link.ts`).
 *
 * Signing in is a device flow: the daemon asks `link.device` for a code, shows the person the approval page, and
 * polls `link.token` until they approve ({@link pollDeviceToken}). The access token it gets back is short lived;
 * {@link LinkClient} trades the refresh token for a new pair when it runs out or a route answers 401, one trade at a
 * time however many calls wait for it. A refresh token the host no longer takes means the person must sign in again:
 * calls then fail with `not signed in to <name>`.
 */

import {
  LINK_API_PREFIX,
  LINK_ROUTES,
  OpenArtifactsError,
  currentActionName,
  fetchCurrentOrLegacy,
  headerOrLegacy,
  legacyActionName,
  type PeerNames,
  TYPE_PUBLISHER_HEADER,
  type LinkArtifact,
  type LinkArtifactsResult,
  type FolderNoteAnswer,
  type FolderNoteWrite,
  type TrashEmptyPreview,
  type TrashEmptyResult,
  LINK_FOLDER_ROUTES,
  type FolderShareRequest,
  type FolderShareView,
  type LinkFolderPut,
  type LinkFolderPutResult,
  type LinkDeviceRequest,
  type LinkDeviceStart,
  type LinkEvent,
  type LinkFilesResult,
  type LinkHello,
  type LinkManifest,
  type LinkToken,
  type LinkTokenError,
  type LinkTokenRequest,
  type LinkUser,
  type LinkTypeImportResult,
  type LinkTypesResult,
  type LinkTypeUnpublishResult,
  type LinkRequestState,
  type LinkWrite,
  type RemoteErrorCode,
  type ShareRequest,
  type ShareView,
  type SiteTypeVisibility,
  httpAllowance,
  PRIVATE_NETWORK_HTTP_RULE,
  readSse as readSseEvents,
} from '@openartifactsai/protocol';
import { files, readJson, writeJson } from './paths.ts';

/** How a remote is kept in `remotes.json`. */
export interface StoredRemote {
  /** The host's app origin, e.g. `https://artifacts.example.com`. */
  host: string;
  user: LinkUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  /** When the access token runs out (ISO). */
  expiresAt: string | null;
  /** The last `link.events` event this daemon handled and acknowledged. */
  lastEventId: string | null;
  addedAt: string;
  /** Added from an install-time preset (`OPEN_ARTIFACTS_REMOTE`, `preset.json`) rather than by a person. */
  preset?: boolean;
  /** SHA-256 of the preset token last tried for it: the same token is never sent twice (a refresh token works once). */
  presetToken?: string;
}

interface RemotesFileShape {
  version: 1;
  remotes: Record<string, StoredRemote>;
  /** Host origins a preset added once: not added again after the person removed the remote. */
  presetHosts?: string[];
}

/** A remote's name: what the person types after `remote add`. */
export const REMOTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/** Options of {@link checkHost}. */
export interface CheckHostOptions {
  /** Allow plain http for any host name (`--insecure-http`, `OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP=1`). */
  insecureHttp?: boolean;
}

/**
 * The warning `remote add` prints for a host reached over plain http: on a private network, a reminder; for a public
 * host name (only possible with `--insecure-http` / `OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP=1`), a loud one, because the
 * sign-in token and every published artifact then cross the internet in clear text.
 */
export function insecureWarning(host: string): string {
  let hostname = '';
  try {
    hostname = new URL(host).hostname;
  } catch {
    // not an origin: the stronger warning
  }
  if (httpAllowance(hostname) === 'refused') {
    return `${host} uses plain http and is NOT on this computer or a private network: it was allowed only because of --insecure-http (OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP=1). The sign-in token and everything published there cross the internet unencrypted, readable and changeable by anyone on the way. Use its https address instead.`;
  }
  return `${host} uses plain http: the connection is not encrypted, so use it only on a network you trust.`;
}

/**
 * A host's app origin from what the person typed. `https`, or plain `http` for a host NAME on this computer or on a
 * private network (`isPrivateNetworkHostName`: RFC 1918 / RFC 4193 / link-local addresses, `.local`, `.lan`,
 * `.home.arpa`, `.internal`, single-label names, `*.localhost`, nip.io-style names spelling a private address). The
 * name is not resolved: a public name that points at a private address is refused unless `insecureHttp`.
 */
export function checkHost(raw: unknown, options: CheckHostOptions = {}): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new OpenArtifactsError('invalid_argument', `Not a host address: ${JSON.stringify(raw)}. Give it as https://host.example.com.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new OpenArtifactsError('invalid_argument', `${url.origin}: a host must use https.`);
  if (url.protocol === 'http:' && !options.insecureHttp && httpAllowance(url.hostname) === 'refused') {
    throw new OpenArtifactsError('invalid_argument', `${url.origin}: a host must use https (${PRIVATE_NETWORK_HTTP_RULE}).`, {
      fix: 'Use its https address. If it really is on a network you trust and has no https, add it with --insecure-http (OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP=1).',
      // What a page acts on (the settings page asks the person, then sends `insecureHttp: true`); `fix` is the command line's.
      current: { insecureHttp: true },
    });
  }
  if (url.username || url.password) throw new OpenArtifactsError('invalid_argument', 'A host address carries no user name or password.');
  return url.origin;
}

/** Whether a checked origin is reached without encryption beyond this computer (what {@link insecureWarning} is for). */
export function insecureOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && httpAllowance(url.hostname) !== 'loopback';
  } catch {
    return false;
  }
}

/**
 * Whether `link` is a page of the site at `host`: same scheme, name and port. A page the site names somewhere else is
 * not opened for the person; it is shown to them, address and all, to open themselves.
 */
export function pageOfSite(link: string, host: string): boolean {
  try {
    return new URL(link).origin === new URL(host).origin;
  } catch {
    return false;
  }
}

/** A remote name from a host's address: its first label (`oa.example.com` -> `oa`, `192.168.1.20` -> `192-168-1-20`), `-2`... when taken. */
export function remoteNameFor(host: string, taken: readonly string[]): string {
  let word = 'site';
  try {
    const name = new URL(host).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const label = /^[\d.]+$/.test(name) || name.includes(':') ? name.replace(/[.:]+/g, '-') : (name.split('.')[0] ?? '');
    const clean = label.replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 28);
    if (clean && REMOTE_NAME.test(clean)) word = clean;
  } catch {
    // not an address: the default word
  }
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(word)) return word;
  for (let n = 2; ; n++) if (!used.has(`${word}-${n}`)) return `${word}-${n}`;
}

/** The remotes file. Read on every call (it is small and the CLI may have changed it). */
export class RemotesFile {
  private read(): RemotesFileShape {
    const raw = readJson<Partial<RemotesFileShape> | null>(files.remotes(), null);
    return {
      version: 1,
      remotes: raw?.remotes && typeof raw.remotes === 'object' ? raw.remotes : {},
      ...(Array.isArray(raw?.presetHosts) ? { presetHosts: raw.presetHosts.filter((h): h is string => typeof h === 'string') } : {}),
    };
  }

  private write(data: RemotesFileShape): void {
    writeJson(files.remotes(), data, 0o600);
  }

  /** Every remote by name. */
  list(): Record<string, StoredRemote> {
    return this.read().remotes;
  }

  get(name: string): StoredRemote | null {
    return this.read().remotes[name] ?? null;
  }

  set(name: string, remote: StoredRemote): void {
    const data = this.read();
    data.remotes[name] = remote;
    this.write(data);
  }

  /** Merges `patch` into a remote; nothing when it is gone. */
  patch(name: string, patch: Partial<StoredRemote>): StoredRemote | null {
    const data = this.read();
    const have = data.remotes[name];
    if (!have) return null;
    data.remotes[name] = { ...have, ...patch };
    this.write(data);
    return data.remotes[name]!;
  }

  remove(name: string): boolean {
    const data = this.read();
    if (!data.remotes[name]) return false;
    delete data.remotes[name];
    this.write(data);
    return true;
  }

  /** Whether a preset added a remote for this host origin before (even if it was removed since). */
  presetAdded(host: string): boolean {
    return this.read().presetHosts?.includes(host) === true;
  }

  /** Adds a remote from a preset and remembers its host, so it is added only once. */
  addPreset(name: string, remote: StoredRemote): void {
    const data = this.read();
    data.remotes[name] = remote;
    data.presetHosts = [...new Set([...(data.presetHosts ?? []), remote.host])];
    this.write(data);
  }
}

type Fetch = typeof fetch;

/** The address of a Link route on a host. */
export function linkUrl(host: string, route: string, query?: Record<string, string | undefined>): URL {
  const url = new URL(`${LINK_API_PREFIX}${route}`, host);
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
  return url;
}

/**
 * Which names each host (by origin) answers. A self-hosted remote not upgraded since the rename answers only
 * `/api/open-artifact.link.*` and knows the reserved actions as `open-artifact.*`: the first 404 tells (see
 * `fetchCurrentOrLegacy`), and every later request to it goes to the older paths at once.
 */
const hostNames = new Map<string, PeerNames>();

/** What is known of `host`'s names. */
export function namesOfHost(host: string): PeerNames {
  let key = host;
  try {
    key = new URL(host).origin;
  } catch {
    /* not an address: kept as it is */
  }
  let names = hostNames.get(key);
  if (!names) hostNames.set(key, (names = {}));
  return names;
}

/** A Link request, sent to `host` at the new path, or at the older one for a host from before the rename. */
function linkFetch(fetchImpl: Fetch, host: string, url: URL, init: RequestInit): Promise<Response> {
  return fetchCurrentOrLegacy((address, options) => fetchImpl(address, options), url.href, init, namesOfHost(host));
}

/** The statuses `fetch` would follow. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Link requests carry a token (an `Authorization` header, or a refresh token or device code in the body) and are sent
 * with `redirect: 'manual'`: a redirect is never followed, so a host on `http://nas.lan` that answers with a redirect
 * to `http://evil.example` (or to its own http address from https) cannot carry the token, which `fetch` would resend
 * in a 307/308 body, to a host that `checkHost` never judged. The redirect is an error the person sees instead.
 */
export function refuseRedirect(
  response: Response,
  host: string,
  words: { what: string; fix: string } = { what: 'Link requests', fix: 'If the site moved, remove this remote and add it again with its new https address.' },
): void {
  if (response.type !== 'opaqueredirect' && !REDIRECTS.has(response.status)) return;
  void response.body?.cancel().catch(() => undefined);
  const to = response.headers.get('location');
  throw new OpenArtifactsError('redirected', `${host} answered with a redirect${to ? ` to ${to}` : ''}: ${words.what} are not sent anywhere else, so nothing was sent there.`, {
    status: response.status,
    fix: words.fix,
  });
}

/** A percent-encoded header's text, or null when it is absent or not valid. */
export function decodedHeader(value: string | null): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value) || null;
  } catch {
    return null;
  }
}

/** A failure a host answered, as an error with the host's code (its body is `{code, message, fix?}`). */
async function hostError(response: Response, what: string): Promise<OpenArtifactsError> {
  type Body = { code?: unknown; message?: unknown; fix?: unknown; error?: unknown; error_description?: unknown; current?: unknown };
  const body = (await response.json().catch(() => null)) as Body | null;
  const code = typeof body?.code === 'string' ? body.code : typeof body?.error === 'string' ? body.error : response.status === 404 ? 'not_found' : response.status === 409 ? 'conflict' : response.status === 413 ? 'too_large' : response.status === 401 ? 'unauthorized' : response.status === 403 ? 'not_granted' : 'server_failed';
  const message = typeof body?.message === 'string' ? body.message : typeof body?.error_description === 'string' ? body.error_description : `${what} answered ${response.status}.`;
  const error = new OpenArtifactsError(code, message, { status: response.status, ...(typeof body?.fix === 'string' ? { fix: body.fix } : {}), ...(body?.current !== undefined ? { current: body.current } : {}) });
  const wait = retryAfterMs(response, body);
  if (wait !== null) (error as QuotaError).retryAfterMs = wait;
  return error;
}

/** An error a host answered with a `Retry-After` (a spent storage quota): how long to wait, ms. */
export type QuotaError = OpenArtifactsError & { retryAfterMs?: number };

/** At most this long is waited on a host's `Retry-After` before trying again (a day's quota resets within a day). */
export const RETRY_AFTER_MAX_MS = 24 * 3600_000;

/** The wait a refused answer asks for: its `Retry-After` header (seconds), else its body's `current.retry_after`. */
function retryAfterMs(response: Response, body: { current?: unknown } | null): number | null {
  const header = response.headers.get('retry-after');
  let seconds = header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : NaN;
  if (Number.isNaN(seconds) && header) {
    const at = Date.parse(header);
    if (!Number.isNaN(at)) seconds = Math.max(0, (at - Date.now()) / 1000);
  }
  if (Number.isNaN(seconds)) {
    const current = body?.current as { retry_after?: unknown } | undefined;
    if (typeof current?.retry_after === 'number') seconds = current.retry_after;
  }
  if (Number.isNaN(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), RETRY_AFTER_MAX_MS);
}

/** Whether a failure is a host's spent storage quota (`quota_exceeded`, 503): writes wait for the reset. */
export function isQuotaError(error: unknown): error is QuotaError {
  return (error as OpenArtifactsError | null)?.code === 'quota_exceeded';
}

/** `POST link.device`: starts a device sign-in. */
export async function linkDevice(host: string, request: LinkDeviceRequest, fetchImpl: Fetch = fetch): Promise<LinkDeviceStart> {
  let response: Response;
  try {
    response = await linkFetch(fetchImpl, host, linkUrl(host, LINK_ROUTES.device), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new OpenArtifactsError('connect_failed', `${host} is not reachable: ${(error as Error)?.message ?? error}`);
  }
  refuseRedirect(response, host);
  if (!response.ok) throw await hostError(response, `${host} link.device`);
  const start = (await response.json()) as Partial<LinkDeviceStart>;
  if (typeof start.device_code !== 'string' || typeof start.user_code !== 'string' || typeof start.verification_uri !== 'string') {
    throw new OpenArtifactsError('server_failed', `${host} answered link.device without a code: is it an Open Artifacts host?`);
  }
  return {
    device_code: start.device_code,
    user_code: start.user_code,
    verification_uri: start.verification_uri,
    verification_uri_complete: typeof start.verification_uri_complete === 'string' ? start.verification_uri_complete : start.verification_uri,
    expires_in: Number(start.expires_in) > 0 ? Number(start.expires_in) : 600,
    interval: Number(start.interval) > 0 ? Number(start.interval) : 5,
  };
}

/** `POST link.token`: the token, or the host's refusal (`authorization_pending`, `slow_down`, ...). */
export async function linkToken(host: string, request: LinkTokenRequest, fetchImpl: Fetch = fetch): Promise<{ token: LinkToken } | { refused: LinkTokenError; status: number }> {
  let response: Response;
  try {
    response = await linkFetch(fetchImpl, host, linkUrl(host, LINK_ROUTES.token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new OpenArtifactsError('connect_failed', `${host} is not reachable: ${(error as Error)?.message ?? error}`);
  }
  refuseRedirect(response, host);
  const body = (await response.json().catch(() => null)) as (Partial<LinkToken> & Partial<LinkTokenError>) | null;
  if (response.ok && typeof body?.access_token === 'string' && typeof body.refresh_token === 'string') {
    return { token: { access_token: body.access_token, refresh_token: body.refresh_token, expires_in: Number(body.expires_in) || 3600, user: body.user ?? { id: '', name: '' } } };
  }
  if (response.status >= 500) {
    // A spent daily quota (a token trade is a write): said so, with when to come back, not as a plain failure.
    const said = body as { code?: unknown; error?: unknown; message?: unknown; current?: unknown } | null;
    if (response.status === 503 && (said?.code === 'quota_exceeded' || said?.error === 'quota_exceeded')) {
      const error = new OpenArtifactsError('quota_exceeded', typeof said.message === 'string' ? said.message : `${host} takes no writes until its daily quota resets.`, { status: 503 }) as QuotaError;
      const wait = retryAfterMs(response, said);
      if (wait !== null) error.retryAfterMs = wait;
      throw error;
    }
    throw new OpenArtifactsError('server_failed', `${host} link.token answered ${response.status}.`);
  }
  const error = typeof body?.error === 'string' ? body.error : 'access_denied';
  return { refused: { error: error as LinkTokenError['error'], ...(typeof body?.error_description === 'string' ? { error_description: body.error_description } : {}) }, status: response.status };
}

/** Options of {@link pollDeviceToken}. */
export interface PollOptions {
  fetch?: Fetch;
  /** Waits `ms` (tests pass one that does not). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  /** How much longer to wait after `slow_down`, ms (RFC 8628: 5 s). */
  slowDownMs?: number;
}

/** Waits `ms`, or less when `signal` aborts. */
export const sleepFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });

/**
 * Polls `link.token` with a device code every `interval` seconds until the person approves (the token), refuses
 * (`not_granted`) or the code runs out (`timeout`). `slow_down` makes the wait longer for the rest of the flow; a
 * host that cannot be reached is asked again at the next interval.
 */
export async function pollDeviceToken(host: string, start: LinkDeviceStart, options: PollOptions = {}): Promise<LinkToken> {
  const sleep = options.sleep ?? sleepFor;
  const now = options.now ?? Date.now;
  const deadline = now() + start.expires_in * 1000;
  let interval = Math.max(50, start.interval * 1000);
  for (;;) {
    await sleep(interval, options.signal);
    if (options.signal?.aborted) throw new OpenArtifactsError('timeout', 'The sign-in was given up.');
    if (now() > deadline) throw new OpenArtifactsError('timeout', 'The sign-in code ran out before it was approved. Start again.');
    let answer: Awaited<ReturnType<typeof linkToken>>;
    try {
      answer = await linkToken(host, { grant_type: 'device_code', device_code: start.device_code }, options.fetch);
    } catch (error) {
      if ((error as OpenArtifactsError).code === 'connect_failed' || (error as OpenArtifactsError).code === 'server_failed') continue;
      throw error;
    }
    if ('token' in answer) return answer.token;
    switch (answer.refused.error) {
      case 'authorization_pending':
        continue;
      case 'slow_down':
        interval += options.slowDownMs ?? 5000;
        continue;
      case 'expired_token':
        throw new OpenArtifactsError('timeout', 'The sign-in code ran out before it was approved. Start again.');
      case 'access_denied':
        throw new OpenArtifactsError('not_granted', 'The sign-in was refused on the host.');
      default:
        throw new OpenArtifactsError('server_failed', `${host} refused the sign-in: ${answer.refused.error_description ?? answer.refused.error}.`);
    }
  }
}

/** What the stored remote looks like after a token answer. */
export function tokenFields(token: LinkToken, now = Date.now()): Pick<StoredRemote, 'accessToken' | 'refreshToken' | 'expiresAt' | 'user'> {
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: new Date(now + token.expires_in * 1000).toISOString(),
    user: token.user,
  };
}

/** Options of one {@link LinkClient.request}. */
export interface LinkRequest {
  method?: 'GET' | 'POST';
  query?: Record<string, string | undefined>;
  /** A JSON body. */
  json?: unknown;
  /** A raw body, with its content type. */
  body?: { bytes: Uint8Array; type: string };
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Ms before giving up (not for a stream). Default 60 s. */
  timeoutMs?: number | null;
}

/** Options of {@link LinkClient}. */
export interface LinkClientOptions {
  name: string;
  remotes: RemotesFile;
  fetch?: Fetch;
  now?: () => number;
}

/**
 * A failure as one stable code, for the Shell and `remote status --json` to act on without reading the message: the host
 * could not be reached, the person must sign in again, the id is taken there, the artifact is too large, the host
 * refused (any other 4xx), or anything else.
 */
export function remoteErrorCode(error: unknown): RemoteErrorCode {
  const code = (error as OpenArtifactsError | null)?.code;
  const status = (error as OpenArtifactsError | null)?.status;
  if (code === 'connect_failed' || code === 'timeout' || lostConnection(error)) return 'unreachable';
  if (code === 'unauthorized' || status === 401) return 'signed_out';
  if (code === 'conflict' || status === 409) return 'conflict';
  if (code === 'too_large' || status === 413) return 'too_large';
  if (code === 'quota_exceeded') return 'quota';
  if (code === 'not_granted' || code === 'forbidden' || (typeof status === 'number' && status >= 400 && status < 500)) return 'refused';
  return 'error';
}

/** Socket-level failures (Node's fetch, undici): the connection went away, timed out or was never made. */
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/**
 * Whether a raw error is the connection failing rather than the host answering: a request cut off while its answer
 * was read (`TypeError: terminated`), a socket error, or a timeout. Requests are wrapped as `connect_failed`, but a body
 * read after the headers came is not.
 */
export function lostConnection(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof OpenArtifactsError) return false;
  if (error.name === 'TimeoutError') return true;
  const cause = (error as Error & { cause?: { code?: unknown } }).cause;
  const code = (error as Error & { code?: unknown }).code ?? cause?.code;
  if (typeof code === 'string' && NETWORK_CODES.has(code)) return true;
  return error.name === 'TypeError' && /^(terminated|fetch failed)$/.test(error.message);
}

/** Refresh an access token this long before it runs out. */
const REFRESH_EARLY_MS = 30_000;

/** A client of one remote's Link API, as the signed-in person. */
export class LinkClient {
  readonly name: string;
  /** The last call could not reach the host (cleared by the next one that does). */
  offline = false;
  /** The last failure, for `remote status`. */
  lastError: string | null = null;
  /** {@link lastError} as a stable code ({@link remoteErrorCode}). */
  lastCode: RemoteErrorCode | null = null;
  lastOkAt: number | null = null;
  /**
   * Until when (ms) the host takes no writes: its storage quota for the day is spent ({@link isQuotaError}). Writes
   * (anything but GET) fail here without a request until then; reads still go.
   */
  writesPausedUntil = 0;
  /** The quota refusal that set {@link writesPausedUntil}. */
  private quota: QuotaError | null = null;
  private readonly remotes: RemotesFile;
  private readonly fetchImpl: Fetch;
  private readonly now: () => number;
  private refreshing: Promise<string> | null = null;

  constructor(options: LinkClientOptions) {
    this.name = options.name;
    this.remotes = options.remotes;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private stored(): StoredRemote {
    const remote = this.remotes.get(this.name);
    if (!remote) throw new OpenArtifactsError('not_found', `No remote ${this.name}.`, { fix: 'open-artifacts remote list shows the remotes.' });
    return remote;
  }

  /** The host's app origin. */
  get host(): string {
    return this.stored().host;
  }

  private notSignedIn(): OpenArtifactsError {
    const host = this.remotes.get(this.name)?.host ?? '<host>';
    return new OpenArtifactsError('unauthorized', `not signed in to ${this.name}`, { fix: `Sign in again: open-artifacts remote add ${this.name} ${host}` });
  }

  /** A usable access token, refreshed first when it runs out soon. */
  private async accessToken(): Promise<string> {
    const remote = this.stored();
    const expires = remote.expiresAt ? Date.parse(remote.expiresAt) : 0;
    if (remote.accessToken && expires - REFRESH_EARLY_MS > this.now()) return remote.accessToken;
    return this.refresh(remote.accessToken);
  }

  /**
   * Trades the refresh token for a new pair. One trade at a time: callers that come while it runs share it. `stale`
   * is the access token the caller found wanting; when another trade replaced it meanwhile, the new one is used.
   */
  private refresh(stale: string | null): Promise<string> {
    if (this.refreshing) return this.refreshing;
    const current = this.remotes.get(this.name);
    if (current?.accessToken && current.accessToken !== stale && Date.parse(current.expiresAt ?? '') - REFRESH_EARLY_MS > this.now()) {
      return Promise.resolve(current.accessToken);
    }
    this.refreshing = (async () => {
      const remote = this.stored();
      if (!remote.refreshToken) throw this.notSignedIn();
      // A token trade is a write on the host: while its quota is spent it is not asked (it would only refuse again).
      if (this.writesPaused()) {
        const paused = this.pausedError();
        this.failed(paused);
        throw paused;
      }
      let answer: Awaited<ReturnType<typeof linkToken>>;
      try {
        answer = await linkToken(remote.host, { grant_type: 'refresh_token', refresh_token: remote.refreshToken }, this.fetchImpl);
      } catch (error) {
        this.noteQuota(error);
        this.failed(error);
        throw error;
      }
      // Signed in again meanwhile (a new device approval, `sites.signin`): its tokens stand, whatever this trade says.
      const now = this.remotes.get(this.name);
      if (now?.refreshToken && now.refreshToken !== remote.refreshToken && now.accessToken) return now.accessToken;
      if ('refused' in answer) {
        // The refresh token is no good any more: the person signs in again.
        this.remotes.patch(this.name, { accessToken: null, refreshToken: null, expiresAt: null });
        this.lastError = `not signed in to ${this.name}`;
        this.lastCode = 'signed_out';
        throw this.notSignedIn();
      }
      this.remotes.patch(this.name, tokenFields(answer.token, this.now()));
      return answer.token.access_token;
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private failed(error: unknown): void {
    const code = (error as OpenArtifactsError)?.code;
    if (code === 'connect_failed') this.offline = true;
    this.lastError = (error as Error)?.message ?? String(error);
    this.lastCode = remoteErrorCode(error);
  }

  /** Whether the remote has tokens at all (it may still have to refresh). */
  signedIn(): boolean {
    return !!this.remotes.get(this.name)?.refreshToken;
  }

  /** Sends a request with the access token; a 401 refreshes once and tries again. Network failures are `connect_failed`. */
  async request(route: string, init: LinkRequest = {}): Promise<Response> {
    const method = init.method ?? (init.json !== undefined || init.body ? 'POST' : 'GET');
    if (method !== 'GET' && this.writesPaused()) throw this.pausedError();
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken();
      const timeout = init.timeoutMs === null ? null : AbortSignal.timeout(init.timeoutMs ?? 60_000);
      const signal = timeout && init.signal ? AbortSignal.any([timeout, init.signal]) : (timeout ?? init.signal);
      let response: Response;
      try {
        response = await linkFetch(this.fetchImpl, this.stored().host, linkUrl(this.stored().host, route, init.query), {
          method: init.method ?? (init.json !== undefined || init.body ? 'POST' : 'GET'),
          headers: {
            Authorization: `Bearer ${token}`,
            ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : init.body ? { 'Content-Type': init.body.type } : {}),
            ...init.headers,
          },
          ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body.bytes as Uint8Array<ArrayBuffer> } : {}),
          redirect: 'manual',
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (init.signal?.aborted) throw error;
        const wrapped = new OpenArtifactsError('connect_failed', `${this.name} (${this.stored().host}) is not reachable: ${(error as Error)?.message ?? error}`);
        this.failed(wrapped);
        throw wrapped;
      }
      this.offline = false;
      try {
        refuseRedirect(response, `${this.name} (${this.stored().host})`);
      } catch (error) {
        this.failed(error);
        throw error;
      }
      if (response.status === 401) {
        await response.body?.cancel();
        if (attempt > 0) {
          this.lastError = `not signed in to ${this.name}`;
          this.lastCode = 'signed_out';
          throw this.notSignedIn();
        }
        await this.refresh(token);
        continue;
      }
      this.lastOkAt = this.now();
      return response;
    }
  }

  /** A JSON route's answer; a failure is thrown with the host's code and message. */
  async json<T>(route: string, init: LinkRequest = {}): Promise<T> {
    const response = await this.request(route, init);
    if (!response.ok) {
      const error = await hostError(response, `${this.name} ${route}`);
      this.lastError = error.message;
      this.lastCode = remoteErrorCode(error);
      this.noteQuota(error);
      throw error;
    }
    this.lastError = null;
    this.lastCode = null;
    return (await response.json()) as T;
  }

  /** The refusal a write meets here, without a request, while the host's quota is spent. */
  private pausedError(): QuotaError {
    const paused = new OpenArtifactsError('quota_exceeded', this.quota?.message ?? `${this.name} takes no writes until its daily quota resets.`, { status: 503, fix: `It takes writes again after ${new Date(this.writesPausedUntil).toISOString()}.` }) as QuotaError;
    paused.retryAfterMs = this.writesPausedUntil - this.now();
    return paused;
  }

  /** A spent quota (the host's `503 quota_exceeded`): writes pause until its `Retry-After` (an hour when it gives none). */
  noteQuota(error: unknown): void {
    if (!isQuotaError(error)) return;
    const status = (error as OpenArtifactsError & { status?: number }).status;
    if (status !== undefined && status !== 503) return;
    this.quota = error;
    this.writesPausedUntil = this.now() + (error.retryAfterMs ?? 3600_000);
  }

  /** Whether writes wait for the host's quota to reset now. */
  writesPaused(): boolean {
    return !!this.quota && this.now() < this.writesPausedUntil;
  }

  /** `GET link.artifacts`: the person's own artifacts on the host (live ones: a trashed one is not listed). */
  artifacts(): Promise<LinkArtifactsResult> {
    return this.json<LinkArtifactsResult>(LINK_ROUTES.artifacts);
  }

  /** `GET link.export`: the artifact's folder as the host keeps it, as a zip (at most `maxBytes`). */
  async exportZip(id: string, maxBytes: number): Promise<Uint8Array> {
    const response = await this.request(LINK_ROUTES.export, { query: { id }, timeoutMs: 300_000 });
    if (!response.ok) {
      const error = await hostError(response, `${this.name} export`);
      this.noteQuota(error);
      throw error;
    }
    const declared = Number(response.headers.get('content-length') ?? NaN);
    if (declared > maxBytes) {
      await response.body?.cancel();
      throw new OpenArtifactsError('too_large', `${this.name} export of ${id} is ${declared} bytes, more than ${maxBytes}.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new OpenArtifactsError('too_large', `${this.name} export of ${id} is more than ${maxBytes} bytes.`);
    return bytes;
  }

  hello(): Promise<LinkHello> {
    return this.json<LinkHello>(LINK_ROUTES.hello);
  }

  /** `link.import`: the artifact's zip, under its own id. */
  import(zip: Uint8Array, meta: { id: string; type: string; title: string }): Promise<LinkArtifact> {
    return this.json<LinkArtifact>(LINK_ROUTES.import, { method: 'POST', query: meta, body: { bytes: zip, type: 'application/zip' }, timeoutMs: 300_000 });
  }

  manifest(id: string): Promise<LinkManifest> {
    return this.json<LinkManifest>(LINK_ROUTES.manifest, { query: { id } });
  }

  /** One file's bytes and etag; `null` when the host has no such file. */
  async readFile(id: string, path: string): Promise<{ bytes: Uint8Array; etag: string | null } | null> {
    const response = await this.request(LINK_ROUTES.files, { query: { id, path }, timeoutMs: 300_000 });
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) throw await hostError(response, `${this.name} files`);
    const etag = response.headers.get('etag');
    return { bytes: new Uint8Array(await response.arrayBuffer()), etag: etag ? etag.replace(/^W\//, '').replace(/"/g, '') : null };
  }

  /** `link.capabilities`: a page artifact's declared capabilities, on a host whose `hello` says `features.pages`. */
  setCapabilities(id: string, capabilities: Record<string, unknown>): Promise<Record<string, never>> {
    return this.json<Record<string, never>>(LINK_ROUTES.capabilities, { method: 'POST', json: { id, capabilities } });
  }

  writeFiles(id: string, writes: LinkWrite[]): Promise<LinkFilesResult> {
    return this.json<LinkFilesResult>(LINK_ROUTES.files, { method: 'POST', json: { id, writes }, timeoutMs: 300_000 });
  }

  /** The event stream after `after` (a response whose body is the stream). */
  async events(after: string | null, signal: AbortSignal): Promise<Response> {
    const response = await this.request(LINK_ROUTES.events, { query: { after: after ?? undefined }, headers: { Accept: 'text/event-stream' }, signal, timeoutMs: null });
    if (!response.ok || !response.body) throw await hostError(response, `${this.name} events`);
    return response;
  }

  /** `link.ack`. `follows`: this daemon goes on to say where the requests of these events stand ({@link requests}). */
  async ack(ids: string[], follows = false): Promise<void> {
    await this.json<unknown>(LINK_ROUTES.ack, { method: 'POST', json: { ids, ...(follows ? { follows: true } : {}) } });
  }

  /** `link.requests`: where requests the host sent stand here, on a host whose `hello` says `features.requests`. */
  async requests(states: LinkRequestState[]): Promise<void> {
    await this.json<unknown>(LINK_ROUTES.requests, { method: 'POST', json: { states } });
  }

  async call(id: string, action: string, args: unknown): Promise<unknown> {
    const names = namesOfHost(this.host);
    // A host from before the rename knows the reserved actions as `open-artifact.*`; a host not known yet is asked
    // once (`hello`), so the action goes in the name it runs.
    if (names.legacy === undefined && legacyActionName(action) !== null) await this.hello().catch(() => undefined);
    const sent = names.legacy === true ? (legacyActionName(action) ?? action) : currentActionName(action);
    return this.json<unknown>(LINK_ROUTES.call, { method: 'POST', json: { id, action: sent, args }, timeoutMs: 120_000 });
  }

  async unpublish(id: string): Promise<void> {
    await this.json<unknown>(LINK_ROUTES.unpublish, { method: 'POST', json: { id } });
  }

  /**
   * `POST link.trash.empty` (`features.trash`): Empty trash on the host for the person who connected. Without `plan`, a
   * preview that deletes nothing; with the preview's `plan` and `confirm: true`, those artifacts are deleted for good.
   */
  trashEmpty(body: { plan?: string; confirm?: boolean }): Promise<TrashEmptyPreview | TrashEmptyResult> {
    return this.json<TrashEmptyPreview | TrashEmptyResult>(LINK_ROUTES.trashEmpty, { method: 'POST', json: body, timeoutMs: 300_000 });
  }

  /** `GET link.folder.note` (`features.folderNotes`): the hand-off note of a folder of the person's on the site; with `all`, the kept ones too. */
  folderNote(id: string, all = false): Promise<FolderNoteAnswer> {
    return this.json<FolderNoteAnswer>(LINK_ROUTES.folderNote, { query: { id, ...(all ? { all: '1' } : {}) } });
  }

  /** `POST link.folder.note`: writes or clears it over the one it follows; the site's `folder_note_stale` carries the one there now. */
  writeFolderNote(write: FolderNoteWrite): Promise<FolderNoteAnswer> {
    return this.json<FolderNoteAnswer>(LINK_ROUTES.folderNote, { method: 'POST', json: write });
  }

  /** `GET link.share`: the artifact's sharing on the site, as its own Share panel reads it (`features.share`, the `share` scope). */
  shareView(id: string, init: Pick<LinkRequest, 'signal' | 'timeoutMs'> = {}): Promise<ShareView> {
    return this.json<ShareView>(LINK_ROUTES.share, { query: { id }, ...init });
  }

  /** `POST link.share`: a change of the artifact's sharing on the site; the new view. */
  changeShare(change: ShareRequest): Promise<ShareView> {
    return this.json<ShareView>(LINK_ROUTES.share, { method: 'POST', json: change });
  }

  /** `POST link.folders`: a folder of the person's tree on the site, made or brought up to date whole (the `share` scope). */
  putFolder(put: LinkFolderPut): Promise<LinkFolderPutResult> {
    return this.json<LinkFolderPutResult>(LINK_FOLDER_ROUTES.folders, { method: 'POST', json: put });
  }

  /** `POST link.folders.stop`: the folder put with `key` is its owner's alone again, and no longer this computer's. */
  async stopFolder(key: string): Promise<void> {
    await this.json<unknown>(LINK_FOLDER_ROUTES.foldersStop, { method: 'POST', json: { key } });
  }

  /** `GET link.folder.share`: a folder's sharing on the site. */
  folderShareView(id: string, init: Pick<LinkRequest, 'signal' | 'timeoutMs'> = {}): Promise<FolderShareView> {
    return this.json<FolderShareView>(LINK_FOLDER_ROUTES.folderShare, { query: { id }, ...init });
  }

  /** `POST link.folder.share`: a change of a folder's sharing on the site; the new view. */
  changeFolderShare(change: FolderShareRequest): Promise<FolderShareView> {
    return this.json<FolderShareView>(LINK_FOLDER_ROUTES.folderShare, { method: 'POST', json: change });
  }

  /** `link.types.import`: a type package to the site's catalog (`visibility` only for a new one, or to change it). */
  typesImport(bytes: Uint8Array, visibility?: SiteTypeVisibility): Promise<LinkTypeImportResult> {
    return this.json<LinkTypeImportResult>(LINK_ROUTES.typesImport, { method: 'POST', query: visibility ? { visibility } : {}, body: { bytes, type: 'application/zip' }, timeoutMs: 300_000 });
  }

  /** `link.types.list`: the site's types this person may see (`init`: a signal and time limit of the caller's). */
  typesList(init: Pick<LinkRequest, 'signal' | 'timeoutMs'> = {}): Promise<LinkTypesResult> {
    return this.json<LinkTypesResult>(LINK_ROUTES.typesList, init);
  }

  /**
   * `link.types.archive`: the current package of a type this person may see, with its publisher's name (the
   * {@link TYPE_PUBLISHER_HEADER}). A refusal is thrown with the host's code and status.
   */
  async typesArchive(id: string, maxBytes: number): Promise<{ bytes: Uint8Array; publisher: string | null }> {
    const response = await this.request(LINK_ROUTES.typesArchive, { query: { id }, timeoutMs: 300_000 });
    if (!response.ok) throw await hostError(response, `${this.name} types.archive`);
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      void response.body?.cancel().catch(() => undefined);
      throw new OpenArtifactsError('too_large', `${this.name} sent a package of ${declared} bytes, more than a type package may be (${maxBytes}).`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new OpenArtifactsError('too_large', `${this.name} sent more than a type package may be (${maxBytes} bytes).`);
    // A host from before the rename names the publisher in `x-open-artifact-type-publisher`.
    return { bytes, publisher: decodedHeader(headerOrLegacy(response.headers, TYPE_PUBLISHER_HEADER)) };
  }

  /** `link.types.unpublish`: delisted while artifacts use it, else removed. */
  typesUnpublish(id: string): Promise<LinkTypeUnpublishResult> {
    return this.json<LinkTypeUnpublishResult>(LINK_ROUTES.typesUnpublish, { method: 'POST', json: { id } });
  }
}

/** One parsed server-sent event. */
export interface SseMessage {
  id: string | null;
  event: string | null;
  data: string;
}

/** The events of a `text/event-stream` body, as they arrive. An event the body ends in the middle of is dropped. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  for await (const { id, event, data } of readSseEvents(body)) yield { id: id ?? null, event: event ?? null, data };
}

/** A {@link LinkEvent} from an event's data, or `null` when it is not one. */
export function parseLinkEvent(message: SseMessage): LinkEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(message.data);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const event = value as Partial<LinkEvent>;
  const id = typeof event.id === 'string' ? event.id : message.id;
  if (!id || typeof event.artifact !== 'string' || (event.type !== 'wake' && event.type !== 'files' && event.type !== 'artifact' && event.type !== 'data-refresh')) return null;
  return { ...event, id } as LinkEvent;
}
