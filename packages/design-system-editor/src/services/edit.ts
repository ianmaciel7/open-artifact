/**
 * Edits the views make: tokens, the index, text files and assets. Text
 * edits go through the files store (undoable, autosaved); binary moves and
 * uploads are written at once.
 */

import {
  AssetIndexError,
  addAssetRecord,
  assetGroupKey,
  assetGroupOf,
  isAssetGroupName,
  pathProblem,
  removeAssetRecord,
  renameAssetRecord,
  sameAssetName,
  plainValueProblem,
  serializeTokens,
  setThemedValue,
  themedValueProblem,
  updateEntry,
  type AssetGroup,
  type AssetItem,
  type ListFamily,
  type RawTokens,
} from '@openartifactsai/design-system-core';
import { toast } from '@openartifactsai/ui';
import { isDirty, useFiles } from '../state/files.ts';
import { deriveModel } from '../state/model.ts';
import { session } from './session.ts';
import { deleteFiles, flush, moveFile, publishAssetMove, writeFiles } from './sync.ts';
import { addFontFiles, ensureFamily, guessFontFace, removeFontFile } from '../lib/type-edit.ts';
import { confirmFontImport, readFontCandidates } from '../lib/font-import.ts';
import { fontLicenseAsk } from '../lib/license-ask.ts';

const INDEX = 'design-system.json';

/**
 * Edits `tokens.json`. Same-key edits in quick succession are one undo step.
 * Returns `false` when the file cannot be edited here (the page says why), so
 * a field that typed the edit can show the stored value again.
 */
export function editTokens(update: (raw: RawTokens) => RawTokens, key?: string): boolean {
  const model = deriveModel(useFiles.getState());
  if (model.tokensError) {
    toast.add({ title: 'tokens.json cannot be edited here', description: model.tokensError });
    return false;
  }
  const next = update(model.raw);
  if (next === model.raw) return true;
  useFiles.getState().edit({ 'tokens.json': serializeTokens(next) }, key);
  return true;
}

/**
 * Sets a color or shadow value typed on the page (one theme, or all with
 * `null`). A value the page would not keep in that theme (not a color, a
 * shadow its plain-value check refuses, an alias of a missing token, of the
 * token itself, or one that closes a circle) is refused with the reason, even
 * when the file already holds it, and `tokens.json` is left as it was.
 * Returns `false` when nothing was saved, which is what `CommitInput` needs
 * to show the stored value again instead of the refused text.
 */
export function editThemedValue(family: 'color' | 'shadow', name: string, value: string, theme: string | null, key?: string): boolean {
  const model = deriveModel(useFiles.getState());
  if (!model.tokensError) {
    const problem = themedValueProblem(model.raw, family, name, value, theme);
    if (problem) {
      toast.add({ title: `${value} was not saved`, description: problem });
      return false;
    }
  }
  return editTokens((raw) => setThemedValue(raw, family, name, value, theme), key);
}

/**
 * Sets a list-family value typed on the page (`spacing`, `radius`, an extra
 * family): a number is stored as a number, anything else as trimmed text,
 * and an empty value is ignored. A value the page would not keep (the
 * normalizer would drop the token) is refused with what the family accepts,
 * and `tokens.json` is left as it was. Returns `false` when nothing was
 * saved, which is what `CommitInput` needs to show the stored value again
 * instead of the refused text.
 */
export function editPlainValue(family: ListFamily, name: string, text: string, key?: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const value = /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
  const model = deriveModel(useFiles.getState());
  if (!model.tokensError) {
    const problem = plainValueProblem(model.raw, family, name, value);
    if (problem) {
      toast.add({ title: `${trimmed} was not saved`, description: problem });
      return false;
    }
  }
  return editTokens((raw) => updateEntry(raw, family, name, { value }), key);
}

/** Edits the index as raw JSON (unknown keys kept). */
export function editIndex(update: (index: Record<string, unknown>) => Record<string, unknown>, key?: string): void {
  const text = useFiles.getState().texts[INDEX];
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text ?? '{}') as Record<string, unknown>;
  } catch {
    toast.add({ title: 'design-system.json cannot be edited here', description: 'It is not valid JSON. Fix it in Files first.' });
    return;
  }
  useFiles.getState().edit({ [INDEX]: `${JSON.stringify(update(raw), null, 2)}\n` }, key);
}

