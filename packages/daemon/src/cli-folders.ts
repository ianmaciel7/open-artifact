/**
 * `open-artifacts folder …`: the library's folders from the command line (`folders.ts`, `folder-shares.ts`).
 *
 *   folder list [--json]                                        every folder, as a tree
 *   folder show <id> [--json]                                   one folder: its artifacts, subfolders, where it is shared
 *   folder create <name> [--in <folder>] [--description <text>] [--project [<dir>]] [--session <id> [--harness <app>]]
 *                 [--follow off|suggest|auto] [<artifact>…]     a new folder; with a source and no artifact named, the
 *                                                               source's artifacts that are in no folder yet go in
 *   folder rename <id> <name> | describe <id> <text> | home <id> <artifact>|none | follow <id> off|suggest|auto
 *   folder instructions <id> [<text>] [--file <path>] | --clear   what the owner says to every agent working in it; with
 *                                                               neither, the ones that apply (a folder above's included)
 *   folder ref <id> <artifact> [--role <role>] [--at <n>] | unref <id> <artifact>…   its references, by id and role
 *   folder checkpoint <id> --next <text> [--decision <text>]… [--question <text>]… [--source <artifact>]… | --clear
 *   folder handoff <id>                                          the checkpoint as a summary to give the next collaborator
 *   folder note <folder> [--all]                                the hand-off note of a folder ON A SITE (its id or address
 *                                                               there); not the checkpoint above, which stays here
 *   folder note <folder> <text>|--file <path>|--clear --follows <note id>|none [--site <site>]   writes it over the one read
 *   folder move <folder|artifact> <folder>|top [--yes] [--publish]   a move into or out of a shared folder asks first
 *   folder delete <id> [--up]                                   only an empty folder, unless --up moves what it holds up a level
 *   folder suggestions <id> | dismiss <id> <artifact>…           the source's artifacts suggested for it
 *   folder share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted] [--role viewer|commenter|editor]
 *                     [--update] [--no-copy] [--auto on|off] [--yes]
 *   folder share <id> --status [--fresh] | --stop [--site <site>] | --exclude|--include <item>… [--site <site>]
 *
 * Sharing a folder, stopping it, leaving things out of its share and `follow auto` are the person's decisions: refused
 * inside an agent session here and by the daemon. Inside one, an agent may make, fill and change folders; what it
 * files in a shared folder waits there, not sent, until the person sends it.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FOLDER_ERRORS,
  FOLDER_ID,
  LIBRARY_ROUTES,
  folderInstructionsField,
  folderInstructionsOf,
  type AppliedFolderInstructions,
  OpenArtifactsError,
  type FolderMovePreview,
  type FolderNoteAnswer,
  type FolderNoteAuthor,
  type FolderNoteField,
  type FolderNoteRequest,
  type FolderShareFacts,
  type FolderShareStatus,
  type FolderSuggestionsResponse,
  type FolderRefView,
  type FolderCheckpointSourceView,
  type FolderView,
  type FoldersResponse,
  type ArtifactView,
} from '@openartifactsai/protocol';
import type { ShareCommandIo } from './cli-share.ts';
import { projectOf } from './project.ts';

/** What `folder` is given besides the share commands' I/O. */
export interface FolderCommandIo extends ShareCommandIo {
  /** The agent session this runs in, when it does (`agent-session.ts`). */
  agent: { harness: string; session: string | null } | null;
  cwd: string;
}

const R = LIBRARY_ROUTES;

const has = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) throw usage(`--${name} needs a value.`);
  args.splice(i, 2);
  return value;
};

/** Every value after `--<name>` up to the next flag. */
const valuesOf = (args: string[], name: string): string[] | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  let end = i + 1;
  while (end < args.length && !args[end]!.startsWith('--')) end++;
  const values = args.slice(i + 1, end);
  if (!values.length) throw usage(`--${name} needs at least one artifact or folder.`);
  args.splice(i, end - i);
  return values;
};

const usage = (line: string): OpenArtifactsError => new OpenArtifactsError('invalid_argument', `Usage: open-artifacts ${line}`);

const looksLikeArtifact = (value: string): boolean => /^art_|^open-artifacts:\/\//.test(value);
const looksLikeFolder = (value: string): boolean => /^fld_/.test(value);

const USAGE =
  'folder list | show <id> | create <name> [--in <folder>] [--description <text>] [--project [<dir>]] [--session <id> --harness <app>] [--follow off|suggest|auto] [<artifact>…] | rename <id> <name> | describe <id> <text> | instructions <id> [<text>|--file <path>|--clear] | home <id> <artifact>|none | follow <id> off|suggest|auto | ref <id> <artifact> [--role <role>] [--at <n>] | unref <id> <artifact>… | checkpoint <id> --next <text> [--decision <text>]… [--question <text>]… [--source <artifact>]… | checkpoint <id> --clear | handoff <id> | note <folder on a site> [--all] [--site <site>] | note <folder on a site> <text>|--file <path>|--clear --follows <note id>|none [--site <site>] | move <folder|artifact> <folder>|top [--yes] [--publish] | delete <id> [--up] | suggestions <id> | dismiss <id> <artifact>… | share <id> [--site <site>] [--sync snapshot|live] [--update] [--auto on|off] [--yes] | share <id> --status|--stop|--exclude <item>…|--include <item>… [--site <site>]';

