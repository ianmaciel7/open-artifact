/**
 * The Chat pane's draft, apart from the pane: what is typed and not sent yet, what it answers, the request that keeps a
 * retry from being written twice, and whether it is on its way. The Dev panel closes the pane without a word
 * (bridge.ts), so on a page that has that panel the draft outlives the pane: opened again, the pane takes up the same
 * draft, still on its way if it is, and what was sent leaves it whether or not the pane was there to hear so.
 * Elsewhere closing the pane drops it; a send that ends later then changes nothing anyone sees.
 */

import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ChatMessage } from './directed-chat.ts';

export interface AskDraft {
  /** The artifact it is for. */
  id: string;
  text: string;
  /** The directed message it answers. */
  replyTo: ChatMessage | null;
  /** The artifact directed chat was last offered for (see `holdsDirectedDrafts`). */
  offeredFor: string | null;
  /** The directed send last tried and not confirmed: the same one tried again has the same key. */
  request: { signature: string; key: string } | null;
  /** On its way, or being handed over: nothing else is sent meanwhile. */
  busy: boolean;
  /** What the pane says of the last directed send, and of the last handing over. */
  note: string;
  handing: string;
}

export type AskDraftStore = StoreApi<AskDraft>;

let kept: AskDraftStore | null = null;

/** The draft a pane that opens on `id` starts with: the one kept for it, or a new one. */
export function takeDraft(id: string): AskDraftStore {
  if (kept?.getState().id === id) return kept;
  return createStore<AskDraft>(() => ({ id, text: '', replyTo: null, offeredFor: null, request: null, busy: false, note: '', handing: '' }));
}

/** The pane closed: `draft` is kept for the next one (`keeps`), or nothing is. */
export function leaveDraft(draft: AskDraftStore, keeps: boolean): void {
  kept = keeps ? draft : null;
}

/** The pane shows another artifact now: the text stays, and what belonged to the other one goes. */
export function moveDraft(draft: AskDraftStore, id: string): void {
  if (draft.getState().id !== id) draft.setState({ id, replyTo: null, offeredFor: null, request: null, note: '' });
}

/** The key of a directed send: the last one's while it is the same send, so trying again is not a second message. */
export function requestKey(draft: AskDraftStore, signature: string): string {
  const last = draft.getState().request;
  if (last?.signature === signature) return last.key;
  const key = crypto.randomUUID();
  draft.setState({ request: { signature, key } });
  return key;
}

/** It was sent, or went with the artifact: nothing of it is left to send again. */
export function clearDraft(draft: AskDraftStore): void {
  draft.setState({ text: '', replyTo: null, request: null });
}
