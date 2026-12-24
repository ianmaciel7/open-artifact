/**
 * The `snapshot` action's camera: headless Chrome over the DevTools protocol,
 * driven with Node's own WebSocket (nothing to install). It loads a page at a
 * given size, waits for it to draw, and returns a PNG.
 *
 * Chrome is `$OPEN_ARTIFACTS_CHROME`, else the usual install places; `findChrome()`
 * answers `null` when there is none, and the action says so.
 *
 * Shared by the type server's `snapshot` action (`@openartifactsai/type-server`
 * re-exports it) and frame-host's (frame/snapshot-action.ts). Node only: the
 * frame core and a hosted site never import it.
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { stopChild } from './child.ts';
import { activePortEndpoint, closeBrowserAt, removeProfile, waitForDevTools } from './chrome.ts';

/** Chromium browsers on Windows, each as its folder under a Program Files root (or under LOCALAPPDATA) and its program. */
const WINDOWS_BROWSERS = [
  ['Google\\Chrome\\Application', 'chrome.exe'],
  ['Microsoft\\Edge\\Application', 'msedge.exe'],
];

/**
 * Where those browsers install on Windows, in order of preference: Chrome before Edge, and for each, the machine-wide
 * install under both Program Files roots (64-bit, as Edge's own installer and every ARM64 Windows put it, and (x86)),
 * then the per-user one under LOCALAPPDATA (Chrome's installer when the user is no administrator). The roots come
 * from the environment, so Windows on another drive is found too; C:\ stands in only when a variable is unset.
 */
export function windowsCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [
    env.ProgramW6432,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    env.LOCALAPPDATA,
  ].filter((root): root is string => !!root);
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const [folder, program] of WINDOWS_BROWSERS) {
    for (const root of roots) {
      const path = win32.join(root, folder, program);
      // Windows paths ignore case, and ProgramW6432 is ProgramFiles in a 64-bit process.
      if (seen.has(path.toLowerCase())) continue;
      seen.add(path.toLowerCase());
      paths.push(path);
    }
  }
  return paths;
}

export const CANDIDATES: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  ...windowsCandidates(),
];

/** The Chrome to run: `$OPEN_ARTIFACTS_CHROME` when set, else the first one found; `null` when there is none. */
export function findChrome(): string | null {
  const given = process.env.OPEN_ARTIFACTS_CHROME;
  if (given) return existsSync(given) ? given : null;
  return CANDIDATES.find((path) => existsSync(path)) ?? null;
}

/** What to photograph. */
export interface SnapshotRequest {
  url: string;
  width: number;
  height: number;
  /** An expression that is truthy once the page has drawn (default: loaded and something on screen). */
  ready?: string;
  /** Wait this long after `ready`, for frames and fonts, ms. Default 1500. */
  settleMs?: number;
  /**
   * An expression that gives the part of the page to take, `{ x, y, width, height }` in CSS pixels, or `null` while it
   * is not there yet. Waited for like `ready`, and measured again after settling; the whole viewport when it never is
   * (unless `strictArea`).
   */
  area?: string;
  /**
   * With `area`: that area or no picture. The area is measured again after settling, right before the picture, and that
   * measurement is the clip taken; when the area is not on the page then, or is not where it was once the picture is
   * taken (measured once more), the picture fails with a {@link SnapshotAreaError} rather than being the whole viewport
   * or a stale rect.
   */
  strictArea?: boolean;
  /**
   * An expression read once the picture is taken (it may give a promise, waited for up to 10 s): what
   * {@link snapshotPageAndRead} returns with the PNG.
   */
  read?: string;
  /** Give up after this long, ms. Default 45 s. */
  timeoutMs?: number;
  /**
   * The `prefers-color-scheme` the page is drawn with (`Emulation.setEmulatedMedia`, every frame of the page). Default:
   * none emulated, which headless Chrome draws as light.
   */
  scheme?: 'light' | 'dark';
}

