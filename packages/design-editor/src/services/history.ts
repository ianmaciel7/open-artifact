/**
 * Version history of the design: the Design adapter of the shared history
 * controller (`@openartifactsai/editor-kit`, history.ts). A preview of a version is its
 * canvas.json and its artboards' files (drawn by `HistoryPreview`, alone or
 * beside another version). One
 * artboard can be restored on its own, with its place on the canvas when
 * it is no longer there.
 */

import { normalizeCanvas, type Canvas } from '@openartifactsai/design-core';
import { ArtifactError, useCapability, type FileListing, type HistoryCapability } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { createHistory } from '@openartifactsai/editor-kit';
import { useDocument } from '../state/document.ts';
import { artifactPath } from './session.ts';
import { settle } from './sync.ts';

const SHA256_HEX = /^[0-9a-f]{64}$/i;

function cloneListing(files: FileListing): FileListing {
  const copy: FileListing = {};
  for (const [path, entry] of Object.entries(files)) {
    copy[path] = { ...entry };
  }
  return copy;
}

function sameListing(a: FileListing, b: FileListing): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    const entryA = a[key];
    const entryB = b[key];
    if (!entryA || !entryB) return false;
    if (typeof entryA.sha256 !== 'string' || typeof entryB.sha256 !== 'string') return false;
    if (entryA.sha256.toLowerCase() !== entryB.sha256.toLowerCase() || entryA.size !== entryB.size) return false;
  }
  return true;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest !== 'function') throw new ArtifactError('unavailable', 'The browser cannot verify version file bytes.');
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A version loaded for preview. */
export interface VersionPreview {
  n: number;
  canvas: Canvas;
  /** Every file it had, as one text: another one when the newest version grew. */
  state: string;
  /** The same of what its artboards draw with: styles, fonts, pictures (`parts`: and one another). */
  assets: string;
  parts: string;
  /** Exact file listing (path -> sha256/size) verified when this preview was loaded. */
  files: FileListing;
  /** Artboard sources by project path. */
  boards: Record<string, string>;
}

/** The design's history. */
export const designHistory = createHistory<VersionPreview>({
  noun: 'design',
  notify: (message) => toast.add(message),
  // Edits not written yet go out first: a restore must not be overwritten by them.
  settle,
  async loadPreview(history, n) {
    // The newest version can grow while it is read: then it is read again, so its parts belong together.
    // One still growing, or with a file that cannot be read, on the third try is not shown.
    for (let tries = 1; ; tries++) {
      const files = await history.files(n);
      const preview = await readVersion(history, n, files).catch((error: unknown) => (tries < 3 ? null : Promise.reject(error)));
      const state = JSON.stringify(await history.files(n));
      if (preview && state === preview.state) return preview;
      if (tries >= 3) throw new Error('it kept changing while it was read');
    }
  },
});

async function readVersion(history: HistoryCapability, n: number, files: FileListing): Promise<VersionPreview> {
  const canvasText = files['project/canvas.json'] ? await history.read(n, 'project/canvas.json') : null;
  const canvas = normalizeCanvas(canvasText ? JSON.parse(canvasText) : {});
  // Artboards on the canvas of that version (their sources load in parallel).
  const paths = Object.keys(canvas.boards).filter((path) => files[artifactPath(path)]);
  const texts = await Promise.all(paths.map((path) => history.read(n, artifactPath(path))));
  const boards: Record<string, string> = {};
  paths.forEach((path, i) => {
    boards[path] = texts[i]!;
  });
  const drawn = Object.entries(files).filter(([path]) => path.startsWith('project/') && path !== 'project/canvas.json');
  return {
    n,
    state: JSON.stringify(files),
    assets: JSON.stringify(drawn.filter(([path]) => !path.endsWith('.dc.html'))),
    parts: JSON.stringify(drawn),
    files: cloneListing(files),
    canvas,
    boards,
  };
}

