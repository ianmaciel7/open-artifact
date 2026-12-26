import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addEntry,
  buildApiCards,
  checkDesignSystem,
  contrastPairs,
  contrastRatio,
  emptySystemIndex,
  familyEntries,
  normalizeTokens,
  parseHex,
  componentProps,
  readProps,
  removeEntry,
  renameEntry,
  setThemedValue,
  stripUsageBlock,
  unclosedCodeFence,
  unclosedUsageMarkers,
  updateStyle,
  withUsageBlock,
  USAGE_END,
  USAGE_START,
} from '../src/index.ts';

const RAW = {
  meta: { source: 'github' },
  color: {
    themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }],
    tokens: [
      { name: 'bg', value: { light: '#ffffff', dark: '#111111' }, usage: 'Page.' },
      { name: 'text', value: '#222222', extra: 1 },
      { name: 'link', value: '{text}' },
    ],
  },
  type: { fonts: [], families: { sans: 'system-ui' }, groups: [{ name: 'Body', family: 'sans', styles: [{ name: 'body', fontSize: 16 }] }] },
};

describe('raw token edits', () => {
  it('sets one theme of a single value and collapses an agreeing map', () => {
    const split = setThemedValue(RAW, 'color', 'text', '#eeeeee', 'dark');
    assert.deepEqual(familyEntries(split, 'color')[1]!.value, { light: '#222222', dark: '#eeeeee' });
    assert.equal(familyEntries(split, 'color')[1]!.extra, 1, 'unknown fields survive');
    const back = setThemedValue(split, 'color', 'text', '#222222', 'dark');
    assert.equal(familyEntries(back, 'color')[1]!.value, '#222222');
    assert.deepEqual((RAW.color.tokens[1] as { value: unknown }).value, '#222222', 'input not mutated');
  });

  it('renames a token and its aliases', () => {
    const next = renameEntry(RAW, 'color', 'text', 'ink');
    assert.deepEqual(familyEntries(next, 'color').map((e) => [e.name, e.value]), [
      ['bg', { light: '#ffffff', dark: '#111111' }],
      ['ink', '#222222'],
      ['link', '{ink}'],
    ]);
    assert.deepEqual(next.meta, { source: 'github' });
  });

  it('adds, removes and edits styles', () => {
    const added = addEntry({}, 'spacing', { name: 'space-1', value: '4px' });
    assert.deepEqual(added, { spacing: { tokens: [{ name: 'space-1', value: '4px' }] } });
    assert.equal(familyEntries(removeEntry(added, 'spacing', 'space-1'), 'spacing').length, 0);
    const styled = updateStyle(RAW, 'body', { fontSize: '17px', usage: undefined });
    const { tokens } = normalizeTokens(styled);
    assert.equal(tokens.groups[0]!.styles[0]!.fontSize, '17px');
  });
});

describe('contrast', () => {
  it('computes WCAG ratios', () => {
    assert.equal(Math.round(contrastRatio(parseHex('#000')!, parseHex('#fff')!)), 21);
    assert.ok(Math.abs(contrastRatio(parseHex('#777777')!, parseHex('#ffffff')!) - 4.48) < 0.01);
  });

  it('pairs text and on- tokens with backgrounds', () => {
    const pairs = contrastPairs(['bg', 'surface-1', 'text', 'text-muted', 'primary', 'on-primary', 'border']);
    assert.deepEqual(pairs[0], { foreground: 'on-primary', background: 'primary', large: false });
    assert.ok(pairs.some((p) => p.foreground === 'text-muted' && p.background === 'surface-1'));
    assert.ok(!pairs.some((p) => p.foreground === 'border'));
  });
});

