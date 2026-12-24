/**
 * How wide the Chat pane is beside the page: as the Dev panel is (server-sdk frame/client/shell.ts, `DEV_WIDTH`), which
 * stands in the same place. That script is served as it is, with no imports, so the numbers are here too; a test compares
 * them. The person's width is kept for the artifact on this device, apart from the Dev panel's: that one is in the
 * frame's own storage, which on most hosts is of another origin.
 */

/** In px: the width it starts with, its limits, the most of the window it takes, and what one arrow key adds or takes. */
export const CHAT_WIDTH = { start: 420, min: 320, max: 1200, share: 0.6, step: 24 };

/** The widest it may be in a window this wide. */
export const chatMaxWidth = (room: number): number => Math.max(CHAT_WIDTH.min, Math.min(CHAT_WIDTH.max, Math.floor(room * CHAT_WIDTH.share)));

/** `width` as far as a window this wide has room for it. */
export const chatFit = (width: number, room: number): number => Math.round(Math.min(Math.max(width, CHAT_WIDTH.min), chatMaxWidth(room)));

/** What is kept once the person sets `width`: at the most the window has room for, a larger one chosen before stays chosen. */
export function chatChosen(width: number, before: number, room: number): number {
  const now = chatFit(width, room);
  return now < chatMaxWidth(room) || before < now ? now : before;
}

/** Where a key pressed on the edge takes it; `null` for a key that is not the edge's. To the left the pane is wider. */
export function chatWidthByKey(key: string, width: number, room: number): number | null {
  if (key === 'ArrowLeft') return width + CHAT_WIDTH.step;
  if (key === 'ArrowRight') return width - CHAT_WIDTH.step;
  if (key === 'Home') return CHAT_WIDTH.min;
  if (key === 'End') return chatMaxWidth(room);
  return null;
}

const keyOf = (artifactId: string): string => `open-artifacts.chat-panel.${artifactId}`;

/** The width the person chose for this artifact's Chat on this device, else the one it starts with. */
export function keptChatWidth(artifactId: string): number {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(keyOf(artifactId)) ?? 'null');
    if (typeof kept === 'number' && kept >= CHAT_WIDTH.min && kept <= CHAT_WIDTH.max) return Math.round(kept);
  } catch {
    // Blocked, or not what was written.
  }
  return CHAT_WIDTH.start;
}

/** Keeps it. Without storage it lasts as long as the pane is open. */
export function keepChatWidth(artifactId: string, width: number): void {
  try {
    localStorage.setItem(keyOf(artifactId), JSON.stringify(width));
  } catch {
    // Blocked or full.
  }
}
