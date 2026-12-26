/**
 * Frame Runtime of frame-host. Loaded first in an original page's <head>, on
 * the page's own origin. It defines `window.openArtifacts` (and `window.claude` and the older `window.openArtifact`,
 * the same object): `use(name)` and the granted capabilities. Every call is a `__frame_cap` postMessage to the inner
 * shell (the parent frame, whose origin the server wrote into
 * `window.__OPEN_ARTIFACTS_FRAME`); the shell carries it to the local backend and
 * answers. Nothing here talks to the network by itself.
 *
 * Follows the frame runtime where a page can tell: the call envelope
 * and ids, `{code, message}` errors, per-capability timeouts and what they
 * do, acks (900 s once acked), `__frame_cap_rewired` with brokerGen, lazy
 * `__frame_cap_want` / `__frame_cap_grant`, the `user` config answered
 * locally. Deviations are marked "Here:". `sample` lives in sample.ts, which
 * this script loads on the page's first `use("sample")` or call.
 *
 * A plain script: types are imported, nothing else, so Node can serve it from
 * source with its types stripped, and esbuild builds it as one IIFE.
 */

import type { FrameComments, FrameAnchorCallbacks, PageElementAnchor, PagePoint, PageThreadPin, PageCommentListener, PageCommentSend, PageCommentThread, PageAnchorController } from '../page-comments.ts';
import type {
  FrameServices, PageArtifactInfo, PageFileWrite, PagePermissionState, PagePerson,
  PageRoom, PageRoomMessageListener, PageRoomPeer, PageRoomSender, PageSendStatus,
} from '../page-services.ts';
import type { BlobInfo, BlobList, FileEntry, FrameLevel, Json, PublishResult } from '../page-values.ts';
import type {
  FrameCollectionRef, FrameDatabase, FrameDbError, FrameDbValue, FrameDocument, FrameDocumentChange,
  FrameDocRef, FrameDocSnapshot, FrameLease, FrameQuery, FrameQuerySnapshot, FrameSnapshotListener, FrameWhereOp,
} from '../page-db.ts';
import type { FrameBoot, Peer } from '../wire.ts';
import type { FramePageRuntime, PageCapabilities, PageNamespace } from '../page-api.ts';
import type { SampleFunction, SampleLimits } from '@openartifactsai/protocol/sample';
import type { SampleHost, SampleModule } from './sample.ts';
import type { McpPageHost, McpPageModule } from './mcp.ts';

