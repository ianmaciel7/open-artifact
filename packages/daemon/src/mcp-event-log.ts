/**
 * The MCP event log: what an MCP client of a session took through the Events extension (`mcp-events.ts`), kept so it
 * can be sent again from a cursor. One JSON-lines file per session key under `<home>/mcp-events/`, named as the inbox
 * names its files.
 *
 * The first line is the log's header, `{epoch, floor}`: `epoch` is a random name the log gets when its file is made (a
 * new file, after one was removed, gets a new one, so a cursor into the old one is known to be stale), and `floor` the
 * highest `seq` pruned away. Each other line is one event, `{seq, eventId, name, timestamp, data}`; a line that is not
 * a whole one is skipped. `seq` only grows: the next is one past the highest `seq` of any line, skipped ones too, or
 * past `floor`. A rewrite that drops the line with that highest number keeps it as a line `{seq}`, so neither pruning
 * nor a restart gives an earlier number again. A number too high to be real ({@link SEQ_BELIEVED}) is damage: the line is
 * read as holding the number after the highest one before it, so it cannot use up the numbers left.
 *
 * An event is appended (synchronously) before anyone is sent it, and at most once per `eventId`; a `timestamp` that is
 * no time is replaced by the time of the append, so what is written is always read back. Pruning (more than
 * {@link EVENT_LOG_LIMITS}`.entries` entries, or entries older than `.ageMs`) rewrites the whole file: a new file renamed
 * over it, as the inbox does, so a reader never sees half of one.
 */

import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDir, files } from './paths.ts';

/** How much one session's log keeps. */
export const EVENT_LOG_LIMITS = Object.freeze({ entries: 500, ageMs: 14 * 24 * 60 * 60_000 });

/** One event in the log. */
export interface EventLogEntry {
  seq: number;
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
}

/** A session's log as read: its header and its entries, oldest first. */
export interface EventLogState {
  epoch: string;
  floor: number;
  entries: EventLogEntry[];
  /** The last `seq` given: the highest of any line in the file, else `floor`. */
  head: number;
}

/** A position in a log: `<epoch>:<seq>`, opaque to clients. */
export function eventCursor(epoch: string, seq: number): string {
  return `${epoch}:${seq}`;
}

/** A cursor read back, or `null` when it is not one ({@link eventCursor}). */
export function parseEventCursor(cursor: string): { epoch: string; seq: number } | null {
  const match = /^([0-9a-f]{12}):(\d{1,15})$/.exec(cursor);
  return match ? { epoch: match[1]!, seq: Number(match[2]) } : null;
}

/** The highest `seq` a cursor can carry ({@link parseEventCursor}). */
const MAX_SEQ = 999_999_999_999_999;

/** The highest `seq` believed as written: no log gets here by counting, and past it there is still room to count. */
const SEQ_BELIEVED = 900_000_000_000_000;

const isSeq = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_SEQ;

const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

const isEntry = (value: Record<string, unknown>): boolean =>
  typeof value.eventId === 'string' &&
  typeof value.name === 'string' &&
  isTime(value.timestamp) &&
  value.data !== null &&
  typeof value.data === 'object' &&
  !Array.isArray(value.data);

const safe = (key: string): string => key.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 160);

/** Options of {@link EventLog}. */
export interface EventLogOptions {
  /** The folder of the logs; default `<home>/mcp-events`. */
  dir?: () => string;
  limits?: { entries: number; ageMs: number };
  now?: () => number;
}

/** The logs of every session key. */
export class EventLog {
  private readonly dir: () => string;
  private readonly limits: { entries: number; ageMs: number };
  private readonly now: () => number;

  constructor(options: EventLogOptions = {}) {
    this.dir = options.dir ?? files.mcpEvents;
    this.limits = options.limits ?? EVENT_LOG_LIMITS;
    this.now = options.now ?? Date.now;
  }

  /** The file of a session key. */
  fileOf(key: string): string {
    return join(this.dir(), `${safe(key)}.jsonl`);
  }

  /** A key's log, pruned; made (with a new epoch) when it has no file yet. */
  state(key: string): EventLogState {
    const read = this.read(key);
    if (!read) {
      const made: EventLogState = { epoch: randomBytes(6).toString('hex'), floor: 0, entries: [], head: 0 };
      this.rewrite(key, made);
      return made;
    }
    return this.prune(key, read);
  }

