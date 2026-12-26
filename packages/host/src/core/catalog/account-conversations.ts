/**
 * Account conversations (#137): a conversation that belongs to an account and to no artifact, kept in the host's
 * database (migration 27). Its messages and receipts have the artifact chat's shape (`../mcp/chat.ts`), with the
 * conversation in place of the artifact, so the chat-delivery rules (`@openartifactsai/protocol` chat-delivery) apply
 * to them unchanged.
 *
 * Every call names the account (`userId`) and reads or writes only that account's conversations: a conversation of
 * another account reads as missing (404), and a cursor or a parent message from it is refused. The caller authenticates
 * the account: the owner's browser routes are `../app/account-conversations.ts`; the MCP tool and the page come in later
 * slices (docs/references/account-conversations.md).
 *
 * The roster (migration 28): the owner is always a participant, by their user id, and is never a row, so it cannot be
 * removed. Agents join from the account's own OAuth grants, as in the artifact chat's roster (`../app/chat-roster.ts`),
 * and every read checks that their grant is still unrevoked (`ACTIVE_CHAT_MEMBER`), so a revocation takes effect at once.
 */
import { askRequestText } from '@openartifactsai/protocol';
import { randomId } from '../crypto.ts';
import { httpError } from '../http.ts';
import { ACTIVE_CHAT_MEMBER } from '../mcp/chat.ts';
import type { SqlDriver } from '../types.ts';

export const ACCOUNT_CONVERSATION_TITLE_MAX = 200;
export const ACCOUNT_CONVERSATION_PAGE_DEFAULT = 50;
export const ACCOUNT_CONVERSATION_PAGE_MAX = 100;
/** The most conversations one list gives, newest first. */
export const ACCOUNT_CONVERSATIONS_LISTED = 100;

export interface AccountConversation {
  id: string;
  title: string;
  created_at: string;
}

/** A receipt, as the artifact chat's `history` gives it. */
export interface AccountConversationReceipt {
  recipient_id: string;
  ack_at: string | null;
}

export interface AccountConversationMessage {
  id: string;
  thread_id: string;
  reply_to: string | null;
  sender_id: string;
  text: string;
  sent_at: string;
  receipts: AccountConversationReceipt[];
}

/** Who takes part in a conversation: its owner (by user id, alias null) or an enrolled agent. */
export interface AccountConversationParticipant {
  id: string;
  role: 'owner' | 'agent';
  alias: string | null;
  label: string;
}

/** A grant of the account that may be enrolled: `ref` names it for this conversation only, never the grant itself. */
export interface AccountConversationCandidate {
  ref: string;
  label: string;
  created_at: string;
}

/** The most recipients one send names, as the artifact chat (`resolveChatRecipients`). */
export const ACCOUNT_CONVERSATION_RECIPIENTS_MAX = 16;

const REQUEST_ID = /^[a-z0-9_-]{8,96}$/i;
const ALIAS = /^[a-z][a-z0-9_-]{0,31}$/i;
const ID_MAX = 96;
const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });
const missing = () => httpError('not_found', 'No such conversation in this account.', { status: 404 });
/** A row as a plain object, whatever the driver gives (node:sqlite rows have a null prototype). */
const conversationOf = (row: AccountConversation): AccountConversation => ({ id: row.id, title: row.title, created_at: row.created_at });
const requestId = (value: unknown): string => {
  if (typeof value !== 'string' || !REQUEST_ID.test(value)) throw invalid('Supply a stable request_id.');
  return value;
};

/** The conversation, when it is this account's. */
async function owned(driver: SqlDriver, userId: string, conversationId: unknown): Promise<AccountConversation> {
  if (typeof conversationId !== 'string' || !conversationId || conversationId.length > ID_MAX) throw missing();
  const row = await driver.get<AccountConversation>(
    'SELECT id, title, created_at FROM account_conversations WHERE id = ? AND owner_user = ?', [conversationId, userId]);
  if (!row) throw missing();
  return conversationOf(row);
}

/** One of the account's conversations; another account's, or none, reads as missing (404). */
export function getAccountConversation(driver: SqlDriver, userId: string, conversationId: string): Promise<AccountConversation> {
  return owned(driver, userId, conversationId);
}

