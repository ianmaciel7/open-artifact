/**
 * Version history of the design: the Design adapter of the shared history
 * controller (`@openartifactsai/editor-kit`, history.ts). A preview of a version is its
 * canvas.json and its artboards' files (drawn by `HistoryPreview`, alone or
 * beside another version). One
 * artboard can be restored on its own, with its place on the canvas when
 * it is no longer there.
 */

import { normalizeCanvas, type Canvas } from '@openartifactsai/design-core';
import { useCapability, type FileListing, type HistoryCapability } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { createHistory } from '@openartifactsai/editor-kit';
import { useDocument } from '../state/document.ts';
import { artifactPath } from './session.ts';
import { settle } from './sync.ts';

/** A version loaded for preview. */
export interface VersionPreview {
  n: number;
  canvas: Canvas;
  /** Every file it had, as one text: another one when the newest version grew. */
  state: string;
  /** The same of what its artboards draw with: styles, fonts, pictures (`parts`: and one another). */
  assets: string;
  parts: string;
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
  return { n, state: JSON.stringify(files), assets: JSON.stringify(drawn.filter(([path]) => !path.endsWith('.dc.html'))), parts: JSON.stringify(drawn), canvas, boards };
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
 * Reads an artboard's source as version `n` left it (`<dc-import>`). One that version did not have is an error, as it
 * was then: the current file never stands in for it.
 */
export async function versionSource(n: number, path: string): Promise<string> {
  const history = historyCapability();
  if (!history) throw new Error('The version history is not available.');
  return history.read(n, artifactPath(path));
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
