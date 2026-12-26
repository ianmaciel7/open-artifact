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
 * A second route, for any client that takes MCP events by webhook (ChatGPT and its dots do; `OA_MCP_EVENTS` naming
 * `webhook`): the connection subscribes to `artifact.chat_message` ({@link ChatWakeSubscriptions}), and the owner
 * chooses that route (`webhook`) for its participant. The same queue and the same checks apply; the POST is the
 * event's occurrence, signed (Standard Webhooks) with the subscription's secret, its `webhook-id` the stable event id.
 * A participant with no live subscription is not woken (the message stays pending).
 *
 * Runtime-neutral: the Node host runs it from {@link startChatWakes}, the Cloudflare hub from its alarm.
 */
import {
  ARTIFACT_ID,
  MCP_EVENTS_ERRORS,
  MCP_WEBHOOK_HEADERS,
  McpEventsError,
  artifactUrl,
  constantTimeEqual,
  mcpWebhookEnvelope,
  signWebhook,
  webhookMessageId,
  type McpEventType,
  type McpWebhookSubscribeRequest,
  type McpWebhookSubscribeResult,
  type McpWebhookUnsubscribeRequest,
} from '@openartifactsai/protocol';
import type { Catalog } from '../catalog/catalog.ts';
import { decryptString, encryptString, randomToken, sha256Hex } from '../crypto.ts';
import type { HostEvents } from '../events.ts';
import type { AgentPrincipal, ChatWakeConfig } from '../types.ts';
import { ACTIVE_CHAT_MEMBER } from './chat.ts';
import { WEBHOOK_TIMEOUT_MS, WEBHOOK_TTL, webhookAddressProblem, type WebhookFetch } from './webhooks.ts';

/** A route: a scheduled task in Claude's cloud, started through its API trigger. */
export const CHAT_WAKE_CLAUDE = 'claude-routine';
/** A route: the participant's own connection, by an MCP event POSTed to the webhook it subscribed. */
export const CHAT_WAKE_WEBHOOK = 'webhook';
/** Most webhook wakes sent in any hour, over the whole site. */
export const CHAT_WAKE_WEBHOOK_PER_HOUR = 120;
/** The purpose a subscription's secret is sealed under. */
const SECRET_PURPOSE = 'chat-wake-webhook-secret';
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
/** What the webhook route needs: the keys the secrets are sealed with, and the outbound requests. */
export interface ChatWakeWebhookOptions {
  signingKeys: readonly string[];
  /** The app origin is local (development, tests): local addresses and http are allowed. */
  local: boolean;
  deps: WebhookFetch;
}

/** `artifact.chat_message` as `events/list` lists it: no arguments, by webhook only, the artifact and the message id. */
export const CHAT_WAKE_EVENT_TYPE: McpEventType = {
  name: CHAT_WAKE_EVENT,
  description: 'A directed chat message is waiting for this connection, in an artifact whose owner chose to have it told. Read it with ArtifactChat pending.',
  delivery: ['webhook'],
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  payloadSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['url', 'message_id'],
    properties: { url: { type: 'string', pattern: '^open-artifacts://artifact/' + ARTIFACT_ID.source.slice(1) }, message_id: { type: 'string' } },
  },
};

/** The stable id of one message's event for one grant: the same on every attempt, and the POST's `webhook-id`. */
export async function chatWakeEventId(artifactId: string, messageId: string, grantId: string): Promise<string> {
  return 'chat_evt_' + (await sha256Hex(JSON.stringify([CHAT_WAKE_EVENT, artifactId, messageId, grantId])));
}

