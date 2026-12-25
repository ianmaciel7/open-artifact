/**
 * Waking an agent that a directed chat message addresses (#503), from the site itself: nothing here needs the
 * owner's computer.
 *
 * - Off unless the site has `OA_CHAT_WAKE_CLAUDE_URL` and `OA_CHAT_WAKE_CLAUDE_TOKEN` (`HostConfig.chatWake`): the
 *   Fire URL and token of a scheduled task the owner made in Claude's cloud. Without them no wake is offered, queued
 *   or sent.
 * - The artifact's owner chooses, per participant of that artifact's roster, who is woken (`wake` on the roster row,
 *   `set_wake` in `app/chat-roster.ts`). No agent can set it, for itself or another.
 * - `send` (`chat.ts`) queues one wake per message and recipient in the statement batch that stores the message
 *   (`artifact_chat_wakes`, migration 29), so a wake exists exactly when its message does, once. A replayed send
 *   queues nothing. `ack` and the other actions queue nothing, and the sender is never a recipient.
 * - {@link ChatWakes.run} sends what is due. Before each POST it reads the delivery again: a message already
 *   acknowledged, a participant removed, switched off or whose connection was revoked, and an artifact in the trash
 *   or gone are not sent. A run of {@link CHAT_WAKE_AGENT_STREAK} messages in the artifact's chat with none from a
 *   person stops the wakes until a person writes there (agents answering each other for ever). At most
 *   `perHour` wakes leave the site in any hour; the rest wait their turn.
 * - The POST carries the artifact's address and the message's id, never its text: the session that starts reads the
 *   message with `ArtifactChat pending`, which checks its permission again, and confirms with `ack`. The task's
 *   trigger passes the body on as untrusted data.
 * - A failed POST is tried again ({@link CHAT_WAKE_RETRY_MS}); a refusal of the token or the address is not. A run cut
 *   short after the POST and before its result is stored sends that wake once more after {@link CHAT_WAKE_LEASE_MS}:
 *   the second session then finds nothing pending once the first has acknowledged.
 *
 * Runtime-neutral: the Node host runs it from {@link startChatWakes}, the Cloudflare hub from its alarm.
 */
import { artifactUrl } from '@openartifactsai/protocol';
import type { Catalog } from '../catalog/catalog.ts';
import type { HostEvents } from '../events.ts';
import type { ChatWakeConfig } from '../types.ts';
import { ACTIVE_CHAT_MEMBER } from './chat.ts';

/** The one provider there is: a scheduled task in Claude's cloud, started through its API trigger. */
export const CHAT_WAKE_CLAUDE = 'claude-routine';
/** The event name in the POST's text, the one of the directed-chat event contract. */
export const CHAT_WAKE_EVENT = 'artifact.chat_message';
/** A wake is not sent once the artifact's last messages, this many, all came from agents. */
export const CHAT_WAKE_AGENT_STREAK = 6;
/** Waits before a failed POST is tried again, ms; after the last one the wake fails. */
export const CHAT_WAKE_RETRY_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** How long a wake taken by a run is held before another run may take it, ms. */
export const CHAT_WAKE_LEASE_MS = 2 * 60_000;
/** A POST not answered in this long counts as failed, ms. */
export const CHAT_WAKE_TIMEOUT_MS = 10_000;
/** A wake still queued after this long is dropped (the site was set up, then lost its settings), ms. */
export const CHAT_WAKE_MAX_AGE_MS = 24 * 60 * 60_000;
/** Finished wakes are kept this long, for the hourly limit and for looking into a failure, ms. */
export const CHAT_WAKE_KEEP_MS = 30 * 24 * 60 * 60_000;
/** How long a failed run waits before the next, ms. */
export const CHAT_WAKE_RUN_RETRY_MS = 60_000;
const HOUR_MS = 60 * 60_000;

export type ChatWakeState = 'queued' | 'fired' | 'failed' | 'skipped';
export interface ChatWakeFetch {
  fetch(url: string, init: RequestInit): Promise<Response>;
}
export interface ChatWakesOptions {
  catalog: Catalog;
  config: ChatWakeConfig;
  deps?: ChatWakeFetch;
  now?: () => Date;
  log?: (line: string) => void;
}
export interface ChatWakeRun {
  /** POSTs made. */
  posts: number;
  /** More is due now than this run took. */
  more: boolean;
  /** When the next wake is due (ms), or null. */
  next: number | null;
}

type Due = {
  message_id: string; recipient_id: string; artifact_id: string; provider: string; attempts: number; due_at: number;
  position: number | null; delivered: number; ack_at: string | null; live: number; allowed: number;
};