/** Where a folder's source is, in words. */
function sourceText(view: FolderView): string | null {
  if (!view.source) return null;
  return view.source.kind === 'project' ? `the project ${view.source.project}` : `the session ${view.source.harness} ${view.source.session}`;
}

/** One reference as text: an artifact the library no longer lists shows by id only. */
function refText(ref: FolderRefView, at: number): string {
  if (ref.state === 'available') return `  ${at}. ${ref.title ?? ref.artifact} (${ref.artifact}), ${ref.role}`;
  return `  ${at}. ${ref.artifact}, ${ref.role}: ${ref.state === 'trashed' ? 'in the trash' : 'no longer in the library'}`;
}

/** Every value of a flag given more than once (`--decision a --decision b`), in order. */
const everyValueOf = (args: string[], name: string): string[] => {
  const values: string[] = [];
  for (let value = valueOf(args, name); value !== undefined; value = valueOf(args, name)) values.push(value);
  return values;
};

/** One checkpoint source as text: one that is not available shows by id only, and says it is not. */
function sourceLine(source: FolderCheckpointSourceView, at: number): string {
  const role = source.role ? `, ${source.role}` : ', no longer a reference';
  const since = source.sinceCheckpoint === 'changed' ? ', changed since this checkpoint was recorded' : source.sinceCheckpoint === 'unchanged' ? ', unchanged since this checkpoint was recorded' : ', not known whether it changed since';
  if (source.state === 'available') return `  ${at}. ${source.title ?? source.artifact} (${source.artifact})${role}${since}`;
  return `  ${at}. ${source.artifact}${role}: ${source.state === 'trashed' ? 'in the trash' : 'no longer in the library'}, not available`;
}

/**
 * A folder's checkpoint as the summary a next collaborator is given, to copy or open explicitly: the next test, the
 * decisions and open questions, the sources to open as they are now, and what it cannot know. It never says that a
 * source was read.
 */
export function folderHandoffText(view: FolderView): string {
  const c = view.checkpoint;
  if (!c) return `No checkpoint is recorded for ${view.name} (${view.id}): open-artifacts folder checkpoint ${view.id} --next <text>.`;
  const list = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((item) => `  - ${item}`)] : [`${title}: none recorded.`]);
  return [
    `Handoff for ${view.name} (${view.id}), recorded ${c.at}.`,
    `Next test: ${c.next}`,
    ...list('Decisions', c.decisions),
    ...list('Open questions', c.questions),
    ...(c.sources.length ? ['Open these as they are now (no revision is pinned):', ...c.sources.map((s, i) => sourceLine(s, i + 1))] : ['Sources: none selected.']),
    'Unknown: whether anyone has opened or read these sources, and what changed in a source marked changed (unchanged means the same file paths, sizes and modification times, not that what they hold was compared); it records only what was written here.',
  ].join('\n');
}

/** A folder's references as `folders.update` takes them back. */
const refsBody = (refs: readonly FolderRefView[] | undefined) => (refs ?? []).map((ref) => ({ artifact: ref.artifact, role: ref.role }));