export interface ChatWakesOptions {
  catalog: Catalog;
  /** The Claude route (`HostConfig.chatWake`). Absent: wakes of that route are not sent. */
  config?: ChatWakeConfig;
  /** The webhook route. Absent: wakes of that route are not sent. */
  webhook?: ChatWakeWebhookOptions;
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
  position: number | null; sent_at: string | null; delivered: number; ack_at: string | null; live: number; allowed: number;
};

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
      'SELECT w.message_id, w.recipient_id, w.artifact_id, w.provider, w.attempts, w.due_at, msg.rowid AS position, msg.sent_at, ' +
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
    for (const row of due.slice(0, max)) {
      const why = await this.#refusal(row);
      if (why) {
        await this.#finish(row, 'skipped', why);
        continue;
      }
      // The hourly limit: what is over it waits until the oldest wake of the last hour is an hour old.
      const sent = await driver.get<{ n: number; oldest: number | null }>(
        'SELECT COUNT(*) AS n, MIN(fired_at) AS oldest FROM artifact_chat_wakes WHERE provider = ? AND fired_at IS NOT NULL AND fired_at > ?',
        [row.provider, this.#now() - HOUR_MS],
      );
      const perHour = row.provider === CHAT_WAKE_CLAUDE ? (this.#o.config?.perHour ?? 0) : CHAT_WAKE_WEBHOOK_PER_HOUR;
      if (sent && Number(sent.n) >= perHour) {
        await driver.run(
          "UPDATE artifact_chat_wakes SET due_at = ? WHERE state = 'queued' AND provider = ? AND due_at <= ?",
          [Number(sent.oldest ?? this.#now()) + HOUR_MS + 1, row.provider, this.#now()],
        );
        continue;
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
    return { posts, more: at !== null && at <= this.#now(), next: at };
  }

  /** Removes finished wakes older than {@link CHAT_WAKE_KEEP_MS}; returns how many. */
  async purge(): Promise<number> {
    const { changes } = await this.#o.catalog.driver.run(
      "DELETE FROM artifact_chat_wakes WHERE state <> 'queued' AND queued_at < ?",
      [this.#now() - CHAT_WAKE_KEEP_MS],
    );
    await this.#o.catalog.driver.run('DELETE FROM artifact_chat_wake_subscriptions WHERE expires_at <= ?', [new Date(this.#now()).toISOString()]);
    return changes;
  }

  /** Why a due wake is not sent, or null. Read again at every attempt: a change by any path takes effect at once. */
  async #refusal(row: Due): Promise<string | null> {
    if (row.provider !== CHAT_WAKE_CLAUDE && row.provider !== CHAT_WAKE_WEBHOOK) return 'unknown_provider';
    if (row.provider === CHAT_WAKE_CLAUDE ? !this.#o.config : !this.#o.webhook) return 'not_configured';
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

  #post(row: Due): Promise<'ok' | { retry: boolean; reason: string }> {
    return row.provider === CHAT_WAKE_WEBHOOK ? this.#postWebhook(row) : this.#postClaude(row, this.#o.config!);
  }

  /**
   * The event's occurrence, signed, to the webhook the participant's connection subscribed. No live subscription: not
   * sent. The address is checked again; no redirect is followed. A 410 ends the subscription.
   */
  async #postWebhook(row: Due): Promise<'ok' | { retry: boolean; reason: string }> {
    const hook = this.#o.webhook!;
    const driver = this.#o.catalog.driver;
    const sub = await driver.get<{ id: string; token_id: string; url: string; secret_enc: string }>(
      'SELECT s.id, s.token_id, s.url, s.secret_enc FROM artifact_chat_wake_subscriptions s JOIN artifact_chat_members m ON m.grant_id = s.token_id AND m.user_id = s.user_id ' +
      'WHERE m.artifact_id = ? AND m.participant_id = ? AND s.expires_at > ?',
      [row.artifact_id, row.recipient_id, new Date(this.#now()).toISOString()],
    );
    if (!sub) return { retry: false, reason: 'no_subscription' };
    const secret = await decryptString(sub.secret_enc, hook.signingKeys, SECRET_PURPOSE);
    if (secret === null) return { retry: false, reason: 'no_subscription' };
    if (await webhookAddressProblem(sub.url, hook.deps, hook.local)) return { retry: false, reason: 'address_refused' };
    const eventId = await chatWakeEventId(row.artifact_id, row.message_id, sub.token_id);
    const body = JSON.stringify({ eventId, name: CHAT_WAKE_EVENT, timestamp: row.sent_at, data: { url: artifactUrl(row.artifact_id), message_id: row.message_id }, cursor: null });
    const outcome = await signedPost(hook.deps, sub.url, secret, eventId, sub.id, body, this.#now());
    if (outcome.ok) return 'ok';
    // The subscription id is stable across renewal and unsubscribe/re-subscribe at the same URL.
    // A delayed 410 must only retire the generation whose encrypted secret was captured for this POST.
    if (outcome.status === 410) await driver.run(
      'DELETE FROM artifact_chat_wake_subscriptions WHERE id = ? AND token_id = ? AND secret_enc = ?',
      [sub.id, sub.token_id, sub.secret_enc],
    );
    const status = outcome.status;
    return status === undefined ? { retry: true, reason: 'network' } : { retry: status === 408 || status === 429 || status >= 500, reason: `http_${status}` };
  }

  /** One POST to the task's trigger. Its answer (the new session's address) is not kept. */
  async #postClaude(row: Due, config: ChatWakeConfig): Promise<'ok' | { retry: boolean; reason: string }> {
    let response: Response;
    try {
      response = await this.#fetch(config.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(CHAT_WAKE_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${config.token}`,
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

/** One signed POST (Standard Webhooks): no redirect followed, a short wait, little of the answer read. */
async function signedPost(deps: WebhookFetch, url: string, secret: string, messageId: string, subscriptionId: string, body: string, nowMs: number): Promise<{ ok: boolean; status?: number; text?: string }> {
  const timestamp = Math.floor(nowMs / 1000);
  try {
    const response = await deps.fetch(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        [MCP_WEBHOOK_HEADERS.id]: messageId,
        [MCP_WEBHOOK_HEADERS.timestamp]: String(timestamp),
        [MCP_WEBHOOK_HEADERS.signature]: await signWebhook([secret], messageId, timestamp, body),
        [MCP_WEBHOOK_HEADERS.subscription]: subscriptionId,
      },
      body,
    });
    const ok = response.status >= 200 && response.status < 300;
    const text = ok ? (await response.text().catch(() => '')).slice(0, 4096) : '';
    if (!ok) await response.body?.cancel().catch(() => undefined);
    return { ok, status: response.status, text };
  } catch {
    return { ok: false };
  }
}

/**
 * `events/subscribe` and `events/unsubscribe` for `artifact.chat_message`: one subscription per connection (agent
 * token, with the `comments` scope), to one https URL that proved it wants the POSTs by echoing a signed challenge.
 * A subscription only says where a wake may go: whether one is sent is the artifact owner's choice, per participant.
 */
export class ChatWakeSubscriptions {
  readonly #catalog: Catalog;
  readonly #hook: ChatWakeWebhookOptions;
  readonly #now: () => Date;

  constructor(options: { catalog: Catalog; webhook: ChatWakeWebhookOptions; now?: () => Date }) {
    this.#catalog = options.catalog;
    this.#hook = options.webhook;
    this.#now = options.now ?? (() => new Date());
  }

  async #id(tokenId: string, url: string): Promise<string> {
    return `sub_${(await sha256Hex(JSON.stringify([tokenId, url, CHAT_WAKE_EVENT]))).slice(0, 32)}`;
  }

  async subscribe(agent: AgentPrincipal, request: McpWebhookSubscribeRequest): Promise<McpWebhookSubscribeResult> {
    if (!agent.scopes.includes('comments')) {
      throw new McpEventsError(MCP_EVENTS_ERRORS.forbidden, 'This connection was not allowed to hear comments (it lacks the comments scope).', { reason: 'insufficient_scope' });
    }
    const problem = await webhookAddressProblem(request.url, this.#hook.deps, this.#hook.local);
    if (problem) throw new McpEventsError(MCP_EVENTS_ERRORS.invalidParams, `delivery.url ${problem}`);
    const driver = this.#catalog.driver;
    const nowIso = this.#now().toISOString();
    const id = await this.#id(agent.id, request.url);
    await driver.run('DELETE FROM artifact_chat_wake_subscriptions WHERE token_id = ? AND expires_at <= ?', [agent.id, nowIso]);
    const existing = await driver.get<{ id: string; verified_at: string }>('SELECT id, verified_at FROM artifact_chat_wake_subscriptions WHERE token_id = ?', [agent.id]);
    if (existing && existing.id !== id) {
      throw new McpEventsError(MCP_EVENTS_ERRORS.resourceExhausted, `This connection already has a webhook subscription to ${CHAT_WAKE_EVENT} at another URL; unsubscribe it first.`, { limit: 'subscriptions', max: 1 });
    }
    let verifiedAt = existing?.verified_at;
    if (!verifiedAt) {
      const challenge = randomToken(24);
      const outcome = await signedPost(this.#hook.deps, request.url, request.secret, webhookMessageId('verification'), id, JSON.stringify(mcpWebhookEnvelope.verification(challenge)), this.#now().getTime());
      let echoed: unknown;
      try {
        echoed = outcome.ok ? (JSON.parse(outcome.text ?? '') as { challenge?: unknown } | null)?.challenge : undefined;
      } catch {
        echoed = undefined;
      }
      if (typeof echoed !== 'string' || !constantTimeEqual(echoed, challenge)) {
        throw new McpEventsError(MCP_EVENTS_ERRORS.callbackEndpoint, 'The callback endpoint failed verification.', { reason: outcome.ok ? 'challenge_failed' : 'connection_refused' });
      }
      verifiedAt = nowIso;
    }
    const ttl = request.ttlMs === undefined ? WEBHOOK_TTL.defaultMs : request.ttlMs === null ? WEBHOOK_TTL.maxMs : Math.min(WEBHOOK_TTL.maxMs, Math.max(WEBHOOK_TTL.minMs, request.ttlMs));
    const expiresAt = new Date(this.#now().getTime() + ttl).toISOString();
    await driver.run(
      'INSERT INTO artifact_chat_wake_subscriptions (id, token_id, user_id, url, secret_enc, expires_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (id) DO UPDATE SET secret_enc = excluded.secret_enc, expires_at = excluded.expires_at',
      [id, agent.id, agent.user.id, request.url, await encryptString(request.secret, this.#hook.signingKeys, SECRET_PURPOSE), expiresAt, verifiedAt],
    );
    // Messages are not replayed: what waits is read with ArtifactChat pending.
    return { id, refreshBefore: expiresAt, cursor: null, truncated: false };
  }

  async unsubscribe(agent: AgentPrincipal, request: McpWebhookUnsubscribeRequest): Promise<void> {
    await this.#catalog.driver.run('DELETE FROM artifact_chat_wake_subscriptions WHERE token_id = ? AND id = ?', [agent.id, await this.#id(agent.id, request.url)]);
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