const DEFAULT_READY =
  "document.readyState === 'complete' && !!document.body && (document.body.innerText.trim().length > 0 || document.querySelector('img,canvas,svg,iframe,video') !== null)";

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * How long to wait for Chrome to say where it serves DevTools. A cold start on a loaded CI runner can take 20 s or more
 * (the Linux runner also logs a D-Bus warning while it starts), so 20 s failed intermittently. A real failure still
 * shows up: a Chrome that exits with an error is reported at once, and the whole picture stays under the 45 s budget.
 */
const CHROME_START_MS = 40_000;

interface CdpMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
  params?: Record<string, unknown>;
}

/** A part of the viewport, in whole CSS pixels: what a picture of an `area` was cut to. */
export interface SnapshotClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A `strictArea` picture that was not taken: the area was not on the page (`missing`) or moved as it was taken (`moved`). */
export class SnapshotAreaError extends Error {
  readonly reason: 'missing' | 'moved';
  constructor(reason: 'missing' | 'moved') {
    super(reason === 'missing' ? 'the area to take was not on the page when the picture was taken' : 'the area to take moved while the picture was taken');
    this.name = 'SnapshotAreaError';
    this.reason = reason;
  }
}

/** A page's answer to `area`, in whole pixels inside the viewport; `null` when it is not an area of at least 2×2. */
function areaIn(value: unknown, view: { width: number; height: number }): SnapshotClip | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const left = Math.max(0, Math.round(x as number));
  const top = Math.max(0, Math.round(y as number));
  const right = Math.min(view.width, Math.round((x as number) + (width as number)));
  const bottom = Math.min(view.height, Math.round((y as number) + (height as number)));
  return right - left >= 2 && bottom - top >= 2 ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

