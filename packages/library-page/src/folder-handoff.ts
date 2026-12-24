/**
 * What a folder's page shows of its references and handoff checkpoint (this computer's library; a site's folders have
 * neither): the references grouped by role, each with its state; the checkpoint with its next test, decisions, open
 * questions and sources, each saying whether it changed since; and the summary to copy, which is the protocol's
 * `folderHandoffText`, the very text `open-artifacts folder handoff` prints. Read only: nothing here writes the folder.
 * No DOM or React, so the tests run it in Node.
 */
import { FOLDER_REF_ROLES, folderHandoffText, type FolderCheckpointSourceView, type FolderCheckpointView, type FolderRefRole, type FolderRefView } from '@openartifactsai/protocol';
import type { Translate } from './i18n.ts';
import type { PageFolder } from './library/routes.ts';

/** The references of one role, in the person's order. */
export interface HandoffRefGroup {
  role: FolderRefRole;
  refs: FolderRefView[];
}

/** The section's data: none of it is there when the folder has neither references nor a checkpoint. */
export interface FolderHandoffView {
  /** By role, in {@link FOLDER_REF_ROLES} order; a role with no reference is left out. */
  refs: HandoffRefGroup[];
  checkpoint: FolderCheckpointView | null;
  /** The handoff summary to copy, when there is a checkpoint. */
  summary: string | null;
}

const isRole = (role: string): role is FolderRefRole => (FOLDER_REF_ROLES as readonly string[]).includes(role);

/** The section for a folder, or `null` when it has nothing to show (no reference and no checkpoint). */
export function folderHandoffView(folder: PageFolder): FolderHandoffView | null {
  const list = folder.refs ?? [];
  const checkpoint = folder.checkpoint ?? null;
  if (!list.length && !checkpoint) return null;
  const byRole = new Map<FolderRefRole, FolderRefView[]>();
  for (const ref of list) {
    const role = isRole(ref.role) ? ref.role : 'reference';
    const group = byRole.get(role);
    if (group) group.push(ref);
    else byRole.set(role, [ref]);
  }
  return {
    refs: FOLDER_REF_ROLES.filter((role) => byRole.has(role)).map((role) => ({ role, refs: byRole.get(role)! })),
    checkpoint,
    summary: checkpoint ? folderHandoffText(folder) : null,
  };
}

/** What a reference or a source is called: its title while it is available, otherwise its id only. */
export function refLabel(ref: Pick<FolderRefView, 'artifact' | 'state' | 'title'>): string {
  return ref.state === 'available' && ref.title ? ref.title : ref.artifact;
}

/** A role in the page's words. */
export function roleWord(role: FolderRefRole, t: Translate): string {
  return t(`fh.role.${isRole(role) ? role : 'reference'}`);
}

/** A reference's state in the page's words; nothing for an available one. */
export function stateWord(state: FolderRefView['state'], t: Translate): string | null {
  return state === 'trashed' ? t('fh.state.trashed') : state === 'missing' ? t('fh.state.missing') : null;
}

/**
 * What a checkpoint source says beside its name: its role (or that it is no longer a reference), then whether it
 * changed since the checkpoint was recorded, or, for one that is not available, where it is and that it is not.
 */
export function handoffSourceWords(source: FolderCheckpointSourceView, t: Translate): string[] {
  const role = source.role ? roleWord(source.role, t) : t('fh.notRef');
  const state = stateWord(source.state, t);
  if (state) return [role, state, t('fh.unavailable')];
  return [role, t(`fh.since.${source.sinceCheckpoint === 'changed' || source.sinceCheckpoint === 'unchanged' ? source.sinceCheckpoint : 'unknown'}`)];
}
