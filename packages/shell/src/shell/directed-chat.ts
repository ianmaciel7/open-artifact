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
  return text.slice(0, cursor).match(/^\s*(?:@[a-z][a-z0-9_-]*[ \t]+)*@([a-z0-9_-]*)$/i)?.[1] ?? null;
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
