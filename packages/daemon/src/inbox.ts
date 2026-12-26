/**
 * The inbox: wake messages that could not reach their session yet, one
 * JSON-lines file per session key. A session takes them when it attaches,
 * on its next tool call, or in a wait. A listener of a key (an MCP client's
 * event stream, `mcp-events.ts`) may take a message as it comes, instead of it
 * waiting.
 */

import { appendFileSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InboxMessage } from '@openartifactsai/protocol';
import { ensureDir, files } from './paths.ts';

const safe = (key: string): string => key.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 160);

/** A message to queue; `at` defaults to now. */
export type InboxItem = Omit<InboxMessage, 'at'> & { at?: string };

type Waiter = (messages: InboxMessage[]) => void;

/** Takes a message as it comes to a key ({@link Inbox.listen}): `true` when it took it, so it does not wait. */
export type InboxListener = (message: InboxMessage) => boolean;

/**
 * Options of {@link Inbox}. Every way a message comes to wait or stops waiting is told through one of these, so what
 * follows the messages (the request ledger, the pages) hears of all of them from here, never from each caller.
 * {@link Inbox.takeWhere} and {@link Inbox.takeFirst} tell nothing: they take a message out to put it somewhere else (another
 * inbox, a live delivery), and where it goes next tells.
 */
export interface InboxOptions {
  /** A message waits now: it was appended and no open wait took it ({@link Inbox.append}). */
  queued?: (key: string, messages: InboxMessage[]) => void;
  /**
   * A session took what waited for it ({@link Inbox.take}, {@link Inbox.takeMatching}: an attach, a tool call, a hook,
   * `inbox.take`, a wait that found messages there, an event stream or poll), or an open wait or a listener took a
   * message as it came ({@link Inbox.append}, {@link Inbox.giveBack}). Called with what it took, never with nothing.
   */
  taken?: (key: string, messages: InboxMessage[]) => void;
  /** Messages taken earlier were put back ({@link Inbox.giveBack}) and wait again. */
  returned?: (key: string, messages: InboxMessage[]) => void;
}

/** Session inboxes on disk, with in-memory waits. */
export class Inbox {
  private readonly waiters = new Map<string, Set<Waiter>>();
  private readonly listeners = new Map<string, Set<InboxListener>>();
  private readonly options: InboxOptions;

  constructor(options: InboxOptions = {}) {
    this.options = options;
    ensureDir(files.inbox());
  }

  /** The file of a session key. */
  fileOf(key: string): string {
    return join(files.inbox(), `${safe(key)}.jsonl`);
  }

  /**
   * Appends a message; an open wait for this key takes it at once (`taken: true`), else a listener of the key may
   * (`taken: true, by: 'listener'`). Only what neither takes is written to disk.
   */
  append(key: string, item: InboxItem): { taken: boolean; by?: 'listener' } {
    const entry = { ...item, at: item.at ?? new Date().toISOString() } as InboxMessage;
    const waiting = this.waiters.get(key);
    const first = waiting?.values().next().value;
    if (waiting && first) {
      waiting.delete(first);
      first([entry]);
      this.report('taken', key, [entry]);
      return { taken: true };
    }
    if (this.heard(key, entry)) {
      this.report('taken', key, [entry]);
      return { taken: true, by: 'listener' };
    }
    ensureDir(files.inbox());
    appendFileSync(this.fileOf(key), `${JSON.stringify(entry)}\n`);
    this.report('queued', key, [entry]);
    return { taken: false };
  }

  /** Every waiting message of every key (after a restart: what the ledger checks itself against). */
  all(): InboxMessage[] {
    let names: string[];
    try {
      names = readdirSync(files.inbox()).filter((name) => name.endsWith('.jsonl'));
    } catch {
      return [];
    }
    return names.flatMap((name) => this.read(join(files.inbox(), name)));
  }

  /** The waiting messages, left in place. */
  peek(key: string): InboxMessage[] {
    return this.read(this.fileOf(key));
  }