/** The statement `send` adds to its batch: a wake for each recipient of message `id` that the owner lets be woken. */
export function queueChatWakes(artifactId: string, messageId: string, at: number): { sql: string; params: Array<string | number> } {
  return {
    sql: 'INSERT INTO artifact_chat_wakes (message_id, recipient_id, artifact_id, provider, state, attempts, due_at, queued_at) ' +
      "SELECT d.message_id, d.recipient_id, ?, m.wake, 'queued', 0, ?, ? FROM artifact_chat_deliveries d " +
      'JOIN artifact_chat_members m ON m.artifact_id = ? AND m.participant_id = d.recipient_id ' +
      "WHERE d.message_id = ? AND m.wake IS NOT NULL AND m.client_id <> '' ON CONFLICT (message_id, recipient_id) DO NOTHING",
    params: [artifactId, at, at, artifactId, messageId],
  };
}

export class ChatWakes {
  readonly #o: ChatWakesOptions;
  readonly #fetch: ChatWakeFetch['fetch'];
  readonly #now: () => number;

  constructor(options: ChatWakesOptions) {
    this.#o = options;
    this.#fetch = options.deps?.fetch ?? ((url, init) => fetch(url, init));
    this.#now = () => (options.now?.() ?? new Date()).getTime();
  }

  /** Sends the wakes that are due, at most `maxPosts` POSTs. */
  async run(options: { maxPosts?: number } = {}): Promise<ChatWakeRun> {
    const driver = this.#o.catalog.driver;
    const max = Math.max(1, options.maxPosts ?? 10);
    const now = this.#now();
    await driver.run(
      "UPDATE artifact_chat_wakes SET state = 'skipped', reason = 'expired' WHERE state = 'queued' AND queued_at < ?",
      [now - CHAT_WAKE_MAX_AGE_MS],
    );
    const due = await driver.all<Due>(
      'SELECT w.message_id, w.recipient_id, w.artifact_id, w.provider, w.attempts, w.due_at, msg.rowid AS position, ' +
      '(d.message_id IS NOT NULL) AS delivered, d.ack_at, (a.id IS NOT NULL AND a.trashed_at IS NULL) AS live, ' +
      'EXISTS (SELECT 1 FROM artifact_chat_members m WHERE m.artifact_id = w.artifact_id AND m.participant_id = w.recipient_id ' +
      "AND m.wake = w.provider AND m.client_id <> '' AND " + ACTIVE_CHAT_MEMBER + ') AS allowed ' +
      'FROM artifact_chat_wakes w LEFT JOIN artifact_chat_messages msg ON msg.id = w.message_id AND msg.artifact_id = w.artifact_id ' +
      'LEFT JOIN artifact_chat_deliveries d ON d.message_id = w.message_id AND d.recipient_id = w.recipient_id ' +
      'LEFT JOIN artifacts a ON a.id = w.artifact_id ' +
      "WHERE w.state = 'queued' AND w.due_at <= ? ORDER BY w.due_at, w.message_id, w.recipient_id LIMIT ?",
      [now, max + 1],
    );
    let posts = 0;
    let limited = false;
    for (const row of due.slice(0, max)) {
      const why = await this.#refusal(row);
      if (why) {
        await this.#finish(row, 'skipped', why);
        continue;
      }
      // The hourly limit: what is over it waits until the oldest wake of the last hour is an hour old.
      const sent = await driver.get<{ n: number; oldest: number | null }>(
        'SELECT COUNT(*) AS n, MIN(fired_at) AS oldest FROM artifact_chat_wakes WHERE fired_at IS NOT NULL AND fired_at > ?',
        [this.#now() - HOUR_MS],
      );
      if (sent && Number(sent.n) >= this.#o.config.perHour) {
        await driver.run(
          "UPDATE artifact_chat_wakes SET due_at = ? WHERE state = 'queued' AND due_at <= ?",
          [Number(sent.oldest ?? this.#now()) + HOUR_MS + 1, this.#now()],
        );
        limited = true;
        break;
      }
      // Taken for this run: another run, or this one cut short, sees it due again only after the lease.
      const lease = this.#now() + CHAT_WAKE_LEASE_MS;
      const taken = await driver.run(
        "UPDATE artifact_chat_wakes SET due_at = ?, attempts = attempts + 1 WHERE message_id = ? AND recipient_id = ? AND state = 'queued' AND due_at = ?",
        [lease, row.message_id, row.recipient_id, row.due_at],
      );
      if (!taken.changes) continue;
      posts += 1;
      const outcome = await this.#post(row);
      const attempts = row.attempts + 1;
      if (outcome === 'ok') {
        await driver.run(
          "UPDATE artifact_chat_wakes SET state = 'fired', reason = NULL, fired_at = ? WHERE message_id = ? AND recipient_id = ? AND state = 'queued' AND due_at = ?",
          [this.#now(), row.message_id, row.recipient_id, lease],
        );
      } else if (outcome.retry && attempts <= CHAT_WAKE_RETRY_MS.length) {
        await driver.run(
          "UPDATE artifact_chat_wakes SET due_at = ?, reason = ? WHERE message_id = ? AND recipient_id = ? AND state = 'queued' AND due_at = ?",
          [this.#now() + CHAT_WAKE_RETRY_MS[attempts - 1]!, outcome.reason, row.message_id, row.recipient_id, lease],
        );
      } else {
        await this.#finish({ ...row, due_at: lease }, 'failed', outcome.reason);
        this.#o.log?.(`chat wake: gave up on a wake after ${attempts} attempt(s): ${outcome.reason}`);
      }
    }
    const next = await driver.get<{ at: number | null }>("SELECT MIN(due_at) AS at FROM artifact_chat_wakes WHERE state = 'queued'");
    const at = next?.at === null || next?.at === undefined ? null : Number(next.at);
    return { posts, more: !limited && at !== null && at <= this.#now(), next: at };
  }

  /** Removes finished wakes older than {@link CHAT_WAKE_KEEP_MS}; returns how many. */
  async purge(): Promise<number> {
    const { changes } = await this.#o.catalog.driver.run(
      "DELETE FROM artifact_chat_wakes WHERE state <> 'queued' AND queued_at < ?",
      [this.#now() - CHAT_WAKE_KEEP_MS],
    );
    return changes;
  }

  /** Why a due wake is not sent, or null. Read again at every attempt: a change by any path takes effect at once. */
  async #refusal(row: Due): Promise<string | null> {
    if (row.provider !== CHAT_WAKE_CLAUDE) return 'unknown_provider';
    if (!Number(row.live) || !Number(row.delivered) || row.position === null) return 'gone';
    if (row.ack_at !== null) return 'already_read';
    if (!Number(row.allowed)) return 'not_allowed';
    const streak = await this.#o.catalog.driver.get<{ n: number; agents: number }>(
      "SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN p.client_id <> '' THEN 1 ELSE 0 END), 0) AS agents FROM (" +
      'SELECT x.sender_id FROM artifact_chat_messages x WHERE x.artifact_id = ? AND x.rowid <= ? ORDER BY x.rowid DESC LIMIT ?) r ' +
      'LEFT JOIN artifact_chat_members p ON p.artifact_id = ? AND p.participant_id = r.sender_id',
      [row.artifact_id, row.position, CHAT_WAKE_AGENT_STREAK, row.artifact_id],
    );
    if (streak && Number(streak.n) >= CHAT_WAKE_AGENT_STREAK && Number(streak.agents) >= CHAT_WAKE_AGENT_STREAK) return 'agent_loop';
    return null;
  }

  async #finish(row: Pick<Due, 'message_id' | 'recipient_id' | 'due_at'>, state: ChatWakeState, reason: string): Promise<void> {
    await this.#o.catalog.driver.run(
      "UPDATE artifact_chat_wakes SET state = ?, reason = ? WHERE message_id = ? AND recipient_id = ? AND state = 'queued' AND due_at = ?",
      [state, reason, row.message_id, row.recipient_id, row.due_at],
    );
  }

  /** One POST to the task's trigger. Its answer (the new session's address) is not kept. */
  async #post(row: Due): Promise<'ok' | { retry: boolean; reason: string }> {
    let response: Response;
    try {
      response = await this.#fetch(this.#o.config.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(CHAT_WAKE_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${this.#o.config.token}`,
          'anthropic-beta': 'experimental-cc-routine-2026-04-01',
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: JSON.stringify({ event: CHAT_WAKE_EVENT, url: artifactUrl(row.artifact_id), message_id: row.message_id }) }),
      });
    } catch {
      // The error's text may name the address: only that the request failed is kept.
      return { retry: true, reason: 'network' };
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 200 && response.status < 300) return 'ok';
    const retry = response.status === 408 || response.status === 429 || response.status >= 500;
    return { retry, reason: `http_${response.status}` };
  }
}