(() => {
  'use strict';
  const w = window as Window & {
    __OPEN_ARTIFACTS_FRAME?: FrameBoot;
    /** What init said that the page module (client/page.ts) uses: it may start after init came. */
    __openArtifactsShellInit?: { hostKeys: unknown; hostVisible: unknown };
    openArtifacts?: FramePageRuntime & { __openArtifactsFrame?: boolean };
  };
  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
  }
  if (w.openArtifacts && w.openArtifacts.__openArtifactsFrame) return;

  const boot: Partial<FrameBoot> = w.__OPEN_ARTIFACTS_FRAME || {};
  const SHELL = boot.shellOrigin || '';
  const parentWin = window.parent;
  const framed = !!SHELL && !!parentWin && parentWin !== window;
  const INIT_TIMEOUT_MS = 10_000;
  /** While the document is still parsing (and nothing waits on a capability), the wait for the shell starts over, up to this far into the page's life. */
  const INIT_PARSING_LIMIT_MS = 35_000;
  const WANT_TIMEOUT_MS = 10_000;
  const ACKED_MS = 900_000;
  const BUDGET_MAX_MS = 600_000;
  const REWIRED_MESSAGE = 'may not have run: the artifact was updated before this call was answered';
  /** The page side of `sample` (client/sample.ts), on this page's origin. */
  const SAMPLE_SRC = '/_runtime/open-artifacts-sample.js';
  const SAMPLE_LOAD_MS = 15_000;
  const MCP_SRC = '/_runtime/open-artifacts-mcp.js';
  /** The protocol's SAMPLE_MAX_QUEUED_BEFORE_START (a plain script: no values imported; a test holds them equal). */
  const SAMPLE_MAX_EARLY = 6;
  const grants: string[] = Array.isArray(boot.grants) ? boot.grants.slice() : [];
  const stubs: string[] = Array.isArray(boot.stubs) ? boot.stubs.slice() : [];

  
  const TIMEOUTS: Record<string, [number, string | null, number]> = {
    downloads: [150_000, 'unavailable', 0],
    assets: [130_000, 'upstream_error', ACKED_MS],
    user: [20_000, null, 0],
    artifact: [130_000, 'upstream_error', 0],
    comments: [130_000, 'upstream_error', ACKED_MS],
    permissions: [130_000, 'upstream_error', ACKED_MS],
    room: [130_000, 'upstream_error', 0],
    db: [130_000, 'unavailable', 0],
    // Only its permission methods go through call(): `request` waits for the person once the shell acks it.
    sample: [130_000, 'upstream_error', ACKED_MS],
    // Only its permission state goes through call(); client/mcp.ts carries the rest.
    mcp: [70_000, 'upstream_error', 0],
  };
  
  const PREFIX: Record<string, string> = { mcp: 'c', sample: 'a', downloads: 'd', assets: 'e', permissions: 'p', user: 'u', artifact: 's', room: 'r', comments: 'k', db: 'b' };
  /** Calls sent with the user's activation. */
  const ACTIVATED: Record<string, true> = { 'permissions.request': true, 'sample.request': true, 'sample.manage': true, 'room.sendToAgentSession': true };

  interface Pending {
    cap: string;
    method: string;
    resolve(v: unknown): void;
    reject(e: unknown): void;
    timer: ReturnType<typeof setTimeout> | null;
  }

  let seq = 0;
  const salt = new Uint32Array(1);
  const pending = new Map<string, Pending>();
  interface PageSession {
    client?: string;
    grants: Set<string>;
    capBudgets: Record<string, unknown>;
    usable: string[];
    capWants: boolean;
  }
  let init: PageSession | null = null;
  let initDone = false;
  let initWaiters: ((v: PageSession | null) => void)[] = [];
  /** The broker generation this page knows (from init, a grant or a rewire). */
  let brokerGen: number | undefined;
  const configs: Record<string, Record<string, unknown>> = Object.create(null);

  function post(msg: unknown, activation = false): void {
    if (!framed) return;
    try {
      // includeUserActivation: Chromium's, ignored elsewhere.
      if (activation) parentWin.postMessage(msg, { targetOrigin: SHELL, includeUserActivation: true } as WindowPostMessageOptions);
      else parentWin.postMessage(msg, SHELL);
    } catch {
      // the shell went away
    }
  }

  function frameError(code: unknown, message: unknown, extra?: unknown, name?: string): Error & { code: string } {
    const err = Object.assign(new Error(typeof message === 'string' && message ? message : String(code || 'error')), {
      name: name || 'FrameError',
      code: typeof code === 'string' && code ? code : 'upstream_error',
    });
    if (isRecord(extra)) for (const k of Object.keys(extra)) {
      if (k !== 'message' && k !== 'name' && k !== 'stack' && k !== 'code') Reflect.set(err, k, extra[k]);
    }
    return err;
  }

  function whenInit(): Promise<PageSession | null> {
    if (initDone) return Promise.resolve(init);
    return new Promise((resolve) => initWaiters.push(resolve));
  }

  function finishInit(packet: Record<string, unknown> | null): void {
    if (initDone) return;
    initDone = true;
    if (packet) {
      if (typeof packet.brokerGen === 'number') brokerGen = packet.brokerGen;
      w.__openArtifactsShellInit = { hostKeys: packet.hostKeys, hostVisible: packet.hostVisible };
      const grants = new Set<string>();
      if (isRecord(packet.capabilities)) {
        for (const [name, grant] of Object.entries(packet.capabilities)) {
          if (!grant) continue;
          grants.add(name);
          configs[name] = isRecord(grant) && isRecord(grant.config) ? grant.config : {};
        }
      }
      init = {
        client: typeof packet.client === 'string' ? packet.client : undefined, grants,
        usable: Array.isArray(packet.usable) ? packet.usable.filter((name: unknown): name is string => typeof name === 'string') : [],
        capBudgets: isRecord(packet.capBudgets) ? packet.capBudgets : {}, capWants: packet.capWants === true,
      };
    }
    const list = initWaiters;
    initWaiters = [];
    for (const fn of list) fn(init);
  }

  function timeoutOf(cap: string, method: string): [number, string | null] {
    const t = TIMEOUTS[cap] || [130_000, 'upstream_error', 0];
    const methods = init?.capBudgets[cap];
    const budget = isRecord(methods) ? methods[method] : undefined;
    if (typeof budget === 'number' && budget > 0) return [Math.min(budget, BUDGET_MAX_MS) + 2000, t[1]];
    return [t[0], t[1]];
  }

  function arm(id: string, p: Pending, ms: number, code: string | null): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      if (code === null) p.resolve(null);
      else p.reject({ code, message: `${p.cap}.${p.method} did not answer in time.` });
    }, ms);
  }

  function call<Result = unknown>(cap: string, method: string, arg: unknown, errorName?: string, transfer?: Transferable[]): Promise<Result> {
    if (!framed) return Promise.reject(frameError('unavailable', 'This page is not inside its frame shell.', null, errorName));
    return new Promise((resolve, reject) => {
      crypto.getRandomValues(salt);
      const id = `${PREFIX[cap] || 'x'}${salt[0]!.toString(36)}.${++seq}`;
      const p: Pending = {
        cap,
        method,
        resolve: (v) => {
          if (p.timer) clearTimeout(p.timer);
          resolve(v as Result);
        },
        reject: (reason: unknown) => {
          const e = isRecord(reason) ? reason : undefined;
          if (p.timer) clearTimeout(p.timer);
          if (boot.debug) post({ __open_artifacts_console: true, level: 'warn', text: `${cap}.${method} → ${(e && e.code) || 'error'}: ${(e && e.message) || ''}` });
          reject(frameError(e && e.code, e && e.message, e, errorName));
        },
        timer: null,
      };
      pending.set(id, p);
      const [ms, code] = timeoutOf(cap, method);
      arm(id, p, ms, code);
      const msg: Record<string, unknown> = { __frame_cap: true, cap, id, method, args: [arg] };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      if (cap === 'assets') msg.holds = true;
      const activation = cap === 'comments' || ACTIVATED[`${cap}.${method}`] === true;
      try {
        const options: WindowPostMessageOptions & { includeUserActivation?: boolean } = { targetOrigin: SHELL };
        if (transfer && transfer.length) options.transfer = transfer;
        if (activation) options.includeUserActivation = true;
        parentWin.postMessage(msg, options);
      } catch (e) {
        pending.delete(id);
        p.reject({ code: 'invalid_argument', message: String((e as Error)?.message || e) });
      }
    });
  }

  // ---- messages from the shell ------------------------------------------------------------------------------------

  const dbSubs = new Map<string, { deliver(d: Record<string, unknown>): void; resubscribe(): void; revoke(): void }>();
  const roomHandlers = new Map<string, Set<PageRoomMessageListener>>();
  const peerHandlers = new Set<(peers: PageRoomPeer[]) => void>();
  const connHandlers = new Set<(connected: boolean) => void>();
  const wants = new Map<string, (grant: Record<string, unknown>) => void>();
  const sampleRoutes = new Map<string, (message: Record<string, unknown>) => void>();
  let anchors: { callbacks: FrameAnchorCallbacks } | null = null;
  let commentsMode = false;

  window.addEventListener('message', (ev: MessageEvent<unknown>) => {
    if (ev.source !== parentWin || ev.origin !== SHELL) return;
    const d = ev.data;
    if (!isRecord(d)) return;
    if (isRecord(d.__frame_init)) return finishInit(d.__frame_init);
    // A `sample` call's (or its limits'): answers, acks and progress go to sample.ts.
    const sampleRoute = typeof d.id === 'string' ? sampleRoutes.get(d.id) : undefined;
    if (sampleRoute && (d.__frame_cap_r === true || d.__frame_cap_ack === true || d.__frame_cap_p === true)) return sampleRoute(d);
    // A connector watch's answer (the inner shell polls it): client/mcp.ts hands it to the page's handler.
    if (d.__frame_mcp_watch === true) return void mcpModule?.watchEvent(d);
    if (d.__frame_cap_p === true) {
      // Progress of any other call: it is alive, its timer starts again.
      const p = typeof d.id === 'string' ? pending.get(d.id) : undefined;
      if (p && typeof d.id === 'string') arm(d.id, p, ...timeoutOf(p.cap, p.method));
      return;
    }
    if (d.__frame_cap_r === true) {
      if (typeof d.id !== 'string') return;
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (d.error != null) p.reject(d.error);
      else p.resolve(d.result);
      return;
    }
    if (d.__frame_cap_ack === true) {
      if (typeof d.id !== 'string') return;
      const p = pending.get(d.id);
      const t = p && TIMEOUTS[p.cap];
      if (p && t && t[2]) arm(d.id, p, t[2], t[1]);
      return;
    }
    if (d.__frame_cap_rewired === true) return onRewired(d);
    if (d.__frame_cap_grant === true) {
      if (typeof d.cap !== 'string') return;
      const fn = wants.get(d.cap === 'self' ? 'artifact' : d.cap);
      if (fn) fn(d);
      return;
    }
    if (d.__frame_db_ev === true) {
      if (typeof d.sub !== 'string') return;
      const sub = dbSubs.get(d.sub);
      if (sub) sub.deliver(d);
      return;
    }
    if (d.__frame_room_ev === true) return onRoomEvent(d);
    if (d.__open_artifacts_inspect === true) return setInspect(d.on === true, d.grid === true);
    if (d.__open_artifacts_notes === true) {
      // A synthetic MessageEvent must not enter the owner-local draft feedback mode.
      if ((d.draft === true || d.clearDraftHighlight === true) && !ev.isTrusted) return;
      return onNotes(d);
    }
    if (d.__open_artifacts_comments === true) onCommentsEvent(d);
  });

  
  function onRewired(d: Record<string, unknown>): void {
    const changed = typeof d.brokerGen === 'number' && brokerGen !== undefined && d.brokerGen !== brokerGen;
    if (changed) clearDraftHighlight();
    if (typeof d.brokerGen === 'number') brokerGen = d.brokerGen;
    const caps: string[] | null = Array.isArray(d.caps) && d.caps.every((c: unknown) => typeof c === 'string') ? d.caps : null;
    const gone = (cap: string): boolean => !!caps && caps.indexOf(cap) < 0 && !(cap === 'artifact' && caps.indexOf('self') >= 0);
    for (const [id, p] of [...pending]) {
      if (gone(p.cap) && p.cap === 'db') {
        pending.delete(id);
        p.reject({ code: 'revoked', message: 'The document store is no longer available to this artifact.' });
      } else if (changed && !(p.cap === 'artifact' && p.method === 'publish')) {
        // A publish is answered either way (written, or refused for its stale stamp); publish(html) rewires every view
        // itself, before its own answer arrives.
        pending.delete(id);
        if (p.cap === 'user') p.resolve(null);
        else p.reject({ code: p.cap === 'db' || p.cap === 'downloads' ? 'unavailable' : 'upstream_error', message: REWIRED_MESSAGE });
      }
    }
    // A listener may subscribe again from its error callback. Only retire the watches in this update.
    if (gone('db')) for (const s of [...dbSubs.values()]) s.revoke();
    else if (changed) for (const s of dbSubs.values()) s.resubscribe();
    if (gone('room')) {
      connected = false;
      for (const fn of connHandlers) safely(fn, false);
    }
    if (changed || gone('sample')) sampleModule?.rewired(REWIRED_MESSAGE);
    if (changed || gone('mcp')) mcpModule?.rewired(REWIRED_MESSAGE, gone('mcp'));
  }

  function connect(): void {
    if (!framed) return finishInit(null);
    let tries = 0;
    // Here: `__frame_connect` repeats every 400 ms.
    const tick = (): void => {
      if (initDone) return;
      post({ __frame_connect: true, contract: boot.contract, key: boot.key });
      if (document.readyState === 'loading' && !initWaiters.length && performance.now() < INIT_PARSING_LIMIT_MS) tries = 0;
      if (++tries * 400 < INIT_TIMEOUT_MS) setTimeout(tick, 400);
      else finishInit(null);
    };
    tick();
  }

  function safely<Args extends unknown[]>(fn: (...args: Args) => unknown, ...args: Args): void {
    try {
      fn(...args);
    } catch (e) {
      setTimeout(() => {
        throw e;
      });
    }
  }

  // ---- db -----------------------------------------------------------------------------------------------------------
  // Here: the db wire is this host's own (one object argument; subscriptions re-run by the shell, delivered as
  

  const SEG = /^[A-Za-z0-9_\-.~:@+]+$/;
  const enc = new TextEncoder();
  function segsOf(path: unknown, kind: 'doc' | 'collection'): string[] {
    if (typeof path !== 'string') throw new TypeError('A db path is a string.');
    const t = path;
    if (!t) throw new TypeError('An empty db path.');
    if (enc.encode(t).length > 1000) throw new TypeError('A db path is at most 1000 bytes.');
    const segs = t.split('/');
    if (segs.length > 16) throw new TypeError('A db path has at most 16 segments.');
    for (const s of segs) {
      if (!SEG.test(s) || s === '.' || s === '..' || enc.encode(s).length > 200) throw new TypeError(`Bad db path segment ${JSON.stringify(s)}.`);
    }
    if (kind === 'doc' && segs.length % 2 !== 0) throw new TypeError(`${t} names a collection, not a document.`);
    if (kind === 'collection' && segs.length % 2 !== 1) throw new TypeError(`${t} names a document, not a collection.`);
    return segs;
  }
  const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;

  function fieldOf(data: FrameDocument | undefined, field: string): FrameDbValue | undefined {
    let value: FrameDbValue | undefined = data;
    for (const key of String(field).split('.')) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
      value = (value as FrameDocument)[key];
    }
    return value;
  }

  const META = Object.freeze({ fromCache: false, hasPendingWrites: false });

  function freezeData<T extends FrameDbValue | undefined>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      for (const child of Object.values<FrameDbValue>(value)) freezeData(child);
      Object.freeze(value);
    }
    return value;
  }

  function sameData(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item: unknown, i) => sameData(item, right[i]));
    }
    if (!isRecord(left) || !isRecord(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameData(left[key], right[key]));
  }

  function docSnap(ref: FrameDocRef, data: FrameDocument | undefined): FrameDocSnapshot {
    const value = freezeData(data);
    return Object.freeze({
      id: ref.id, ref, exists: data !== undefined, metadata: META,
      data: () => value,
      get: (field: string) => fieldOf(value, field),
    });
  }

  type DbRow = { id: string; data: FrameDocument };
  type DbRead = { exists: false } | { exists: true; data: FrameDocument };
  interface DbReply {
    get: DbRead;
    query: { docs: DbRow[] };
    add: { path: string };
    acquire: FrameLease;
    release: { released: boolean };
    set: unknown; update: unknown; delete: unknown; subscribe: unknown; unsubscribe: unknown;
  }
  const dbCall = <M extends keyof DbReply>(method: M, arg: unknown): Promise<DbReply[M]> =>
    call<DbReply[M]>('db', method, arg, 'DbError');

  function observer<T>(next: FrameSnapshotListener<T>, error?: (reason: FrameDbError) => void) {
    const handler = typeof next === 'function' ? next : next?.next?.bind(next);
    if (typeof handler !== 'function') throw new TypeError('onSnapshot needs a callback.');
    const onError = typeof next === 'object' ? next?.error?.bind(next) : error;
    return { next: handler, error: onError ?? ((reason: FrameDbError) => { throw reason; }) };
  }

  interface PageQuery {
    where?: { field: string; op: FrameWhereOp; value: FrameDbValue }[];
    orderBy?: { field: string; dir: 'asc' | 'desc' };
    limit?: number;
  }

  function subscribe(kind: 'doc' | 'query', path: string, spec: PageQuery | null, onData: (event: Record<string, unknown>) => void, onError: (reason: FrameDbError) => void): () => void {
    const id = `sub${++seq}`;
    let active = true;
    let generation = 0;
    const stop = (): void => {
      if (!active) return;
      active = false;
      if (dbSubs.delete(id)) dbCall('unsubscribe', { sub: id }).catch(() => {});
    };
    const fail = (error: FrameDbError): void => {
      if (!active) return;
      stop();
      safely(onError, error);
    };
    if (dbSubs.size >= 64) {
      queueMicrotask(() => fail(frameError('resource_exhausted', 'At most 64 db subscriptions.', null, 'DbError')));
      return stop;
    }
    const start = (): void => {
      const current = ++generation;
      dbCall('subscribe', { sub: id, kind, path, spec }).catch((error) => {
        if (current === generation) fail(error);
      });
    };
    dbSubs.set(id, {
      deliver: (event: Record<string, unknown>) => {
        if (event.error) {
          const reason = isRecord(event.error) ? event.error : {};
          fail(frameError(reason.code, reason.message, null, 'DbError'));
        } else onData(event);
      },
      resubscribe: start,
      revoke: () => fail(frameError('revoked', 'The document store is no longer available to this artifact.', null, 'DbError')),
    });
    start();
    return stop;
  }

  let holder: string | null = null;
  const holderId = (): string => (holder ||= `tab-${Math.random().toString(36).slice(2, 10)}`);

  function docRef(path: string): FrameDocRef {
    const segs = segsOf(path, 'doc');
    const full = segs.join('/');
    const ref: FrameDocRef = {
      id: segs[segs.length - 1],
      path: full,
      get parent() {
        return collectionRef(segs.slice(0, -1).join('/'));
      },
      collection: (sub: string) => collectionRef(`${full}/${sub}`),
      get: () => dbCall('get', { path: full }).then((r) => docSnap(ref, r && r.exists ? r.data : undefined)),
      set: (data) => dbCall('set', { path: full, data: clone(data) }).then(() => {}),
      update: (data) => dbCall('update', { path: full, data: clone(data) }).then(() => {}),
      delete: () => dbCall('delete', { path: full }).then(() => {}),
      acquire: (opts) => {
        const o = opts || {};
        return dbCall('acquire', { path: full, options: { holder: o.holder || holderId(), ttlMs: o.ttlMs === undefined ? 30000 : o.ttlMs, data: o.data } });
      },
      release: (h?: string) => dbCall('release', { path: full, holder: h || holderId() }),
      onSnapshot: (next, error) => {
        const o = observer(next, error);
        let previous: ReturnType<typeof docSnap> | undefined;
        return subscribe('doc', full, null, (d) => {
          const data = d.exists && isDocumentData(d.data) ? d.data : undefined;
          if (!previous || !sameData(previous.data(), data)) {
            previous = docSnap(ref, data);
            o.next(previous);
          }
        }, o.error);
      },
    };
    return ref;
  }

  // The store validates document contents before the shell sends these records.
  function isDocumentData(value: unknown): value is FrameDocument {
    return isRecord(value) && !Array.isArray(value);
  }
  function isDbRow(value: unknown): value is DbRow {
    return isRecord(value) && typeof value.id === 'string' && isDocumentData(value.data);
  }

  function querySnapshot(path: string, rows: readonly DbRow[], previous: readonly FrameDocSnapshot[] | null): FrameQuerySnapshot {
    const old = new Map(previous?.map((doc) => [doc.id, doc]));
    const next = Object.freeze(rows.map(({ id, data }) => {
      const doc = old.get(id);
      return doc && sameData(data, doc.data()) ? doc : docSnap(docRef(`${path}/${id}`), data);
    }));
    const retained = new Set(next.map((doc) => doc.id));
    const order = previous?.map((doc) => doc.id) ?? [];
    const changes: FrameDocumentChange[] = [];
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i]!;
      if (retained.has(id)) continue;
      changes.push(Object.freeze({ type: 'removed', doc: old.get(id)!, oldIndex: i, newIndex: -1 }));
      order.splice(i, 1);
    }
    // Each index addresses the list after the preceding changes have been applied.
    next.forEach((doc, newIndex) => {
      const oldIndex = order[newIndex] === doc.id ? newIndex : order.indexOf(doc.id, newIndex);
      if (oldIndex === newIndex && old.get(doc.id) === doc) return;
      if (oldIndex >= 0) order.splice(oldIndex, 1);
      order.splice(newIndex, 0, doc.id);
      changes.push(Object.freeze({ type: oldIndex === -1 ? 'added' : 'modified', doc, oldIndex, newIndex }));
    });
    const frozenChanges = Object.freeze(changes);
    return Object.freeze<FrameQuerySnapshot>({
      docs: next, size: next.length, empty: next.length === 0, metadata: META,
      forEach: (fn, thisArg) => next.forEach(fn, thisArg),
      docChanges: () => frozenChanges,
    });
  }

  const OPS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'];
  function query(path: string, spec: PageQuery): FrameQuery {
    return {
      where: (field, op, value) => {
        if (OPS.indexOf(op) < 0) throw new TypeError(`where(): unknown operator ${op}`);
        return query(path, { ...spec, where: (spec.where || []).concat([{ field: String(field), op, value: clone(value) }]) });
      },
      orderBy: (field: string, dir?: string) => {
        if (spec.orderBy) throw new TypeError('One orderBy() per query.');
        return query(path, { ...spec, orderBy: { field: String(field), dir: dir === 'desc' ? 'desc' : 'asc' } });
      },
      limit: (n: number) => {
        if (!Number.isInteger(n) || n < 1 || n > 1000) throw new TypeError('limit() takes 1 to 1000.');
        return query(path, { ...spec, limit: n });
      },
      get: () => dbCall('query', { path, spec }).then((r) => querySnapshot(path, (r && r.docs) || [], null)),
      onSnapshot: (next, error) => {
        const o = observer(next, error);
        let prev: readonly FrameDocSnapshot[] | null = null;
        return subscribe(
          'query',
          path,
          spec,
          (d) => {
            const docs = d.docs || [];
            if (!Array.isArray(docs) || !docs.every(isDbRow)) return;
            const snap = querySnapshot(path, docs, prev);
            const first = prev === null;
            prev = snap.docs;
            if (first || snap.docChanges().length) o.next(snap);
          },
          o.error,
        );
      },
    };
  }

  function collectionRef(path: string): FrameCollectionRef {
    const segs = segsOf(path, 'collection');
    const full = segs.join('/');
    const collection = Object.assign(query(full, {}), { id: segs[segs.length - 1]!, path: full });
    const withParent = Object.defineProperty(
      collection, 'parent', { get: () => (segs.length > 1 ? docRef(segs.slice(0, -1).join('/')) : null) },
    ) as typeof collection & Pick<FrameCollectionRef, 'parent'>;
    return Object.assign(withParent, {
      doc(id?: string) {
        const key = id === undefined ? Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => (byte % 36).toString(36)).join('') : id;
        if (typeof key !== 'string' || !SEG.test(key)) throw new TypeError('A document id must be one path segment.');
        return docRef(`${full}/${key}`);
      },
      add: (data: FrameDocument) => dbCall('add', { path: full, data: clone(data) }).then((r) => docRef(r.path)),
    });
  }

  const network = {
    async origins(): Promise<string[]> {
      await whenInit();
      const origins = configs.network?.origins;
      return Array.isArray(origins) && origins.every((value) => typeof value === 'string') ? [...origins] : [];
    },
  };

  const db: FrameDatabase = {
    collection: (path: string) => collectionRef(path),
    doc: (path: string) => docRef(path),
  };

  // ---- artifact (self) ----------------------------------------------------------------------------------------------

  function bytesToB64(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    return btoa(out);
  }

  async function encodeContent(value: unknown): Promise<Record<string, unknown>> {
    if (typeof value === 'string') return { text: value };
    if (value instanceof Blob) return { b64: bytesToB64(new Uint8Array(await value.arrayBuffer())), ...(value.type ? { contentType: value.type } : {}) };
    if (value instanceof ArrayBuffer) return { b64: bytesToB64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) return { b64: bytesToB64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    throw frameError('invalid_content', 'A file is a string, Blob or bytes.');
  }

  const isBytes = (v: unknown): v is Blob | ArrayBuffer | ArrayBufferView => v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v);

  async function publish(files: string | Record<string, PageFileWrite>, opts?: { ifMatch?: Record<string, string | null> }): Promise<PublishResult> {
    // A whole document: in page mode it replaces the artifact's index.html while the files are still this view's
    // version (else conflict), and every view reloads. Here: for any other type index.html is the type's, and the
    // server answers read_only_path.
    if (typeof files === 'string') return call<PublishResult>('artifact', 'publish', { html: files, ver: pageVer });
    if (!files || typeof files !== 'object') throw frameError('invalid_content', 'publish() takes a map of files.');
    const guards = opts && opts.ifMatch && typeof opts.ifMatch === 'object' ? opts.ifMatch : null;
    const paths = Object.keys(files);
    if (paths.length < 1 || paths.length > 256) throw frameError('too_large', 'publish() takes 1 to 256 paths.');
    const out: Record<string, unknown> = {};
    for (const p of paths) {
      const v = files[p];
      const guard = guards && Object.prototype.hasOwnProperty.call(guards, p) ? { ifMatch: guards[p] } : {};
      if (v === null) out[p] = { delete: true, ...guard };
      else if (v && typeof v === 'object' && !isBytes(v)) {
        const g = 'ifMatch' in v ? { ifMatch: v.ifMatch } : guard;
        if ('delete' in v && v.delete === true) out[p] = { delete: true, ...g };
        else out[p] = { ...(await encodeContent('content' in v ? v.content : undefined)), ...('contentType' in v && v.contentType ? { contentType: v.contentType } : {}), ...g };
      } else out[p] = { ...(await encodeContent(v)), ...guard };
    }
    const result = await call<PublishResult>('artifact', 'publish', { files: out });
    // This view's own write keeps it running: the files' version is now the one it has, so a later publish(html)
    // compares with it, not with the version the view was loaded at.
    if (result && typeof result.version === 'string' && result.version) pageVer = result.version;
    return result;
  }

  const self: FrameServices['artifact'] = {
    get id() {
      const id = configs.artifact?.id;
      // The host puts the id in the boot object before exposing the page API.
      return typeof id === 'string' && id ? id : boot.id!;
    },
    publish,
    sync: () => call<{ version: string; files: Record<string, FileEntry> }>('artifact', 'sync', {}),
    metadata: refs => call<Record<string, PageArtifactInfo>>('artifact', 'metadata', { refs: Array.isArray(refs) ? refs : [refs] }),
    search: (q, o) => call<{ results: PageArtifactInfo[] }>('artifact', 'search', { q: String(q || ''), ...(o || {}) }),
    edit: () => Promise.reject(frameError('capability_disabled', 'edit() is for live documents; publish the files instead.')),
  };

  // ---- assets, downloads, permissions --------------------------------------------------------------------------------

  const assets: FrameServices['assets'] = {
    upload: (blob, opts) => {
      if (!(blob instanceof Blob)) return Promise.reject(frameError('invalid_request', 'upload() takes a Blob.'));
      return call<BlobInfo>('assets', 'upload', { blob, type: (opts && opts.type) || blob.type || '' });
    },
    list: () => call<BlobList>('assets', 'list', {}),
    delete: ref => call<{ deleted: boolean }>('assets', 'delete', { ref: typeof ref === 'object' && ref ? ref.id || ref.url : ref }),
  };

  
  // shell, which asks before saving.
  const downloads: FrameServices['downloads'] = {
    save: opts => {
      const o: Partial<typeof opts> = opts || {};
      const filename = String(o.filename || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 200) || 'download';
      const data = o.data;
      const blob: Blob = data instanceof Blob ? data : new Blob([typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? (data as BlobPart) : JSON.stringify(data)]);
      try {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.rel = 'noopener';
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        if (typeof o.request === 'string') post({ __open_artifacts_export_done: true, request: o.request });
        return Promise.resolve({ status: 'saved' });
      } catch (e) {
        return Promise.reject(frameError('unavailable', String((e as Error)?.message || e)));
      }
    },
  };

  // Here: answered in the page; the person on this computer holds every capability the type declared. `sample` is the
  // exception: the person allows a page's model calls themselves, so its shell is asked (never with a dialog for state).
  const samplePermission = (method: 'state' | 'request'): Promise<PagePermissionState> =>
    call<unknown>('sample', method, {}).then(
      (state) => (state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'prompt'),
      () => 'unavailable' as const,
    );
  function permissionState(name: string): Promise<PagePermissionState> {
    if (name === 'sample' && grants.indexOf('sample') >= 0) return samplePermission('state');
    // `mcp:<server>`: whether the person allowed the page that connector (read, never asked).
    if (name.startsWith('mcp:') && grants.indexOf('mcp') >= 0) return mcpPermission(name.slice(4));
    if (grants.indexOf(name === 'self' ? 'artifact' : name) >= 0) return Promise.resolve('granted');
    const perms = navigator.permissions;
    if (perms && typeof perms.query === 'function') {
      return perms.query({ name } as PermissionDescriptor).then(
        (s) => s.state,
        () => 'unavailable',
      );
    }
    return Promise.resolve('unavailable');
  }
  async function permissionMap(list: readonly string[], request = false): Promise<Record<string, PagePermissionState>> {
    const out: Record<string, PagePermissionState> = {};
    await Promise.all(list.map(async (n) => (out[String(n)] = request && String(n) === 'sample' && grants.indexOf('sample') >= 0 ? await samplePermission('request') : await permissionState(String(n)))));
    return out;
  }
  function stateOfPermissions(): Promise<Record<string, PagePermissionState>>;
  function stateOfPermissions(name: string): Promise<PagePermissionState>;
  function stateOfPermissions(name?: string): Promise<PagePermissionState | Record<string, PagePermissionState>>;
  function stateOfPermissions(name?: string) {
    return name === undefined ? permissionMap(grants) : permissionState(String(name));
  }
  const permissions: FrameServices['permissions'] = {
    state: stateOfPermissions,
    // `sample` only when named: a bare request() asks the person nothing.
    request: names => (names === undefined ? permissionMap(grants) : permissionMap(Array.isArray(names) ? names : [names], true)),
    // The Shell's AI models panel, for a page that declares `sample`; nothing else to manage here.
    manage: () => (grants.indexOf('sample') >= 0 ? call<unknown>('sample', 'manage', {}).then(() => undefined, () => undefined) : Promise.resolve()),
  };

  // ---- user ----------------------------------------------------------------------------------------------------------
  // The grant's config supplies id, isOwner, canEdit, can and the colour; profile, email, profiles,
  // access and search go to the shell; every method swallows errors into a default.

  const FALLBACK_COLOR = '#c7c9d1';
  const userConfig = async (): Promise<Record<string, unknown>> => {
    await whenInit();
    return configs.user || {};
  };
  type Profile = Partial<Pick<PagePerson, 'name' | 'avatarUrl'>>;
  let profileCache: Promise<Profile | null> | null = null;
  const profile = (): Promise<Profile | null> =>
    (profileCache ||= userConfig().then((c) =>
      c.profile === true
        ? call<Profile | null>('user', 'profile', {}).catch(() => {
            profileCache = null;
            return {};
          })
        : {},
    ));
  const colorOf = (c: Record<string, unknown>): string => (typeof c.color === 'string' && /^#[0-9a-f]{6}$/.test(c.color) ? c.color : FALLBACK_COLOR);
  const user: FrameServices['user'] = {
    id: () => userConfig().then((c) => (typeof c.id === 'string' ? c.id : null)),
    isOwner: () => userConfig().then((c) => c.owner === true),
    canEdit: () => userConfig().then((c) => c.canEdit === true),
    // Here: with no `can` list, the owner can do anything; otherwise permissions are checked.
    can: (permission: unknown) =>
      userConfig().then((c) => (Array.isArray(c.can) ? typeof permission === 'string' && c.can.indexOf(permission) >= 0 : c.owner === true ? typeof permission === 'string' && permission.length > 0 : null)),
    me: () =>
      Promise.all([userConfig(), profile(), user.email()]).then(
        ([c, p, email]) => ({ id: typeof c.id === 'string' ? c.id : null, name: p?.name ?? '', avatarUrl: p?.avatarUrl ?? null, color: colorOf(c), email, isOwner: c.owner === true, canEdit: c.canEdit === true }),
        () => ({ id: null, name: '', avatarUrl: null, color: FALLBACK_COLOR, email: null, isOwner: false, canEdit: false }),
      ),
    name: () => profile().then((p) => p?.name ?? '', () => ''),
    avatarUrl: () => profile().then((p) => p?.avatarUrl ?? null, () => null),
    email: () => userConfig().then((c) => (c.email === true ? call<string | null>('user', 'email', {}) : null)).catch(() => null),
    profiles: (ids: unknown) => call<Record<string, PagePerson> | null>('user', 'profiles', { ids: Array.isArray(ids) ? ids : [ids] }).catch(() => ({})),
    access: (ids: unknown) => call<Record<string, FrameLevel | null> | null>('user', 'access', { ids: Array.isArray(ids) ? ids : [ids] }).catch(() => ({})),
    search: (q: unknown) => call<PagePerson[] | null>('user', 'search', { q: String(q || '') }).catch(() => []),
  };

  // ---- room ----------------------------------------------------------------------------------------------------------

  let peersNow: PageRoomPeer[] = [];
  let connected = false;

  function isRoomPeer(value: unknown): value is Peer {
    return isRecord(value) && typeof value.peer === 'string' && (value.by === null || typeof value.by === 'string') &&
      typeof value.name === 'string' && value.kind === 'user' && isRecord(value.presence);
  }

  function onRoomEvent(d: Record<string, unknown>): void {
    if (d.kind === 'msg') {
      if (typeof d.topic !== 'string' || typeof d.from !== 'string' || !(d.by === null || typeof d.by === 'string')) return;
      const listeners = roomHandlers.get(d.topic);
      if (!listeners) return;
      const mine = !!init && d.from === init.client;
      const sender: PageRoomSender = { peer: d.from, by: d.by, isMe: mine, sameTab: mine, kind: 'user', guest: false };
      // Room payloads reached the shell through the server's JSON event stream.
      for (const listener of listeners) safely(listener, clone(d.data) as Json, { ...sender });
    } else if (d.kind === 'peers') {
      const peers: unknown[] = Array.isArray(d.peers) ? d.peers : [];
      peersNow = peers.filter(isRoomPeer).map(peer => ({ ...peer, isMe: !!init && peer.peer === init.client }));
      for (const fn of peerHandlers) safely(fn, peersNow.slice());
    } else if (d.kind === 'connection') {
      connected = !!d.connected;
      for (const fn of connHandlers) safely(fn, connected);
    }
  }
  function makeRoom(prefix: string): PageRoom {
    const t = (topic: unknown): string => prefix + String(topic);
    return {
      emit: (topic, data) => call<Record<string, never>>('room', 'emit', { topic: t(topic), data: clone(data) }),
      on: (topic, handler: PageRoomMessageListener) => {
        const key = t(topic);
        if (!roomHandlers.has(key)) roomHandlers.set(key, new Set());
        roomHandlers.get(key)!.add(handler);
        return () => roomHandlers.get(key)?.delete(handler);
      },
      presence: patch => call<Record<string, never>>('room', 'presence', { patch: clone(patch || {}) }),
      peers: () => peersNow.slice(),
      onPeers: fn => {
        peerHandlers.add(fn);
        return () => peerHandlers.delete(fn);
      },
      connected: () => connected,
      onConnection: fn => {
        connHandlers.add(fn);
        return () => connHandlers.delete(fn);
      },
      sendToAgentSession: (data, opts) => {
        const o = opts || {};
        const report: (status: PageSendStatus) => void = typeof o.onStatus === 'function' ? o.onStatus : () => {};
        report('sending');
        return call<{ to: string }>('room', 'sendToAgentSession', { data: clone(data), deliver: o.deliver === 'stage' ? 'stage' : 'send' }).then(
          (r) => {
            report('sent');
            return r;
          },
          (e) => {
            report('failed');
            throw e;
          },
        );
      },
      canSendToAgentSession: () => call<boolean>('room', 'canSendToAgentSession', {}),
      join: (name: unknown) => makeRoom(`${prefix}${String(name)}/`),
    };
  }
  const room = makeRoom('');

  // ---- comments ------------------------------------------------------------------------------------------------------
  // Here: the composer, cards and list are the inner shell's; the page talks to them through `comments.*` calls and
  // `__open_artifacts_comments` events rather than a side channel.

  function cssPath(start: Element | null): string {
    const parts: string[] = [];
    let el = start;
    while (el && el.nodeType === 1 && el !== document.documentElement && parts.length < 12) {
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) {
        parts.unshift(`#${el.id}`);
        break;
      }
      let i = 1;
      let sib = el.previousElementSibling;
      for (; sib; sib = sib.previousElementSibling) if (sib.tagName === el.tagName) i++;
      parts.unshift(`${el.tagName.toLowerCase()}:nth-of-type(${i})`);
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  function anchorFor(el: Element | null, ev?: MouseEvent): PageElementAnchor {
    if (!el || !el.getBoundingClientRect) return { path: '', x: 0.5, y: 0.5 };
    const r = el.getBoundingClientRect();
    const x = ev && r.width ? (ev.clientX - r.left) / r.width : 0.5;
    const y = ev && r.height ? (ev.clientY - r.top) / r.height : 0.5;
    return { path: cssPath(el), x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }
  /** Whitespace collapsed and trimmed, at most `max` characters (an ellipsis marks the cut). */
  function squeeze(value: unknown, max: number): string {
    // Cut before collapsing: a big container's whole text is not read through on every pointer move.
    const text = String(value || '').trimStart().slice(0, max * 4 + 200).replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }
  /** The ARIA roles the common elements have without a `role` attribute. */
  const IMPLICIT_ROLES: Record<string, string> = {
    button: 'button', select: 'combobox', textarea: 'textbox', img: 'img', nav: 'navigation', main: 'main', header: 'banner',
    footer: 'contentinfo', aside: 'complementary', form: 'form', table: 'table', ul: 'list', ol: 'list', li: 'listitem',
    dialog: 'dialog', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  };
  const INPUT_ROLES: Record<string, string> = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider', search: 'searchbox' };
  /** A table's own entry only: a page's tag or `type` named `constructor` finds nothing. */
  const own = (table: Record<string, string>, key: string): string => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : '');
  function roleOf(el: Element): string {
    const given = squeeze(el.getAttribute('role'), 40).split(' ')[0];
    if (given) return given;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return el.getAttribute('href') !== null ? 'link' : '';
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase();
      return type === 'hidden' ? '' : own(INPUT_ROLES, type) || 'textbox';
    }
    return own(IMPLICIT_ROLES, tag);
  }
  /** The name the page gave the element itself: aria-label, aria-labelledby, its label, alt, title or placeholder. */
  function givenName(el: Element): string {
    const aria = squeeze(el.getAttribute('aria-label'), 60);
    if (aria) return aria;
    const ids = squeeze(el.getAttribute('aria-labelledby'), 400);
    if (ids) {
      const named = ids
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ');
      if (squeeze(named, 60)) return squeeze(named, 60);
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length && squeeze(labels[0].textContent, 60)) return squeeze(labels[0].textContent, 60);
    for (const attr of ['alt', 'title', 'placeholder']) {
      const value = squeeze(el.getAttribute(attr), 60);
      if (value) return value;
    }
    return '';
  }
  /** A stable handle the page's own markup gives the element: its id or a test/data attribute. */
  function handleOf(el: Element): string {
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return `#${el.id}`;
    for (const attr of ['data-testid', 'data-test', 'data-id', 'data-name', 'name']) {
      const value = squeeze(el.getAttribute(attr), 60);
      if (value) return `[${attr}="${value.replace(/"/g, "'")}"]`;
    }
    return '';
  }
  /** `tag.class1.class2`: the element's tag and its first two plain class names. */
  function tagAndClasses(el: Element): string {
    const classes = squeeze(el.getAttribute('class'), 400)
      .split(' ')
      .filter((name) => /^[A-Za-z_-][\w-]*$/.test(name))
      .slice(0, 2);
    return [el.tagName.toLowerCase(), ...classes].join('.');
  }
  /**
   * What a person would call the element: the role and the name the page gave it (`button "Save"`), else its id or a
   * test attribute (`div#summary`), else its role and words (`heading "Results"`), else its tag and classes with any
   * words (`p.note "Due Friday"`). Always the element itself, never an ancestor, so the name matches the outline.
   */
  function elementName(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const role = roleOf(el);
    const given = givenName(el);
    if (given) return `${role || tag} "${given}"`;
    const handle = handleOf(el);
    if (handle) return `${role || tag}${role ? ' ' : ''}${handle}`;
    const words = squeeze(el.textContent, 40);
    if (role) return words ? `${role} "${words}"` : role;
    return words ? `${tagAndClasses(el)} "${words}"` : tagAndClasses(el);
  }
  function labelFor(el: Element | null): string {
    // The whole document's words name nothing (its scripts are among them).
    return el && el !== document.documentElement && el !== document.body ? squeeze(elementName(el), 80) : 'the page';
  }
  /** What the agent gets beside the label: where the element is found again, its size, the point and the viewport. */
  function detailFor(el: Element | null, anchor: PageElementAnchor): string {
    if (!el || !el.getBoundingClientRect) return '';
    const r = el.getBoundingClientRect();
    const parts = [
      anchor.path ? `selector ${anchor.path}` : '',
      `size ${Math.round(r.width)}×${Math.round(r.height)} px`,
      `point ${Math.round(anchor.x * 100)}% × ${Math.round(anchor.y * 100)}% of it`,
      typeof window.innerWidth === 'number' && typeof window.innerHeight === 'number' ? `viewport ${window.innerWidth}×${window.innerHeight}` : '',
    ];
    return parts.filter(Boolean).join(' · ');
  }
  /** A document point (or an element: its centre) as a viewport point. */
  function viewportPoint(at: Element | PagePoint | null | undefined): PagePoint | null {
    if (!at) return null;
    if (typeof Element !== 'undefined' && at instanceof Element) {
      const r = at.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: (Number('x' in at ? at.x : 0) || 0) - window.scrollX, y: (Number('y' in at ? at.y : 0) || 0) - window.scrollY };
  }

  // ---- where pins go -------------------------------------------------------------------------------------------------
  // The shell draws the pins; the page reports where they go in viewport points, again whenever it scrolls or resizes
  // A page with custom anchors gives document points; for the fallback's
  // `{path, x, y}` anchors this script finds the element.

  /** The last `placed` map of custom anchors, in document points. */
  let placedDoc: Record<string, Element | PagePoint | null> | null = null;
  /** The threads the shell sent last. */
  let shellThreads: PageThreadPin[] = [];
  /** The fallback composer's anchor, while it is open. */
  let fallbackDraft: PageElementAnchor | null = null;
  let placeFrame = 0;
  let placeQueued = false;
  let placeObserver: MutationObserver | null = null;

  function pinsShown(): boolean {
    if (anchors) return !!placedDoc && (commentsMode || (anchors.callbacks.pinsOutsideMode === true && shellThreads.length > 0));
    return fallbackOn;
  }
  function fallbackPoint(anchor: unknown): PagePoint | null {
    if (!isRecord(anchor)) return null;
    let el: Element | null = null;
    try {
      el = anchor.path ? document.querySelector(String(anchor.path)) : document.documentElement;
    } catch {
      el = null;
    }
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    const fx = typeof anchor.x === 'number' && Number.isFinite(anchor.x) ? anchor.x : 0.5;
    const fy = typeof anchor.y === 'number' && Number.isFinite(anchor.y) ? anchor.y : 0.5;
    return { x: r.left + r.width * fx, y: r.top + r.height * fy };
  }
  function sendPlaced(): void {
    placeQueued = false;
    placeFrame = 0;
    if (!pinsShown()) return;
    const map: Record<string, PagePoint | null> = {};
    if (anchors) {
      for (const k of Object.keys(placedDoc || {})) map[k] = placedDoc![k] ? viewportPoint(placedDoc![k]) : null;
    } else {
      for (const t of shellThreads) map[t.id] = fallbackPoint(t.anchor);
      if (fallbackDraft) map.composer = fallbackPoint(fallbackDraft);
    }
    post({ __open_artifacts_comments_placed: true, map });
  }
  /** A report soon: after the current task (a microtask), or on the next frame (scroll, resize, DOM changes). */
  function queuePlaced(frame = false): void {
    if (frame) {
      if (!placeFrame) placeFrame = requestAnimationFrame(sendPlaced);
      return;
    }
    if (placeQueued) return;
    placeQueued = true;
    queueMicrotask(sendPlaced);
  }
  const onPlaceMove = (): void => {
    if (pinsShown()) queuePlaced(true);
    if (notesShown() && !notesFrame) notesFrame = requestAnimationFrame(sendNotesPlaced);
  };
  window.addEventListener('scroll', onPlaceMove, { capture: true, passive: true });
  window.addEventListener('resize', onPlaceMove);
  window.addEventListener('load', onPlaceMove);
  /** The fallback's pins follow the page's layout while comment mode is on, and the Dev panel's while they show. */
  function watchLayout(): void {
    const on = fallbackOn || notesShown();
    if (on && !placeObserver && typeof MutationObserver === 'function') {
      placeObserver = new MutationObserver(onPlaceMove);
      // The notes are told as soon as the page connects, which a slow script in its head has happen before its body.
      placeObserver.observe(document.body ?? document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    } else if (!on && placeObserver) {
      placeObserver.disconnect();
      placeObserver = null;
    }
  }

  const sendListeners = new Set<PageCommentListener>();

  function commentResponseText(value: unknown, maxBytes: number): string | undefined {
    if (typeof value !== 'string' || value.length > maxBytes || !value.trim()) return undefined;
    return enc.encode(value).length <= maxBytes ? value : undefined;
  }

  async function answerCommentSend(ticket: string, payload: PageCommentSend): Promise<void> {
    let reply: string | undefined;
    for (const listener of [...sendListeners]) {
      if (!sendListeners.has(listener)) continue;
      try {
        const result = await listener(payload);
        if (result?.handled === true) {
          post({ __open_artifacts_comments_sent: true, ticket, handled: true, reply: commentResponseText(result.reply, 500) });
          return;
        }
        reply ??= commentResponseText(result?.reply, 500);
      } catch {
        // Other listeners and the person's original send can still proceed.
      }
    }
    post({ __open_artifacts_comments_sent: true, ticket, handled: false, reply });
  }
  let fallbackOn = false;
  /** The editor kit's comment cursor (COMMENT_CURSOR in editor-kit's CommentViews.tsx), spelled out: this script imports nothing. */
  const COMMENT_CURSOR =
    'url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%2728%27%20height=%2728%27%20viewBox=%270%200%2028%2028%27%3E%3Cpath%20d=%27M%202%2026%20L%202%2014%20A%2012%2012%200%201%201%2014%2026%20Z%27%20fill=%27%23000%27%20stroke=%27%23fff%27%20stroke-width=%272%27/%3E%3C/svg%3E") 2 26, crosshair';
  let cursorStyle: HTMLStyleElement | null = null;
  /** The outline of the element under the pointer while commenting, as in the editors. */
  let hoverBox: HTMLDivElement | null = null;
  /** The element's name and size beside that outline. */
  let hoverTag: HTMLDivElement | null = null;
  let hoverFrame = 0;
  let hoverEvent: MouseEvent | null = null;
  function fallbackTarget(ev: Event): Element | null {
    const target = ev.target as Node | null;
    return target && target.nodeType === 1 ? (target as Element) : (target && target.parentElement) || null;
  }
  function paintHover(): void {
    hoverFrame = 0;
    const ev = hoverEvent;
    const el = ev ? fallbackTarget(ev) : null;
    if (!el || el === document.documentElement || el === document.body || !el.getBoundingClientRect) {
      if (hoverBox) hoverBox.style.display = 'none';
      if (hoverTag) hoverTag.style.display = 'none';
      hideGuides();
      return;
    }
    if (!hoverBox) {
      hoverBox = document.createElement('div');
      hoverBox.setAttribute('aria-hidden', 'true');
      Object.assign(hoverBox.style, {
        position: 'fixed',
        zIndex: '2147483647',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        border: '2px solid rgba(245, 158, 11, 0.8)',
        borderRadius: '2px',
      });
      document.documentElement.append(hoverBox);
    }
    const r = el.getBoundingClientRect();
    // Amber while commenting (as in the editors) or pointing, blue while only inspecting.
    const color = fallbackOn || noting !== null ? 'rgba(245, 158, 11, 0.8)' : INSPECT_BLUE;
    Object.assign(hoverBox.style, { display: 'block', borderColor: color, left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const gaps = inspectOn ? gapsOf(el, r) : null;
    paintHoverTag(el, r, gaps);
    if (gaps) paintGuides(r, gaps);
    else hideGuides();
  }
  /**
   * The tag beside the outline: what the element is called and its size, so the person knows what they are about to
   * comment on. Its words are the page's (set as text, never markup); it takes no pointer and stays out of the
   * accessibility tree (the composer says the same name). On the document element, outside the body the pins watch.
   */
  function paintHoverTag(el: Element, r: DOMRect, gaps: Gaps | null): void {
    if (!hoverTag) {
      hoverTag = document.createElement('div');
      hoverTag.setAttribute('aria-hidden', 'true');
      hoverTag.setAttribute('data-open-artifacts-hover-tag', '');
      Object.assign(hoverTag.style, {
        position: 'fixed',
        zIndex: '2147483647',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        maxWidth: '320px',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
        padding: '2px 6px',
        borderRadius: '4px',
        background: 'rgba(17, 17, 17, 0.88)',
        color: '#fff',
        font: '500 11px/16px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      });
      document.documentElement.append(hoverTag);
    }
    const size = `${labelFor(el)} · ${Math.round(r.width)}×${Math.round(r.height)}`;
    hoverTag.textContent = gaps ? `${size} · ${gapsText(gaps)}` : size;
    hoverTag.style.maxWidth = gaps ? '480px' : '320px';
    hoverTag.style.display = 'block';
    const tagWidth = hoverTag.offsetWidth || 0;
    const tagHeight = hoverTag.offsetHeight || 20;
    const gap = 4;
    const viewWidth = typeof window.innerWidth === 'number' ? window.innerWidth : Infinity;
    const viewHeight = typeof window.innerHeight === 'number' ? window.innerHeight : Infinity;
    // Above the outline, else below it, else just inside its top edge; never past the viewport's sides.
    const above = r.top - tagHeight - gap;
    const below = r.bottom + gap;
    const top = above >= 0 ? above : below + tagHeight <= viewHeight ? below : Math.max(0, r.top + gap);
    const left = Math.max(0, Math.min(r.left, viewWidth - tagWidth));
    Object.assign(hoverTag.style, { left: `${left}px`, top: `${top}px` });
  }
  function fallbackMove(ev: MouseEvent): void {
    hoverEvent = ev;
    if (!hoverFrame) hoverFrame = requestAnimationFrame(paintHover);
  }
  function fallbackLeave(): void {
    hoverEvent = null;
    if (hoverBox) hoverBox.style.display = 'none';
    if (hoverTag) hoverTag.style.display = 'none';
    hideGuides();
  }

  // ---- inspect mode: names, sizes and distances, and a layout grid, without taking the page's clicks ------------
  /** Inspect mode is on (Alt+I, through the shell): the outline follows the pointer, with the distances to its parent. */
  let inspectOn = false;
  /** The layout grid is shown (G while inspecting). */
  let gridOn = false;
  const INSPECT_BLUE = 'rgba(13, 153, 255, 0.9)';
  /** White text on it is 5.6:1, enough for the 10 px lengths (WCAG 1.4.3). */
  const GUIDE_RED = 'rgb(200, 36, 12)';
  /** How far the element's edges are from its parent's (the viewport's when the parent is the document), in px. */
  interface Gaps {
    top: number;
    right: number;
    bottom: number;
    left: number;
    parent: { left: number; top: number; width: number; height: number };
    viewport: boolean;
  }
  function gapsOf(el: Element, r: DOMRect): Gaps {
    const parent = el.parentElement;
    const viewport = !parent || parent === document.documentElement || !parent.getBoundingClientRect;
    const vw = typeof window.innerWidth === 'number' ? window.innerWidth : 0;
    const vh = typeof window.innerHeight === 'number' ? window.innerHeight : 0;
    const p = viewport ? { left: 0, top: 0, width: vw, height: vh } : parent.getBoundingClientRect();
    return {
      top: r.top - p.top,
      left: r.left - p.left,
      right: p.left + p.width - (r.left + r.width),
      bottom: p.top + p.height - (r.top + r.height),
      parent: { left: p.left, top: p.top, width: p.width, height: p.height },
      viewport,
    };
  }
  /** `↑16 ←24 →24 ↓8 to parent`: the four distances, rounded to whole px. */
  function gapsText(g: Gaps): string {
    const n = (v: number): string => String(Math.round(v) || 0);
    return `↑${n(g.top)} ←${n(g.left)} →${n(g.right)} ↓${n(g.bottom)} to ${g.viewport ? 'viewport' : 'parent'}`;
  }
  /** An overlay box of the runtime's own: fixed, under no pointer, out of the accessibility tree, styled through CSSOM. */
  function overlayBox(style: Record<string, string>): HTMLDivElement {
    const box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, { position: 'fixed', zIndex: '2147483646', pointerEvents: 'none', boxSizing: 'border-box', display: 'none', ...style });
    return box;
  }
  /** The parent's dashed outline, a red line from each edge of the element to its parent's, and each line's length. */
  let guides: { parent: HTMLDivElement; lines: HTMLDivElement[]; labels: HTMLDivElement[] } | null = null;
  const SIDES = ['top', 'right', 'bottom', 'left'] as const;
  function paintGuides(r: DOMRect, g: Gaps): void {
    if (!guides) {
      const layer = {
        parent: overlayBox({ border: `1px dashed ${INSPECT_BLUE}` }),
        lines: SIDES.map(() => overlayBox({ background: GUIDE_RED })),
        labels: SIDES.map(() =>
          overlayBox({ padding: '0 3px', borderRadius: '2px', background: GUIDE_RED, color: '#fff', font: '600 10px/14px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif', whiteSpace: 'nowrap' }),
        ),
      };
      for (const box of [layer.parent, ...layer.lines, ...layer.labels]) {
        box.setAttribute('data-open-artifacts-inspect-guide', '');
        document.documentElement.append(box);
      }
      guides = layer;
    }
    const p = g.parent;
    Object.assign(guides.parent.style, { display: g.viewport ? 'none' : 'block', left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px` });
    const midX = r.left + r.width / 2;
    const midY = r.top + r.height / 2;
    // Each side: the line's box (left, top, width, height) and where its label goes.
    const spans: Record<(typeof SIDES)[number], [number, number, number, number]> = {
      top: [midX, p.top, 1, g.top],
      bottom: [midX, r.top + r.height, 1, g.bottom],
      left: [p.left, midY, g.left, 1],
      right: [r.left + r.width, midY, g.right, 1],
    };
    SIDES.forEach((side, i) => {
      const [left, top, width, height] = spans[side];
      const line = guides!.lines[i];
      const label = guides!.labels[i];
      // Only a gap of a pixel or more has a line (an element past its parent's edge has none).
      if (width < 1 || height < 1) {
        line.style.display = 'none';
        label.style.display = 'none';
        return;
      }
      Object.assign(line.style, { display: 'block', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      label.textContent = String(Math.round(side === 'top' || side === 'bottom' ? height : width));
      const vertical = side === 'top' || side === 'bottom';
      Object.assign(label.style, { display: 'block', left: `${vertical ? left + 4 : left + width / 2 - 8}px`, top: `${vertical ? top + height / 2 - 7 : top + 3}px` });
    });
  }
  function hideGuides(): void {
    if (!guides) return;
    for (const box of [guides.parent, ...guides.lines, ...guides.labels]) box.style.display = 'none';
  }

  /** The layout grid: columns and an 8 px baseline over the viewport, sized by its width (as Material's layout grid). */
  let grid: { cols: HTMLDivElement; rows: HTMLDivElement; note: HTMLDivElement } | null = null;
  function gridSpec(width: number): { columns: number; gutter: number; margin: number; row: number } {
    if (width >= 1024) return { columns: 12, gutter: 24, margin: 24, row: 8 };
    if (width >= 600) return { columns: 8, gutter: 16, margin: 16, row: 8 };
    return { columns: 4, gutter: 16, margin: 16, row: 8 };
  }
  function paintGrid(): void {
    if (!gridOn) {
      if (grid) for (const box of [grid.cols, grid.rows, grid.note]) box.style.display = 'none';
      return;
    }
    if (!grid) {
      grid = {
        rows: overlayBox({ left: '0', top: '0', width: '100%', height: '100%' }),
        cols: overlayBox({ top: '0', height: '100%' }),
        note: overlayBox({ right: '8px', bottom: '8px', padding: '2px 6px', borderRadius: '4px', background: 'rgba(17, 17, 17, 0.88)', color: '#fff', font: '500 11px/16px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif', whiteSpace: 'nowrap' }),
      };
      for (const box of [grid.rows, grid.cols, grid.note]) {
        box.setAttribute('data-open-artifacts-inspect-grid', '');
        document.documentElement.append(box);
      }
    }
    const width = typeof window.innerWidth === 'number' ? window.innerWidth : 0;
    const s = gridSpec(width);
    const inner = Math.max(0, width - 2 * s.margin);
    const column = Math.max(0, (inner - (s.columns - 1) * s.gutter) / s.columns);
    Object.assign(grid.cols.style, {
      display: 'block',
      left: `${s.margin}px`,
      width: `${inner}px`,
      backgroundImage: `repeating-linear-gradient(to right, rgba(255, 0, 0, 0.1) 0 ${column}px, transparent ${column}px ${column + s.gutter}px)`,
    });
    Object.assign(grid.rows.style, {
      display: 'block',
      backgroundImage: `repeating-linear-gradient(to bottom, rgba(13, 153, 255, 0.18) 0 1px, transparent 1px ${s.row}px)`,
    });
    grid.note.textContent = `${s.columns} columns · ${s.gutter} px gutter · ${s.margin} px margin · ${s.row} px rows · G hides`;
    grid.note.style.display = 'block';
  }
  window.addEventListener('resize', () => {
    if (gridOn) paintGrid();
  });

  /** The pointer is followed while commenting (the fallback's mode, or the Dev panel's) or inspecting. */
  let hoverListening = false;
  function syncHover(): void {
    const want = fallbackOn || inspectOn || noting !== null;
    if (want === hoverListening) return;
    hoverListening = want;
    if (want) {
      document.addEventListener('mousemove', fallbackMove, true);
      document.addEventListener('mouseleave', fallbackLeave);
      document.addEventListener('scroll', fallbackLeave, true);
    } else {
      document.removeEventListener('mousemove', fallbackMove, true);
      document.removeEventListener('mouseleave', fallbackLeave);
      document.removeEventListener('scroll', fallbackLeave, true);
      fallbackLeave();
    }
  }
  /** Inspect mode on or off, and the grid with it (the grid shows only while inspecting). Clicks stay the page's. */
  function setInspect(on: boolean, withGrid: boolean): void {
    inspectOn = on;
    gridOn = on && withGrid;
    syncHover();
    paintGrid();
    // Repaint where the pointer is: the tag gains or loses its distances.
    if (hoverEvent && hoverListening) paintHover();
    else if (!inspectOn) hideGuides();
  }
  /** Esc or G changed it here: the shell keeps it, for the page's next load. */
  function reportInspect(): void {
    post({ __frame_inspect: true, on: inspectOn, grid: gridOn });
  }
  const TYPING_FIELD = 'input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=image]),textarea,select';
  function typingIn(ev: Event): boolean {
    if (document.designMode === 'on') return true;
    // Inside a shadow root the event's target is the host: the field is first in its path.
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const at = (path[0] ?? ev.target) as Element | null;
    return !!at && typeof at.closest === 'function' && (at.closest(TYPING_FIELD) !== null || (at as HTMLElement).isContentEditable === true);
  }
  function fallbackClick(ev: MouseEvent): void {
    if (!commentsMode || anchors) return;
    ev.preventDefault();
    ev.stopPropagation();
    const el = fallbackTarget(ev);
    fallbackLeave();
    const anchor = anchorFor(el, ev);
    const detail = detailFor(el, anchor);
    call<{ opened: boolean }>('comments', 'compose', { anchor, at: { x: ev.clientX, y: ev.clientY }, label: labelFor(el), ...(detail ? { detail } : {}), click: true })
      .then((r) => {
        fallbackDraft = r && r.opened ? anchor : null;
        queuePlaced();
      })
      .catch(() => {});
  }
  function setFallback(on: boolean): void {
    if (on === fallbackOn) return;
    fallbackOn = on;
    syncHover();
    if (on) {
      document.addEventListener('click', fallbackClick, true);
      document.documentElement.style.cursor = COMMENT_CURSOR;
      // Elements with a cursor of their own too (a page whose CSP refuses this sheet keeps theirs).
      cursorStyle = document.createElement('style');
      cursorStyle.textContent = `*, *::before, *::after { cursor: ${COMMENT_CURSOR} !important; }`;
      document.head.append(cursorStyle);
      watchLayout();
      queuePlaced();
    } else {
      document.removeEventListener('click', fallbackClick, true);
      document.documentElement.style.cursor = '';
      cursorStyle?.remove();
      cursorStyle = null;
      fallbackLeave();
      watchLayout();
      fallbackDraft = null;
    }
  }

  // ---- the Dev panel's comments ------------------------------------------------------------------------------------------
  // The owner's notes, kept outside the page's `comments`: they work whether the page has that grant or not, and beside
  // custom anchors. The shell says which there are and whether the person is placing one (`__open_artifacts_notes`, the
  // whole of it each time); the page answers where their pins go, and the element clicked, or the focused one on Enter.

  /** The shell's name for the placing under way, given back with each answer; null: none. */
  let noting: string | null = null;
  let pickingDraft = false;
  let notePins: { id: string; anchor: unknown }[] = [];
  let noteCursor: HTMLStyleElement | null = null;
  let notesFrame = 0;
  /** The last places told: the same ones are not told again. */
  let notesTold = '';
  function notesShown(): boolean {
    return notePins.length > 0;
  }
  function sendNotesPlaced(): void {
    if (notesFrame) cancelAnimationFrame(notesFrame);
    notesFrame = 0;
    const map: Record<string, PagePoint | null> = {};
    for (const pin of notePins) map[pin.id] = fallbackPoint(pin.anchor);
    const told = JSON.stringify(map);
    if (told === notesTold) return;
    notesTold = told;
    post({ __open_artifacts_notes_placed: true, map });
  }
  function onNotes(d: Record<string, unknown>): void {
    if (d.clearDraftHighlight === true || (d.on === true && d.nonce !== noting)) clearDraftHighlight();
    const pins: unknown[] = Array.isArray(d.pins) ? d.pins : [];
    notePins = pins.filter(isRecord).map((pin) => ({ id: String(pin.id), anchor: pin.anchor }));
    pickingDraft = d.on === true && d.draft === true;
    setNoting(d.on === true && typeof d.nonce === 'string' ? d.nonce : null);
    watchLayout();
    if (typeof d.reveal === 'string') revealAnchor(notePins.find((pin) => pin.id === d.reveal)?.anchor);
    // The shell may have forgotten them: told whatever they were.
    notesTold = '';
    sendNotesPlaced();
  }
  /** What a press is made of before its click: a menu or a drag of the page that starts on one must not. */
  const NOTE_PRESS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend'] as const;
  function setNoting(nonce: string | null): void {
    const was = noting !== null;
    noting = nonce;
    const on = nonce !== null;
    if (was === on) return;
    if (on) {
      document.addEventListener('click', noteClick, true);
      for (const name of NOTE_PRESS) document.addEventListener(name, notePress, true);
      document.addEventListener('keydown', noteKey, true);
      noteCursor = document.createElement('style');
      noteCursor.textContent = `*, *::before, *::after { cursor: ${COMMENT_CURSOR} !important; }`;
      document.head.append(noteCursor);
    } else {
      document.removeEventListener('click', noteClick, true);
      for (const name of NOTE_PRESS) document.removeEventListener(name, notePress, true);
      document.removeEventListener('keydown', noteKey, true);
      noteCursor?.remove();
      noteCursor = null;
      fallbackLeave();
    }
    syncHover();
  }
  /** Only explicit stable leaf text, not raw HTML or form values, in a visual sample. */
  function pickedDraft(el: Element | null): unknown {
    const target = el?.closest('[data-oa-edit-id]');
    if (!(target instanceof HTMLElement) || target.getRootNode() !== document ||
        !/^(P|SPAN|LABEL|BUTTON|H[1-6]|DIV|SMALL|STRONG|EM)$/.test(target.tagName) ||
        target.closest('input,textarea,select,[contenteditable],[aria-hidden=true],[inert]') ||
        target.childNodes.length !== 1 || target.firstChild?.nodeType !== 3) return null;
    const id = target.getAttribute('data-oa-edit-id') ?? '';
    const text = target.firstChild.nodeValue ?? '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !text || text.length > 4096 ||
        [...document.querySelectorAll('[data-oa-edit-id]')].filter(n => n.getAttribute('data-oa-edit-id') === id).length !== 1) return null;
    const rgb = /^rgb\((\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\)$/.exec(getComputedStyle(target).color);
    if (!rgb) return null;
    const values = rgb.slice(1).map(Number);
    if (values.some(v => v > 255)) return null;
    return { id, tag: target.tagName, text, color: '#' + values.map(v => v.toString(16).padStart(2,'0')).join('') };
  }
  /** Selection feedback only: never mutate the selected node, its children, author CSS, or source. */
  let draftHighlight: (() => void) | null = null;
  function clearDraftHighlight(): void { draftHighlight?.(); }
  function markDraftHighlight(target: HTMLElement, nonce: string): void {
    clearDraftHighlight();
    const id = target.getAttribute('data-oa-edit-id');
    const text = target.firstChild;
    const value = text?.nodeValue;
    const rect = target.getBoundingClientRect();
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    const right = Math.min(window.innerWidth, rect.right), bottom = Math.min(window.innerHeight, rect.bottom);
    if (!id || !text || ![left,top,right,bottom].every(Number.isFinite) || right <= left || bottom <= top) return;
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('data-open-artifacts-draft-selection', '');
    const style = host.style;
    for (const [key, val] of Object.entries({
      all: 'initial', display: 'block', position: 'fixed', 'z-index': '2147483647',
      'pointer-events': 'none', 'box-sizing': 'border-box', left: left+'px', top: top+'px',
      width: (right-left)+'px', height: (bottom-top)+'px', overflow: 'hidden',
    })) style.setProperty(key, val, 'important');
    const shadow = host.attachShadow({ mode: 'closed' });
    const rim = document.createElement('div');
    Object.assign(rim.style, { boxSizing: 'border-box', width: '100%', height: '100%',
      border: '2px solid #0d99ff', borderRadius: '2px', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.95)',
      pointerEvents: 'none' });
    shadow.append(rim);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let animation: Animation | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;
    let raf = 0;
    const clear = (): void => {
      if (draftHighlight !== clear) return;
      draftHighlight = null;
      if (timer !== null) clearTimeout(timer);
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect(); animation?.cancel(); host.remove();
      document.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', clear);
      reduced.removeEventListener('change', clear);
      document.removeEventListener('pointerdown', interrupt, true);
      document.removeEventListener('keydown', interrupt, true);
    };
    const interrupt = (ev: Event): void => {
      if (!ev.isTrusted || draftHighlight !== clear) return;
      clear();
      // A new user action during the short selection feedback cancels only this sample.
      post({ __open_artifacts_note_at: true, nonce, draft: null, cancelled: true });
    };
    draftHighlight = clear;
    document.documentElement.append(host);
    // A receipt can arrive before the first paint. Keep the marker until its deadline or explicit invalidation.
    observer = new MutationObserver(() => {
      if (!host.isConnected || !target.isConnected || target.getRootNode() !== document ||
          target.firstChild !== text || target.childNodes.length !== 1 || text.nodeValue !== value ||
          target.getAttribute('data-oa-edit-id') !== id ||
          target.closest('input,textarea,select,[contenteditable],[aria-hidden=true],[inert]') ||
          [...document.querySelectorAll('[data-oa-edit-id]')].filter(n => n.getAttribute('data-oa-edit-id') === id).length !== 1) clear();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['data-oa-edit-id','class','style','hidden','aria-hidden','inert','contenteditable'] });
    document.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', clear);
    reduced.addEventListener('change', clear);
    document.addEventListener('pointerdown', interrupt, true);
    document.addEventListener('keydown', interrupt, true);
    if (!reduced.matches) {
      try { animation = rim.animate([{opacity:1},{opacity:1,offset:.55},{opacity:0}], {duration:700,easing:'ease-out',fill:'forwards'}); }
      catch { /* Static marker until the same timeout. */ }
    }
    const checkPosition = (): void => {
      if (draftHighlight !== clear) return;
      const now = target.getBoundingClientRect();
      if (!host.isConnected || !target.isConnected || now.left !== rect.left || now.top !== rect.top || now.width !== rect.width || now.height !== rect.height) return clear();
      raf = requestAnimationFrame(checkPosition);
    };
    raf = requestAnimationFrame(checkPosition);
    timer = setTimeout(clear, 700);
  }
  /** The answer: the element (with the point in it), or null when the person gave up. The shell ends the placing. */
  function answerNote(el: Element | null, ev?: MouseEvent): void {
    if (noting === null) return;
    if (pickingDraft) {
      const nonce = noting;
      const draft = pickedDraft(el);
      pickingDraft = false;
      setNoting(null);
      if (draft && el) {
        const selected = el.closest('[data-oa-edit-id]');
        if (selected instanceof HTMLElement) {
          try { markDraftHighlight(selected, nonce); } catch { clearDraftHighlight(); }
        }
      } else clearDraftHighlight();
      post({ __open_artifacts_note_at: true, nonce, draft, cancelled: el === null });
      return;
    }
    const anchor = el ? anchorFor(el, ev) : null;
    fallbackLeave();
    post({
      __open_artifacts_note_at: true,
      nonce: noting,
      place: el && anchor ? { ...anchor, label: labelFor(el), detail: detailFor(el, anchor) } : null,
      at: ev ? { x: ev.clientX, y: ev.clientY } : anchor ? fallbackPoint(anchor) : null,
    });
  }
  function noteClick(ev: MouseEvent): void {
    // The page does not get this click: a link is not followed, a button does nothing.
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!pickingDraft || ev.isTrusted) answerNote(fallbackTarget(ev), ev);
  }
  function notePress(ev: Event): void {
    ev.stopImmediatePropagation();
    // No focus moves and nothing is dragged. A touch keeps its default, which is what makes the click.
    if (ev.type === 'mousedown') ev.preventDefault();
  }
  function noteKey(ev: KeyboardEvent): void {
    const at = document.activeElement;
    const pick = ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229 && !!at && at !== document.body && at !== document.documentElement;
    // Every other key stays the page's: Tab moves between its elements.
    if (!pick && ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!pickingDraft || ev.isTrusted) answerNote(pick ? at : null);
  }

  function onCommentsEvent(d: Record<string, unknown>): void {
    const cb = anchors && anchors.callbacks;
    if (d.op === 'mode') {
      commentsMode = !!d.on;
      if (cb && typeof cb.mode === 'function') safely(() => cb.mode?.(commentsMode));
      else if (!anchors) setFallback(commentsMode);
      if (commentsMode) queuePlaced();
    } else if (d.op === 'threads') {
      const rows: unknown[] = Array.isArray(d.threads) ? d.threads : [];
      shellThreads = rows.filter(isRecord).map(t => ({ id: String(t.id), anchor: t.anchor, resolved: !!t.resolved, active: !!t.active }));
      if (cb && typeof cb.threads === 'function') safely(() => cb.threads?.(shellThreads.map((t) => ({ ...t }))));
      queuePlaced();
    } else if (d.op === 'reveal') {
      const id = d.id;
      if (cb && typeof cb.reveal === 'function' && typeof id === 'string') safely(() => cb.reveal?.(id));
      else if (!anchors) revealFallback(d.id);
    } else if (d.op === 'composing') {
      if (d.state === false) fallbackDraft = null;
      const state = typeof d.state === 'boolean' ? d.state : null;
      if (cb && typeof cb.composing === 'function') safely(() => cb.composing?.(state));
    } else if (d.op === 'move') {
      void answerMove(cb, d);
    } else if (d.op === 'send') {
      // The person sent a comment to the agent from the shell: a page that handles it itself says so (and, while its
      // listeners work, that it is on it, so the shell waits).
      if (typeof d.ticket !== 'string' || !isRecord(d.payload)) return;
      if (sendListeners.size) post({ __open_artifacts_comments_sent: true, ticket: d.ticket, pending: true });
      void answerCommentSend(d.ticket, d.payload);
    }
  }

  /** A fallback thread brought into view: its element scrolled to, then its pin follows. */
  function revealFallback(id: unknown): void {
    revealAnchor(shellThreads.find((x) => x.id === id)?.anchor);
    queuePlaced(true);
  }
  function revealAnchor(anchor: unknown): void {
    if (!isRecord(anchor)) return;
    try {
      const el = anchor.path ? document.querySelector(String(anchor.path)) : null;
      el?.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch {
      // a path this page no longer has
    }
  }

  /** A pin dropped at a viewport point: the page's `move` callback names the anchor there (within two seconds). */
  async function answerMove(cb: FrameAnchorCallbacks | null, d: Record<string, unknown>): Promise<void> {
    const refuse = (): void => post({ __open_artifacts_comments_moved: true, n: d.n, refused: true });
    if (!cb || typeof cb.move !== 'function' || typeof d.x !== 'number' || !Number.isFinite(d.x) || typeof d.y !== 'number' || !Number.isFinite(d.y)) return refuse();
    try {
      const answer = await Promise.race([
        Promise.resolve(cb.move(String(d.id), { x: d.x + window.scrollX, y: d.y + window.scrollY })),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ]);
      if (!answer || typeof answer !== 'object' || typeof answer.anchor !== 'string') return refuse();
      post({
        __open_artifacts_comments_moved: true,
        n: d.n,
        anchor: answer.anchor,
        ...(typeof answer.label === 'string' ? { label: answer.label } : {}),
        ...(typeof answer.detail === 'string' ? { detail: answer.detail } : {}),
      });
    } catch {
      refuse();
    }
  }

  // Escape in comment mode reaches the shell (cards, the list, then the mode close there).
  // Escape in inspect mode (and not commenting) leaves it; G there shows or hides the grid, outside the page's fields.
  document.addEventListener('keydown', (ev) => {
    if (ev.defaultPrevented) return;
    if (ev.key === 'Escape') {
      if (commentsMode) post({ __frame_escape: true });
      // Esc in a field is the field's (it clears or closes what is typed there), not the end of inspecting.
      // Decided once the event is through: a page listener that runs after this one (a dialog closing) and prevents
      // the default keeps inspect mode on.
      else if (inspectOn && !typingIn(ev)) {
        setTimeout(() => {
          if (ev.defaultPrevented || !inspectOn) return;
          setInspect(false, false);
          reportInspect();
        }, 0);
      }
      return;
    }
    if (inspectOn && !ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.code === 'KeyG' || ev.key === 'g' || ev.key === 'G') && !ev.isComposing && !typingIn(ev)) {
      ev.preventDefault();
      if (ev.repeat) return;
      setInspect(true, !gridOn);
      reportInspect();
    }
  });

  const comments: FrameComments = {
    openComposer: (opts) => {
      const el: Element | null = (opts && opts.element) || null;
      const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return call<{ opened: boolean }>('comments', 'compose', {
        anchor: el ? anchorFor(el) : { path: '', x: 0.5, y: 0.5 },
        at: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null,
        label: el ? labelFor(el) : 'the page',
      });
    },
    anchorFor: (el: Element) => anchorFor(el),
    create: (o) => call<{ threadId: string; commentId: string }>('comments', 'create', { anchor: clone(o && o.anchor), text: o && o.text, label: o && o.label }).then((r) => ({ threadId: r.threadId, commentId: r.commentId })),
    reply: (a: string | { threadId: string; text: string }, b?: string) => {
      const o = typeof a === 'object' && a ? a : { threadId: a, text: b };
      return call<{ threadId: string; commentId: string }>('comments', 'reply', { threadId: o.threadId, text: o.text }).then((r) => ({ threadId: r.threadId, commentId: r.commentId }));
    },
    resolve: (threadId: string, resolved?: boolean) => call('comments', 'resolve', { threadId, resolved: resolved !== false }).then(() => {}),
    delete: (threadId: string, commentId?: string) => call('comments', 'delete', { threadId, commentId }).then(() => {}),
    list: () => call<{ threads: PageCommentThread[] }>('comments', 'list', {}).then((r) => r.threads),
    sendToAgent: (o) => call('comments', 'sendToAgent', clone(o || {})),
    canSendToAgent: () => call('comments', 'canSendToAgent', {}),
    onSendToAgent: (fn) => {
      sendListeners.add(fn);
      return () => sendListeners.delete(fn);
    },
    customAnchors: (callbacks) => {
      const mine = { callbacks: callbacks || {} };
      anchors = mine;
      placedDoc = null;
      setFallback(false);
      const ctl: PageAnchorController = {
        // While registered, compose is the viewer's click (the shell turns comment mode on, or closes what is open).
        compose: (anchor, at, opts) => {
          const o = opts || {};
          return call<{ opened: boolean }>('comments', 'compose', { anchor: clone(anchor), at: viewportPoint(at), label: o.label, detail: o.detail, area: !!o.area, click: true });
        },
        open: (id, at) => call('comments', 'open', { id, at: viewportPoint(at) }),
        // Kept in document points: reported now, and again on every scroll and resize.
        placed: (map) => {
          if (anchors !== mine) return;
          const doc: Record<string, Element | PagePoint | null> = {};
          for (const k of Object.keys(map || {})) {
            const v = map[k];
            doc[k] = v && typeof v === 'object' ? (typeof Element !== 'undefined' && v instanceof Element ? v : { x: Number('x' in v ? v.x : undefined), y: Number('y' in v ? v.y : undefined) }) : null;
          }
          placedDoc = doc;
          queuePlaced();
        },
        domAnchor: (el: Element, ev?: MouseEvent) => anchorFor(el, ev),
        exitMode: () => void call('comments', 'mode', { on: false }).catch(() => {}),
        release: () => {
          if (anchors === mine) {
            anchors = null;
            placedDoc = null;
            // Click-to-comment works again.
            setFallback(commentsMode);
          }
          call('comments', 'custom', { on: false }).catch(() => {});
        },
        areas: undefined,
      };
      return call('comments', 'custom', { on: true, pins: callbacks && callbacks.pinsOutsideMode === true, move: !!callbacks && typeof callbacks.move === 'function' }).then(() => ctl);
    },
  };

  // ---- sample: loaded on first use ------------------------------------------------------------------------------------

  let sampleModule: SampleModule | null = null;
  let sampleLoading: Promise<SampleModule | null> | null = null;
  const sampleHost: SampleHost = {
    framed,
    config: () => configs.sample || {},
    budget: () => timeoutOf('sample', 'sample')[0],
    id: () => {
      crypto.getRandomValues(salt);
      return `a${salt[0]!.toString(36)}.${++seq}`;
    },
    send: (id, method, args, activation) => {
      if (!framed) return false;
      const msg: Record<string, unknown> = { __frame_cap: true, cap: 'sample', id, method, args };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      try {
        if (activation) parentWin.postMessage(msg, { targetOrigin: SHELL, includeUserActivation: true } as WindowPostMessageOptions);
        else parentWin.postMessage(msg, SHELL);
        return true;
      } catch {
        return false;
      }
    },
    route: (id, handler) => {
      if (handler) sampleRoutes.set(id, handler);
      else sampleRoutes.delete(id);
    },
  };

  /**
   * sample.ts, once: a script of the page's origin that hands its factory to a one-time global. null when it did not
   * load (a later call tries again).
   */
  function loadSample(): Promise<SampleModule | null> {
    if (sampleModule) return Promise.resolve(sampleModule);
    if (sampleLoading) return sampleLoading;
    sampleLoading = new Promise((resolve) => {
      const slot = '__openArtifactsSample';
      let over = false;
      const done = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        Reflect.deleteProperty(window, slot);
        if (!sampleModule) sampleLoading = null;
        resolve(sampleModule);
      };
      const timer = setTimeout(done, SAMPLE_LOAD_MS);
      Object.defineProperty(window, slot, {
        configurable: true,
        value: (factory: (host: SampleHost) => SampleModule) => {
          if (!sampleModule) sampleModule = factory(sampleHost);
          done();
        },
      });
      const script = document.createElement('script');
      script.src = SAMPLE_SRC;
      script.async = true;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      (document.head || document.documentElement).appendChild(script);
    });
    return sampleLoading;
  }

  const sampleMissing = (): Promise<never> => Promise.reject({ code: 'upstream_error', message: 'The page side of sample did not load.' });
  /** Whether the call's signal is already aborted (read as the page calls, before sample.ts may have loaded). */
  const abortedSignal = (options: unknown): boolean => {
    try {
      return isRecord(options) && typeof AbortSignal !== 'undefined' && options.signal instanceof AbortSignal && options.signal.aborted;
    } catch {
      return false;
    }
  };
  /** Calls made while sample.ts loads: at most as many as the shell would hold at once (running and waiting). */
  let sampleEarly = 0;
  const sampleCall = (json: boolean) => (input: unknown, options?: unknown): Promise<unknown> => {
    const aborted = abortedSignal(options);
    if (sampleModule) return sampleModule.call(input, options, json, aborted);
    if (sampleEarly >= SAMPLE_MAX_EARLY) {
      return Promise.reject({ code: 'queue_overflow', message: `At most ${SAMPLE_MAX_EARLY} sample calls may wait while the page side of sample loads.` });
    }
    sampleEarly++;
    return loadSample().then(
      (m) => {
        sampleEarly--;
        return m ? m.call(input, options, json, aborted) : sampleMissing();
      },
      (error: unknown) => {
        sampleEarly--;
        throw error;
      },
    );
  };
  /** `openArtifacts.sample` and what `use("sample")` resolves with: a function, with `json` and `limits` on it. */
  const sample = Object.freeze(
    Object.assign(sampleCall(false), {
      json: sampleCall(true),
      limits: (): Promise<SampleLimits> => (sampleModule ? sampleModule.limits() : loadSample().then((m) => (m ? m.limits() : sampleMissing()))),
    }),
  ) as unknown as SampleFunction;

  // ---- mcp: loaded on first use (client/mcp.ts; the inner shell keeps the cache and the watches) ----------------------

  let mcpModule: McpPageModule | null = null;
  let mcpLoading: Promise<McpPageModule | null> | null = null;
  const mcpHost: McpPageHost = {
    framed,
    config: () => configs.mcp || {},
    id: () => {
      crypto.getRandomValues(salt);
      return `c${salt[0]!.toString(36)}.${++seq}`;
    },
    send: (id, method, args) => {
      if (!framed) return false;
      const msg: Record<string, unknown> = { __frame_cap: true, cap: 'mcp', id, method, args };
      if (brokerGen !== undefined) msg.brokerGen = brokerGen;
      try {
        parentWin.postMessage(msg, SHELL);
        return true;
      } catch {
        return false;
      }
    },
    // The shell's answers about a call come back by its id, as sample's do.
    route: (id, handler) => sampleHost.route(id, handler),
  };
  function loadMcp(): Promise<McpPageModule | null> {
    if (mcpModule) return Promise.resolve(mcpModule);
    if (mcpLoading) return mcpLoading;
    mcpLoading = new Promise((resolve) => {
      const slot = '__openArtifactsMcp';
      let over = false;
      const done = (): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        Reflect.deleteProperty(window, slot);
        if (!mcpModule) mcpLoading = null;
        resolve(mcpModule);
      };
      const timer = setTimeout(done, SAMPLE_LOAD_MS);
      Object.defineProperty(window, slot, {
        configurable: true,
        value: (factory: (host: McpPageHost) => McpPageModule) => {
          if (!mcpModule) mcpModule = factory(mcpHost);
          done();
        },
      });
      const script = document.createElement('script');
      script.src = MCP_SRC;
      script.async = true;
      script.addEventListener('load', done);
      script.addEventListener('error', done);
      (document.head || document.documentElement).appendChild(script);
    });
    return mcpLoading;
  }
  const mcpMissing = (): Error => frameError('upstream_error', 'The page side of mcp did not load.', { retryable: true }, 'McpError');
  type McpMethod = (...args: unknown[]) => unknown;
  const viaMcp = (name: 'callTool' | 'listTools' | 'describeTool') => (...args: unknown[]): Promise<unknown> =>
    mcpModule ? ((mcpModule[name] as McpMethod)(...args) as Promise<unknown>) : loadMcp().then((m) => (m ? (m[name] as McpMethod)(...args) : Promise.reject(mcpMissing())));
  const mcpPermission = (server: string): Promise<PagePermissionState> =>
    call<unknown>('mcp', 'state', {}).then(
      (state) => {
        const v = isRecord(state) && isRecord(state.servers) ? state.servers[server] : undefined;
        return v === 'granted' || v === 'denied' || v === 'prompt' ? v : 'unavailable';
      },
      () => 'unavailable' as const,
    );
  /** `openArtifacts.mcp`, there from the start: each method waits for client/mcp.ts the first time. */
  const mcp: Record<string, unknown> = Object.freeze({
    callTool: viaMcp('callTool'),
    listTools: viaMcp('listTools'),
    describeTool: viaMcp('describeTool'),
    invalidate: (...args: unknown[]): void => {
      if (mcpModule) return (mcpModule.invalidate as McpMethod)(...args) as void;
      void loadMcp().then((m) => m && (m.invalidate as McpMethod)(...args));
    },
    watchTool: (...args: unknown[]): (() => void) => {
      if (mcpModule) return (mcpModule.watchTool as McpMethod)(...args) as () => void;
      let stop: (() => void) | null = null;
      let off = false;
      void loadMcp().then((m) => {
        if (off) return;
        if (m) stop = (m.watchTool as McpMethod)(...args) as () => void;
        else if (typeof args[3] === 'function') (args[3] as McpMethod)({ type: 'error', error: mcpMissing() });
      });
      return () => {
        off = true;
        stop?.();
      };
    },
    server: (name: unknown): object => {
      if (typeof name !== 'string' || !name) throw frameError('bad_request', 'mcp.server(name): the connector\'s name, as declared.', null, 'McpError');
      return new Proxy(Object.freeze({}), {
        get: (_t, tool) => {
          if (typeof tool !== 'string' || tool === 'then' || tool === 'toJSON') return undefined;
          return (input?: unknown, options?: unknown) => ((mcp.callTool as McpMethod)(name, tool, input, options) as Promise<unknown>).then((r: unknown) => (isRecord(r) ? r.payload : r));
        },
      });
    },
  });

  // ---- stubs, use(), window.openArtifacts -----------------------------------------------------------------------------------

  /**
   * `mcp` where this host serves no connectors (a hosted site): the shape of {@link mcp}, every call answering the
   * stub's code (`server_not_connected`). `server(name)` still hands out tools, `watchTool` an unsubscribe (its handler
   * gets the error), and `invalidate` does nothing, so a page written for connectors meets its error, not a TypeError.
   */
  function mcpStub(): object {
    const fail = (method: string) => (): Promise<never> => call<never>('mcp', method, {}, 'McpError');
    const callTool = fail('callTool');
    return Object.freeze({
      callTool,
      listTools: fail('listTools'),
      describeTool: fail('describeTool'),
      invalidate: (): void => undefined,
      watchTool: (...args: unknown[]): (() => void) => {
        const handler = args[3];
        if (typeof handler !== 'function') throw frameError('bad_request', 'watchTool(server, tool, input, handler, options?): handler is a function.', null, 'McpError');
        let off = false;
        callTool().catch((error: unknown) => {
          if (off) return;
          try {
            (handler as McpMethod)({ type: 'error', error });
          } catch (e) {
            console.error('openArtifacts.mcp.watchTool handler threw:', e);
          }
        });
        return () => {
          off = true;
        };
      },
      server: (name: unknown): object => {
        if (typeof name !== 'string' || !name) throw frameError('bad_request', 'mcp.server(name): the connector\'s name, as declared.', null, 'McpError');
        return new Proxy(Object.freeze({}), {
          get: (_t, tool) => (typeof tool !== 'string' || tool === 'then' || tool === 'toJSON' ? undefined : callTool),
        });
      },
    });
  }

  /** A declared capability this host cannot serve: every method answers its error code. */
  function stub(name: string): object {
    if (name === 'mcp') return mcpStub();
    // `sample` is itself called (`await sample(prompt)`): its stub is a function that answers the code too.
    return new Proxy(
      name === 'sample' ? () => {} : {},
      {
        apply: () => call(name, 'call', {}),
        get: (_t, prop) => {
          if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
          if (prop === 'available') return true;
          return () => call(name, String(prop), {});
        },
      },
    );
  }

  // Here: no hot updates; `openArtifacts.hot` is the inert shape a page can feature-test.
  const hot = Object.freeze({ data: undefined, from: null, gen: 0, signal: undefined, snapshot() {}, ready() {}, accept() {}, restart() {} });
  const namespaces = { db, artifact: self, assets, downloads, user, permissions, room, comments, network } satisfies Omit<PageCapabilities, 'self' | 'hot' | 'sample'>;
  const mounted: Record<string, object> = Object.create(null);
  
  function namespaceOf(key: string): object | null {
    if (stubs.indexOf(key) >= 0) return (mounted[key] ||= stub(key));
    if (key === 'sample') return sample;
    if (key === 'mcp') return mcp;
    if (!Object.hasOwn(namespaces, key)) return null;
    if (!mounted[key]) {
      const ns: Record<string, unknown> = Object.create(null);
      const src = namespaces[key as keyof typeof namespaces];
      for (const k of Object.keys(src)) Object.defineProperty(ns, k, Object.getOwnPropertyDescriptor(src, k)!);
      delete ns.then;
      mounted[key] = Object.freeze(ns);
    }
    return mounted[key];
  }

  /** The `/_f/<ver>/` segment of this page: the `ver` of a `__frame_cap_want`. */
  let pageVer = ((/^\/_f\/([^/]{1,128})\//.exec(location.pathname) || [])[1] as string | undefined) || '0';

  function want(cap: string): Promise<object | null> {
    return new Promise((resolve) => {
      const done = (value: object | null): void => {
        clearTimeout(timer);
        wants.delete(cap);
        resolve(value);
      };
      const timer = setTimeout(() => done(null), WANT_TIMEOUT_MS);
      wants.set(cap, (g) => {
        if (typeof g.brokerGen === 'number') brokerGen = g.brokerGen;
        if (!isRecord(g.grant) || cap === 'network') return done(null);
        configs[cap] = isRecord(g.grant.config) ? g.grant.config : {};
        done(namespaceOf(cap));
      });
      post({ __frame_cap_want: true, cap: cap === 'artifact' ? 'self' : cap, ver: pageVer });
    });
  }

  const slots = new Map<string, Promise<object | null>>();
  const KNOWN = /^[a-z][a-z0-9]{0,23}$/;
  function use<Name extends string>(name: Name): Promise<PageNamespace<Name> | null>;
  function use(name: unknown): Promise<object | null> {
    if (typeof name !== 'string') return Promise.resolve(null);
    if (name === 'hot') return Promise.resolve(hot);
    const key = name === 'self' ? 'artifact' : name;
    if (!KNOWN.test(key) || (!Object.hasOwn(namespaces, key) && key !== 'sample' && key !== 'mcp' && stubs.indexOf(key) < 0)) return Promise.resolve(null);
    let slot = slots.get(key);
    if (!slot) {
      slot = whenInit().then((got) => {
        if (!got) return null;
        if (stubs.indexOf(key) >= 0) return namespaceOf(key);
        // sample.ts is fetched now, so the first call does not wait for it (it resolves either way).
        if (got.grants.has(key)) return key === 'sample' ? loadSample().then(() => namespaceOf(key)) : key === 'mcp' ? loadMcp().then(() => namespaceOf(key)) : namespaceOf(key);
        if (got.capWants && got.usable.includes(key)) return want(key);
        return null;
      });
      if (boot.debug) slot.then((ns) => ns || post({ __open_artifacts_console: true, level: 'warn', text: `use(${name}) → null` }));
      slots.set(key, slot);
    }
    return slot;
  }

  const openArtifacts: Record<string, unknown> = { __openArtifactsFrame: true, contract: boot.contract, use };
  // Here: the declared capabilities are also direct properties from the start (the original pages read
  
  for (const g of grants) {
    const ns = namespaceOf(g);
    if (ns) openArtifacts[g] = ns;
  }
  if (grants.indexOf('artifact') >= 0) openArtifacts.self = namespaceOf('artifact');
  openArtifacts.hot = hot;
  for (const s of stubs) openArtifacts[s] = namespaceOf(s);
  Object.defineProperty(window, 'openArtifacts', { value: Object.freeze(openArtifacts), configurable: false, writable: false, enumerable: false });
  // `window.claude`: the same frozen object, for pages written against that name. Not writable, but configurable, so a
  // classic script's top-level `const claude = window.claude` (or a `let`/`function`/`class claude`) still runs; a page
  // that redefines it changes only its own realm. A page that defined its own `window.claude` before this script keeps it.
  if (!Object.prototype.hasOwnProperty.call(window, 'claude')) {
    Object.defineProperty(window, 'claude', { value: w.openArtifacts, configurable: true, writable: false, enumerable: false });
  }
  // `window.openArtifact`: the name before the rename, kept as the same object so pages written then still run.
  // Configurable as `claude` is, so a new page may declare its own `openArtifact`.
  if (!Object.prototype.hasOwnProperty.call(window, 'openArtifact')) {
    Object.defineProperty(window, 'openArtifact', { value: w.openArtifacts, configurable: true, writable: false, enumerable: false });
  }

  // OPEN_ARTIFACTS_FRAME_DEBUG: the page's errors and warnings also go to the inner shell's console (a page on its own origin is
  // often out of reach of a developer tool attached to the top frame).
  if (boot.debug && framed) {
    const relay = (level: string, args: ArrayLike<unknown>): void => {
      const text = Array.prototype.map
        .call(args, (a: unknown) => {
          if (a instanceof Error) return a.stack || a.message;
          if (typeof a === 'string') return a;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(' ')
        .slice(0, 4000);
      post({ __open_artifacts_console: true, level, text });
    };
    for (const level of ['error', 'warn'] as const) {
      const orig = console[level];
      console[level] = (...args: unknown[]) => {
        relay(level, args);
        orig.apply(console, args);
      };
    }
    window.addEventListener('error', (ev) => relay('error', [ev.error || ev.message]));
    window.addEventListener('unhandledrejection', (ev) => relay('error', ['unhandled rejection:', ev.reason]));
  }

  // On leaving, the page's subscriptions end.
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    for (const id of [...dbSubs.keys()]) dbCall('unsubscribe', { sub: id }).catch(() => {});
    dbSubs.clear();
    sampleModule?.pagehide();
    mcpModule?.pagehide();
  });

  connect();
  const signalReady = (): void => post({ __frame_ready: true, gate: 'init' });
  if (document.readyState === 'complete') setTimeout(signalReady, 0);
  else window.addEventListener('load', signalReady, { once: true });
})();