describe('props', () => {
  it('reads a props interface with docs and defaults', () => {
    const dts = `import type { ReactNode } from 'react';
export interface ButtonProps {
  /** Visual weight. @default 'primary' */
  variant?:
    | 'primary'
    | 'secondary';
  /**
   * Label.
   */
  children: ReactNode;
  onClick?: (event: { x: number; y: number }) => void;
}
export declare function Button(props: ButtonProps): JSX.Element;`;
    const props = readProps(dts, 'Button');
    assert.deepEqual(props?.map((p) => [p.name, p.optional, p.doc ?? null]), [
      ['variant', true, 'Visual weight.'],
      ['children', false, 'Label.'],
      ['onClick', true, null],
    ]);
    assert.equal(props?.[0]!.defaultValue, "'primary'");
    assert.equal(props?.[2]!.type, '(event: { x: number; y: number }) => void');
  });

  it('falls back to the shared index.d.ts, matching only the named props', () => {
    const files = new Map([
      ['components/index.d.ts', 'export interface CardProps { title: string }\nexport interface ButtonProps { label: string; size?: "s" | "m" }'],
    ]);
    const read = (path: string): string | undefined => files.get(path);
    assert.deepEqual(componentProps(read, 'Button')?.props?.map((p) => p.name), ['label', 'size']);
    assert.equal(componentProps(read, 'Button')?.path, 'components/index.d.ts');
    assert.equal(componentProps(read, 'Badge'), null);
    files.set('components/Button/Button.d.ts', 'export interface ButtonProps { own: boolean }');
    assert.deepEqual(componentProps(read, 'Button')?.props?.map((p) => p.name), ['own']);
  });
});

