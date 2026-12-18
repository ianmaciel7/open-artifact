import { MAX_HTML_CHARS, MAX_HTML_STATE_CHARS } from '@openartifactsai/whiteboard-core';
import { embedRefusal } from '@openartifactsai/whiteboard-core/embed-runtime';

export const MAX_HTML_POSTER_BYTES = 512 * 1024;
const PNG_PREFIX = 'data:image/png;base64,';

/** Accept an inline static PNG only. Check signature/IHDR and bound decode size before displaying it. */
export function htmlPosterSource(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)) return;
  const base64 = value.slice(PNG_PREFIX.length);
  if (base64.length < 44 || base64.length % 4 || base64.length > Math.ceil(MAX_HTML_POSTER_BYTES / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.length / 4 * 3 - padding > MAX_HTML_POSTER_BYTES) return;
  const bytes = atob(base64);
  if (!bytes.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR')) return;
  const dimension = (i: number) => bytes.charCodeAt(i) * 0x1000000 + bytes.charCodeAt(i + 1) * 0x10000
    + bytes.charCodeAt(i + 2) * 0x100 + bytes.charCodeAt(i + 3);
  const width = dimension(16), height = dimension(20);
  if (width < 1 || height < 1 || width > 2048 || height > 2048) return;
  let hasImage = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = dimension(offset), type = bytes.slice(offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > bytes.length || type === 'acTL' || type === 'fcTL' || type === 'fdAT') return;
    if (type === 'IDAT') hasImage = true;
    if (type === 'IEND') return hasImage && length === 0 && next === bytes.length ? value : undefined;
    offset = next;
  }
}

/** Validation shared by project checks and the Design HTML editor. */
export function checkHtmlNote(note: { html?: unknown; htmlState?: unknown; htmlPoster?: unknown }): string | undefined {
  if (typeof note.html !== 'string' || !note.html.trim() || note.html.length > MAX_HTML_CHARS) return 'HTML source is missing or too long.';
  const refusal = embedRefusal(note.html);
  if (refusal) return refusal;
  if (note.htmlPoster !== undefined && !htmlPosterSource(note.htmlPoster)) return 'Static preview must be an inline PNG up to 512 KiB and 2048 × 2048.';
  if (note.htmlState === undefined) return undefined;
  if (typeof note.htmlState !== 'string' || note.htmlState.length > MAX_HTML_STATE_CHARS) return 'Saved state is not valid bounded JSON.';
  try { JSON.parse(note.htmlState); } catch { return 'Saved state is not valid bounded JSON.'; }
}
