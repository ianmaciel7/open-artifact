import { resolveChatRecipients } from '@openartifactsai/protocol';
export const directedChatPath = '/api/open-artifacts.artifacts.chat';
export type ChatPerson = { id: string; alias: string; label: string };
export type ChatRoster = { self: string; participants: ChatPerson[] };
export type ChatMessage = {
  id: string; thread_id: string; reply_to: string | null; sender_id: string; sender_label?: string | null; text: string; sent_at: string;
  receipts: Array<{ recipient_id: string; ack_at: string | null }>;
};
export class DirectedChatError extends Error {
  readonly status: number;
  constructor(status: number) { super('Directed chat request failed (' + status + ').'); this.status = status; }
}
export async function chatRequest<T>(id: string, action: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(directedChatPath, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...args, id, action }), ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new DirectedChatError(response.status);
  return response.json() as Promise<T>;
}
export function mentionPrefix(text: string, cursor: number): string | null {
  return text.slice(0, cursor).match(/^\s*(?:@[a-z][a-z0-9_-]*[,.:;!?]?\s+)*@([a-z0-9_-]*)$/i)?.[1] ?? null;
}
/** Replaces the whole alias at the caret, not just the part to its left. Existing separators and the body stay as written. */
export function applyChatMention(text: string, cursor: number, alias: string): { text: string; caret: number } | null {
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length || !/^[a-z][a-z0-9_-]{0,31}$/i.test(alias)) return null;
  const prefix = mentionPrefix(text, cursor);
  if (prefix === null) return null;
  const start = cursor - prefix.length - 1;
  const suffix = text.slice(cursor).match(/^[a-z0-9_-]*/i)![0];
  const rest = text.slice(cursor + suffix.length);
  // The address parser accepts a separator or one punctuation mark before whitespace/end. Do not turn a malformed
  // adjacent address into a new recipient merely by picking this alias.
  if (rest && !/^(?:\s|[,.:;!?](?:\s|$))/.test(rest)) return null;
  const word = '@' + alias;
  const separator = rest === '' ? ' ' : '';
  const after = separator + rest;
  const boundary = after.match(/^[,.:;!?]?\s?/)![0].length;
  return { text: text.slice(0, start) + word + after, caret: start + word.length + boundary };
}
/** Where an arrow key moves from suggestion `current` of `total`: an option's index, -1 for the text field, or null for any other key. */
export function nextMentionFocus(key: string, current: number, total: number): number | null {
  if (key === 'ArrowDown') return Math.min(current + 1, total - 1);
  if (key === 'ArrowUp') return current - 1;
  return null;
}
/** Only a leading address list routes delivery. Mentions quoted in the body are ordinary text. */
export function mentionedRecipients(text: string, roster: ChatRoster | null): string[] | null {
  const tokens = text.trimStart().split(/\s+/);
  const aliases: string[] = [];
  for (const token of tokens) {
    if (!token.startsWith('@')) break;
    const match = token.match(/^@([a-z][a-z0-9_-]{0,31})[,.:;!?]?$/i);
    if (!match?.[1]) return null;
    aliases.push(match[1]);
  }
  if (!aliases.length) return [];
  if (!roster) return null;
  const result = resolveChatRecipients(roster.participants, roster.self, aliases);
  if (!result.ok) return null;
  const ids = new Set(result.ids);
  return roster.participants.filter((p) => ids.has(p.id)).map((p) => p.alias);
}
/** A valid @alias proposed from a connection's visible name; the owner may still edit it. */
export function defaultAlias(label: string): string {
  const base = label.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/gi, '').replace(/^[^a-z]+/i, '').slice(0, 32);
  return base;
}
/**
 * Where the Ask box's draft goes. `destinations`: the aliases to send to, or null when the draft is addressed but cannot
 * go (an unknown alias, or directed chat no longer available); `directed` false sends it as an ordinary Ask.
 * `held`: this pane offered directed chat for the artifact (see `holdsDirectedDrafts`). Once it has, an addressed draft
 * or a reply stays directed after the role or the host takes directed chat away, so it never falls back to the owner's
 * agent.
 */
export function directedRoute(
  text: string,
  roster: ChatRoster | null,
  { available, held, replying }: { available: boolean; held: boolean; replying: boolean },
): { directed: boolean; destinations: string[] | null } {
  if (available) {
    const destinations = mentionedRecipients(text, roster);
    return { directed: replying || destinations === null || destinations.length > 0, destinations };
  }
  if (held && (replying || mentionedRecipients(text, null) === null)) return { directed: true, destinations: null };
  return { directed: false, destinations: [] };
}
/**
 * Whether the pane holds an addressed draft back for `artifactId`: from the moment directed chat is offered for it, not
 * only once its roster answers, so a role lost while `participants` is still loading, or after it was refused, cannot
 * turn an @-addressed draft into an ordinary Ask. `offeredFor` is the artifact the pane last offered directed chat for.
 */
export function holdsDirectedDrafts(offeredFor: string | null, artifactId: string, available: boolean): boolean {
  return available || offeredFor === artifactId;
}
/** Directed history, receipts and replies show only while directed chat is available and the roster is loaded. */
export function showsDirectedChat(available: boolean, roster: ChatRoster | null): roster is ChatRoster {
  return available && roster !== null;
}