function verifiedListingFor(n: number): FileListing | undefined {
  const state = useHistory.getState();
  if (state.preview?.n === n) return state.preview.files;
  if (state.compared?.after.n === n) return state.compared.after.preview.files;
  if (state.compared?.before.n === n) return state.compared.before.preview.files;
  return undefined;
}

/** The history store. */
export const useHistory = designHistory.store;
/** The history capability, once {@link startHistory} found it. */
export const historyCapability = designHistory.capability;
/** Opens or closes the panel. */
export const toggleHistory = designHistory.toggle;
/** Shows version `n` read-only (`null`: back to the current files). */
export const previewVersion = designHistory.preview;
/** Restores the whole version. */
export const restoreVersion = designHistory.restore;

/** Finds the capability. */
export async function startHistory(): Promise<void> {
  designHistory.start(await useCapability('history'));
}

/**
 * Reads an artboard's source as version `n` left it (`<dc-import>`), bound to
 * that preview's verified file listing and SHA-256 digest so files from
 * different revisions can never mix. One that version did not have is an error,
 * as it was then: the current file never stands in for it.
 */
export async function versionSource(n: number, path: string, expected?: FileListing): Promise<string> {
  const history = historyCapability();
  if (!history) throw new Error('The version history is not available.');
  if (typeof history.readBytes !== 'function') {
    throw new ArtifactError('unavailable', 'The version history cannot verify file bytes.');
  }
  const fullPath = artifactPath(path);
  const expectedFiles = expected ? cloneListing(expected) : (verifiedListingFor(n) ?? cloneListing(await history.files(n)));
  const entry = expectedFiles[fullPath];
  if (!entry) throw new ArtifactError('not_found', `${path} did not exist in version ${n}.`);
  if (typeof entry.sha256 !== 'string' || !SHA256_HEX.test(entry.sha256) || typeof entry.size !== 'number' || !Number.isInteger(entry.size) || entry.size < 0) {
    throw new ArtifactError('conflict', `${path} in version ${n} has no verified digest.`);
  }
  const expectedSha = entry.sha256.toLowerCase();
  const raw = await history.readBytes(n, fullPath);
  const bytes = new Uint8Array(raw);
  if (bytes.byteLength !== entry.size) {
    throw new ArtifactError('conflict', `${path} changed while version ${n} was open.`);
  }
  const actualSha = await sha256Hex(bytes);
  if (actualSha !== expectedSha) {
    throw new ArtifactError('conflict', `${path} changed while version ${n} was open.`, [{ path: fullPath, expected: expectedSha, actual: actualSha }]);
  }
  const currentFiles = await history.files(n);
  if (!sameListing(expectedFiles, currentFiles)) {
    throw new ArtifactError('conflict', `Version ${n} changed while reading ${path}.`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ArtifactError('unavailable', `${path} in version ${n} is not valid UTF-8.`);
  }
}

/**
 * Restores one artboard as version `n` left it: its file, and its place on
 * the canvas when it is no longer there.
 */
export async function restoreBoard(n: number, path: string): Promise<void> {
  const name = path.replace(/\.dc\.html$/, '');
  const changed = await designHistory.restorePaths(n, [artifactPath(path)], 'The artboard');
  if (!changed) return;
  const preview = useHistory.getState().preview;
  const entry = preview?.n === n ? preview.canvas.boards[path] : undefined;
  const doc = useDocument.getState();
  const readd = Boolean(entry && !doc.canvas.boards[path] && !doc.readOnly);
  if (entry && readd) {
    doc.updateCanvas((canvas) => ({
      ...canvas,
      boards: { ...canvas.boards, [path]: { ...entry, ...(entry.page && !canvas.pages.some((p) => p.id === entry.page) ? { page: undefined } : {}) } },
      order: canvas.order.includes(path) ? canvas.order : [...canvas.order, path],
    }));
  }
  toast.add({ title: changed.length || readd ? `Restored ${name} from version ${n}` : `${name} already matches version ${n}` });
}