const sameClip = (a: SnapshotClip, b: SnapshotClip): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** What {@link shootPage} needs of a loaded page: its DevTools calls and a clock (stand-ins in tests). */
export interface PageCamera {
  /** `Runtime.evaluate` by value; undefined when it failed. */
  evaluate(expression: string): Promise<unknown>;
  /** `Page.captureScreenshot` as PNG, of `clip` or of the whole viewport when `null`. */
  capture(clip: SnapshotClip | null): Promise<Buffer>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/**
 * On a loaded page: waits for `ready`, then for `area`, settles and takes the picture. Returns it with the clip it was
 * cut to (`null`: the whole viewport). With `strictArea`, see {@link SnapshotRequest.strictArea}.
 */
export async function shootPage(
  camera: PageCamera,
  request: Pick<SnapshotRequest, 'width' | 'height' | 'ready' | 'settleMs' | 'area' | 'strictArea'>,
): Promise<{ png: Buffer; clip: SnapshotClip | null }> {
  const ready = request.ready ?? DEFAULT_READY;
  const until = camera.now() + 10_000;
  while (camera.now() < until) {
    if ((await camera.evaluate(`!!(${ready})`)) === true) break;
    await camera.sleep(150);
  }
  let clip = request.area ? areaIn(await camera.evaluate(request.area), request) : null;
  while (request.area && !clip && camera.now() < until) {
    await camera.sleep(250);
    clip = areaIn(await camera.evaluate(request.area), request);
  }
  await camera.sleep(request.settleMs ?? 1500);
  if (request.area && request.strictArea) {
    // Measured now, right before the picture, whatever the wait found: an area that came late is taken, one that went
    // away is not, and the whole viewport never stands in for it.
    const taken = areaIn(await camera.evaluate(request.area), request);
    if (!taken) throw new SnapshotAreaError('missing');
    const png = await camera.capture(taken);
    const after = areaIn(await camera.evaluate(request.area), request);
    if (!after || !sameClip(after, taken)) throw new SnapshotAreaError('moved');
    return { png, clip: taken };
  }
  if (clip && request.area) clip = areaIn(await camera.evaluate(request.area), request) ?? clip;
  return { png: await camera.capture(clip), clip };
}

/** Loads `request.url` in a fresh headless Chrome and returns the PNG of the viewport, or of `request.area` in it. */
export async function snapshotPage(chrome: string, request: SnapshotRequest): Promise<Buffer> {
  return (await snapshotPageAndRead(chrome, request)).png;
}

/**
 * {@link snapshotPage}, the clip the picture was cut to (`null`: the whole viewport), and the value of `request.read`
 * after the picture (undefined without one, or when it failed).
 */
export async function snapshotPageAndRead(chrome: string, request: SnapshotRequest): Promise<{ png: Buffer; read: unknown; clip: SnapshotClip | null }> {
  const profile = mkdtempSync(join(tmpdir(), 'open-artifacts-snapshot-'));
  const stderr = join(profile, 'chrome-stderr.log');
  const fd = openSync(stderr, 'a');
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      // Keep this temporary profile independent of the macOS login keychain.
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      `--window-size=${request.width},${request.height}`,
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', fd] },
  );
  closeSync(fd);
  let ws: WebSocket | null = null;
  let endpoint: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = async (): Promise<void> => {
    clearTimeout(timer);
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
    // The browser may be a process this one never started (see ./chrome.ts): end it over DevTools first, then the
    // child. Chrome's helper processes can still be writing into the profile just after the browser is gone: wait for
    // the child to exit before removing the folder, and never fail a picture already taken over a temporary folder.
    const browser = endpoint ?? activePortEndpoint(profile);
    if (browser) await closeBrowserAt(browser);
    await stopChild(child, { graceMs: 0, settleMs: 3000 });
    removeProfile(profile);
  };
  const work = async (): Promise<{ png: Buffer; read: unknown; clip: SnapshotClip | null }> => {
    const readStderr = (): string => {
      try {
        return readFileSync(stderr, 'utf8');
      } catch {
        return ''; // not written yet
      }
    };
    endpoint = await waitForDevTools({ child, profile, stderr: readStderr, timeoutMs: CHROME_START_MS });
    const socket = new WebSocket(endpoint);
    ws = socket;
    await new Promise<void>((opened, failed) => {
      socket.addEventListener('open', () => opened(), { once: true });
      socket.addEventListener('error', () => failed(new Error('could not connect to Chrome')), { once: true });
    });
    let nextId = 1;
    const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; method: string }>();
    const listeners = new Set<(message: CdpMessage) => void>();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id !== undefined) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (!waiting) return;
        if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
        else waiting.resolve(message.result ?? {});
      } else {
        for (const listener of listeners) listener(message);
      }
    });
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> =>
      new Promise((resolveSend, reject) => {
        const id = nextId++;
        pending.set(id, { resolve: resolveSend, reject, method });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });

    const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: request.width, height: request.height, deviceScaleFactor: 1, mobile: false }, sessionId);
    if (request.scheme) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: request.scheme }] }, sessionId);
    // A page that starts a download while it is photographed saves nothing on this computer.
    await send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    const loaded = new Promise<void>((done) => {
      const listener = (message: CdpMessage): void => {
        if (message.sessionId === sessionId && message.method === 'Page.loadEventFired') {
          listeners.delete(listener);
          done();
        }
      };
      listeners.add(listener);
    });
    const navigated = (await send('Page.navigate', { url: request.url }, sessionId)) as { errorText?: string };
    if (navigated.errorText) throw new Error(`the page did not load: ${navigated.errorText}`);
    await Promise.race([loaded, sleep(15_000)]);
    const evaluate = async (expression: string): Promise<unknown> => {
      const out = (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId).catch(() => null)) as {
        result?: { value?: unknown };
      } | null;
      return out?.result?.value;
    };
    const capture = async (clip: SnapshotClip | null): Promise<Buffer> => {
      const shot = (await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, sessionId)) as {
        data: string;
      };
      return Buffer.from(shot.data, 'base64');
    };
    const { png, clip } = await shootPage({ evaluate, capture, sleep, now: Date.now }, request);
    if (!request.read) return { png, read: undefined, clip };
    const read = (await Promise.race([
      send('Runtime.evaluate', { expression: request.read, returnByValue: true, awaitPromise: true }, sessionId).catch(() => null),
      sleep(10_000).then(() => null),
    ])) as { result?: { value?: unknown } } | null;
    return { png, read: read?.result?.value, clip };
  };
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the page took too long to draw')), request.timeoutMs ?? 45_000);
      }),
    ]);
  } finally {
    await cleanup();
  }
}