/** Writes a text file (`null` deletes it). */
export function editText(path: string, text: string | null, key?: string): void {
  useFiles.getState().edit({ [path]: text }, key);
}

/* -------------------------------------------------------------------------- */
/* Assets                                                                      */
/* -------------------------------------------------------------------------- */

type Groups = Record<string, AssetGroup>;

function groupsOf(index: Record<string, unknown>): Groups {
  return (index.assetGroups && typeof index.assetGroups === 'object' ? index.assetGroups : {}) as Groups;
}

/** A name not taken in the group. */
function freeName(names: readonly string[], name: string): string {
  // `Café` typed and `Café` decomposed (as macOS names files) are one name.
  const taken = (candidate: string) => names.some((existing) => sameAssetName(existing, candidate));
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) if (!taken(`${stem}-${n}${ext}`)) return `${stem}-${n}${ext}`;
}

/** Names in a group, uploads and files together. */
function namesIn(group: string): string[] {
  const model = deriveModel(useFiles.getState());
  return model.assets.find((g) => (g.items[0]?.group ?? g.name) === group)?.items.map((item) => item.name) ?? [];
}

/** A clean group name (a folder under `assets/`). */
export function cleanGroupName(name: string): string {
  const group = name.trim().replace(/[/\\]/g, '-').replace(/^\.+/, '').slice(0, 80);
  return isAssetGroupName(group) ? group : '';
}

/** Adds an empty group. */
export function addAssetGroup(name: string): string | null {
  const group = cleanGroupName(name);
  if (!group) return null;
  editIndex((index) => {
    const groups = groupsOf(index);
    const key = assetGroupKey(groups, group);
    if (Object.hasOwn(groups, key)) return index;
    const order = Array.isArray(index.groups) ? (index.groups as string[]) : [];
    return { ...index, groups: [...new Set([...order, key])], assetGroups: { ...groups, [key]: { name: group, order: [], files: {} } } };
  });
  return group;
}

export type ImportedFile = { file: File; asset: AssetItem } | { file: File; fontPath: string };

/** Media uploads use the index, while supporting files stay readable under assets/<group>/. */
export async function uploadAssets(group: string, files: readonly File[], keepFolderPaths = false, added?: ImportedFile[]): Promise<number> {
  const { assets } = session();
  if (useFiles.getState().readOnly || !isAssetGroupName(group)) return 0;
  let written = 0;
  const records: { file: File; name: string; blob: string; size: number; type: string }[] = [];
  for (const file of files) {
    try {
      const subpath = keepFolderPaths && file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : '';
      const name = subpath || file.name;
      if (pathProblem(`assets/${group}/${name}`)) throw new Error('Choose a project file name without reserved names or characters.');
      if (!assets || !/\.(?:avif|gif|jpe?g|png|svg|webp|mp4|webm|pdf)$/i.test(name)) {
        const prefix = `assets/${group}/`;
        const taken = [...namesIn(group), ...Object.keys(useFiles.getState().listing).filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length))];
        const dest = freeName(taken, name);
        const path = prefix + dest;
        if (await writeFiles([{ path, data: file }])) {
          added?.push({ file, asset: { group, path, name: dest } });
          written++;
        }
        continue;
      }
      const record = await assets.upload(file, { name: file.name });
      records.push({ file, name, blob: record.id, size: record.sizeBytes, type: record.contentType || file.type });
    } catch (error) {
      toast.add({ title: `Could not upload ${file.name}`, description: error instanceof Error ? error.message : String(error) });
    }
  }
  if (!records.length || useFiles.getState().readOnly) return written;
  editIndex((index) => {
    const groups = groupsOf(index);
    const key = assetGroupKey(groups, group);
    const current: AssetGroup = groups[key] ?? { name: group, order: [], files: {} };
    let next: AssetGroup = current;
    const names = namesIn(group);
    for (const { file, ...record } of records) {
      const name = freeName(names, record.name);
      try {
        next = addAssetRecord(next, { ...record, name });
      } catch (error) {
        toast.add({ title: `Could not upload ${file.name}`, description: error instanceof Error ? error.message : String(error) });
        continue;
      }
      added?.push({ file, asset: { ...record, name, group } });
      names.push(name);
    }
    const order = Array.isArray(index.groups) ? (index.groups as string[]) : [];
    return {
      ...index,
      groups: order.includes(key) ? order : [...order, key],
      // New uploads go last, after everything shown now (file-backed tiles included).
      assetGroups: { ...groups, [key]: { ...next, order: names } },
    };
  });
  return written + records.length;
}

