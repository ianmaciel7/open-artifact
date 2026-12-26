/**
 * A folder's handoff checkpoint as the summary a next collaborator is given (`folders.ts` has the checkpoint itself):
 * the text `open-artifacts folder handoff` prints and the library page's Copy handoff summary copies, so both give the
 * same words.
 *
 * Platform neutral: no Node or DOM APIs.
 */

import type { FolderCheckpointSourceView, FolderView } from './folders.ts';

/** Keep text supplied by the owner inside the field it belongs to; line breaks don't start new summary sections. */
const continuation = (text: string, indent: string): string => text.replace(/\r\n|[\n\r\u2028\u2029]/g, '\n' + indent);

/** One checkpoint source as text: one that is not available shows by id only, and says it is not. */
function sourceLine(source: FolderCheckpointSourceView, at: number): string {
  const role = source.role ? `, ${source.role}` : ', no longer a reference';
  const since = source.sinceCheckpoint === 'changed' ? ', changed since this checkpoint was recorded' : source.sinceCheckpoint === 'unchanged' ? ', unchanged since this checkpoint was recorded' : ', not known whether it changed since';
  if (source.state === 'available') return `  ${at}. ${continuation(source.title ?? source.artifact, '     ')} (${source.artifact})${role}${since}`;
  return `  ${at}. ${source.artifact}${role}: ${source.state === 'trashed' ? 'in the trash' : 'no longer in the library'}, not available`;
}

/**
 * A folder's checkpoint as the summary a next collaborator is given, to copy or open explicitly: the next test, the
 * decisions and open questions, the sources to open as they are now, and what it cannot know. It never says that a
 * source was read.
 */
export function folderHandoffText(view: Pick<FolderView, 'id' | 'name' | 'checkpoint'>): string {
  const c = view.checkpoint;
  if (!c) return `No checkpoint is recorded for ${view.name} (${view.id}): open-artifacts folder checkpoint ${view.id} --next <text>.`;
  const list = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((item) => `  - ${continuation(item, '    ')}`)] : [`${title}: none recorded.`]);
  return [
    `Handoff for ${view.name} (${view.id}), recorded ${c.at}.`,
    `Next test: ${continuation(c.next, '  ')}`,
    ...list('Decisions', c.decisions),
    ...list('Open questions', c.questions),
    ...(c.sources.length ? ['Open these as they are now (no revision is pinned):', ...c.sources.map((s, i) => sourceLine(s, i + 1))] : ['Sources: none selected.']),
    'Unknown: whether anyone has opened or read these sources, and what changed in a source marked changed (unchanged means the same file paths, sizes and modification times, not that what they hold was compared); it records only what was written here.',
  ].join('\n');
}
