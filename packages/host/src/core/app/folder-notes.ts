/**
 * The hand-off note of a library folder on the site (`folder-notes.ts` in the protocol): reading it, the kept ones, and
 * writing it, the same for the remote MCP (`ArtifactFolders`) and the Link (`folder.note`).
 *
 * Every read works the reader's role on the folder out again; only the folder's owner, and what works for them, writes.
 * The person, the app, whether it came from a computer, and the time come from the request's token and the site's clock, never from its body.
 */

import {
  FOLDER_ERRORS,
  FOLDER_NOTE_MAX,
  folderNote,
  folderNoteField,
  folderNotePointer,
  NO_FOLDER_NOTE,
  type FolderNote,
  type FolderNoteAnswer,
  type FolderNoteEntry,
} from '@openartifactsai/protocol';
import { checkFolderNoteOwner } from '../authz/folders.ts';
import type { FolderNoteRecord, FolderRow } from '../catalog/folders.ts';
import { httpError, type BaseCtx } from '../http.ts';
import type { AgentPrincipal, Principal } from '../types.ts';
import { folderRoleOf } from './folders.ts';

const noFolder = (): Error => httpError(FOLDER_ERRORS.notFound, 'No such folder, or it is not shared with you.', { status: 404 });

/** The person a principal acts for; null for a link's guest. */
const readerOf = (principal: Principal): string | null => (principal.kind === 'agent' ? principal.user.id : principal.kind === 'user' ? principal.id : null);

/** The names behind the notes' authors, as people see them (never an address). */
async function entriesOf(ctx: BaseCtx, records: readonly FolderNoteRecord[]): Promise<FolderNoteEntry[]> {
  const people = await ctx.catalog.getUsers(records.map((record) => record.authorUser));
  return records.map((record) => ({
    id: record.id,
    written_by: { id: record.authorUser, name: people.get(record.authorUser)?.name ?? '' },
    ...(record.agent ? { agent: record.agent } : {}),
    ...(record.via === 'link' ? { from_computer: true as const } : {}),
    written_at: record.writtenAt,
    ...(record.text === null ? { cleared: true as const } : { text: record.text }),
  }));
}

/** The note of a record as answers hold it; null for none, or one that was cleared. */
async function noteOf(ctx: BaseCtx, folder: FolderRow, record: FolderNoteRecord | undefined): Promise<FolderNote | null> {
  if (!record || record.text === null) return null;
  const [entry] = await entriesOf(ctx, [record]);
  return { ...entry!, folder: { id: folder.id, name: folder.name }, text: record.text };
}

/**
 * A folder's hand-off note as `principal` may read it: `{folder}` alone when it has none, `not_found` when they may not
 * open the folder. With `all`, the kept ones too, for its owner only.
 */
export async function readFolderNote(ctx: BaseCtx, principal: Principal, folderId: string, all = false): Promise<FolderNoteAnswer> {
  const { folder, role } = await folderRoleOf(ctx, principal, folderId);
  if (!folder || !role) throw noFolder();
  const reader = readerOf(principal);
  if (all) checkFolderNoteOwner(folder, role, reader ?? '');
  return {
    folder: { id: folder.id, name: folder.name },
    ...folderNoteField(await noteOf(ctx, folder, await ctx.catalog.getFolderNote(folder.id)), reader),
    ...(all ? { folder_notes: await entriesOf(ctx, await ctx.catalog.listFolderNotes(folder.id)) } : {}),
  };
}

/**
 * For an answer about an artifact in the folder: that it has a note, when `ArtifactFolders` lists the folder to this
 * agent. Else nothing: a site admin's agent, too, for which `ArtifactFolders` has only what is shared with that person.
 */
export async function folderNotePointerFor(ctx: BaseCtx, agent: AgentPrincipal, folderId: string | null | undefined): Promise<ReturnType<typeof folderNotePointer>> {
  const record = folderId ? await ctx.catalog.getFolderNote(folderId) : undefined;
  // The role is asked only where there is a note: a folder without one costs one read.
  if (!record || !(await folderRoleOf(ctx, { ...agent, user: { ...agent.user, siteRole: 'member' } }, record.folderId)).role) return {};
  return folderNotePointer({ folderId: record.folderId, writtenAt: record.writtenAt });
}

/** The text a write asks for as it is kept (null clears it), or the refusal; one that holds a credential never says which text. */
function textOf(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw httpError(FOLDER_ERRORS.noteInvalid, 'text is the whole note, plain text; empty clears it.', { status: 400 });
  const checked = folderNote(value);
  if (!('problem' in checked)) return checked.text || null;
  if (checked.problem === 'credential') {
    throw httpError(FOLDER_ERRORS.noteSecret, `The text holds what looks like ${checked.credential}. A hand-off note is not for secrets: nothing was saved.`, { status: 400, fix: 'Take it out, and say where the next person finds it instead.' });
  }
  throw httpError(FOLDER_ERRORS.noteInvalid, checked.problem === 'too_long' ? `The note is too long: at most ${FOLDER_NOTE_MAX} characters.` : 'The note holds a character plain text cannot.', { status: 400 });
}

/** Writes a folder's hand-off note, or clears it, over the one the request names. */
export async function writeFolderNote(ctx: BaseCtx, agent: AgentPrincipal, folderId: string, input: { text?: unknown; follows?: unknown }, via: 'mcp' | 'link'): Promise<FolderNoteAnswer> {
  const { folder, role } = await folderRoleOf(ctx, agent, folderId);
  if (!folder || !role) throw noFolder();
  checkFolderNoteOwner(folder, role, agent.user.id);
  const text = textOf(input.text);
  const { follows } = input;
  if (typeof follows !== 'string' || !follows) {
    throw httpError('invalid_argument', 'follows is needed: the id of the hand-off note yours comes after, so that none is replaced unread.', {
      status: 400,
      fix: `Read the folder first: follows is the id in its folder_note, or "${NO_FOLDER_NOTE}" when it has none.`,
    });
  }
  // Clearing a folder that has none writes nothing; one written meanwhile is not passed over.
  const nothing = text === null && follows === NO_FOLDER_NOTE;
  const written = nothing ? null : await ctx.catalog.writeFolderNote({ folderId: folder.id, follows, text, authorUser: agent.user.id, agent: via === 'mcp' ? agent.label : null, via });
  if (!written) {
    const current = await noteOf(ctx, folder, await ctx.catalog.getFolderNote(folder.id));
    if (nothing && !current) return { folder: { id: folder.id, name: folder.name } };
    if (!(await ctx.catalog.getFolder(folder.id))) throw noFolder();
    throw httpError(FOLDER_ERRORS.noteStale, current ? 'The folder has another hand-off note by now: nothing was saved.' : 'The note yours follows is not there any more, and the folder has none: nothing was saved.', {
      status: 409,
      current: folderNoteField(current, agent.user.id).folder_note ?? null,
      fix: current ? `Read the note in current, put what still holds into yours, and write it again with follows: "${current.id}".` : `Write it again with follows: "${NO_FOLDER_NOTE}" if it still holds.`,
    });
  }
  await ctx.catalog.appendAudit({ actorKind: 'agent', actorId: agent.id, action: 'folder.note', detail: { folder: folder.id, note: written.id, ...(text === null ? { cleared: true } : {}), via } });
  return { folder: { id: folder.id, name: folder.name }, ...folderNoteField(await noteOf(ctx, folder, written), agent.user.id) };
}
