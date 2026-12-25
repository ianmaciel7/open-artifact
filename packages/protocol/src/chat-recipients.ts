/**
 * Addressing shared by the existing chat composer and its future directed-send
 * handler. The caller MUST supply the participants authorized for this chat;
 * this does not grant access, authenticate an agent, or wake a session.
 */
export interface ChatParticipant {
  readonly id: string;
  readonly alias: string;
  readonly label: string;
}

export type ChatRecipientResult =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly reason: 'empty' | 'unknown' | 'ambiguous' | 'self' | 'too-many' };

const aliasPattern = /^[a-z][a-z0-9_-]{0,31}$/i;
const maxRecipients = 16;

function aliasKey(raw: string): string {
  return raw.startsWith('@') ? raw.slice(1).toLowerCase() : raw.toLowerCase();
}

export function suggestChatRecipients(
  participants: readonly ChatParticipant[],
  senderId: string,
  prefix: string,
): readonly ChatParticipant[] {
  const raw = prefix.replace(/^@/, '');
  if (raw && !aliasPattern.test(raw)) return [];
  const matching = participants.filter((participant) =>
    participant.id !== senderId && aliasPattern.test(participant.alias) &&
    aliasKey(participant.alias).startsWith(raw.toLowerCase()) &&
    participants.filter((p) => aliasKey(p.alias) === aliasKey(participant.alias)).length === 1);
  return matching.slice(0, maxRecipients);
}

/**
 * Resolve the aliases explicitly selected/directed by the caller, never every
 * @ token in message text. An unknown or ambiguous member rejects the whole
 * send: it must not silently fall back to the Ask pane's current owner.
 */
export function resolveChatRecipients(
  participants: readonly ChatParticipant[],
  senderId: string,
  selectedAliases: readonly string[],
): ChatRecipientResult {
  if (!selectedAliases.length) return { ok: false, reason: 'empty' };
  if (selectedAliases.length > maxRecipients) return { ok: false, reason: 'too-many' };
  const ids = new Set<string>();
  for (const alias of selectedAliases) {
    const raw = alias.replace(/^@/, '');
    if (!aliasPattern.test(raw)) return { ok: false, reason: 'unknown' };
    const matches = participants.filter((p) =>
      aliasPattern.test(p.alias) && aliasKey(p.alias) === aliasKey(alias));
    if (!matches.length) return { ok: false, reason: 'unknown' };
    if (matches.length !== 1) return { ok: false, reason: 'ambiguous' };
    if (matches[0]!.id === senderId) return { ok: false, reason: 'self' };
    ids.add(matches[0]!.id);
  }
  return { ok: true, ids: [...ids] };
}