/** Sets the tile order of a group. */
export function reorderAssets(group: string, names: readonly string[]): void {
  editIndex((index) => {
    const groups = groupsOf(index);
    const key = assetGroupKey(groups, group);
    const current: AssetGroup = groups[key] ?? { name: group, order: [], files: {} };
    return { ...index, assetGroups: { ...groups, [key]: { ...current, order: [...names] } } };
  });
}

/** The group's index entry as stored now, if any. */
function storedGroup(group: string): AssetGroup | undefined {
  try {
    const groups = groupsOf(JSON.parse(useFiles.getState().texts[INDEX] ?? '{}') as Record<string, unknown>);
    return groups[assetGroupKey(groups, group)];
  } catch {
    return undefined;
  }
}

/** Runs an index edit of one group, or explains why it was refused; `false` when refused. */
function checkGroupEdit(group: string, edit: (current: AssetGroup) => AssetGroup): boolean {
  const current = storedGroup(group);
  try {
    if (current) edit(current);
    return true;
  } catch (error) {
    if (!(error instanceof AssetIndexError)) throw error;
    toast.add({ title: error.message });
    return false;
  }
}

function editGroup(group: string, edit: (current: AssetGroup) => AssetGroup): void {
  editIndex((index) => {
    const groups = groupsOf(index);
    const key = assetGroupKey(groups, group);
    const current = groups[key];
    if (!current) return index;
    try {
      return { ...index, assetGroups: { ...groups, [key]: edit(current) } };
    } catch (error) {
      if (!(error instanceof AssetIndexError)) throw error;
      toast.add({ title: error.message });
      return index;
    }
  });
}

/** Renames an asset; a file-backed one is moved on disk. The index is checked before anything moves. */
export async function renameAsset(item: AssetItem, to: string): Promise<void> {
  const name = to.replace(/[/\\]/g, '-').trim();
  if (!name || name === item.name) return;
  if (namesIn(item.group).some((taken) => taken !== item.name && sameAssetName(taken, name))) {
    toast.add({ title: `${name} already exists in ${item.group}` });
    return;
  }
  const edit = (current: AssetGroup) => renameAssetRecord(current, item.name, name);
  if (!checkGroupEdit(item.group, edit)) return;
  if (item.path) {
    const target = `${item.path.slice(0, item.path.length - item.name.length)}${name}`;
    if (!(await moveFile(item.path, target))) return;
  }
  editGroup(item.group, edit);
}

/** Removes an asset: an upload leaves the index; a file moves to `archived/`. */
export async function removeAsset(item: AssetItem): Promise<boolean> {
  const edit = (current: AssetGroup) => removeAssetRecord(current, item.name);
  if (!checkGroupEdit(item.group, edit)) return false;
  if (item.path) {
    let target = `archived/${item.path}`;
    for (let n = 2; target in useFiles.getState().listing; n++) target = `archived/${item.path}.${n}`;
    if (!(await moveFile(item.path, target))) return false;
  }
  editGroup(item.group, edit);
  return true;
}

