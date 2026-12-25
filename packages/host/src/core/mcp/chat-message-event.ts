/** Private candidate for #503: project one committed directed-chat delivery into a content-free MCP notice.
 * This module does not enqueue, subscribe, POST, ACK, or grant access. The caller must load the durable
 * delivery and current binding/ACL from the authorized host, and revalidate at the outbound attempt.
 */
import { ARTIFACT_ID, artifactUrl, type McpEventOccurrence, type McpEventType } from '@openartifactsai/protocol';
import { sha256Hex } from '../crypto.ts';

export const CHAT_MESSAGE_EVENT = 'artifact.chat_message';
const MESSAGE_ID = /^chatmsg_[A-Za-z0-9_-]{16}$/;
const GRANT_ID = /^agt_[A-Za-z0-9_-]{22}$/;

export const CHAT_MESSAGE_EVENT_TYPE: McpEventType = {
  name: CHAT_MESSAGE_EVENT,
  description: 'A new directed chat message is waiting for your approved connection. Read it with ArtifactChat pending.',
  delivery: ['webhook'],
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  payloadSchema: {
    type: 'object', additionalProperties: false, required: ['url', 'message_id'],
    properties: {
      url: { type: 'string', pattern: '^open-artifacts://artifact/' + ARTIFACT_ID.source.slice(1) },
      message_id: { type: 'string', pattern: MESSAGE_ID.source },
    },
  },
};

/** Non-secret identifiers from the durable delivery, not an alias or a client-supplied destination. */
export interface ChatNoticeAddress {
  artifactId: string;
  participantId: string;
  grantId: string;
  userId: string;
  clientId: string;
}
export interface CommittedChatNotice extends ChatNoticeAddress {
  messageId: string;
  senderId: string;
  sentAt: string;
  ackAt: string | null;
}
export interface CurrentChatNoticeBinding extends ChatNoticeAddress {
  /** The host established active membership/grant, current user/client and artifact comments access. */
  mayReceive: boolean;
}
export interface ChatNoticeSubscription {
  name: string;
  grantId: string;
  userId: string;
  clientId: string;
  active: boolean;
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const validIso = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
};

/** Deterministic projection of a committed, unacknowledged delivery for one currently authorized subscriber.
 * The returned eventId is also the proposed Standard Webhooks webhook-id, not a delivery attempt ID.
 * It is not an authorization token. A retry may reproduce this occurrence; a transactional queue must deduplicate
 * the tuple before posting. Acknowledging chat remains a separate operation, and never emits a notice.
 */
export async function chatMessageOccurrence(
  delivery: CommittedChatNotice, subscription: ChatNoticeSubscription,
  current: readonly CurrentChatNoticeBinding[],
): Promise<McpEventOccurrence | null> {
  if (!identifier(delivery.artifactId) || !ARTIFACT_ID.test(delivery.artifactId) ||
      !identifier(delivery.messageId) || !MESSAGE_ID.test(delivery.messageId) ||
      !identifier(delivery.grantId) || !GRANT_ID.test(delivery.grantId) ||
      !identifier(delivery.participantId) || !identifier(delivery.senderId) ||
      !identifier(delivery.userId) || !identifier(delivery.clientId) ||
      delivery.senderId === delivery.participantId || delivery.ackAt !== null || !validIso(delivery.sentAt)) return null;
  if (subscription.name !== CHAT_MESSAGE_EVENT || subscription.active !== true ||
      subscription.grantId !== delivery.grantId || subscription.userId !== delivery.userId ||
      subscription.clientId !== delivery.clientId) return null;
  // A participant or grant that names two rows in the same artifact is ambiguous. Do not pick either.
  const matches = current.filter(row => row.artifactId === delivery.artifactId &&
    (row.participantId === delivery.participantId || row.grantId === delivery.grantId));
  if (matches.length !== 1) return null;
  const binding = matches[0]!;
  if (binding.mayReceive !== true || binding.participantId !== delivery.participantId ||
      binding.grantId !== delivery.grantId || binding.userId !== delivery.userId ||
      binding.clientId !== delivery.clientId) return null;
  const key = JSON.stringify([CHAT_MESSAGE_EVENT, delivery.artifactId, delivery.messageId, delivery.grantId]);
  return {
    eventId: 'chat_evt_' + await sha256Hex(key),
    name: CHAT_MESSAGE_EVENT,
    timestamp: delivery.sentAt,
    data: { url: artifactUrl(delivery.artifactId), message_id: delivery.messageId },
  };
}