/** Creates a conversation for the account; a retry with the same `requestId` gives the same one. */
export async function createAccountConversation(
  driver: SqlDriver,
  input: { userId: string; requestId: string; title?: string },
  now: () => Date,
): Promise<{ conversation: AccountConversation; replayed: boolean }> {
  const key = requestId(input.requestId);
  const title = (input.title ?? '').trim();
  if (title.length > ACCOUNT_CONVERSATION_TITLE_MAX) throw invalid(`Shorten the title to ${ACCOUNT_CONVERSATION_TITLE_MAX} characters or fewer.`);
  const id = randomId('acv', 12);
  await driver.run(
    'INSERT INTO account_conversations (id, owner_user, request_id, title, created_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT (owner_user, request_id) DO NOTHING',
    [id, input.userId, key, title, now().toISOString()],
  );
  const row = await driver.get<AccountConversation>(
    'SELECT id, title, created_at FROM account_conversations WHERE owner_user = ? AND request_id = ?', [input.userId, key]);
  if (!row || row.title !== title) throw httpError('conflict', 'That request_id was already used for a different conversation.', { status: 409 });
  return { conversation: conversationOf(row), replayed: row.id !== id };
}

/**
 * Deletes one of the account's conversations for good, with its messages, their receipts and its roster (there is no trash). The
 * conversation of another account reads as missing (404) and nothing is removed. Every statement names the account,
 * and the conversation row goes last, in one transaction.
 */
export async function deleteAccountConversation(
  driver: SqlDriver,
  input: { userId: string; conversationId: string },
): Promise<{ deleted: string }> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const mine = 'SELECT id FROM account_conversations WHERE id = ? AND owner_user = ?';
  const key = [conversation.id, input.userId];
  await driver.batch([
    {
      sql: 'DELETE FROM account_conversation_deliveries WHERE message_id IN ' +
        `(SELECT id FROM account_conversation_messages WHERE conversation_id IN (${mine}))`,
      params: key,
    },
    { sql: `DELETE FROM account_conversation_messages WHERE conversation_id IN (${mine})`, params: key },
    { sql: `DELETE FROM account_conversation_members WHERE conversation_id IN (${mine})`, params: key },
    { sql: 'DELETE FROM account_conversations WHERE id = ? AND owner_user = ?', params: key },
  ]);
  return { deleted: conversation.id };
}

/** The account's conversations, newest first (those created in one millisecond, last written first). */
export async function listAccountConversations(driver: SqlDriver, userId: string): Promise<AccountConversation[]> {
  return (await driver.all<AccountConversation>(
    'SELECT id, title, created_at FROM account_conversations WHERE owner_user = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    [userId, ACCOUNT_CONVERSATIONS_LISTED],
  )).map(conversationOf);
}

/**
 * Stores a message in one of the account's conversations, with a pending receipt for each recipient. A retry with the
 * same sender and `requestId` stores nothing more and gives the first message; the same key with other content is a
 * conflict. A reply stays in its parent's thread, and its parent must be a message of this conversation. Recipients
 * are participant ids the caller has already resolved (`resolveAccountConversationRecipients`); duplicates count once.
 * The write checks them again: if one stopped taking part since, nothing is stored and the send is refused (400).
 * Stored is not delivered: delivery is the recipient's receipt.
 */
