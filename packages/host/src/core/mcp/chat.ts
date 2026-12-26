/** Directed messages for the existing artifact chat, keyed by artifact, not a new workspace/chat. */
import { askRequestText, resolveChatRecipients, type ChatParticipant } from '@openartifactsai/protocol';
import { randomId } from '../crypto.ts';
import { httpError } from '../http.ts';
import type { AgentPrincipal, SqlDriver } from '../types.ts';
import type { McpStore } from './store.ts';
import { chatMarksOf, deleteChatMessage, editChatMessage, pinChatMessage, reactToChatMessage } from './chat-marks.ts';
import { assertSendableChatImages, attachChatImages, chatImageIds, chatImagesOf, dropChatImage, readChatImage, sendableChatImagesGuard, uploadChatImage } from './chat-images.ts';

type Binding = ChatParticipant & { clientId: string; userId: string; grantId: string; wake: string | null };
type ChatRow = { id: string; thread_id: string; reply_to: string | null; sender_id: string; sender_label?: string | null; text: string; sent_at: string; ack_at?: string | null };
/**
 * An enabled roster row (`m`) that may take part now: the owner's own row, or an agent's whose grant is still unrevoked.
 * Checked on every use, so a revocation by any path takes effect at once, without relying on the row being disabled.
 */
export const ACTIVE_CHAT_MEMBER = "m.disabled_at IS NULL AND (m.client_id = '' OR EXISTS (SELECT 1 FROM agent_tokens t " +
  'WHERE t.id = m.grant_id AND t.user_id = m.user_id AND t.revoked_at IS NULL))';
const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });
const notVisible = () => httpError('not_found', 'No directed chat message is visible to this participant.', { status: 404 });

export const artifactChatTool = {
  name: 'ArtifactChat',
  description: 'Directed messages in an existing artifact chat. Requires an explicit owner-approved roster. A stored message is not yet delivered; pending reads are non-destructive. A message may carry up to 4 images: upload_image {data: base64 PNG, JPEG, WebP or GIF of at most 1 MiB} gives an image id, send {images: [ids]} attaches your own unsent uploads, history and pending list each message\'s images, and image {image_id} returns one as base64. After sending: react {message_id, emoji, remove?} adds or removes your reaction on a message you can see; edit {message_id, text} and delete {message_id} act on your own message only. pin {message_id, remove?} pins or unpins a message you can see, for everyone in it. history and pending carry reactions, edited_at, deleted_at and pinned_at.',
  inputSchema: {
    type: 'object',
    required: ['action', 'url'],
    properties: {
      action: { type: 'string', enum: ['participants', 'send', 'pending', 'ack', 'history', 'upload_image', 'image', 'drop_image', 'react', 'edit', 'delete', 'pin'] },
      url: { type: 'string' },
      to: { type: 'array', items: { type: 'string' }, maxItems: 16, description: 'Recipient aliases from participants (e.g. Claude or @Claude), not participant IDs. Use only the owner-approved roster.' },
      text: { type: 'string' },
      request_id: { type: 'string', description: 'Stable key reused when the same send is retried.' },
      reply_to: { type: 'string' },
      message_id: { type: 'string' },
      images: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'send: ids of your own unsent uploads.' },
      image_id: { type: 'string' },
      emoji: { type: 'string', description: 'react: one emoji.' },
      remove: { type: 'boolean', description: 'react: take your reaction away. pin: unpin.' },
      data: { type: 'string', description: 'upload_image: the image bytes as base64.' },
      width: { type: 'integer' },
      height: { type: 'integer' },
    },
    additionalProperties: false,
  },
  actions: { participants: 'read', history: 'read', pending: 'read', send: 'write', ack: 'write', upload_image: 'write', image: 'read', drop_image: 'write', react: 'write', edit: 'write', delete: 'write', pin: 'write' },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** Caller has already passed the native artifact access check. No browser or webhook callbacks here. */
