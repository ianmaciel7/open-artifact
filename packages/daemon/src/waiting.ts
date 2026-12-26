/**
 * What waits for an agent on this computer: the local half of the protocol's `waiting.ts`.
 *
 * Every agent here works for the same person, so what separates them is whose artifact it is: comments go to the
 * session that owns it. An agent is given what waits in the artifacts that are its own, and in those of its project
 * that are left for it (nobody's, or whose session is known to be gone: `Ownership.leftFor`). What waits in another
 * session's artifacts is that session's.
 *
 * It reads the artifact's own files (`comments.json`, `db/`): no type server is started, no page opened, nothing
 * written.
 */

import { artifactUrl, commentWaiting, FRAME_DEV_CAPABILITY, DEV_NOTES_COLLECTION, DEV_QUESTIONS_COLLECTION, noteWaiting, questionWaiting, type ArtifactRecord, type WaitingEntry } from '@openartifactsai/protocol';
import { agentView, CommentStore } from '@openartifactsai/server-sdk/comments';
import { DbStore } from '@openartifactsai/server-sdk/db';

/** How many artifacts one `waiting` call looks into; `next_cursor` goes on from there. */
export const WAITING_ARTIFACTS = 200;

/** What waits inside one artifact whose files are at `root`. */
export function waitingIn(record: ArtifactRecord, root: string): WaitingEntry[] {
  const place = { url: artifactUrl(record.id), title: record.title };
  const comments = new CommentStore(root).threads().flatMap((thread): WaitingEntry[] => {
    const item = commentWaiting(agentView(thread));
    return item ? [{ kind: 'comment', waits_for: 'you', ...place, ...item }] : [];
  });
  // Only where the panel is on: elsewhere a collection of that name is the page's own data.
  if (record.type !== 'page' || !record.capabilities?.[FRAME_DEV_CAPABILITY]) return comments;
  const db = new DbStore(root);
  const notes = db.listCollection(DEV_NOTES_COLLECTION).flatMap(({ id, data }): WaitingEntry[] => {
    const item = noteWaiting(`${DEV_NOTES_COLLECTION}/${id}`, data);
    return item ? [{ kind: 'note', waits_for: 'you', ...place, ...item }] : [];
  });
  const questions = db.listCollection(DEV_QUESTIONS_COLLECTION).flatMap(({ id, data }): WaitingEntry[] => {
    const item = questionWaiting(`${DEV_QUESTIONS_COLLECTION}/${id}`, data);
    return item ? [{ kind: 'question', waits_for: 'your_user', ...place, ...item }] : [];
  });
  return [...comments, ...notes, ...questions];
}