export async function appendAccountConversationMessage(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; senderId: string; requestId: string; text: string; replyTo?: string; recipientIds?: readonly string[] },
  now: () => Date,
): Promise<{ id: string; thread_id: string; status: 'stored'; replayed: boolean }> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const key = requestId(input.requestId);
  if (typeof input.senderId !== 'string' || !input.senderId || input.senderId.length > ID_MAX) throw invalid('Choose a valid sender.');
  const recipients = [...new Set(input.recipientIds ?? [])];
  if (recipients.length > ACCOUNT_CONVERSATION_RECIPIENTS_MAX || recipients.some((r) => typeof r !== 'string' || !r || r.length > ID_MAX)) {
    throw invalid('Choose valid recipients.');
  }
  const text = askRequestText(input.text);
  const id = randomId('acm', 12);
  let thread = id;
  let parent: string | null = null;
  if (input.replyTo !== undefined) {
    if (typeof input.replyTo !== 'string' || input.replyTo.length > ID_MAX) throw invalid('Choose a valid parent message.');
    const previous = await driver.get<{ id: string; thread_id: string }>(
      'SELECT id, thread_id FROM account_conversation_messages WHERE id = ? AND conversation_id = ?', [input.replyTo, conversation.id]);
    if (!previous) throw httpError('not_found', 'No such message in this conversation.', { status: 404 });
    parent = previous.id;
    thread = previous.thread_id;
  }
  const fingerprint = JSON.stringify([text, parent, [...recipients].sort()]);
  await driver.batch([
    {
      // Only while the conversation is still this account's: a delete between the check above and this write leaves
      // no message behind.
      sql: 'INSERT INTO account_conversation_messages (id, conversation_id, thread_id, reply_to, sender_id, request_id, payload, text, sent_at) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM account_conversations WHERE id = ? AND owner_user = ?) ' +
        // And only while every recipient still takes part: one removed or revoked since the caller checked the
        // recipients leaves no message behind, rather than a message stored for fewer recipients than it named.
        recipients.map(() => `AND ${CURRENT_PARTICIPANT} `).join('') +
        'ON CONFLICT (conversation_id, sender_id, request_id) DO NOTHING',
      params: [id, conversation.id, thread, parent, input.senderId, key, fingerprint, text, now().toISOString(), conversation.id, input.userId,
        ...recipients.flatMap((recipient) => currentParticipantParams(conversation.id, recipient))],
    },
    // Only when the message above was stored now (a retry adds no receipt), and only to a recipient that takes part now.
    ...recipients.map((recipient) => ({
      sql: `INSERT INTO account_conversation_deliveries (message_id, recipient_id) SELECT id, ? FROM account_conversation_messages WHERE id = ? AND ${CURRENT_PARTICIPANT}`,
      params: [recipient, id, ...currentParticipantParams(conversation.id, recipient)],
    })),
  ]);
  const row = await driver.get<{ id: string; thread_id: string; payload: string }>(
    'SELECT id, thread_id, payload FROM account_conversation_messages WHERE conversation_id = ? AND sender_id = ? AND request_id = ?',
    [conversation.id, input.senderId, key],
  );
  if (!row) {
    await owned(driver, input.userId, conversation.id);
    if (recipients.length) throw invalid('Every recipient must be a participant of this conversation.');
  }
  if (!row || row.payload !== fingerprint) throw httpError('conflict', 'That request_id was already used for different content.', { status: 409 });
  return { id: row.id, thread_id: row.thread_id, status: 'stored', replayed: row.id !== id };
}

/**
 * Whether this sender already stored a message under `requestId` in one of the account's conversations. The owner's
 * route asks before it checks a send's recipients against the roster: a retry of a stored send is answered as a
 * replay even when a recipient stopped taking part since (the append still compares the content).
 */
export async function accountConversationRequestStored(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; senderId: string; requestId: unknown },
): Promise<boolean> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const key = requestId(input.requestId);
  return (await driver.get<{ id: string }>(
    'SELECT id FROM account_conversation_messages WHERE conversation_id = ? AND sender_id = ? AND request_id = ?',
    [conversation.id, input.senderId, key],
  )) !== undefined;
}

/**
 * A page of the conversation's messages, oldest first: the newest `limit` ones, or, with `before` (a message id of
 * this conversation, the `next_cursor` of the page before), the newest ones older than it. Messages of one millisecond
 * keep the order they were written in. `next_cursor` is there only when older messages remain. A cursor that is empty,
 * malformed or not a message of this conversation is refused (400), never read as "start over", so a client that
 * passes a wrong one cannot page in a loop.
 */
export async function listAccountConversationMessages(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; before?: string; limit?: number },
): Promise<{ items: AccountConversationMessage[]; next_cursor?: string }> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const limit = input.limit ?? ACCOUNT_CONVERSATION_PAGE_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > ACCOUNT_CONVERSATION_PAGE_MAX) {
    throw invalid(`Choose a limit from 1 to ${ACCOUNT_CONVERSATION_PAGE_MAX}.`);
  }
  let older = '';
  const params: (string | number)[] = [conversation.id];
  if (input.before !== undefined) {
    if (typeof input.before !== 'string' || !input.before || input.before.length > ID_MAX) throw invalid('Choose a valid cursor.');
    const cursor = await driver.get<{ sent_at: string; seq: number }>(
      'SELECT sent_at, rowid AS seq FROM account_conversation_messages WHERE id = ? AND conversation_id = ?', [input.before, conversation.id]);
    if (!cursor) throw invalid('That cursor is not a message of this conversation.');
    older = ' AND (m.sent_at < ? OR (m.sent_at = ? AND m.rowid < ?))';
    params.push(cursor.sent_at, cursor.sent_at, Number(cursor.seq));
  }
  const rows = await driver.all<Omit<AccountConversationMessage, 'receipts'>>(
    'SELECT m.id, m.thread_id, m.reply_to, m.sender_id, m.text, m.sent_at FROM account_conversation_messages m ' +
    'WHERE m.conversation_id = ?' + older + ' ORDER BY m.sent_at DESC, m.rowid DESC LIMIT ?',
    [...params, limit + 1],
  );
  if (!rows.length) return { items: [] };
  const more = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const receipts = await driver.all<{ message_id: string } & AccountConversationReceipt>(
    'SELECT message_id, recipient_id, ack_at FROM account_conversation_deliveries WHERE message_id IN (' +
    page.map(() => '?').join(', ') + ') ORDER BY message_id, recipient_id',
    page.map((m) => m.id),
  );
  const items = page.map((m) => ({ id: m.id, thread_id: m.thread_id, reply_to: m.reply_to, sender_id: m.sender_id, text: m.text, sent_at: m.sent_at, receipts: receipts.filter((r) => r.message_id === m.id)
    .map(({ recipient_id, ack_at }) => ({ recipient_id, ack_at })) }));
  return more ? { items, next_cursor: page[0]!.id } : { items };
}

