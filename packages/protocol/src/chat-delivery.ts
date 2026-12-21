/** Receipt policy for records already loaded from the existing chat. */
export interface DirectedChatDelivery {
  readonly id: string;
  readonly threadId: string;
  readonly recipientIds: readonly string[];
  readonly acknowledgedIds: readonly string[];
}

export type ChatReceiptDecision = 'acknowledge' | 'already-acknowledged' | 'not-visible';

/**
 * An authenticated chat member may acknowledge only its own delivery.
 * The caller derives recipientId from the authenticated principal and commits
 * the receipt transactionally with its current conversation state.
 */
export function decideChatReceipt(
  record: DirectedChatDelivery | undefined,
  threadId: string,
  recipientId: string,
): ChatReceiptDecision {
  if (!record || record.threadId !== threadId || !record.recipientIds.includes(recipientId)) {
    return 'not-visible';
  }
  return record.acknowledgedIds.includes(recipientId) ? 'already-acknowledged' : 'acknowledge';
}

/** Reading pending messages never consumes them; reconnect can replay unacknowledged IDs. */
export function pendingChatDeliveries<T extends DirectedChatDelivery>(
  records: readonly T[],
  threadId: string,
  recipientId: string,
): readonly T[] {
  const seen = new Set<string>();
  return records.filter((r) => {
    if (decideChatReceipt(r, threadId, recipientId) !== 'acknowledge' || seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}
