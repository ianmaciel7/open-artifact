/**
 * What happens to a directed message after it is sent: reactions, an edit by its sender, and its deletion.
 * Kept beside the messages (migration 32) so that reading the chat stays one query and these are added to its rows.
 */
import { askRequestText } from '@openartifactsai/protocol';
import { httpError } from '../http.ts';
import type { SqlDriver } from '../types.ts';

/** Different emoji one message can carry. */
export const CHAT_REACTIONS_PER_MESSAGE = 20;
/** Messages one artifact's chat can keep pinned. */
export const CHAT_PINS_PER_ARTIFACT = 20;
const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });
const notVisible = () => httpError('not_found', 'No directed chat message is visible to this participant.', { status: 404 });

export type ChatMarks = { reactions?: { emoji: string; by: string[] }[]; edited_at?: string; deleted_at?: string; pinned_at?: string; pinned_by?: string };

/** One emoji, possibly made of several code points (a flag, a skin tone, a joined family); never text. */
export function chatEmoji(value: unknown): string {
  if (typeof value !== 'string' || value.length > 32 || !/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f]*$/u.test(value)) {
    throw invalid('Choose one emoji.');
  }
  return value;
}

function messageId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 96) throw invalid('Choose a valid message ID.');
  return value;
}

/** The message as `actor` may see it: its sender, or one of its recipients. */
async function visible(driver: SqlDriver, artifactId: string, actor: string, id: string): Promise<{ sender_id: string; deleted_at: string | null }> {
  const row = await driver.get<{ sender_id: string; deleted_at: string | null }>(
    'SELECT m.sender_id, (SELECT k.deleted_at FROM artifact_chat_marks k WHERE k.message_id = m.id) AS deleted_at ' +
    'FROM artifact_chat_messages m WHERE m.artifact_id = ? AND m.id = ? ' +
    'AND (m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?))',
    [artifactId, id, actor, actor],
  );
  if (!row) throw notVisible();
  return row;
}

/** Adds `actor`'s reaction, or takes it away with `remove: true`. Asking twice changes nothing. */
export async function reactToChatMessage(driver: SqlDriver, artifactId: string, actor: string, args: Record<string, unknown>, now: () => Date): Promise<Record<string, unknown>> {
  const id = messageId(args.message_id);
  const emoji = chatEmoji(args.emoji);
  const message = await visible(driver, artifactId, actor, id);
  if (args.remove === true) {
    await driver.run('DELETE FROM artifact_chat_reactions WHERE message_id = ? AND participant_id = ? AND emoji = ?', [id, actor, emoji]);
    return { message_id: id, emoji, reacted: false };
  }
  await driver.run(
    'INSERT INTO artifact_chat_reactions (message_id, participant_id, emoji, created_at) ' +
    'SELECT m.id, ?, ?, ? FROM artifact_chat_messages m ' +
    'WHERE m.artifact_id = ? AND m.id = ? ' +
    'AND (m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?)) ' +
    'AND NOT EXISTS (SELECT 1 FROM artifact_chat_marks k WHERE k.message_id = m.id AND k.deleted_at IS NOT NULL) ' +
    'AND (EXISTS (SELECT 1 FROM artifact_chat_reactions r WHERE r.message_id = m.id AND r.emoji = ?) ' +
    'OR (SELECT COUNT(DISTINCT r.emoji) FROM artifact_chat_reactions r WHERE r.message_id = m.id) < ?) ' +
    'ON CONFLICT DO NOTHING',
    [actor, emoji, now().toISOString(), artifactId, id, actor, actor, emoji, CHAT_REACTIONS_PER_MESSAGE],
  );
  const stored = await driver.get<{ ok: number }>(
    'SELECT 1 AS ok FROM artifact_chat_reactions WHERE message_id = ? AND participant_id = ? AND emoji = ?',
    [id, actor, emoji],
  );
  if (!stored) {
    const after = await visible(driver, artifactId, actor, id);
    if (after.deleted_at) throw invalid('A deleted message takes no reaction.');
    throw invalid('This message has all the different reactions it can take.');
  }
  return { message_id: id, emoji, reacted: true };
}