/**
 * Whether one participant id takes part in a conversation now: its owner, or an enrolled agent whose grant is unrevoked.
 * Its parameters are `currentParticipantParams(conversationId, participantId)`.
 */
const CURRENT_PARTICIPANT = '(? IN (SELECT owner_user FROM account_conversations WHERE id = ?) OR EXISTS (SELECT 1 FROM account_conversation_members m ' +
  'WHERE m.conversation_id = ? AND m.participant_id = ? AND ' + ACTIVE_CHAT_MEMBER + '))';
const currentParticipantParams = (conversationId: string, participantId: string) => [participantId, conversationId, conversationId, participantId];

/** The conversation's enrolled agents that may take part now. */
const ACTIVE_MEMBERS = 'SELECT m.participant_id AS id, m.alias, m.label FROM account_conversation_members m ' +
  'WHERE m.conversation_id = ? AND ' + ACTIVE_CHAT_MEMBER + ' ORDER BY m.alias COLLATE NOCASE, m.participant_id';

async function participantsOf(driver: SqlDriver, userId: string, conversationId: string): Promise<AccountConversationParticipant[]> {
  const owner = await driver.get<{ name: string }>('SELECT name FROM users WHERE id = ?', [userId]);
  const agents = await driver.all<{ id: string; alias: string; label: string }>(ACTIVE_MEMBERS, [conversationId]);
  return [
    { id: userId, role: 'owner', alias: null, label: owner?.name ?? '' },
    ...agents.map((a) => ({ id: a.id, role: 'agent' as const, alias: a.alias, label: a.label })),
  ];
}

/** Who takes part in one of the account's conversations: the owner first, then its current agents by alias. */
export async function listAccountConversationParticipants(
  driver: SqlDriver,
  input: { userId: string; conversationId: string },
): Promise<AccountConversationParticipant[]> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  return participantsOf(driver, input.userId, conversation.id);
}

type Grant = { grant_id: string; label: string; created_at: string; scopes: string; ref: string };

/** The account's unrevoked grants for `resource` that may chat (the `comments` scope), newest first, each with its ref. */
async function grantsOf(driver: SqlDriver, userId: string, conversationId: string, resource: string, now: string): Promise<Grant[]> {
  const rows = await driver.all<Omit<Grant, 'ref'>>(
    "SELECT g.token_id AS grant_id, COALESCE(c.name, 'Connected app') AS label, t.created_at, t.scopes " +
    'FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id LEFT JOIN oauth_clients c ON c.id = g.client_id ' +
    'WHERE g.user_id = ? AND t.user_id = ? AND g.resource = ? AND t.revoked_at IS NULL AND t.access_expires_at > ? ' +
    'ORDER BY t.created_at DESC, g.token_id LIMIT 60',
    [userId, userId, resource, now],
  );
  const chatting = rows.filter((g) => { try { return (JSON.parse(g.scopes) as unknown[]).includes('comments'); } catch { return false; } });
  return Promise.all(chatting.map(async (g) => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['account-conversation', conversationId, g.grant_id]))));
    return { grant_id: g.grant_id, label: g.label, created_at: g.created_at, scopes: g.scopes, ref: Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') };
  }));
}

/** The account's grants the owner may still enroll in this conversation (a grant enrolled once, even removed since, is not). */
export async function accountConversationCandidates(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; resource: string },
  now: () => Date,
): Promise<AccountConversationCandidate[]> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const enrolled = new Set((await driver.all<{ grant_id: string }>(
    'SELECT grant_id FROM account_conversation_members WHERE conversation_id = ?', [conversation.id])).map((r) => r.grant_id));
  return (await grantsOf(driver, input.userId, conversation.id, input.resource, now().toISOString()))
    .filter((g) => !enrolled.has(g.grant_id)).map(({ ref, label, created_at }) => ({ ref, label, created_at }));
}

