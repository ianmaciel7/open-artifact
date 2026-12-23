/**
 * `open-artifacts trash …`: a site's trash from the command line (the daemon's `trash.empty`, relayed to the site's
 * Link `trash.empty`, the same operation as the site's Settings → Trash → Empty trash).
 *
 *   trash empty [--site <site>] --dry-run [--json]    what Empty trash would delete for good; deletes nothing
 *   trash empty [--site <site>] [--confirm] [--json]  deletes exactly what the preview listed, for good
 *
 * It always previews first and deletes only the artifacts that preview listed (one put back or sent to the trash
 * after it is kept). Without `--confirm` it asks at a terminal, and refuses where it cannot ask. Deleting for good is
 * the person's to decide: inside an agent session only `--dry-run` runs.
 */

import { LIBRARY_ROUTES, OpenArtifactsError, type TrashEmptyPreview, type TrashEmptyResult } from '@openartifactsai/protocol';
import type { ShareCommandIo } from './cli-share.ts';

type Sited<T> = T & { remote?: string; host?: string };

const has = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) throw usage();
  args.splice(i, 2);
  return value;
};

export const TRASH_USAGE = 'trash empty [--site <site>] [--dry-run | --confirm] [--json]';

const usage = (): OpenArtifactsError => new OpenArtifactsError('invalid_argument', `Usage: open-artifacts ${TRASH_USAGE}`);

/** The preview, in words. */
export function trashPreviewText(preview: Sited<TrashEmptyPreview>): string {
  const where = preview.host ? ` on ${preview.host}` : '';
  if (!preview.count) return `The trash${where} is empty: nothing to delete.`;
  const lines = [`${preview.count} artifact(s) in the trash${where} would be deleted for good (this cannot be undone):`];
  for (const item of preview.items) lines.push(`- ${item.title} (${item.id}, ${item.type}), in the trash since ${item.trashedAt}`);
  if (preview.more) lines.push('More are in the trash than one go takes: run it again afterwards.');
  return lines.join('\n');
}

/** A confirmed Empty trash, in words: one line per artifact that did not go, and the counts. */
export function trashResultText(result: Sited<TrashEmptyResult>): string {
  const lines = [`Deleted ${result.purged} artifact(s) for good${result.host ? ` on ${result.host}` : ''}.`];
  const why: Record<string, string> = { conflict: 'kept', refused: 'refused', failed: 'failed', gone: 'already gone' };
  for (const r of result.results) if (r.status !== 'purged') lines.push(`- ${r.title || r.id} (${r.id}): ${why[r.status] ?? r.status}${r.message ? `: ${r.message}` : ''}`);
  if (result.failed) lines.push(`${result.failed} could not be deleted: run open-artifacts trash empty again to try once more.`);
  return lines.join('\n');
}

/** `open-artifacts trash …`. */
export async function trashCommand(sub: string | undefined, io: ShareCommandIo): Promise<void> {
  const args = io.args;
  if (sub !== 'empty') throw usage();
  const json = has(args, 'json');
  const dryRun = has(args, 'dry-run');
  const confirmed = has(args, 'confirm') || has(args, 'yes');
  const site = valueOf(args, 'site') ?? valueOf(args, 'remote');
  if (args.length) throw usage();
  if (dryRun && confirmed) throw new OpenArtifactsError('invalid_argument', '--dry-run deletes nothing; --confirm deletes for good: pass one of them.');
  if (!dryRun) io.personOnly('trash-empty', 'open-artifacts trash empty --confirm');
  const preview = await io.call<Sited<TrashEmptyPreview>>(LIBRARY_ROUTES.trashEmpty, { ...(site ? { site } : {}) });
  if (dryRun || !preview.count) return io.out(json ? preview : trashPreviewText(preview));
  if (!confirmed) {
    if (!io.interactive) throw new OpenArtifactsError('invalid_argument', `${trashPreviewText(preview)}\nNothing was deleted: pass --confirm to delete them for good, or --dry-run to only list them.`);
    io.say(trashPreviewText(preview));
    const answer = (await io.ask(`Delete these ${preview.count} artifact(s) for good? Type yes to confirm: `)).trim().toLowerCase();
    if (answer !== 'yes' && answer !== 'y') return io.out(json ? { ...preview, cancelled: true } : 'Cancelled: nothing was deleted.');
  } else if (!json) io.say(trashPreviewText(preview));
  const result = await io.call<Sited<TrashEmptyResult>>(LIBRARY_ROUTES.trashEmpty, { ...(site ? { site } : {}), plan: preview.plan, confirm: true });
  io.out(json ? result : trashResultText(result));
  if (result.failed) throw new OpenArtifactsError('server_failed', `${result.failed} artifact(s) could not be deleted.`, { fix: 'Run open-artifacts trash empty again to try once more.' });
}