/** The sender replaces the words of their own message. Its recipients, thread and images stay. */
export async function editChatMessage(driver: SqlDriver, artifactId: string, actor: string, args: Record<string, unknown>, now: () => Date): Promise<Record<string, unknown>> {
  const id = messageId(args.message_id);
  const text = askRequestText(args.text);
  const message = await visible(driver, artifactId, actor, id);
  if (message.sender_id !== actor) throw httpError('not_granted', 'Only its sender can edit a message.', { status: 403 });
  if (message.deleted_at) throw invalid('A deleted message cannot be edited.');
  const at = now().toISOString();
  const notDeleted = 'NOT EXISTS (SELECT 1 FROM artifact_chat_marks k WHERE k.message_id = ? AND k.deleted_at IS NOT NULL)';
  await driver.batch([
    {
      sql: 'UPDATE artifact_chat_messages SET text = ? WHERE id = ? AND artifact_id = ? AND sender_id = ? AND ' + notDeleted,
      params: [text, id, artifactId, actor, id],
    },
    {
      sql: 'INSERT INTO artifact_chat_marks (message_id, edited_at) ' +
        'SELECT m.id, ? FROM artifact_chat_messages m WHERE m.id = ? AND m.artifact_id = ? AND m.sender_id = ? AND ' + notDeleted + ' ' +
        'ON CONFLICT (message_id) DO UPDATE SET edited_at = excluded.edited_at WHERE artifact_chat_marks.deleted_at IS NULL',
      params: [at, id, artifactId, actor, id],
    },
  ]);
  const updated = await driver.get<{ edited_at: string | null; deleted_at: string | null }>(
    'SELECT edited_at, deleted_at FROM artifact_chat_marks WHERE message_id = ?', [id]);
  if (updated?.deleted_at) throw invalid('A deleted message cannot be edited.');
  if (!updated?.edited_at) throw notVisible();
  return { message_id: id, edited_at: updated.edited_at };
}

/** The sender deletes their own message: its words, images and reactions go; its place in the thread stays. */
export async function deleteChatMessage(driver: SqlDriver, artifactId: string, actor: string, args: Record<string, unknown>, now: () => Date): Promise<Record<string, unknown>> {
  const id = messageId(args.message_id);
  const message = await visible(driver, artifactId, actor, id);
  if (message.sender_id !== actor) throw httpError('not_granted', 'Only its sender can delete a message.', { status: 403 });
  if (message.deleted_at) return { message_id: id, deleted_at: message.deleted_at };
  const at = now().toISOString();
  await driver.batch([
    { sql: "UPDATE artifact_chat_messages SET text = '' WHERE id = ? AND artifact_id = ? AND sender_id = ?", params: [id, artifactId, actor] },
    { sql: 'INSERT INTO artifact_chat_marks (message_id, deleted_at) VALUES (?, ?) ON CONFLICT (message_id) DO UPDATE SET deleted_at = excluded.deleted_at, pinned_at = NULL, pinned_by = NULL', params: [id, at] },
    { sql: 'DELETE FROM artifact_chat_images WHERE artifact_id = ? AND message_id = ?', params: [artifactId, id] },
    { sql: 'DELETE FROM artifact_chat_reactions WHERE message_id = ?', params: [id] },
  ]);
  return { message_id: id, deleted_at: at };
}

/**
 * Pins a message for the people who can see it, or unpins it with `remove: true`. Anyone in the message may do
 * either; pinning what is pinned keeps who pinned it first.
 */
