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

function sameRecipients(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/**
 * Reading pending messages never consumes them; reconnect can replay unacknowledged IDs.
 * A batch may hold several copies of one message ID (a cached read merged with a fresh one). They count as one
 * message: a receipt on any copy holds for all, since an acknowledgement is never undone, and copies that disagree
 * on the thread or the recipients deliver nothing, rather than letting whichever copy came first decide.
 * Each message is returned once, as its first copy, in the order first seen.
 */
export function pendingChatDeliveries<T extends DirectedChatDelivery>(
  records: readonly T[],
  threadId: string,
  recipientId: string,
): readonly T[] {
  const copies = new Map<string, T[]>();
  for (const record of records) {
    const group = copies.get(record.id);
    if (group) group.push(record);
    else copies.set(record.id, [record]);
  }
  const pending: T[] = [];
  for (const [id, group] of copies) {
    const first = group[0]!;
    if (group.some((r) => r.threadId !== first.threadId || !sameRecipients(r.recipientIds, first.recipientIds))) continue;
    const merged: DirectedChatDelivery = {
      id, threadId: first.threadId, recipientIds: first.recipientIds,
      acknowledgedIds: group.flatMap((r) => r.acknowledgedIds),
    };
    if (decideChatReceipt(merged, threadId, recipientId) === 'acknowledge') pending.push(first);
  }
  return pending;
}