  /**
   * Appends events not in the log yet (by `eventId`), each with the next `seq`; returns those appended, in order, as
   * written (a `timestamp` that is no time: now). Written before this returns.
   */
  append(key: string, events: Array<Omit<EventLogEntry, 'seq'>>): EventLogEntry[] {
    let state = this.state(key);
    const known = new Set(state.entries.map((entry) => entry.eventId));
    const added: EventLogEntry[] = [];
    for (const event of events) {
      if (known.has(event.eventId)) continue;
      known.add(event.eventId);
      const timestamp = isTime(event.timestamp) ? event.timestamp : new Date(this.now()).toISOString();
      added.push({ seq: state.head + added.length + 1, eventId: event.eventId, name: event.name, timestamp, data: event.data });
    }
    if (!added.length) return [];
    const file = this.fileOf(key);
    // A torn last line (a process killed mid-write) is left on a line of its own, not joined to the next.
    let tail = '';
    try {
      const text = readFileSync(file, 'utf8');
      if (text && !text.endsWith('\n')) tail = '\n';
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
      /* removed meanwhile: appended to a new file, read as one with no header */
    }
    appendFileSync(file, tail + added.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    state = { ...state, entries: [...state.entries, ...added], head: added.at(-1)!.seq };
    this.prune(key, state);
    return added;
  }

  /** The log as on disk, or `null` without a file. A header that cannot be read gets a new epoch (its cursors are stale). */
  private read(key: string): EventLogState | null {
    let text: string;
    try {
      text = readFileSync(this.fileOf(key), 'utf8');
    } catch (error) {
      // Unreadable is not missing: never rewrite a retained log on a read error.
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
      return null;
    }
    let epoch: string | null = null;
    let floor = 0;
    let highest = 0;
    const entries: EventLogEntry[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      let value: Record<string, unknown>;
      try {
        value = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue; // a torn line
      }
      if (value === null || typeof value !== 'object') continue; // JSON, but no header or entry
      if (typeof value.epoch === 'string' && epoch === null) {
        epoch = value.epoch;
        floor = isSeq(value.floor) && value.floor <= SEQ_BELIEVED ? value.floor : 0;
      } else if (isSeq(value.seq)) {
        const seq = value.seq <= SEQ_BELIEVED ? value.seq : Math.max(floor, highest) + 1;
        highest = Math.max(highest, seq);
        if (seq > floor && isEntry(value)) entries.push({ ...(value as unknown as EventLogEntry), seq });
      }
    }
    entries.sort((a, b) => a.seq - b.seq);
    const head = Math.max(floor, highest);
    if (epoch === null || parseEventCursor(eventCursor(epoch, 0)) === null) {
      const fresh: EventLogState = { epoch: randomBytes(6).toString('hex'), floor: 0, entries, head };
      this.rewrite(key, fresh);
      return fresh;
    }
    return { epoch, floor, entries, head };
  }

  /** `state` with what is past the limits pruned away (and the file rewritten when anything was). */
  private prune(key: string, state: EventLogState): EventLogState {
    const oldest = this.now() - this.limits.ageMs;
    const overflow = Math.max(0, state.entries.length - this.limits.entries);
    let cut = overflow;
    while (cut < state.entries.length && Date.parse(state.entries[cut]!.timestamp) < oldest) cut++;
    if (!cut) return state;
    const kept: EventLogState = { epoch: state.epoch, floor: state.entries[cut - 1]!.seq, entries: state.entries.slice(cut), head: state.head };
    this.rewrite(key, kept);
    return kept;
  }

  /** Writes a key's log whole: a new file renamed over the old one. */
  private rewrite(key: string, state: EventLogState): void {
    ensureDir(this.dir());
    const file = this.fileOf(key);
    const next = `${file}.${process.pid}.tmp`;
    const lines = [JSON.stringify({ epoch: state.epoch, floor: state.floor }), ...state.entries.map((entry) => JSON.stringify(entry))];
    // The last position given is on no line that stays: kept on a line of its own.
    if (state.head > Math.max(state.floor, state.entries.at(-1)?.seq ?? 0)) lines.push(JSON.stringify({ seq: state.head }));
    writeFileSync(next, `${lines.join('\n')}\n`);
    renameSync(next, file);
  }
}
