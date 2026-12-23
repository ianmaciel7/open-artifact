/**
 * The bridge to an Open Artifacts Shell framing this page: the editor
 * reports its agent status, save state (with Save now), comments and
 * history (the Shell draws them) and tells the Shell it applies file
 * changes itself (so the Shell never reloads the frame under the viewer).
 */

import { agentChrome, chromeReporter } from '@openartifactsai/editor-kit';
import type { ChromeReport } from '@openartifactsai/runtime';
import { useFiles } from '../state/files.ts';
import { saveNowAction, shellSaved } from '../lib/shell-save.ts';
import { session } from './session.ts';
import { saveNow } from './sync.ts';
import { useAgent } from './agent.ts';
import { collabChromeReport, handleCollabCommand, subscribeCollab } from './collab.ts';

/** Starts reporting to the Shell, if there is one. */
export function startShellBridge(): void {
  const shell = session().shell;
  if (!shell) return;
  // Sent only when it changed.
  const report = chromeReporter(shell, () => {
    const files = useFiles.getState();
    return {
      agent: agentChrome(useAgent.getState().status),
      exports: false,
      ...(files.status === 'ready' ? { saved: shellSaved(files.save, files.conflicts.length > 0), actions: [saveNowAction(files)] } : {}),
      ...collabChromeReport(),
    };
  });
  report();
  useAgent.subscribe(report);
  useFiles.subscribe(report);
  subscribeCollab(report);
  // The sync service merges remote changes live.
  shell.onFilesChanged(() => true);
  shell.onCommand((command) => {
    if (command.cmd === 'exports') return [];
    if (command.cmd === 'export_format') return shell.exportState(command.request, 'unsupported');
    if (command.cmd === 'action' && command.id === 'save_now') {
      if (!saveNowAction(useFiles.getState()).disabled) void saveNow();
      return undefined;
    }
    handleCollabCommand(command);
    return undefined;
  });
}