  private read(file: string): InboxMessage[] {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return [];
    }
    const out: InboxMessage[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line) as InboxMessage);
      } catch {
        /* a torn line */
      }
    }
    return out;
  }

  /** How many messages wait. */
  count(key: string): number {
    return this.peek(key).length;
  }

  /** The waiting messages, removed: the session took them. */
  take(key: string): InboxMessage[] {
    const items = this.peek(key);
    if (items.length) {
      rmSync(this.fileOf(key), { force: true });
      this.report('taken', key, items);
    }
    return items;
  }

  /**
   * The waiting messages that `match`, removed, as {@link take} (the session took them: told as `taken`); the others
   * stay, in their order. The file is rewritten as {@link takeWhere} does.
   */
  takeMatching(key: string, match: (message: InboxMessage) => boolean): InboxMessage[] {
    const taken = this.takeWhere(key, match);
    if (taken.length) this.report('taken', key, taken);
    return taken;
  }

  /**
   * Hears every message that comes to `key` from now on, before it is written (after an open wait, which takes it
   * first): what `listener` takes does not wait. Returns the function that stops it.
   */
  listen(key: string, listener: InboxListener): () => void {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(listener);
    return () => {
      const now = this.listeners.get(key);
      now?.delete(listener);
      if (now && !now.size) this.listeners.delete(key);
    };
  }

  /** Whether a listener of `key` took `message`; a listener that throws took nothing. */
  private heard(key: string, message: InboxMessage): boolean {
    for (const listener of this.listeners.get(key) ?? []) {
      try {
        if (listener(message)) return true;
      } catch {
        /* a listener's failure leaves the message to wait */
      }
    }
    return false;
  }

  /**
   * The waiting messages that `match`, removed; the others stay, in their order. The file is rewritten whole (a new
   * file renamed over it), so a reader never sees half of it. Synchronous: nothing else touches the inbox meanwhile.
   */
  takeWhere(key: string, match: (message: InboxMessage) => boolean): InboxMessage[] {
    const items = this.peek(key);
    const taken = items.filter(match);
    if (!taken.length) return [];
    this.keep(key, items.filter((item) => !match(item)));
    return taken;
  }

  /** The first waiting message that matches, removed (the others stay, in their order), or `null`. As {@link takeWhere}. */
  takeFirst(key: string, match: (message: InboxMessage) => boolean): InboxMessage | null {
    const items = this.peek(key);
    const at = items.findIndex(match);
    if (at < 0) return null;
    const [taken] = items.splice(at, 1);
    this.keep(key, items);
    return taken!;
  }

  /**
   * Puts back messages that were taken but not delivered: an open wait takes them at once; otherwise a listener of the
   * key may take each, and the rest wait again, ahead of what came since (they are older). Synchronous, as
   * {@link takeWhere}.
   */
  giveBack(key: string, messages: InboxMessage[]): void {
    if (!messages.length) return;
    const waiting = this.waiters.get(key);
    const first = waiting?.values().next().value;
    if (waiting && first) {
      waiting.delete(first);
      first(messages);
      this.report('taken', key, messages);
      return;
    }
    const heard = this.listeners.has(key) ? messages.filter((message) => this.heard(key, message)) : [];
    const back = heard.length ? messages.filter((message) => !heard.includes(message)) : messages;
    if (heard.length) this.report('taken', key, heard);
    if (!back.length) return;
    ensureDir(files.inbox());
    this.keep(key, [...back, ...this.peek(key)]);
    this.report('returned', key, back);
  }

  /** Tells the {@link InboxOptions} callback; what it throws never reaches the caller, who has the messages now. */
  private report(what: 'queued' | 'taken' | 'returned', key: string, messages: InboxMessage[]): void {
    try {
      this.options[what]?.(key, messages);
    } catch {
      /* a listener's failure is not the inbox's */
    }
  }

  /** Rewrites a key's file with `kept` only (removes it when empty). */
  private keep(key: string, kept: InboxMessage[]): void {
    const file = this.fileOf(key);
    if (!kept.length) rmSync(file, { force: true });
    else {
      const next = `${file}.${process.pid}.tmp`;
      writeFileSync(next, kept.map((item) => `${JSON.stringify(item)}\n`).join(''));
      renameSync(next, file);
    }
  }

  /** The messages that are there, or the next ones to come, or `[]` after `timeoutMs`. */
  wait(key: string, timeoutMs = 600_000, signal?: AbortSignal): Promise<InboxMessage[]> {
    if (signal?.aborted) return Promise.resolve([]);
    const now = this.take(key);
    if (now.length) return Promise.resolve(now);
    return new Promise((resolveWait) => {
      let set = this.waiters.get(key);
      if (!set) this.waiters.set(key, (set = new Set()));
      const waiters = set;
      let settled = false;
      const onAbort = (): void => done([]);
      const done: Waiter = (messages) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        waiters.delete(done);
        if (!waiters.size && this.waiters.get(key) === waiters) this.waiters.delete(key);
        resolveWait(messages);
      };
      const timer = setTimeout(() => done([]), timeoutMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.add(done);
    });
  }

  /** True while a wait for this key is open. */
  waiting(key: string): boolean {
    return (this.waiters.get(key)?.size ?? 0) > 0;
  }
}
