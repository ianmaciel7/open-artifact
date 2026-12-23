import type { CSSProperties } from 'react';
import { BOARD_SANS_FONT_STACK, BOARD_THEME_COLORS, sectionFillColor, sectionInkColor, sectionLineColor } from '@openartifactsai/whiteboard-core';

/**
 * The CSS variables a Design section is drawn with: the Whiteboard section's
 * neutral (white) colors for each scheme, its paper, and the family its title
 * is set in. Read from whiteboard-core so the two never drift apart.
 */
export const sectionTheme = {
  ...Object.fromEntries((['light', 'dark'] as const).flatMap(scheme => [
    [`--section-fill-${scheme}`, sectionFillColor('white', scheme)],
    [`--section-line-${scheme}`, sectionLineColor('white', scheme)],
    [`--section-ink-${scheme}`, sectionInkColor('white', scheme)],
    [`--section-paper-${scheme}`, BOARD_THEME_COLORS[scheme].paper],
  ])),
  '--section-face': BOARD_SANS_FONT_STACK,
} as CSSProperties;