describe('generated files', () => {
  it('keeps one usage block at the end of the README', () => {
    const once = withUsageBlock('# Acme\n\nRules.\n', 'Block one');
    const twice = withUsageBlock(once, 'Block two');
    assert.equal(twice.split(USAGE_START).length, 2);
    assert.ok(twice.includes('Block two') && !twice.includes('Block one'));
    assert.equal(stripUsageBlock(twice), '# Acme\n\nRules.\n');
  });

  it('finds the usage block a README generated before the rename has, and writes it between the new markers', () => {
    const older = '# Acme\n\nRules.\n\n<!-- open-artifact:usage (generated, do not edit) -->\nOld block\n<!-- /open-artifact:usage -->\n\nAfter.\n';
    assert.equal(stripUsageBlock(older), '# Acme\n\nRules.\n\nAfter.\n');
    const next = withUsageBlock(older, 'New block');
    assert.ok(!next.includes('Old block') && !next.includes('open-artifact:usage'));
    assert.equal(next.split(USAGE_START).length, 2);
    assert.ok(next.includes('New block'));
  });

  it('keeps the author\'s text after an opening marker that has no closing marker, byte for byte', () => {
    const legacyStart = '<!-- open-artifact:usage (generated, do not edit) -->';
    for (const eol of ['\n', '\r\n']) {
      for (const start of [USAGE_START, legacyStart]) {
        const readme = ['# Acme', '', 'Rules.', '', start, 'Half a block', '', '## Voice', '', 'Short sentences.', ''].join(eol);
        assert.equal(stripUsageBlock(readme), readme, 'nothing is cut when the block never closes');
        const once = withUsageBlock(readme, 'Block one');
        assert.ok(once.includes('Short sentences.') && once.includes('Block one'));
        const twice = withUsageBlock(once, 'Block one');
        assert.equal(twice, once, 'a second generate writes the same bytes');
        // The block is written with the README's own line ending, so taking it out gives back the README byte for byte.
        assert.equal(stripUsageBlock(twice), readme, 'and the notes survive every later generate');
      }
    }
  });

  it('warns about an opening marker that never closes, and only then', () => {
    const index = JSON.stringify({ ...emptySystemIndex('Acme'), createdOnFiles: true });
    const warned = (readme: string): boolean => checkDesignSystem(new Map([['design-system.json', index], ['README.md', readme]]))
      .some((finding) => finding.file === 'README.md' && finding.level === 'warning' && /closing marker/.test(finding.message));
    assert.equal(warned(`# Acme\n\n${USAGE_START}\nNotes.\n`), true);
    assert.equal(warned(withUsageBlock(`# Acme\n\n${USAGE_START}\nNotes.\n`, 'Block')), true, 'the block written after it does not close it');
    assert.equal(warned(withUsageBlock('# Acme\n\nNotes.\n', 'Block')), false);
    assert.equal(warned(`# Acme\n\n\`\`\`\n${USAGE_START}\n\`\`\`\n`), false, 'a fenced example is not a marker');
  });

  it('leaves a usage block quoted inside a code fence to the author', () => {
    const readme = `# Acme\n\nThe page writes this block:\n\n\`\`\`md\n${USAGE_START}\nExample\n${USAGE_END}\n\`\`\`\n\nKeep it.\n`;
    assert.equal(stripUsageBlock(readme), readme);
    const once = withUsageBlock(readme, 'Real block');
    assert.equal(stripUsageBlock(once), readme);
    assert.equal(withUsageBlock(once, 'Real block'), once);
  });

  it('leaves a marker written inside a line of prose to the author', () => {
    const readme = `# Acme\n\nNever edit below \`${USAGE_START}\` by hand.\n`;
    assert.equal(stripUsageBlock(readme), readme);
  });

  it('removes every generated block, current and legacy, and keeps the notes between them', () => {
    const legacy = '<!-- open-artifact:usage (generated, do not edit) -->\nOld\n<!-- /open-artifact:usage -->';
    const current = `${USAGE_START}\nStale\n${USAGE_END}`;
    const readme = `# Acme\n\nRules.\n\n${legacy}\n\nMiddle note.\n\n${current}\n\nLast note.\n\n${current}\n`;
    assert.equal(stripUsageBlock(readme), '# Acme\n\nRules.\n\nMiddle note.\n\nLast note.\n');
    const next = withUsageBlock(readme, 'Fresh');
    assert.equal(next.split(USAGE_START).length, 2);
    assert.ok(!next.includes('Stale') && !next.includes('Old') && next.includes('Middle note.') && next.includes('Last note.'));
    assert.equal(withUsageBlock(next, 'Fresh'), next);
  });

  it('keeps the indentation of the first line of notes after a generated block (an indented code block stays code)', () => {
    const current = `${USAGE_START}\nStale\n${USAGE_END}`;
    for (const indent of ['    ', '\t']) {
      const notes = `${indent}npm run build\n${indent}npm test\n\nAfter.`;
      const readme = `# Acme\n\nRules.\n\n${current}\n\n${notes}\n`;
      assert.equal(stripUsageBlock(readme), `# Acme\n\nRules.\n\n${notes}\n`);
      const once = withUsageBlock(readme, 'Fresh');
      assert.ok(once.includes(`\n\n${notes}\n\n${USAGE_START}`), 'the notes keep their indentation before the new block');
      assert.equal(withUsageBlock(once, 'Fresh'), once);
    }
    const crlf = `# Acme\r\n\r\n${USAGE_START}\r\nStale\r\n${USAGE_END}\r\n\r\n    code\r\n`;
    assert.equal(stripUsageBlock(crlf), '# Acme\r\n\r\n    code\r\n');
  });

  it('leaves a README whose code fence never closes as written, every time, and check says why', () => {
    const readme = '# Acme\n\n```md\nexample\n';
    assert.equal(stripUsageBlock(readme), readme);
    const once = withUsageBlock(readme, 'Block');
    assert.equal(once, readme, 'the fence is not closed for the author, and no block lands inside it');
    assert.equal(withUsageBlock(once, 'Block'), once);
    assert.equal(unclosedCodeFence(readme), true);
    assert.equal(unclosedCodeFence('# Acme\n\n```md\nexample\n```\n'), false);
    const index = JSON.stringify({ ...emptySystemIndex('Acme'), createdOnFiles: true });
    const findings = checkDesignSystem(new Map([['design-system.json', index], ['README.md', readme]]));
    assert.ok(findings.some((finding) => finding.file === 'README.md' && finding.level === 'warning' && /code fence/.test(finding.message)));
    const closed = checkDesignSystem(new Map([['design-system.json', index], ['README.md', withUsageBlock('# Acme\n\n```md\nexample\n```\n', 'Block')]]));
    assert.ok(!closed.some((finding) => /code fence/.test(finding.message)));
  });

  it('leaves complete markers in an indented code block to the author', () => {
    const readme = `# Acme\n\nNotes before.\n\n    ${USAGE_START}\n    Example\n    ${USAGE_END}\n\nNotes after.\n`;
    assert.equal(stripUsageBlock(readme), readme);
    assert.equal(unclosedUsageMarkers(readme), 0);
    const once = withUsageBlock(readme, 'Real block');
    assert.ok(once.includes('    Example') && once.includes('Notes before.') && once.includes('Notes after.') && once.includes('Real block'));
    assert.equal(stripUsageBlock(once), readme);
    assert.equal(withUsageBlock(once, 'Real block'), once);
  });

  it('applies the fence boundary to the legacy tail, and keeps everything when it has no reliable end', () => {
    const fenced = '# Acme\n\n```md\n---\n## Consuming this system (generated — do not edit)\nExample.\n```\n\nKeep this note.\n';
    assert.equal(stripUsageBlock(fenced), fenced);
    const once = withUsageBlock(fenced, 'Block');
    assert.ok(once.startsWith(fenced.trimEnd()) && once.includes('Block'));
    assert.equal(withUsageBlock(once, 'Block'), once);
    const open = '# Acme\n\n---\n## Consuming this system (generated — do not edit)\n\n```html\nexample\n';
    assert.equal(stripUsageBlock(open), open, 'a tail that ends inside an open fence is not cut');
    const indented = '# Acme\n\n    ---\n    ## Consuming this system (generated — do not edit)\n    Example.\n\nKeep this note.\n';
    assert.equal(stripUsageBlock(indented), indented);
    const published = '# Acme\n\nRules.\n\n---\n\n## Consuming this system (generated — do not edit)\n\n```html\n<link rel="stylesheet" href="tokens.css">\n```\n';
    assert.equal(stripUsageBlock(published), '# Acme\n\nRules.\n', 'a published tail outside fences is still removed');
  });

  it('writes token and component cards', () => {
    const files = new Map([
      ['components/bundle.js', '/* @ds-bundle: {"format":1,"namespace":"Acme","components":[{"name":"Button"}]} */\nwindow.Acme={};'],
      ['components/Button/README.md', '# Button\n\nThe main action.'],
      ['components/Button/Button.d.ts', 'export interface ButtonProps { /** Size. */ size?: "s" | "m"; }'],
    ]);
    const cards = buildApiCards({ index: emptySystemIndex('Acme'), tokens: normalizeTokens(RAW).tokens, files });
    assert.deepEqual(Object.keys(cards).sort(), ['api/README.md', 'api/components/Button.md', 'api/tokens.md']);
    assert.match(cards['api/components/Button.md']!, /window\.Acme/);
    assert.match(cards['api/components/Button.md']!, /\| `size\?` \| `"s" \\\| "m"` \|  \| Size\. \|/);
    assert.match(cards['api/tokens.md']!, /`--link`/);
  });
});

