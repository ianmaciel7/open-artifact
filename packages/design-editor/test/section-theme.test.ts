import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BOARD_SANS_FONT_STACK, sectionFillColor, sectionInkColor, sectionLineColor } from '@openartifactsai/whiteboard-core';
import { sectionTheme } from '../src/lib/section-theme.ts';

const css = readFileSync(new URL('../src/components/section-backdrop.css', import.meta.url), 'utf8');

describe('section theme', () => {
  it("names the Whiteboard section's own family, from the stack the board and its exporter use", () => {
    assert.equal(sectionTheme['--section-face' as keyof typeof sectionTheme], BOARD_SANS_FONT_STACK);
  });

  it("keeps the Whiteboard section's neutral colors for both schemes", () => {
    for (const scheme of ['light', 'dark'] as const) {
      const vars = sectionTheme as Record<string, unknown>;
      assert.equal(vars[`--section-fill-${scheme}`], sectionFillColor('white', scheme));
      assert.equal(vars[`--section-line-${scheme}`], sectionLineColor('white', scheme));
      assert.equal(vars[`--section-ink-${scheme}`], sectionInkColor('white', scheme));
    }
  });

  it('sets the section title and its rename field in that family, with no family of their own', () => {
    const declarations = [...css.matchAll(/(?:^|[;{\s])(font(?:-family)?)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]);
    assert.ok(declarations.length >= 2, 'the title and its field set a family');
    for (const [property, value] of declarations) {
      assert.match(value, /var\(--section-face\)$/, `${property}: ${value}`);
    }
    assert.match(css, /\.design-section-title\s*\{[^}]*font:\s*400 16px\/22px var\(--section-face\);/);
    assert.match(css, /\.design-section-title-input\s*\{[^}]*font-family:\s*var\(--section-face\);/);
  });
});
