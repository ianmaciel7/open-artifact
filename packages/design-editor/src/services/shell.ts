/**
 * The bridge to an Open Artifacts Shell framing this page: the editor
 * reports its agent status and export formats, runs the exports the Shell's
 * Export tab asks for, and tells the Shell it applies file changes itself
 * (so the Shell never reloads the frame under the viewer).
 */

import type { ChromeReport, ShellConnection } from '@openartifactsai/runtime';
import { agentChrome, chromeReporter, mayExportHere } from '@openartifactsai/editor-kit';
import { exportFormats, exportJob, selectedArtboard, type ExportScene } from '../lib/export-formats.ts';
import { useDocument, type SaveState } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { useAgent } from './agent.ts';
import { exportBusy, pageArtboards, pageOfBoard, pngOptions, runJob } from './export.ts';
import { useComments, canComment } from './comments.ts';
import { session } from './session.ts';
import { collabChromeReport, handleCollabCommand, subscribeCollab } from './collab.ts';
import { openLinkedSelection } from './page-link.ts';
import { leadMember } from '../lib/selection.ts';

/** A page action the artifact menu lists. */
type ChromeAction = NonNullable<ChromeReport['actions']>[number];

/** What the Export tab (or, without a Shell, the focused view's Export menu) depends on now. */
export function exportScene(): ExportScene {
  const view = useView.getState();
  const { boards } = useDocument.getState().canvas;
  const path = selectedArtboard(view, boards);
  const entry = path ? boards[path] : undefined;
  const page = path ? pageOfBoard(path) : view.page;
  const sizes = entry ? pngOptions(entry.w, entry.h) : null;
  const width = view.mode === 'focused' ? view.focusedExportWidth : null;
  const preview = entry && width ? pngOptions(width, entry.h) : null;
  return {
    artboard: path && sizes ? { path, png: [sizes[0]!.fits, sizes[1]!.fits],
      ...(preview && width ? { preview: { width, fits: [preview[0]!.fits, preview[1]!.fits] } } : {}),
      ...(view.mode === 'canvas' && view.selection.kind === 'elements' && view.selection.items.length === 1 && view.selection.board === path ? { element: true } : {}),
    } : null,
    page,
    pageArtboards: pageArtboards(page).length,
    canvasArtboards: Object.keys(boards).length,
  };
}

/** The Shell's save state of ours. */
function savedOf(save: SaveState): NonNullable<ChromeReport['saved']> {
  switch (save) {
    case 'saved':
      return 'saved';
    case 'saving':
      return 'saving';
    // Edits waiting out the save debounce: on their way, not failed (a failed save is `offline` or `error`).
    case 'dirty':
      return 'saving';
    case 'error':
      return 'unsaved';
    case 'offline':
      return 'reconnecting';
    case 'readonly':
      return 'readonly';
  }
}

/** Runs one `export_format` from the Shell and tells it what became of it. */
async function runFormat(shell: ShellConnection, request: string, format: string, variant: string | undefined): Promise<void> {
  if (!mayExportHere(session().viewer.role, session().downloads)) return shell.exportState(request, 'unsupported');
  if (exportBusy()) return shell.exportState(request, 'busy');
  const job = exportJob(exportScene(), format, variant);
  if (!job) return shell.exportState(request, 'unsupported');
  shell.exportState(request, 'started');
  const outcome = await runJob(job);
  if (outcome.state === 'failed') shell.exportState(request, 'failed', outcome.reason);
  else shell.exportState(request, outcome.state);
}

/** The artifact menu's item that moves the canvas toolbar between the top and the bottom (this browser's choice). */
const TOOLBAR_ACTION = 'toolbar_position';

/** The artifact menu's toolbar item, named for what it does next. */
export function toolbarAction(top: boolean): ChromeAction {
  return { id: TOOLBAR_ACTION, label: top ? 'Move toolbar to bottom' : 'Move toolbar to top' };
}

/** Starts reporting to the Shell, if there is one. */
export function startShellBridge(): void {
  const shell = session().shell;
  if (!shell) return;
  const report = chromeReporter(shell, () => {
    const doc = useDocument.getState();
    const { mode, selection, toolbarTop } = useView.getState();
    const hasSelection = leadMember(selection) !== null;
    const actions: ChromeAction[] = [];
    if (mode === 'canvas' && hasSelection && useComments.getState().available && canComment()) actions.push({ id: 'comment_selection' });
    // The toolbar is on the canvas only: the focused view has none to move.
    if (mode === 'canvas') actions.push(toolbarAction(toolbarTop));
    return {
      actions,
      agent: agentChrome(useAgent.getState().status),
      exports: false,
      formats: mayExportHere(session().viewer.role, session().downloads) ? exportFormats(exportScene()) : [],
      hasContent: doc.status === 'ready' && Object.keys(doc.canvas.boards).length > 0,
      ...(doc.status === 'ready' ? { saved: savedOf(doc.save) } : {}),
      ...collabChromeReport(),
    };
  });
  report();
  shell.currentDesignPage(useView.getState().page);
  useAgent.subscribe(report);
  useDocument.subscribe(report);
  subscribeCollab(report);
  // Not on every camera move: only what changes which artboards the tab exports.
  useView.subscribe((state, previous) => {
    if (state.page !== previous.page) shell.currentDesignPage(state.page);
    if (state.selection !== previous.selection || state.page !== previous.page || state.mode !== previous.mode || state.focused !== previous.focused || state.focusedExportWidth !== previous.focusedExportWidth || state.toolbarTop !== previous.toolbarTop) report();
  });
  // The sync service merges remote changes live.
  shell.onFilesChanged(() => true);
  shell.onCommand((command) => {
    if (handleCollabCommand(command)) return;
    if (command.cmd === 'goto_element') {
      openLinkedSelection(command.id);
      return;
    }
    if (command.cmd === 'action' && command.id === TOOLBAR_ACTION) {
      const view = useView.getState();
      view.setToolbarTop(!view.toolbarTop);
      return;
    }
    if (command.cmd === 'exports') return [];
    if (command.cmd === 'export_format') void runFormat(shell, command.request, command.format, command.variant);
  });
}
