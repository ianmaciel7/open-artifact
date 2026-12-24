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
 */
import { askRequestText } from '@openartifactsai/protocol';
import { randomId } from '../crypto.ts';
import { httpError } from '../http.ts';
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

const REQUEST_ID = /^[a-z0-9_-]{8,96}$/i;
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
 * Deletes one of the account's conversations for good, with its messages and their receipts (there is no trash). The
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
 * are participant ids the caller has already resolved (a roster comes in a later slice); duplicates count once.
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
  if (recipients.some((r) => typeof r !== 'string' || !r || r.length > ID_MAX)) throw invalid('Choose valid recipients.');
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
        'ON CONFLICT (conversation_id, sender_id, request_id) DO NOTHING',
      params: [id, conversation.id, thread, parent, input.senderId, key, fingerprint, text, now().toISOString(), conversation.id, input.userId],
    },
    // Only when the message above was stored now: a retry adds no receipt.
    ...recipients.map((recipient) => ({
      sql: 'INSERT INTO account_conversation_deliveries (message_id, recipient_id) SELECT id, ? FROM account_conversation_messages WHERE id = ?',
      params: [recipient, id],
    })),
  ]);
  const row = await driver.get<{ id: string; thread_id: string; payload: string }>(
    'SELECT id, thread_id, payload FROM account_conversation_messages WHERE conversation_id = ? AND sender_id = ? AND request_id = ?',
    [conversation.id, input.senderId, key],
  );
  if (!row) await owned(driver, input.userId, conversation.id);
  if (!row || row.payload !== fingerprint) throw httpError('conflict', 'That request_id was already used for different content.', { status: 409 });
  return { id: row.id, thread_id: row.thread_id, status: 'stored', replayed: row.id !== id };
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