/**
 * Enrolls one of the account's grants (by the `ref` that `accountConversationCandidates` gave) under an @alias, unique in
 * the conversation whatever its case. A grant of another account, one without the `comments` scope, or one revoked is
 * refused (400); a grant already enrolled, or an alias taken, is a conflict (409).
 */
export async function addAccountConversationParticipant(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; resource: string; connection: string; alias: string },
  now: () => Date,
): Promise<AccountConversationParticipant> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const at = now().toISOString();
  if (typeof input.alias !== 'string' || !ALIAS.test(input.alias)) throw invalid('Enter a valid @alias.');
  const selected = typeof input.connection === 'string'
    ? (await grantsOf(driver, input.userId, conversation.id, input.resource, at)).find((g) => g.ref === input.connection)
    : undefined;
  if (!selected) throw invalid('Choose an authorized connection.');
  // An agent whose grant was revoked no longer reads as a participant, so the owner could not remove it: free its alias.
  await driver.run(
    'UPDATE account_conversation_members AS m SET disabled_at = ? WHERE m.conversation_id = ? AND m.disabled_at IS NULL AND NOT (' + ACTIVE_CHAT_MEMBER + ')',
    [at, conversation.id],
  );
  const id = randomId('acp', 12);
  const { changes } = await driver.run(
    'INSERT INTO account_conversation_members (conversation_id, participant_id, alias, label, user_id, client_id, grant_id, created_at) ' +
    'SELECT ?, ?, ?, ?, g.user_id, g.client_id, g.token_id, ? FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id ' +
    'WHERE g.token_id = ? AND g.user_id = ? AND t.user_id = ? AND g.resource = ? AND t.revoked_at IS NULL AND t.access_expires_at > ? ' +
    'AND EXISTS (SELECT 1 FROM account_conversations WHERE id = ? AND owner_user = ?) ON CONFLICT DO NOTHING',
    [conversation.id, id, input.alias, selected.label, at, selected.grant_id, input.userId, input.userId, input.resource, at, conversation.id, input.userId],
  );
  if (!changes) {
    await owned(driver, input.userId, conversation.id);
    throw httpError('conflict', 'This connection or alias is already in the conversation.', { status: 409 });
  }
  return { id, role: 'agent', alias: input.alias, label: selected.label };
}

/**
 * Takes an agent out of the conversation: it no longer reads as a participant or takes new messages, its alias is free,
 * and history keeps its id. The owner is refused (400). Removing one that is not there changes nothing (`removed: false`).
 */
export async function removeAccountConversationParticipant(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; participantId: string },
  now: () => Date,
): Promise<{ removed: boolean }> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  if (typeof input.participantId !== 'string' || !input.participantId || input.participantId.length > ID_MAX) throw invalid('Choose a participant.');
  if (input.participantId === input.userId) throw invalid('The owner always takes part in their conversation.');
  const { changes } = await driver.run(
    'UPDATE account_conversation_members SET disabled_at = ? WHERE conversation_id = ? AND participant_id = ? AND disabled_at IS NULL',
    [now().toISOString(), conversation.id, input.participantId],
  );
  return { removed: changes > 0 };
}

/**
 * The recipients of a send, checked against the conversation's current participants: a list of 1 to 16 participant
 * ids, none of them the sender, who must be a participant too (403 otherwise); duplicates count once. An unknown, removed or revoked participant is refused (400), and
 * the whole send with it: it is never stored for fewer recipients than it named.
 */
export async function resolveAccountConversationRecipients(
  driver: SqlDriver,
  input: { userId: string; conversationId: string; senderId: string; recipients: unknown },
): Promise<string[]> {
  const conversation = await owned(driver, input.userId, input.conversationId);
  const list = input.recipients;
  if (!Array.isArray(list) || !list.length || list.length > ACCOUNT_CONVERSATION_RECIPIENTS_MAX || list.some((r) => typeof r !== 'string')) {
    throw invalid(`Name 1 to ${ACCOUNT_CONVERSATION_RECIPIENTS_MAX} recipients by participant id.`);
  }
  const ids = new Set((await participantsOf(driver, input.userId, conversation.id)).map((p) => p.id));
  if (!ids.has(input.senderId)) throw httpError('not_granted', 'The sender is not a participant of this conversation.', { status: 403 });
  const chosen = [...new Set(list as string[])];
  if (chosen.includes(input.senderId)) throw invalid('A message is not sent to its own sender.');
  if (chosen.some((r) => !ids.has(r))) throw invalid('Every recipient must be a participant of this conversation.');
  return chosen;
}
