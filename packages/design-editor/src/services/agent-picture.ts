/**
 * Pictures for the agent: where the server runs no browser (a hosted site), its `snapshot` of one artboard is drawn by
 * a page the owner or an editor has open. The server asks one page (`boardPicture`); this draws the artboard as an
 * export does and sends the PNG back, or says why it could not. Nothing on the page changes.
 */

import { boardPicture } from './export.ts';
import { session } from './session.ts';

/** Starts answering picture requests, one at a time. Does nothing where the host does not ask this page. */
export function startAgentPictures(): () => void {
  const pictures = session().artifact.boardPictures;
  if (!pictures) return () => {};
  let queue: Promise<void> = Promise.resolve();
  return pictures.onRequest(({ n, board }) => {
    queue = queue.then(async () => {
      try {
        await pictures.answer(n, await boardPicture(board));
      } catch (error) {
        // The agent hears why; a failed answer (it stopped waiting) is nothing to tell the person.
        await pictures.answer(n, { error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
      }
    });
  });
}
