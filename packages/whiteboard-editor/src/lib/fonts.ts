import { BOARD_DISPLAY_FONT_STACK, BOARD_SANS_FONT_STACK } from '@openartifactsai/whiteboard-core';

/** The board's typefaces live in whiteboard-core, which Design's sections share. */
export { BOARD_DISPLAY_FONT_STACK, BOARD_MONO_FONT_STACK, BOARD_SANS_FONT_STACK } from '@openartifactsai/whiteboard-core';

/** Text above this size uses the display face. */
export function isDisplayFontSize(px: number): boolean {
  return px > 16;
}

/** The family stack for a font size. */
export function boardFontFamily(px: number): string {
  return isDisplayFontSize(px) ? BOARD_DISPLAY_FONT_STACK : BOARD_SANS_FONT_STACK;
}

/** A CSS `font` shorthand for canvas measuring. */
export function boardFont(px: number, options: { weight?: number; italic?: boolean } = {}): string {
  return `${options.italic ? 'italic ' : ''}${options.weight ?? 400} ${px}px ${boardFontFamily(px)}`;
}

/** Runs `onLoaded` whenever web fonts finish loading (text must be re-measured). */
export function onBoardFontsLoaded(onLoaded: () => void, doc: Document = document): () => void {
  const fonts = doc.fonts;
  if (!fonts?.addEventListener) return () => undefined;
  let active = true;
  fonts.addEventListener('loadingdone', onLoaded);
  void fonts.ready.then(() => active && onLoaded());
  return () => {
    active = false;
    fonts.removeEventListener('loadingdone', onLoaded);
  };
}
