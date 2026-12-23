/**
 * The board's typefaces. Generic system stacks: every viewer (and the PNG
 * exporter, which measures with canvas) resolves the same family locally.
 * Design's section titles use the same sans stack, so they read as the
 * Whiteboard's sections do.
 */

/** Sans stack for body text. */
export const BOARD_SANS_FONT_STACK = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Stack for large text (titles, huge). */
export const BOARD_DISPLAY_FONT_STACK = BOARD_SANS_FONT_STACK;
/** Monospace stack for inline code. */
export const BOARD_MONO_FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
