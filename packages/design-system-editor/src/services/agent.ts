/**
 * Working with the agent: the view context it receives with the viewer's
 * next message, "Send to agent", and the prepared requests the page offers
 * (fix a contrast pair, change the cover, build the system from a source).
 *
 * Names and text taken from the system (token names, component names,
 * preview errors) were written by someone else and are fenced as untrusted
 * data. Only what the viewer typed goes in as their own words.
 */

import { fenceUntrusted, type AgentRequest, type AgentSendResult, type AgentStatus } from '@openartifactsai/runtime';
import { ASK_TOO_LONG, agentResultMessage, askTooLong, sendFailure, watchAgentStatus } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { create } from 'zustand';
import { isDirty, useFiles } from '../state/files.ts';
import { useView, type Focus } from '../state/view.ts';
import { session } from './session.ts';
import { focusSnapshot } from '../lib/focus-snapshot.ts';
import { currentFocus } from '../lib/stale-focus.ts';

/** Live agent status. */
export const useAgent = create<{ status: AgentStatus }>()(() => ({
  status: { available: false, busy: false, name: 'Agent' },
}));

/** What the viewer has on screen, as the agent receives it. */
export interface SystemViewContext {
  type: 'design-system';
  section: string;
  focus: Focus | null;
  /** The theme the swatches show. */
  theme: string | null;
  /** The file open in the Files section. */
  file: string | null;
  /** Unsaved changes: re-read files before editing. */
  dirty: boolean;
  /** Hand edits made in this tab; when it changes, re-read before editing. */
  edits: number;
  readOnly: boolean;
}

/** The view context right now. */
export function currentViewContext(): SystemViewContext {
  const view = useView.getState();
  const files = useFiles.getState();
  return {
    type: 'design-system',
    section: view.section,
    // Checked against the catalog now: a component renamed or deleted since it was selected is not named.
    focus: currentFocus(),
    theme: view.theme,
    file: view.section === 'files' ? view.file : null,
    dirty: isDirty(files),
    edits: files.edits,
    readOnly: files.readOnly,
  };
}

/** Publishes the view context whenever it changes, and follows the agent's status. */
export function startPresence(): void {
  const { room, agent } = session();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = '';
  const publish = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const context = currentViewContext();
      const text = JSON.stringify(context);
      if (text === last || !room) return;
      last = text;
      room.presence({ viewContext: context }).catch(() => undefined);
    }, 400);
  };
  useView.subscribe(publish);
  useFiles.subscribe((state, previous) => {
    if (state.edits !== previous.edits || state.save !== previous.save || state.readOnly !== previous.readOnly) publish();
  });
  publish();
  watchAgentStatus(agent, (status) => useAgent.setState({ status }));
}

/** Describes a send result to the viewer. */
function report(result: AgentSendResult): void {
  toast.add(agentResultMessage(result, 'this design system', useAgent.getState().status));
}

/** Describes what the viewer focused, fenced (names come from the system's files). */
function describeFocus(focus: Focus | null): string | null {
  if (!focus) return null;
  const what = focus.family ? `${focus.kind} in ${focus.family}` : focus.kind;
  return fenceUntrusted(`${what}: ${focus.name}`, { label: 'what the viewer selected' });
}

/** Sends a request; `title` labels it for the agent and in logs. */
async function send(
  title: string,
  parts: (string | null)[],
  context: Record<string, unknown> = {},
  shown: Pick<AgentRequest, 'userText' | 'selectionSnapshot'> = {},
): Promise<AgentSendResult | null> {
  const { agent, isOwner } = session();
  if (!isOwner) {
    toast.add({ title: 'Only the owner can send requests to the agent', description: 'Leave a comment instead.' });
    return null;
  }
  if (!agent) {
    toast.add({ title: 'No agent is connected', description: 'Ask your agent to open this design system again.' });
    return null;
  }
  try {
    const result = await agent.send({ title, text: parts.filter(Boolean).join('\n\n'), context: { view: currentViewContext(), ...context }, ...shown });
    report(result);
    return result;
  } catch (error) {
    const result = sendFailure(error);
    report(result);
    return result;
  }
}

/** "Send to agent": the viewer's request about what they focused; words over the Ask limit are refused, not cut. */
export async function sendToAgent(message: string): Promise<AgentSendResult | null> {
  const text = message.trim();
  if (!text) return null;
  if (askTooLong(text)) {
    toast.add({ title: ASK_TOO_LONG });
    return null;
  }
  // Checked against the catalog now, so a component renamed or deleted since it was selected is not named.
  const focus = currentFocus();
  // Taken now, when Send is pressed: the app showing the request names what was focused then.
  const snapshot = focusSnapshot(focus);
  return send('Send to agent', [text, describeFocus(focus)], {}, { userText: text, ...(snapshot ? { selectionSnapshot: snapshot } : {}) });
}

/** A contrast pair that fails its threshold. */
export interface ContrastIssue {
  theme: string;
  foreground: string;
  background: string;
  ratio: number;
  required: number;
}

/** "Ask agent to fix" for low-contrast pairs. */
export async function askToFixContrast(issues: readonly ContrastIssue[]): Promise<void> {
  if (!issues.length) return;
  const listed = issues
    .map((issue) => `${issue.foreground} on ${issue.background} (theme ${issue.theme}): ${issue.ratio.toFixed(2)}:1, needs ${issue.required}:1`)
    .join('\n');
  await send(
    'Ask agent to fix',
    [
      'Fix the color contrast of these token pairs in tokens.json so each meets its threshold in every theme. Change as little as possible, keep each color recognizably the same hue, and note any value you had to keep in its usage text.',
      fenceUntrusted(listed, { label: 'contrast findings' }),
    ],
    { contrast: issues },
  );
}

/** "Ask agent to fix" for a component preview that threw. */
export async function askToFixPreview(component: string, message: string): Promise<void> {
  await send('Ask agent to fix', [
    `The preview of a component fails to render. Fix components/<name>/preview.html (or the bundle, if the error is there).`,
    fenceUntrusted(`component: ${component}\nerror: ${message}`, { label: 'preview error' }),
  ]);
}

export { REQUESTS } from '../lib/requests.ts';

/** Sends one of the prepared requests, with the viewer's extra words appended. */
export async function sendPrepared(text: string, extra = '', title = 'Send to agent'): Promise<AgentSendResult | null> {
  return send(title, [`${text}${extra.trim() ? `\n\n${extra.trim()}` : ''}`]);
}