/** Move a selection into another group, or rename/archive an entire group (including its README). */
export async function relocateAssets(from: string, to: string | null, selection?: readonly string[]): Promise<boolean> {
  await flush();
  const state = useFiles.getState();
  if (state.readOnly || isDirty(state)) {
    toast.add({ title: 'Wait for the current edits to save before moving assets.' });
    return false;
  }
  const { assets, index } = deriveModel(state);
  const source = assets.find((entry) => entry.name === from);
  const dest = assets.find((entry) => entry.name === to);
  if (!source || from === to) return false;
  if (to !== null && (!to || cleanGroupName(to) !== to || pathProblem(`assets/${to}/file`))) {
    toast.add({ title: 'Choose a valid group name.' });
    return false;
  }
  const chosen = new Set(selection ?? source.items.map((item) => item.name));
  if (dest && (!selection || dest.items.some((item) => [...chosen].some((name) => sameAssetName(name, item.name))))) {
    toast.add({ title: 'A group or file with that name already exists.' });
    return false;
  }
  const raw = JSON.parse(state.texts[INDEX]!) as Record<string, unknown>;
  const groups = { ...groupsOf(raw) };
  const srcKey = assetGroupKey(groups, from);
  const src = groups[srcKey] ?? { name: from, order: [], files: {} };
  const srcFiles = { ...src.files };
  const moves = new Map<string, string>();
  for (const path of Object.keys(state.listing)) {
    if (!path.startsWith('assets/')) continue;
    const { group, name } = assetGroupOf(path);
    if (group !== from || (selection && !chosen.has(name))) continue;
    const target = to ? `assets/${to}/${name}` : freeName(Object.keys(state.listing), `archived/${path}`);
    moves.set(path, target);
  }
  let order = [...index.groups];
  if (to !== null) {
    const key = assetGroupKey(groups, to);
    const destGroup = selection ? groups[key] ?? { name: to, files: {}, order: [] } : src;
    const files = { ...destGroup.files };
    for (const [id, record] of Object.entries(srcFiles)) {
      if (!selection || chosen.has(record.name)) {
        if (selection && Object.hasOwn(files, id)) {
          toast.add({ title: `${to} already has an upload record at ${id}.` });
          return false;
        }
        files[id] = record;
        delete srcFiles[id];
      }
    }
    const ordered = selection ? [...(dest?.items.map((item) => item.name) ?? []), ...chosen] : src.order;
    groups[key] = { ...destGroup, name: to, files, order: ordered ?? [] };
    if (!selection) order = order.map((id) => id === srcKey ? key : id);
    if (!order.includes(key)) order.push(key);
  }
  if (selection) {
    groups[srcKey] = { ...src, files: srcFiles, order: (src.order ?? []).filter((name) => !chosen.has(name)) };
  } else {
    delete groups[srcKey];
    order = order.filter((id) => id !== srcKey);
  }
  return publishAssetMove(moves, { ...raw, groups: order, assetGroups: groups });
}

/** Font file extensions. */
const FONT = /\.(woff2?|ttf|otf|ttc)$/i;

/**
 * Uploads font files to `fonts/` and lists them in `type.fonts` (family,
 * weight and style read from the file name), adding a family stack for
 * each new family. Each file is read first (lib/font-import.ts): one that is
 * no loadable font, or whose licence forbids embedding, is refused with the
 * reason, and one already in `fonts/` (same bytes) is not added again. One
 * whose licence cannot be read (WOFF2) is added only once the person
 * confirms its licence in the page's dialog (lib/license-ask.ts); the yes
 * covers only the files the dialog named (their place and SHA-256), and a
 * file that needs confirming only after the listing changed is asked about in
 * turn (`confirmFontImport`). Its `type.fonts` entry then records
 * `licenseConfirmed` and `licenseConfirmedSha256` bound to the written bytes.
 * Returns the families added.
 */