const artifactId = (value: string): string => value.replace(/^open-artifacts:\/\/artifact\//, '');

/** The instructions that apply in a folder as text, saying whose they are and which folder they were written on. */
export function folderInstructionsText(applied: AppliedFolderInstructions): string {
  const { note, folder, text } = folderInstructionsField(applied).folder_instructions!;
  return `Folder instructions${applied.inherited ? `, from the folder above ${folder.name} (${folder.id})` : ''}. ${note}\n${text.split('\n').map((line) => `  | ${line}`).join('\n')}`;
}

/** A text file the person names, without a byte order mark. */
function readText(cwd: string, file: string): string {
  try {
    return readFileSync(resolve(cwd, file), 'utf8').replace(/^\uFEFF/, '');
  } catch {
    throw new OpenArtifactsError('not_found', `Cannot read ${file}.`);
  }
}

/** A site's folder as a command names it: its id, or its address there (`<site>/f/<id>`). */
function siteFolder(value: string): { id: string; origin?: string } | null {
  const [, origin, there] = /^(https?:\/\/[^/]+)\/f\/([^/?#]+)/i.exec(value) ?? [];
  const id = there ?? value;
  return FOLDER_ID.test(id) ? { id, ...(origin ? { origin } : {}) } : null;
}

/** Who wrote a note and when, in one line. */
const noteBy = (note: FolderNoteAuthor): string => `${note.written_by.name || note.written_by.id}${note.agent ? ` (${note.agent})` : note.from_computer ? ' (from their computer)' : ''}, ${note.written_at}`;

/** A hand-off note as text: whose it is and how to take it, then its words, marked as quoted. */
function noteLines(note: FolderNoteField): string {
  return `Hand-off note ${note.id} by ${noteBy(note)}. ${note.note}\n${note.text.split('\n').map((line) => `  | ${line}`).join('\n')}`;
}

type SitedNote = FolderNoteAnswer & { site?: string; host?: string };

/** What `folder note` reads: the note there now and, with `--all`, the kept ones, newest first. */
export function folderNoteText(answer: SitedNote): string {
  const { folder, folder_note: now, folder_notes: kept } = answer;
  const lines = [`${folder.name} (${folder.id})${answer.host ? ` on ${answer.host}` : ''}`, now ? noteLines(now) : 'No hand-off note. The first one is written with --follows none.'];
  for (const note of (kept ?? []).filter((entry) => entry.id !== now?.id)) lines.push(`Earlier, ${note.id} by ${noteBy(note)}:\n${'text' in note ? note.text.split('\n').map((line) => `  | ${line}`).join('\n') : '  cleared'}`);
  return lines.join('\n');
}

/** One folder as text; `artifacts` are those directly in it, `applied` the instructions that apply in it. */
export function folderText(view: FolderView, artifacts: Array<{ id: string; title: string; type: string }> = [], children: FolderView[] = [], applied: AppliedFolderInstructions | null = folderInstructionsOf([view], view.id)): string {
  const where = view.path.length ? `${view.path.map((p) => p.name).join(' / ')} / ` : '';
  const lines = [`${where}${view.name} (${view.id})${view.pinned ? ' [pinned]' : ''}${view.description ? `\n${view.description}` : ''}`];
  if (applied) lines.push(folderInstructionsText(applied));
  const source = sourceText(view);
  if (source) lines.push(`Follows ${source}: ${view.follow ?? 'suggest'}.`);
  if (view.home) lines.push(`Home page: ${view.home}`);
  if (view.refs?.length) lines.push(['References:', ...view.refs.map((ref, i) => refText(ref, i + 1))].join('\n'));
  if (view.checkpoint) {
    const c = view.checkpoint;
    lines.push(`Checkpoint (${c.at}): next test: ${c.next} ${c.decisions.length} decision(s), ${c.questions.length} open question(s), ${c.sources.length} source(s): open-artifacts folder handoff ${view.id}`);
  }
  for (const [site, share] of Object.entries(view.shares ?? {})) {
    const behind = share.behind
      ? `; behind: ${[share.behindBy?.list ? 'the tree' : '', share.behindBy?.members.length ? `${share.behindBy.members.length} artifact(s) changed` : ''].filter(Boolean).join(', ') || 'changed'} (folder share ${view.id} --update --site ${site})`
      : '';
    const unsent = share.unsent ? `; ${share.unsent} artifact(s) not sent yet` : '';
    const excluded = share.excluded?.length ? `; left out: ${share.excluded.join(', ')}` : '';
    lines.push(`Shared on ${site}${share.sync === 'live' ? ' (live)' : ''}: ${share.url}${share.auto ? ' (automatic updates)' : ''}${behind}${unsent}${excluded}`);
  }
  for (const over of view.sharedBy ?? []) if (over.id !== view.id) lines.push(`Shared on ${over.site} with ${over.name} (${over.id}).`);
  for (const [site, ended] of Object.entries(view.ended ?? {})) lines.push(`No longer shared on ${site} (${ended.status}): ${ended.url}`);
  for (const child of children) lines.push(`+ ${child.name}/ (${child.id})`);
  for (const a of artifacts) lines.push(`- ${a.title} (${a.id}, ${a.type})${a.id === view.home ? ' [home page]' : ''}`);
  if (!children.length && !artifacts.length) lines.push('Empty.');
  if (view.suggested) lines.push(`${view.suggested} artifact(s) of its source suggested: open-artifacts folder suggestions ${view.id}`);
  return lines.join('\n');
}

function shareText(view: FolderShareStatus): string {
  const lines = [folderText(view.folder)];
  for (const [site, p] of Object.entries(view.progress)) {
    if (p.phase === 'failed') {
      lines.push(`On ${site}: ${p.error ?? 'failed'}${p.code ? ` (${p.code})` : ''}.`);
      if ((p.failures?.length ?? 0) > 1) for (const f of p.failures) lines.push(`  ${f.title ?? f.artifact} (${f.artifact}) did not go: ${f.message}${f.code ? ` (${f.code})` : ''}`);
    } else if (p.phase !== 'done') lines.push(`On ${site}: ${p.phase} ${p.artifacts_done} of ${p.artifacts_total}…`);
    else if (p.failures?.length) for (const f of p.failures) lines.push(`On ${site}, left out: ${f.title ?? f.artifact} (${f.artifact}): ${f.message}`);
  }
  for (const [site, live] of Object.entries(view.live ?? {})) {
    if (live.manage === 'reconnect') lines.push(`Who may open it on ${site} is changed on the site, or from here once you connect this computer again: open-artifacts site login ${site}.`);
    else if (live.manage === 'site') lines.push(`Who may open it on ${site} is changed on the site.`);
    else if (live.sharing?.cloud) lines.push(`On ${site} it opens for: ${live.sharing.cloud.access === 'restricted' ? 'the people it is shared with' : 'anyone with the link who is signed in'}.`);
  }
  return lines.join('\n');
}

function factsText(facts: FolderShareFacts): string {
  const lines =
    facts.sync === 'live'
      ? [`Sharing the folder ${facts.id} on ${facts.site} (${facts.endpoint}) as a folder of your library there: whoever it is shared with there can open each artifact in it.`]
      : [`Sharing the folder ${facts.id} on ${facts.site} (${facts.endpoint}): anyone with its link can open each artifact in it and in its subfolders.`];
  if (facts.folders) lines.push(`Subfolders: ${facts.folders}.`);
  if (facts.reused.length) lines.push(`${facts.sync === 'live' ? 'Live there already' : 'Already shared there, used as they are'}: ${facts.reused.join(', ')}.`);
  if (facts.publishes?.length) lines.push(`Published there now (the site's copy becomes the original): ${facts.publishes.join(', ')}.`);
  if (facts.uploads.length) lines.push(`Uploaded now (${facts.uploads.length}, no link of their own): ${facts.uploads.map((u) => `${u.artifact} (${u.files} file(s), ${u.bytes} bytes)`).join(', ')}.`);
  for (const s of facts.skipped) lines.push(`Left out: ${s.item}: ${s.message}`);
  if (facts.places && facts.places.left !== null) lines.push(`It takes ${facts.places.needed} of the ${facts.places.left} share(s) the account has left.`);
  if (facts.terms_url) lines.push(`Terms: ${facts.terms_url}`);
  return lines.join('\n');
}

function previewText(preview: FolderMovePreview, publish: boolean): string {
  const lines = [`Moving it from ${preview.from ?? 'the top level'} to ${preview.to ?? 'the top level'} changes what is shared:`];
  for (const site of preview.sites ?? []) {
    lines.push(site.leaves ? `- It leaves the folder shared on ${site.name} (${site.url}): it is taken off there now.` : `- It joins the folder shared on ${site.name} (${site.url})${publish ? ': it is sent there now.' : ': it waits there, not sent, until you send the folder (--publish sends it now).'}`);
  }
  if (preview.gains.link) lines.push('Anyone with the shared folder\'s link will be able to open it.');
  return lines.join('\n');
}

/** Runs `open-artifacts folder <sub>`. Throws the daemon's error on a failure. */
export async function folderCommand(sub: string | undefined, io: FolderCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const all = async (): Promise<FolderView[]> => (await io.call<FoldersResponse>(R.folders)).folders;
  const find = async (id: string): Promise<FolderView> => {
    const folder = (await all()).find((f) => f.id === id);
    if (!folder) throw new OpenArtifactsError('not_found', `No folder ${JSON.stringify(id)}.`, { fix: 'open-artifacts folder list shows the folders.' });
    return folder;
  };
  const show = (view: FolderView, said?: string): void => out(json ? { folder: view } : `${said ? `${said}\n` : ''}${folderText(view)}`);
  const update = async (body: Record<string, unknown>, said: string): Promise<void> => {
    const { folder } = await io.call<{ folder: FolderView }>(R.foldersUpdate, body);
    show(folder, said);
  };
  switch (sub ?? 'list') {
    case 'list': {
      if (args.length) throw usage(USAGE);
      const folders = await all();
      if (json) return out({ folders });
      if (!folders.length) return out('No folders.');
      const children = (parent: string | null): FolderView[] => folders.filter((f) => f.parentId === parent).sort((a, b) => a.name.localeCompare(b.name));
      const lines: string[] = [];
      const walk = (parent: string | null, depth: number): void => {
        for (const f of children(parent)) {
          const shared = Object.keys(f.shares ?? {});
          lines.push(`${'  '.repeat(depth)}${f.name} (${f.id})${shared.length ? `  shared on ${shared.join(', ')}` : f.shared ? '  shared with a folder above' : ''}${f.suggested ? `  ${f.suggested} suggested` : ''}`);
          walk(f.id, depth + 1);
        }
      };
      walk(null, 0);
      return out(lines.join('\n'));
    }
    case 'show': {
      const [id] = args;
      if (!id || args.length > 1) throw usage('folder show <id>');
      const folders = await all();
      const view = folders.find((f) => f.id === id);
      if (!view) throw new OpenArtifactsError('not_found', `No folder ${JSON.stringify(id)}.`, { fix: 'open-artifacts folder list shows the folders.' });
      const applied = folderInstructionsOf(folders, id);
      if (json) return out({ folder: view, ...folderInstructionsField(applied) });
      const { artifacts } = await io.call<{ artifacts: ArtifactView[] }>(R.artifacts);
      const inside = artifacts.filter((a) => a.folderId === id).map((a) => ({ id: a.id, title: a.title, type: a.type }));
      return out(folderText(view, inside, folders.filter((f) => f.parentId === id), applied));
    }
    case 'create': {
      const follow = valueOf(args, 'follow');
      const description = valueOf(args, 'description');
      const parentId = valueOf(args, 'in');
      const harness = valueOf(args, 'harness');
      const session = valueOf(args, 'session');
      let project: string | undefined;
      const p = args.indexOf('--project');
      if (p >= 0) {
        const next = args[p + 1];
        // `--project` alone: the project of the folder the command runs in. A folder is written as a path (`.`, `/`, `~`, a separator).
        const dir = next !== undefined && !next.startsWith('--') && !looksLikeArtifact(next) && /^[.~/\\]|[/\\]/.test(next) ? next : undefined;
        args.splice(p, dir !== undefined ? 2 : 1);
        project = projectOf(resolve(io.cwd, dir ?? '.')).project;
      }
      const [name, ...artifacts] = args;
      const line = 'folder create <name> [--in <folder>] [--description <text>] [--project [<dir>]] [--session <id> --harness <app>] [--follow off|suggest|auto] [<artifact>…]';
      if (!name) throw usage(line);
      if (follow !== undefined && follow !== 'off' && follow !== 'suggest' && follow !== 'auto') throw usage('--follow off|suggest|auto');
      if (project && session) throw usage('folder create: --project or --session, not both.');
      if (follow === 'auto') io.personOnly('folder-follow', `open-artifacts folder create ${JSON.stringify(name)} … --follow auto`);
      const sessionHarness = harness ?? io.agent?.harness;
      if (session && !sessionHarness) throw usage('folder create --session <id> --harness <app> (the app the session is in).');
      const source = project ? { kind: 'project', project } : session ? { kind: 'session', harness: sessionHarness, session } : undefined;
      const { folder } = await io.call<{ folder: FolderView }>(R.foldersCreate, {
        name,
        ...(parentId ? { parentId } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(artifacts.length ? { artifacts } : {}),
        ...(source ? { source } : {}),
        ...(follow ? { follow } : {}),
      });
      return show(folder, json ? undefined : `Made the folder ${folder.id}.`);
    }
    case 'rename': {
      const [id, ...rest] = args;
      const name = rest.join(' ');
      if (!id || !name) throw usage('folder rename <id> <name>');
      return update({ id, name }, 'Renamed.');
    }
    case 'describe': {
      const [id, ...rest] = args;
      if (!id) throw usage('folder describe <id> <text> (empty text clears it)');
      return update({ id, description: rest.join(' ') }, rest.length ? 'Described.' : 'The description is cleared.');
    }
    case 'instructions': {
      const line = 'folder instructions <id> [<text>|--file <path>|--clear]';
      const clear = has(args, 'clear');
      const file = valueOf(args, 'file');
      const [id, ...rest] = args;
      if (!id || [clear, file !== undefined, rest.length > 0].filter(Boolean).length > 1) throw usage(line);
      // Written over the folder as it is read here, and what goes is printed: a text the writer had not seen is not lost.
      const replace = async (instructions: string | null, said: string): Promise<void> => {
        const now = (await all()).find((f) => f.id === id);
        const old = now?.instructions && now.instructions !== instructions ? now.instructions : null;
        const { folder } = await io.call<{ folder: FolderView }>(R.foldersUpdate, { id, instructions, ...(now ? { etag: now.etag } : {}) });
        if (json) return out({ folder, ...(old ? { replaced_instructions: old } : {}) });
        show(folder, `${said}${old ? `\nThey replace:\n${old.split('\n').map((l) => `  | ${l}`).join('\n')}\n` : ''}`);
      };
      if (clear) return replace(null, 'The instructions are cleared.');
      if (file === undefined && !rest.length) {
        const folders = await all();
        if (!folders.some((f) => f.id === id)) throw new OpenArtifactsError('not_found', `No folder ${JSON.stringify(id)}.`, { fix: 'open-artifacts folder list shows the folders.' });
        const applied = folderInstructionsOf(folders, id);
        if (json) return out({ folder: id, ...folderInstructionsField(applied) });
        return out(applied ? folderInstructionsText(applied) : 'No instructions here, nor in a folder above.');
      }
      const text = file !== undefined ? readText(io.cwd, file) : rest.join(' ');
      // A mistyped option must not replace the text every agent gets.
      const stray = rest.length > 1 || rest[0]?.startsWith('--') ? rest.find((word) => word.startsWith('--')) : undefined;
      if (stray) throw usage(`${line}: ${stray} is not an option of it; quote the text, or put it in a file.`);
      if (!text.trim()) throw usage(`${line}: the text is empty; --clear removes the instructions.`);
      return replace(text, 'Instructions saved: agents get them with every artifact in the folder.');
    }
    case 'note': {
      const line = 'folder note <folder on a site> [--all] | <text>|--file <path>|--clear --follows <note id>|none [--site <site>] [--json]';
      const clear = has(args, 'clear');
      const every = has(args, 'all');
      const file = valueOf(args, 'file');
      const follows = valueOf(args, 'follows');
      const site = valueOf(args, 'site');
      const [where, ...rest] = args;
      const named = where ? siteFolder(where) : null;
      const id = named?.id;
      const given = [clear, file !== undefined, rest.length > 0].filter(Boolean).length;
      if (!id || given > 1 || (given && every)) throw usage(line);
      const stray = rest.length > 1 || rest[0]?.startsWith('--') ? rest.find((word) => word.startsWith('--')) : undefined;
      if (stray) throw usage(`${line}: ${stray} is not an option of it; quote the text, or put it in a file.`);
      const ask = (body: Omit<FolderNoteRequest, 'id' | 'site'>): Promise<SitedNote> => io.call<SitedNote>(R.foldersNote, { ...named, ...(site ? { site } : {}), ...body });
      if (!given) {
        if (follows !== undefined) throw usage(`${line}: --follows goes with a text, --file or --clear.`);
        const answer = await ask(every ? { all: true } : {});
        return out(json ? answer : folderNoteText(answer));
      }
      const text = clear ? null : file !== undefined ? readText(io.cwd, file) : rest.join(' ');
      if (text !== null && !text.trim()) throw usage(`${line}: the text is empty; --clear removes the note.`);
      if (follows === undefined) {
        throw new OpenArtifactsError('invalid_argument', 'Say which note yours comes after, so that none is replaced unread: --follows <note id>, or --follows none.', { fix: `open-artifacts folder note ${id} shows the note there now, with its id.` });
      }
      try {
        const answer = await ask({ text, follows });
        return out(json ? answer : clear ? `The hand-off note of ${answer.folder.name} on ${answer.host} is cleared.` : `Saved on ${answer.host}: whoever can open the folder there can read it.\n${folderNoteText(answer)}`);
      } catch (error) {
        const { code, message, fix, current } = error as { code?: string; message: string; fix?: string; current?: FolderNoteField | null };
        if (code !== FOLDER_ERRORS.noteStale || !current) throw error;
        // The note that is there now is what the writer needs next: with the refusal, not after another command.
        throw Object.assign(new Error(`${message}\n${noteLines(current)}`), { code, ...(fix ? { fix: fix.replace('follows: ', '--follows ') } : {}), current });
      }
    }
    case 'home': {
      const [id, artifact] = args;
      if (!id || !artifact || args.length > 2) throw usage('folder home <id> <artifact>|none');
      const home = artifact === 'none' ? null : artifact.replace(/^open-artifacts:\/\/artifact\//, '');
      return update({ id, home }, home ? `${home} is its home page.` : 'No home page.');
    }
    case 'ref': {
      const role = valueOf(args, 'role') ?? 'reference';
      const at = valueOf(args, 'at');
      const [id, artifact] = args;
      const line = 'folder ref <id> <artifact> [--role memory|specification|design_system|implementation|validation|reference] [--at <position>]';
      if (!id || !artifact || args.length > 2) throw usage(line);
      const folder = await find(id);
      const target = artifactId(artifact);
      const refs = refsBody(folder.refs).filter((ref) => ref.artifact !== target);
      const position = at === undefined ? refs.length + 1 : Number(at);
      if (!Number.isInteger(position) || position < 1 || position > refs.length + 1) throw usage(`${line}: --at is from 1 to ${refs.length + 1}.`);
      refs.splice(position - 1, 0, { artifact: target, role: role as FolderRefView['role'] });
      return update({ id, etag: folder.etag, refs }, `${target} is referenced as ${role}, at ${position}.`);
    }
    case 'unref': {
      const [id, ...named] = args;
      if (!id || !named.length) throw usage('folder unref <id> <artifact>…');
      const folder = await find(id);
      const gone = new Set(named.map(artifactId));
      const refs = refsBody(folder.refs);
      const left = refs.filter((ref) => !gone.has(ref.artifact));
      if (left.length === refs.length) return out(json ? { folder } : `${[...gone].join(', ')}: not one of its references. Nothing changed.`);
      return update({ id, etag: folder.etag, refs: left }, 'Removed from its references (the artifacts are not changed).');
    }
    case 'checkpoint': {
      const line = 'folder checkpoint <id> --next <text> [--decision <text>]… [--question <text>]… [--source <artifact>]… | folder checkpoint <id> --clear';
      const clear = has(args, 'clear');
      const next = valueOf(args, 'next');
      const decisions = everyValueOf(args, 'decision');
      const questions = everyValueOf(args, 'question');
      const sources = everyValueOf(args, 'source').map(artifactId);
      const [id] = args;
      if (!id || args.length > 1) throw usage(line);
      if (clear && (next !== undefined || decisions.length || questions.length || sources.length)) throw usage(`${line}: --clear alone.`);
      if (!clear && next === undefined) throw usage(`${line}: --next is the next concrete test.`);
      const folder = await find(id);
      if (clear) return update({ id, etag: folder.etag, checkpoint: null }, 'The checkpoint is cleared (the artifacts are not changed).');
      return update({ id, etag: folder.etag, checkpoint: { next, decisions, questions, sources } }, `Checkpoint recorded: open-artifacts folder handoff ${id} shows it.`);
    }
    case 'handoff': {
      const [id] = args;
      if (!id || args.length > 1) throw usage('folder handoff <id>');
      const folder = await find(id);
      return out(json ? { folder: folder.id, checkpoint: folder.checkpoint ?? null } : folderHandoffText(folder));
    }
    case 'follow': {
      const [id, follow] = args;
      if (!id || (follow !== 'off' && follow !== 'suggest' && follow !== 'auto') || args.length > 2) throw usage('folder follow <id> off|suggest|auto');
      if (follow === 'auto') io.personOnly('folder-follow', `open-artifacts folder follow ${id} auto`);
      return update({ id, follow }, `It follows its source: ${follow}.`);
    }
    case 'move': {
      const yes = has(args, 'yes');
      const publish = has(args, 'publish');
      const [id, where] = args;
      const line = 'folder move <folder|artifact> <folder>|top [--yes] [--publish]';
      if (!id || !where || args.length > 2) throw usage(line);
      const kind = looksLikeFolder(id) ? 'folder' : 'artifact';
      const to = where === 'top' ? null : where;
      const body = { kind, id, to };
      let done: { kind: string; id: string; folderId: string | null };
      try {
        done = await io.call(R.foldersMove, body);
      } catch (error) {
        const failed = error as { code?: string; preview?: FolderMovePreview };
        if ((failed.code !== FOLDER_ERRORS.movePreviewRequired && failed.code !== FOLDER_ERRORS.movePreviewStale) || !failed.preview) throw error;
        const question = previewText(failed.preview, publish);
        if (!yes) {
          if (!io.interactive) {
            throw new OpenArtifactsError('invalid_argument', `Nothing was moved: there is no terminal to ask at.\n${question}`, {
              fix: `Read the above, then run open-artifacts folder move ${id} ${where} --yes${publish ? ' --publish' : ''}.`,
            });
          }
          io.say(question);
          const answer = (await io.ask('Move it? [y/N] ')).trim().toLowerCase();
          if (answer !== 'y' && answer !== 'yes') return out('Nothing was moved.');
        } else if (!json) io.say(question);
        done = await io.call(R.foldersMove, { ...body, confirm: failed.preview.digest, publish });
      }
      return out(json ? done : `Moved ${done.id} ${done.folderId ? `into ${done.folderId}` : 'to the top level'}.`);
    }
    case 'delete': {
      const up = has(args, 'up');
      const [id] = args;
      if (!id || args.length > 1) throw usage('folder delete <id> [--up]');
      const done = await io.call<{ moved: { artifacts: number; folders: number } }>(R.foldersDelete, { id, ...(up ? { contents: 'up' } : {}) });
      return out(json ? done : `Deleted the folder ${id}${done.moved.artifacts || done.moved.folders ? `; ${done.moved.artifacts} artifact(s) and ${done.moved.folders} folder(s) moved up a level` : ''}.`);
    }
    case 'suggestions': {
      const [id] = args;
      if (!id || args.length > 1) throw usage('folder suggestions <id>');
      const done = await io.call<FolderSuggestionsResponse>(R.foldersSuggestions, undefined, { id });
      if (json) return out(done);
      if (!done.suggestions.length) return out('Nothing suggested.');
      return out(
        [
          'Suggested (open-artifacts folder move <artifact> <id> files one; folder dismiss passes over it):',
          ...done.suggestions.map((s) => `- ${s.title} (${s.id}, ${s.type})`),
        ].join('\n'),
      );
    }
    case 'dismiss': {
      const [id, ...artifacts] = args;
      if (!id || !artifacts.length) throw usage('folder dismiss <id> <artifact>…');
      const done = await io.call<FolderSuggestionsResponse>(R.foldersSuggestionsDismiss, { id, artifacts });
      return out(json ? done : `Passed over: not suggested again. ${done.suggestions.length} still suggested.`);
    }
    case 'share':
      return folderShare(io, json);
    default:
      throw usage(USAGE);
  }

  async function folderShare(io: FolderCommandIo, json: boolean): Promise<void> {
    const site = valueOf(args, 'site');
    const auto = valueOf(args, 'auto');
    const exclude = valuesOf(args, 'exclude');
    const include = valuesOf(args, 'include');
    const stop = has(args, 'stop');
    const status = has(args, 'status');
    const fresh = has(args, 'fresh');
    const update = has(args, 'update');
    const yes = has(args, 'yes');
    const noCopy = has(args, 'no-copy');
    const sync = valueOf(args, 'sync');
    const access = valueOf(args, 'access');
    const role = valueOf(args, 'role');
    const [id] = args;
    const line =
      'folder share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted] [--role viewer|commenter|editor] [--update] [--no-copy] [--auto on|off] [--yes] | --status [--fresh] | --stop [--site <site>] | --exclude|--include <item>… [--site <site>]';
    if (!id || args.length > 1) throw usage(line);
    if (auto !== undefined && auto !== 'on' && auto !== 'off') throw usage('--auto on|off');
    if (sync !== undefined && sync !== 'snapshot' && sync !== 'live') throw usage('--sync snapshot|live');
    if (access !== undefined && access !== 'link' && access !== 'restricted') throw usage('--access link|restricted');
    if (role !== undefined && role !== 'viewer' && role !== 'commenter' && role !== 'editor') throw usage('--role viewer|commenter|editor');
    if ([stop, status, !!(exclude || include)].filter(Boolean).length > 1) throw usage(line);
    const at = site ? ` --site ${site}` : '';
    const shown = (view: FolderShareStatus, said?: string): void => out(json ? view : `${said ? `${said}\n` : ''}${shareText(view)}`);
    if (status) return shown(await io.call<FolderShareStatus>(R.foldersShareStatus, undefined, { id, ...(fresh ? { fresh: '1' } : {}) }));
    const current = await find(id);
    const sharedOn = site ?? (Object.keys(current.shares ?? {}).length === 1 ? Object.keys(current.shares ?? {})[0] : undefined);
    if (stop) {
      io.personOnly('folder-stop', `open-artifacts folder share ${id} --stop${at}`);
      if (!sharedOn) throw usage(`folder share ${id} --stop --site <site> (it is shared on ${Object.keys(current.shares ?? {}).join(', ') || 'no site'})`);
      const view = await io.call<FolderShareStatus>(R.foldersShareStop, { id, site: sharedOn });
      return shown(view, json ? undefined : `Stopped sharing the folder ${id} on ${sharedOn}.`);
    }
    if (exclude || include) {
      io.personOnly('folder-share', `open-artifacts folder share ${id} ${exclude ? `--exclude ${exclude.join(' ')}` : `--include ${include!.join(' ')}`}${at}`);
      if (!sharedOn) throw usage(`folder share ${id} --exclude|--include <item>… --site <site>`);
      const strip = (list: string[]): string[] => list.map((a) => a.replace(/^open-artifacts:\/\/artifact\//, ''));
      const view = await io.call<FolderShareStatus>(R.foldersShareExclude, { id, site: sharedOn, ...(exclude ? { exclude: strip(exclude) } : {}), ...(include ? { include: strip(include) } : {}) });
      return shown(view, json ? undefined : exclude ? 'Left out of the share from the next send.' : 'In the share again from the next send.');
    }
    const command = `open-artifacts folder share ${id}${at}${sync ? ` --sync ${sync}` : ''}${access ? ` --access ${access}` : ''}${role ? ` --role ${role}` : ''}${update ? ' --update' : ''}${noCopy ? ' --no-copy' : ''}${auto ? ` --auto ${auto}` : ''}`;
    io.personOnly('folder-share', command);
    // Only the settings: no send.
    if (auto !== undefined && sharedOn && current.shares?.[sharedOn] && !update && !noCopy && !yes && !sync && !access && !role) {
      const view = await io.call<FolderShareStatus>(R.foldersShareSettings, { id, site: sharedOn, auto: auto === 'on' });
      return shown(view, json ? undefined : `Automatic updates ${auto}.`);
    }
    const facts = await io.call<FolderShareFacts>(R.foldersShareFacts, undefined, { id, ...(sharedOn ? { site: sharedOn } : {}), ...(sync ? { sync } : {}) });
    if (!facts.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${facts.site}.`, { fix: `Sign in first: open-artifacts site login ${facts.site}.` });
    if (!facts.can_share && facts.refusal) throw new OpenArtifactsError(facts.refusal.code as never, facts.refusal.message);
    // A first share, or one that uploads or publishes: the person sees what goes and says yes.
    if (!yes && (!current.shares?.[facts.site] || facts.uploads.length || facts.publishes?.length)) {
      const question = factsText(facts);
      if (!io.interactive) throw new OpenArtifactsError('invalid_argument', `Nothing was shared: there is no terminal to ask at.\n${question}`, { fix: `Read the above, then run ${command} --yes.` });
      io.say(question);
      const answer = (await io.ask('Share it? [y/N] ')).trim().toLowerCase();
      if (answer !== 'y' && answer !== 'yes') return out('Nothing was shared.');
    }
    const view = await io.call<FolderShareStatus>(R.foldersShare, {
      id,
      site: facts.site,
      sync: sync ?? facts.sync,
      ...(access ? { access } : {}),
      ...(role ? { role } : {}),
      ...(update ? { update: true } : {}),
      ...(noCopy ? { allow_copy: false } : {}),
      ...(auto !== undefined ? { auto: auto === 'on' } : {}),
    });
    const share = view.folder.shares?.[facts.site];
    return shown(view, json ? undefined : share ? `Shared on ${facts.site}: ${share.url}` : undefined);
  }
}