export async function pinChatMessage(driver: SqlDriver, artifactId: string, actor: string, args: Record<string, unknown>, now: () => Date): Promise<Record<string, unknown>> {
  const id = messageId(args.message_id);
  const message = await visible(driver, artifactId, actor, id);
  if (args.remove === true) {
    await driver.run('UPDATE artifact_chat_marks SET pinned_at = NULL, pinned_by = NULL WHERE message_id = ?', [id]);
    return { message_id: id, pinned: false };
  }
  if (message.deleted_at) throw invalid('A deleted message cannot be pinned.');
  await driver.run(
    'INSERT INTO artifact_chat_marks (message_id, pinned_at, pinned_by) ' +
    'SELECT m.id, ?, ? FROM artifact_chat_messages m ' +
    'WHERE m.artifact_id = ? AND m.id = ? ' +
    'AND (m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?)) ' +
    'AND NOT EXISTS (SELECT 1 FROM artifact_chat_marks k WHERE k.message_id = m.id AND k.deleted_at IS NOT NULL) ' +
    'AND (EXISTS (SELECT 1 FROM artifact_chat_marks k WHERE k.message_id = m.id AND k.pinned_at IS NOT NULL) ' +
    'OR (SELECT COUNT(*) FROM artifact_chat_marks k JOIN artifact_chat_messages pm ON pm.id = k.message_id WHERE pm.artifact_id = ? AND k.pinned_at IS NOT NULL AND k.message_id <> ?) < ?) ' +
    'ON CONFLICT (message_id) DO UPDATE SET pinned_at = COALESCE(artifact_chat_marks.pinned_at, excluded.pinned_at), pinned_by = COALESCE(artifact_chat_marks.pinned_by, excluded.pinned_by) ' +
    'WHERE artifact_chat_marks.deleted_at IS NULL',
    [now().toISOString(), actor, artifactId, id, actor, actor, artifactId, id, CHAT_PINS_PER_ARTIFACT],
  );
  const stored = await driver.get<{ pinned_at: string | null; deleted_at: string | null }>(
    'SELECT pinned_at, deleted_at FROM artifact_chat_marks WHERE message_id = ?', [id]);
  if (stored?.deleted_at) throw invalid('A deleted message cannot be pinned.');
  if (!stored?.pinned_at) {
    await visible(driver, artifactId, actor, id);
    throw invalid('This chat has all the pinned messages it can keep. Unpin one first.');
  }
  return { message_id: id, pinned: true };
}

/** Reactions, edit and deletion times of the given messages; a message with none has no entry. */
export async function chatMarksOf(driver: SqlDriver, ids: string[]): Promise<Map<string, ChatMarks>> {
  const out = new Map<string, ChatMarks>();
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(', ');
  const entry = (id: string): ChatMarks => { let m = out.get(id); if (!m) out.set(id, m = {}); return m; };
  for (const row of await driver.all<{ message_id: string; edited_at: string | null; deleted_at: string | null; pinned_at: string | null; pinned_by: string | null }>(
    'SELECT message_id, edited_at, deleted_at, pinned_at, pinned_by FROM artifact_chat_marks WHERE message_id IN (' + marks + ')', ids)) {
    const m = entry(row.message_id);
    if (row.edited_at) m.edited_at = row.edited_at;
    if (row.deleted_at) m.deleted_at = row.deleted_at;
    if (row.pinned_at) { m.pinned_at = row.pinned_at; if (row.pinned_by) m.pinned_by = row.pinned_by; }
  }
  for (const row of await driver.all<{ message_id: string; emoji: string; participant_id: string }>(
    'SELECT message_id, emoji, participant_id FROM artifact_chat_reactions WHERE message_id IN (' + marks + ') ORDER BY created_at, rowid', ids)) {
    const m = entry(row.message_id);
    const list = m.reactions ??= [];
    const kind = list.find((r) => r.emoji === row.emoji);
    if (kind) kind.by.push(row.participant_id); else list.push({ emoji: row.emoji, by: [row.participant_id] });
  }
  return out;
}