export async function uploadFonts(files: readonly File[], added?: ImportedFile[]): Promise<string[]> {
  const fonts = files.filter((file) => FONT.test(file.name));
  if (useFiles.getState().readOnly) return [];
  if (!fonts.length) {
    toast.add({ title: 'Choose .woff2, .woff, .ttf or .otf files' });
    return [];
  }
  const candidates = await readFontCandidates(fonts);
  const plan = await confirmFontImport(
    candidates,
    () => useFiles.getState().listing,
    (names) => fontLicenseAsk.ask(names),
    () => useFiles.getState().readOnly,
  );
  if (useFiles.getState().readOnly) return [];
  if (plan.unconfirmed.length) {
    toast.add({
      title: plan.unconfirmed.length === 1 ? `${plan.unconfirmed[0]!.name} was not added` : `${plan.unconfirmed.length} font files were not added`,
      description: `${plan.unconfirmed.length === 1 ? 'Its licence was' : 'Their licences were'} not confirmed.`,
    });
  }
  if (plan.rejected.length) {
    toast.add({
      title: plan.rejected.length === 1 ? `${plan.rejected[0]!.name} was not added` : `${plan.rejected.length} font files were not added`,
      description: plan.rejected.map(({ name, reason }) => (plan.rejected.length === 1 ? `It cannot be used: ${reason}.` : `${name}: ${reason}.`)).join('\n'),
    });
  }
  if (plan.duplicates.length) {
    toast.add({
      title: plan.duplicates.length === 1 ? 'This font is already in the system' : `${plan.duplicates.length} fonts are already in the system`,
      description: plan.duplicates.map(({ name, path }) => `${name} is ${path}`).join('\n'),
    });
  }
  if (!plan.add.length) return [];
  const entries = plan.add.map(({ name, path, index, sha256, licenseConfirmed }) => ({
    path,
    file: fonts[index]!,
    data: new Blob([new Uint8Array(candidates[index]!.bytes)]),
    sha256,
    face: guessFontFace(name),
    licenseConfirmed,
  }));
  if (!(await writeFiles(entries.map((entry) => ({ path: entry.path, data: entry.data, createOnly: true }))))) return [];
  for (const { file, path } of entries) added?.push({ file, fontPath: path });
  const families = [...new Set(entries.map((entry) => entry.face.family))];
  editTokens((raw) => {
    let next = addFontFiles(
      raw,
      entries.map((entry) => ({
        family: entry.face.family,
        file: entry.path,
        weight: entry.face.weight,
        style: entry.face.style,
        ...(entry.licenseConfirmed ? { licenseConfirmed: true as const, licenseConfirmedSha256: entry.sha256 } : {}),
      })),
    );
    for (const family of families) next = ensureFamily(next, family, `"${family}", sans-serif`).raw;
    return next;
  });
  toast.add({ title: `Added ${entries.length} font ${entries.length === 1 ? 'file' : 'files'}`, description: families.join(', ') });
  return families;
}

/**
 * Takes dropped brand files: fonts go to `fonts/`, everything else into an
 * asset group named after its top folder (or "Other").
 */
export async function importBrandFiles(files: readonly File[]): Promise<ImportedFile[]> {
  const fonts = files.filter((file) => FONT.test(file.name));
  const others = files.filter((file) => !FONT.test(file.name) && !file.name.startsWith('.'));
  const added: ImportedFile[] = [];
  if (fonts.length) await uploadFonts(fonts, added);
  const byGroup = new Map<string, File[]>();
  for (const file of others) {
    const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
    const parts = relative.split('/').filter(Boolean);
    const group = cleanGroupName(parts.length >= 2 ? parts[0]! : 'Other') || 'Other';
    byGroup.set(group, [...(byGroup.get(group) ?? []), file]);
  }
  for (const [group, list] of byGroup) await uploadAssets(group, list, true, added);
  return added;
}

/** Remove exactly the item that landed, even when a duplicate was given a new name. */
export async function removeImportedFile(item: ImportedFile): Promise<boolean> {
  if ('fontPath' in item) {
    if (!(await deleteFiles([item.fontPath])).length) return false;
    editTokens((raw) => removeFontFile(raw, item.fontPath));
  } else {
    return removeAsset(item.asset);
  }
  return true;
}

/** Says why an undo or redo changed nothing. */
function refused(what: 'undo' | 'redo'): void {
  toast.add({ title: `Cannot ${what} this step`, description: 'The same part was changed elsewhere since. Their change is kept; edit it by hand.' });
}

/** ⌘Z: reverts the viewer's newest step, keeping changes made elsewhere since. */
export function undo(): void {
  if (useFiles.getState().undoStep() === 'conflict') refused('undo');
}

/** ⇧⌘Z: reapplies the newest undone step, keeping changes made elsewhere since. */
export function redo(): void {
  if (useFiles.getState().redoStep() === 'conflict') refused('redo');
}