/**
 * The Node host's runner: a run when a `chat-wake` event says a wake was queued, when it starts (what an earlier
 * process left), and by its own timer when a retry or the hourly limit makes the next one due later.
 */
export function startChatWakes(input: ChatWakesOptions & { events: Pick<HostEvents, 'on'> }): { wakes: ChatWakes; stop(): Promise<void>; idle(): Promise<void> } {
  const wakes = new ChatWakes(input);
  const log = input.log ?? (() => undefined);
  const now = input.now ?? (() => new Date());
  let stopped = false;
  let running: Promise<void> | null = null;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (at: number | null): void => {
    clearTimeout(timer);
    if (stopped || at === null) return;
    timer = setTimeout(kick, Math.max(0, Math.min(at - now().getTime(), 2 ** 31 - 1)));
    (timer as { unref?: () => void }).unref?.();
  };
  const pass = async (): Promise<void> => {
    do {
      again = false;
      try {
        const result = await wakes.run({ maxPosts: 10 });
        if (result.more) again = true;
        else arm(result.next);
      } catch (error) {
        log(`chat wake: ${error instanceof Error ? error.message : String(error)}`);
        arm(now().getTime() + CHAT_WAKE_RUN_RETRY_MS);
      }
    } while (again && !stopped);
  };
  function kick(): void {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = pass().finally(() => {
      running = null;
    });
  }
  const off = input.events.on('chat-wake', kick);
  kick();
  return {
    wakes,
    async stop() {
      stopped = true;
      off();
      clearTimeout(timer);
      await running;
    },
    async idle() {
      while (running) await running;
    },
  };
}