export async function directedChat(
  driver: SqlDriver,
  caller: { kind: 'agent'; agent: AgentPrincipal; store: McpStore; resource: string } | { kind: 'owner'; userId: string },
  artifactId: string,
  args: Record<string, unknown>,
  now: () => Date,
  /**
   * The site wakes agents (`HostConfig.chatWake` is set): a stored message queues a wake for each recipient the owner
   * lets be woken, and `queued` is called once the batch is written, for the caller to say so (`chat-wake` event).
   */
  wake?: { queued(): void },
): Promise<Record<string, unknown>> {
  const roster = await driver.all<Binding>(
    'SELECT m.participant_id AS id, m.alias, m.label, m.client_id AS clientId, m.user_id AS userId, m.grant_id AS grantId, ' +
    // The owner's wake choice is read only on a site that wakes agents: elsewhere the statement is as it always was.
    (wake ? 'm.wake ' : 'NULL AS wake ') +
    'FROM artifact_chat_members m WHERE m.artifact_id = ? AND ' + ACTIVE_CHAT_MEMBER + ' ORDER BY m.alias',
    [artifactId],
  );
  const actor = caller.kind === 'owner'
    ? roster.find((p) => p.userId === caller.userId && p.clientId === '')?.id
    : await caller.store.chatParticipantForCaller({ tokenId: caller.agent.id, userId: caller.agent.user.id },
      caller.resource, roster.map((p) => ({ clientId: p.clientId, userId: p.userId, grantId: p.grantId, participantId: p.id })));
  if (!actor) throw httpError('not_granted', 'This connection is not an approved chat participant.', { status: 403 });
  if (args.action === 'participants') {
    return { self: actor, participants: roster.map(({ id, alias, label, clientId }) => ({ id, alias, label, ...(clientId ? {} : { person: true }) })) };
  }
  // Messages stored in one millisecond keep the order they were written in (rowid), not that of their random ids, in
  // both 'history' and 'pending'.
  if (args.action === 'history') {
    // Use one statement for the exact binding, message bodies and receipts. A
    // separate receipt read can lose receipts if a binding is briefly disabled
    // and re-enabled. A bound but empty history returns a sentinel row.
    const binding = roster.find((p) => p.id === actor);
    const notGranted = () => httpError('not_granted', 'This connection is not an approved chat participant.', { status: 403 });
    if (!binding) throw notGranted();
    const active = 'SELECT 1 FROM artifact_chat_members m WHERE m.artifact_id = ? AND m.participant_id = ? ' +
      'AND m.user_id = ? AND m.client_id = ? AND m.grant_id = ? AND ' + ACTIVE_CHAT_MEMBER;
    const bindingParams = [artifactId, actor, binding.userId, binding.clientId, binding.grantId];
    const rows = await driver.all<(ChatRow & { receipts_json: string }) | { id: null }>(
      'WITH bound AS (' + active + '), recent AS (' +
      'SELECT m.id, m.thread_id, m.reply_to, m.sender_id, p.label AS sender_label, m.text, m.sent_at, m.rowid AS position ' +
      'FROM artifact_chat_messages m LEFT JOIN artifact_chat_members p ' +
      'ON p.artifact_id = m.artifact_id AND p.participant_id = m.sender_id WHERE m.artifact_id = ? AND EXISTS (SELECT 1 FROM bound) AND ' +
      '(m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?)) ' +
      'ORDER BY m.sent_at DESC, m.rowid DESC LIMIT 80) ' +
      'SELECT recent.id, recent.thread_id, recent.reply_to, recent.sender_id, recent.sender_label, recent.text, recent.sent_at, ' +
      '(SELECT json_group_array(json_object(\'recipient_id\', recipient_id, \'ack_at\', ack_at)) FROM (' +
      'SELECT d.recipient_id, d.ack_at FROM artifact_chat_deliveries d WHERE d.message_id = recent.id ' +
      'AND (recent.sender_id = ? OR d.recipient_id = ?) ORDER BY d.recipient_id)) AS receipts_json ' +
      'FROM bound LEFT JOIN recent ON 1 = 1 ORDER BY recent.sent_at, recent.position',
      [...bindingParams, artifactId, actor, actor, actor, actor],
    );
    if (!rows.length) throw notGranted();
    // This final read fences changes observed before returning, not changes
    // occurring after it; nothing can retract a response already delivered.
    if (!await driver.get<{ ok: number }>('SELECT 1 AS ok WHERE EXISTS (' + active + ')', bindingParams)) throw notGranted();
    const shown = rows.flatMap((row) => (row.id === null ? [] : [row.id]));
    const images = await chatImagesOf(driver, artifactId, shown);
    const marks = await chatMarksOf(driver, shown);
    return { items: rows.flatMap((row) => {
      if (row.id === null) return [];
      const { receipts_json, ...item } = row;
      const carried = images.get(row.id);
      return [{ ...item, receipts: JSON.parse(receipts_json) as { recipient_id: string; ack_at: string | null }[], ...(carried ? { images: carried } : {}), ...marks.get(row.id) }];
    }) };
  }
  if (args.action === 'pending') {
    // Distinguish an active empty inbox from a binding that is no longer
    // authorized. The selected binding and deliveries share one read snapshot.
    const binding = roster.find((p) => p.id === actor);
    const notGranted = () => httpError('not_granted', 'This connection is not an approved chat participant.', { status: 403 });
    if (!binding) throw notGranted();
    const active = 'SELECT 1 FROM artifact_chat_members m WHERE m.artifact_id = ? AND m.participant_id = ? ' +
      'AND m.user_id = ? AND m.client_id = ? AND m.grant_id = ? AND ' + ACTIVE_CHAT_MEMBER;
    const bindingParams = [artifactId, actor, binding.userId, binding.clientId, binding.grantId];
    const rows = await driver.all<ChatRow | { id: null }>(
      'WITH bound AS (' + active + '), pending AS (' +
      'SELECT m.id, m.thread_id, m.reply_to, m.sender_id, p.label AS sender_label, m.text, m.sent_at, m.rowid AS position ' +
      'FROM artifact_chat_deliveries d JOIN artifact_chat_messages m ON m.id = d.message_id ' +
      'LEFT JOIN artifact_chat_members p ON p.artifact_id = m.artifact_id AND p.participant_id = m.sender_id ' +
      'WHERE m.artifact_id = ? AND d.recipient_id = ? AND d.ack_at IS NULL AND EXISTS (SELECT 1 FROM bound) ' +
      'ORDER BY m.sent_at, m.rowid LIMIT 50) ' +
      'SELECT pending.id, pending.thread_id, pending.reply_to, pending.sender_id, pending.sender_label, pending.text, pending.sent_at ' +
      'FROM bound LEFT JOIN pending ON 1 = 1 ORDER BY pending.sent_at, pending.position',
      [...bindingParams, artifactId, actor],
    );
    if (!rows.length) throw notGranted();
    // A final binding check fences changes up to this query, not after it.
    if (!await driver.get<{ ok: number }>('SELECT 1 AS ok WHERE EXISTS (' + active + ')', bindingParams)) throw notGranted();
    const deliveries = rows.filter((row): row is ChatRow => row.id !== null);
    const images = await chatImagesOf(driver, artifactId, deliveries.map((row) => row.id));
    const marks = await chatMarksOf(driver, deliveries.map((row) => row.id));
    return { deliveries: deliveries.map((row) => ({ ...row, ...(images.has(row.id) ? { images: images.get(row.id) } : {}), ...marks.get(row.id) })) };
  }
  if (args.action === 'ack') {
    if (typeof args.message_id !== 'string' || args.message_id.length > 96) throw invalid('Choose a valid message ID.');
    const { changes } = await driver.run(
      'UPDATE artifact_chat_deliveries SET ack_at = COALESCE(ack_at, ?) WHERE recipient_id = ? AND message_id = ? ' +
      'AND EXISTS (SELECT 1 FROM artifact_chat_messages m WHERE m.id = message_id AND m.artifact_id = ?) ' +
      'AND EXISTS (SELECT 1 FROM artifact_chat_members m WHERE m.artifact_id = ? AND m.participant_id = artifact_chat_deliveries.recipient_id AND ' + ACTIVE_CHAT_MEMBER + ')',
      [now().toISOString(), actor, args.message_id, artifactId, artifactId],
    );
    if (!changes) throw notVisible();
    return { acknowledged: args.message_id };
  }
  if (args.action === 'upload_image') return { image: await uploadChatImage(driver, artifactId, actor, args, now) };
  if (args.action === 'image') return { image: await readChatImage(driver, artifactId, actor, args.image_id) };
  if (args.action === 'drop_image') { await dropChatImage(driver, artifactId, actor, args.image_id); return { dropped: args.image_id }; }
  if (args.action === 'react') return reactToChatMessage(driver, artifactId, actor, args, now);
  if (args.action === 'edit') return editChatMessage(driver, artifactId, actor, args, now);
  if (args.action === 'delete') return deleteChatMessage(driver, artifactId, actor, args, now);
  if (args.action === 'pin') return pinChatMessage(driver, artifactId, actor, args, now);
  if (args.action !== 'send') throw invalid('Choose participants, send, pending, ack, history, upload_image, image, drop_image, react, edit, delete or pin.');
  if (typeof args.request_id !== 'string' || !/^[a-z0-9_-]{8,96}$/i.test(args.request_id)) throw invalid('Supply a stable request_id.');
  if (!Array.isArray(args.to) || args.to.some((v) => typeof v !== 'string')) throw invalid('Select one or more recipients.');
  const selected = resolveChatRecipients(roster, actor, args.to as string[]);
  if (!selected.ok) throw invalid('The selected recipients are not valid: ' + selected.reason + '.');
  const images = chatImageIds(args.images);
  // A message of images alone needs no words.
  const text = images.length && (typeof args.text !== 'string' || !args.text.trim()) ? '' : askRequestText(args.text);
  await assertSendableChatImages(driver, artifactId, actor, images, args.request_id);
  const id = randomId('chatmsg', 12);
  let thread = id;
  let parent: string | null = null;
  if (args.reply_to !== undefined) {
    if (typeof args.reply_to !== 'string' || args.reply_to.length > 96) throw invalid('Choose a valid parent message.');
    const previous = await driver.get<ChatRow>(
      'SELECT m.id, m.thread_id, m.sender_id FROM artifact_chat_messages m WHERE m.artifact_id = ? AND m.id = ? ' +
      'AND (m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?))',
      [artifactId, args.reply_to, actor, actor],
    );
    if (!previous) throw notVisible();
    const members = await driver.all<{ recipient_id: string }>('SELECT recipient_id FROM artifact_chat_deliveries WHERE message_id = ?', [previous.id]);
    const allowed = new Set([previous.sender_id, ...members.map((m) => m.recipient_id)]);
    if (selected.ids.some((recipient) => !allowed.has(recipient))) throw invalid('A reply cannot add an uninvited participant.');
    parent = previous.id;
    thread = previous.thread_id;
  }
  const fingerprint = JSON.stringify(images.length ? [text, parent, [...selected.ids].sort(), images] : [text, parent, [...selected.ids].sort()]);
  // Roster resolution precedes this await. Recheck every binding in the same SQL statement as the message insert.
  const bindings = [...new Set([actor, ...selected.ids])];
  const sentAt = now();
  // Only when the site wakes agents and the owner chose one of these recipients: otherwise the batch is as before.
  const wakes = !!wake && roster.some((p) => p.wake !== null && p.clientId !== '' && selected.ids.includes(p.id));
  const imageGuard = sendableChatImagesGuard(artifactId, actor, images);
  await driver.batch([
    {
      sql: 'INSERT INTO artifact_chat_messages (id, artifact_id, thread_id, reply_to, sender_id, request_id, payload, text, sent_at) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM artifact_chat_members m WHERE m.artifact_id = ? ' +
        'AND m.participant_id IN (' + bindings.map(() => '?').join(', ') + ') AND ' + ACTIVE_CHAT_MEMBER + ') = ?' +
        (imageGuard ? ' AND ' + imageGuard.sql : '') +
        ' ON CONFLICT (artifact_id, sender_id, request_id) DO NOTHING',
      params: [id, artifactId, thread, parent, actor, args.request_id, fingerprint, text, sentAt.toISOString(), artifactId, ...bindings, bindings.length, ...(imageGuard ? imageGuard.params : [])],
    },
    ...selected.ids.map((recipient) => ({
      sql: 'INSERT INTO artifact_chat_deliveries (message_id, recipient_id) SELECT id, ? FROM artifact_chat_messages WHERE id = ?',
      params: [recipient, id],
    })),
    ...attachChatImages(artifactId, actor, images, id),
    // Same batch as the message: a wake exists exactly when its message was stored by this call (none on a replay).
    ...(wakes ? [queueChatWakes(artifactId, id, sentAt.getTime())] : []),
  ]);
  const row = await driver.get<{ id: string; thread_id: string; payload: string }>(
    'SELECT id, thread_id, payload FROM artifact_chat_messages WHERE artifact_id = ? AND sender_id = ? AND request_id = ?',
    [artifactId, actor, args.request_id],
  );
  if (!row) {
    if (images.length) await assertSendableChatImages(driver, artifactId, actor, images, args.request_id);
    throw httpError('not_granted', 'The chat roster changed before sending.', { status: 403 });
  }
  if (row.payload !== fingerprint) throw httpError('conflict', 'That request_id was already used for different content.', { status: 409 });
  if (wakes && row.id === id) wake.queued();
  return { id: row.id, thread_id: row.thread_id, status: 'stored', replayed: row.id !== id };
}

/**
 * Lives here, not in chat-wake.ts, so this module does not import the sender (and the webhook code behind it).
 * The statement `send` adds to its batch: a wake for each recipient of message `id` that the owner lets be woken.
 */
export function queueChatWakes(artifactId: string, messageId: string, at: number): { sql: string; params: Array<string | number> } {
  return {
    sql: 'INSERT INTO artifact_chat_wakes (message_id, recipient_id, artifact_id, provider, state, attempts, due_at, queued_at) ' +
      "SELECT d.message_id, d.recipient_id, ?, m.wake, 'queued', 0, ?, ? FROM artifact_chat_deliveries d " +
      'JOIN artifact_chat_members m ON m.artifact_id = ? AND m.participant_id = d.recipient_id ' +
      "WHERE d.message_id = ? AND m.wake IS NOT NULL AND m.client_id <> '' ON CONFLICT (message_id, recipient_id) DO NOTHING",
    params: [artifactId, at, at, artifactId, messageId],
  };
}
