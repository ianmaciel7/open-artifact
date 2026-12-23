/**
 * The family cell text is drawn and measured in: `--ui-font-cells` (styles/theme.css), the workbook's own stack. The
 * chrome's `--ui-font-sans` starts with the bundled Inter instead, so cells read the variable, not the body's family.
 */
export const CELLS_FONT_VAR = '--ui-font-cells';

/** The cells' family on a computed style, else the family it inherits. */
export function cellsFontFamilyOf(style: Pick<CSSStyleDeclaration, 'fontFamily' | 'getPropertyValue'>): string {
  return style.getPropertyValue(CELLS_FONT_VAR).trim() || style.fontFamily;
}
