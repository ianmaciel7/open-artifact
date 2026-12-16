import { MAX_HTML_CHARS, MAX_HTML_STATE_CHARS } from '@openartifactsai/whiteboard-core';
import { embedRefusal } from '@openartifactsai/whiteboard-core/embed-runtime';

/** Validation shared by project checks and the Design HTML editor. */
export function checkHtmlNote(note: { html?: unknown; htmlState?: unknown }): string | undefined {
  if (typeof note.html !== 'string' || !note.html.trim() || note.html.length > MAX_HTML_CHARS) return 'HTML source is missing or too long.';
  const refusal = embedRefusal(note.html);
  if (refusal) return refusal;
  if (note.htmlState === undefined) return undefined;
  if (typeof note.htmlState !== 'string' || note.htmlState.length > MAX_HTML_STATE_CHARS) return 'Saved state is not valid bounded JSON.';
  try { JSON.parse(note.htmlState); } catch { return 'Saved state is not valid bounded JSON.'; }
}