describe('the README around its generated block (#67)', () => {
  const TAIL = '---\n\n## Consuming this system (generated — do not edit)\n\nLoad tokens.css.\n\n### Fonts\n\n- Inter\n\n## Index (generated — do not edit)\n\n- `api/tokens.md` — Tokens\n';

  it('ends a published tail at the first heading that is not generated, and keeps the notes after it', () => {
    const readme = `# Acme\n\nRules.\n\n${TAIL}\n## Changelog\n\nWritten by a person after the tail.\n`;
    assert.equal(stripUsageBlock(readme), '# Acme\n\nRules.\n\n## Changelog\n\nWritten by a person after the tail.\n');
    const once = withUsageBlock(readme, 'Block');
    assert.ok(once.includes('Written by a person after the tail.') && !once.includes('Load tokens.css.'));
    assert.equal(withUsageBlock(once, 'Block'), once);
  });

  it('keeps a level-one heading after the tail, and ignores headings inside a fence in it', () => {
    const readme = `# Acme\n\n${TAIL}\n\`\`\`md\n## Not a heading\n\`\`\`\n\n# Appendix\n\nKeep.\n`;
    assert.equal(stripUsageBlock(readme), '# Acme\n\n# Appendix\n\nKeep.\n');
  });

  it('still removes a published tail that runs to the end', () => {
    assert.equal(stripUsageBlock(`# Acme\n\nRules.\n\n${TAIL}`), '# Acme\n\nRules.\n');
  });

  it('writes the block with the line endings of a CRLF README, and stays idempotent', () => {
    const readme = '# Acme\r\n\r\nWritten by a person.\r\nSecond line.\r\n';
    const once = withUsageBlock(readme, 'Block\nline two');
    assert.ok(!/(^|[^\r])\n/.test(once), `no bare LF: ${JSON.stringify(once)}`);
    assert.ok(once.startsWith('# Acme\r\n\r\nWritten by a person.\r\nSecond line.\r\n\r\n'));
    assert.equal(withUsageBlock(once, 'Block\nline two'), once);
    assert.equal(stripUsageBlock(once), readme);
  });

  it('keeps LF READMEs as they were', () => {
    const once = withUsageBlock('# Acme\n\nText.\n', 'Block');
    assert.ok(!once.includes('\r'));
  });
});
