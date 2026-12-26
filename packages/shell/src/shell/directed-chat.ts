import { resolveChatRecipients } from '@openartifactsai/protocol';
export const directedChatPath = '/api/open-artifacts.artifacts.chat';
/** `person`: a person's row, not an agent's. */
export type ChatPerson = { id: string; alias: string; label: string; person?: boolean };
export type ChatRoster = { self: string; participants: ChatPerson[] };
export type ChatMessage = {
  id: string; thread_id: string; reply_to: string | null; sender_id: string; sender_label?: string | null; text: string; sent_at: string;
  receipts: Array<{ recipient_id: string; ack_at: string | null }>;
  images?: Array<{ id: string; type: string; bytes: number; width: number | null; height: number | null }>;
  reactions?: Array<{ emoji: string; by: string[] }>;
  edited_at?: string;
  deleted_at?: string;
  pinned_at?: string;
  pinned_by?: string;
};
export class DirectedChatError extends Error {
  readonly status: number;
  constructor(status: number) { super('Directed chat request failed (' + status + ').'); this.status = status; }
}
export async function chatRequest<T>(id: string, action: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  // An image upload is the one large body: the host takes it at its own address.
  const url = action === 'upload_image' ? directedChatPath + '?upload=image&id=' + encodeURIComponent(id) : directedChatPath;
  const response = await fetch(url, {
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
/**
 * What Enter does in the draft: `pick` the first suggestion, `send` the draft, `ignore` the key, or null to leave the
 * key to the field (another key, Shift+Enter's line break, an IME's composing Enter).
 */
export function draftEnterAction(event: { key: string; shiftKey: boolean; repeat: boolean; composing: boolean }, suggesting: boolean): 'pick' | 'send' | 'ignore' | null {
  if (event.key !== 'Enter' || event.shiftKey || event.composing) return null;
  // A key held down repeats: the press that picked a mention would otherwise send the draft a moment later.
  if (event.repeat) return 'ignore';
  return suggesting ? 'pick' : 'send';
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
/** Whose copy of a directed message is marked as received, and whose is not yet, by the name the roster shows. */
export function receiptNames(message: ChatMessage, roster: ChatRoster): { got: string[]; waiting: string[] } {
  const got: string[] = [];
  const waiting: string[] = [];
  for (const receipt of message.receipts) {
    const person = roster.participants.find((p) => p.id === receipt.recipient_id);
    // Someone taken off the chat since: still counted, under the word the list uses for a sender it cannot name.
    (receipt.ack_at ? got : waiting).push(person ? person.alias : 'Participante');
  }
  return { got, waiting };
}
/** The line under one's own directed message: who has it and who has not yet. Empty for a message with no recipient. */
export function receiptLine(message: ChatMessage, roster: ChatRoster): string {
  const { got, waiting } = receiptNames(message, roster);
  return [got.length ? 'Recebida por ' + got.join(', ') : '', waiting.length ? 'Aguardando ' + waiting.join(', ') : ''].filter(Boolean).join(' · ');
}
/** The directed messages sent to `self` that it has not marked as received. */
export function unreceivedIds(chat: readonly ChatMessage[], self: string): string[] {
  return chat.filter((m) => m.sender_id !== self && m.receipts.some((r) => r.recipient_id === self && !r.ack_at)).map((m) => m.id);
}
/** One entry of the pane's single conversation: a request to the owner's agent (with its place in `sent`), or a directed message. */
export type ChatEntry<A> = { kind: 'ask'; ask: A; index: number } | { kind: 'directed'; message: ChatMessage };
/**
 * The requests sent to the agent and the directed messages as one conversation, oldest first. Entries with the same
 * time, or a time that cannot be read, keep the order they came in (requests before directed messages).
 */
export function chatTimeline<A extends { at: string }>(sent: readonly A[], chat: readonly ChatMessage[]): ChatEntry<A>[] {
  const entries: Array<{ entry: ChatEntry<A>; at: number; order: number }> = [];
  sent.forEach((ask, index) => entries.push({ entry: { kind: 'ask', ask, index }, at: Date.parse(ask.at), order: entries.length }));
  chat.forEach((message) => entries.push({ entry: { kind: 'directed', message }, at: Date.parse(message.sent_at), order: entries.length }));
  // An unreadable time sorts where the entry before it stands, so it never jumps to an end of the list.
  let last = -Infinity;
  for (const item of entries.slice(0, sent.length)) { if (Number.isFinite(item.at)) last = item.at; else item.at = last; }
  last = -Infinity;
  for (const item of entries.slice(sent.length)) { if (Number.isFinite(item.at)) last = item.at; else item.at = last; }
  return entries.sort((a, b) => a.at - b.at || a.order - b.order).map((item) => item.entry);
}
/** The start of a message, for the line that says what a reply answers. */
export function excerpt(text: string, max = 60): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}
/** The one-line preview shown above a reply. */
export function replyPreview(parent: Pick<ChatMessage, 'text' | 'deleted_at'>): string {
  return parent.deleted_at ? 'Mensagem apagada' : excerpt(parent.text) || 'Imagem';
}

/** The local day a message belongs to, for the dividers of the conversation. */
export function dayKey(at: string | number): string {
  const d = new Date(at);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}
/** The divider over a day's first message: "Hoje", "Ontem", or the date. */
export function dayLabel(at: string | number, now: Date = new Date()): string {
  const key = dayKey(at);
  if (key === dayKey(now.getTime())) return 'Hoje';
  if (key === dayKey(now.getTime() - 864e5)) return 'Ontem';
  return new Date(at).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(new Date(at).getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
/** The hour beside a sender's name. */
export function clockTime(at: string | number): string {
  return new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
/** Whether a message continues the one before it (same sender, same day, within five minutes), so it needs no second header. */
export function continuesRun(before: ChatMessage | undefined, message: ChatMessage): boolean {
  if (!before || before.sender_id !== message.sender_id || message.reply_to) return false;
  const gap = new Date(message.sent_at).getTime() - new Date(before.sent_at).getTime();
  return gap >= 0 && gap < 5 * 60_000 && dayKey(before.sent_at) === dayKey(message.sent_at);
}

/** The address parameter that names one message of the chat: a link with it opens the chat on that message. */
export const CHAT_LINK_PARAM = 'chat';

/** The page's address with one message named, whatever else the address carries (the fragment stays). */
export function chatMessageLink(href: string, messageId: string): string {
  const url = new URL(href);
  url.searchParams.set(CHAT_LINK_PARAM, messageId);
  return url.toString();
}

/** The message an address names, if it names one. */
export function linkedChatMessage(href: string): string | null {
  const id = new URL(href).searchParams.get(CHAT_LINK_PARAM);
  return id && /^[A-Za-z0-9_-]{1,96}$/.test(id) ? id : null;
}

/** Pinned messages, the most recently pinned first. */
export function pinnedMessages(chat: readonly ChatMessage[]): ChatMessage[] {
  return chat.filter((m) => m.pinned_at && !m.deleted_at).sort((a, b) => (a.pinned_at! < b.pinned_at! ? 1 : -1));
}

/** The reactions offered first, as in the chat apps people know. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '✅'] as const;

/** Who reacted with one emoji, for its label: "Você, Claude". */
export function reactionNames(by: readonly string[], roster: ChatRoster): string {
  return by.map((id) => (id === roster.self ? 'Você' : roster.participants.find((p) => p.id === id)?.label ?? 'Alguém')).join(', ');
}

/** The text when it is one emoji and nothing else (the host checks the same), else null. */
export function oneEmoji(text: string): string | null {
  const value = text.trim();
  return value.length <= 32 && /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f]*$/u.test(value) ? value : null;
}
