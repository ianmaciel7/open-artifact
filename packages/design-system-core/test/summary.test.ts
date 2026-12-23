/**
 * A component's summary (issue #67): the first sentence of the prose of its usage note
 * (`components/<Comp>/README.md`), as the Components view, search, `manifest.json` and the README's usage block show
 * it. Markdown is read as markdown: headings, comments and code blocks are not prose, links keep their text, and only
 * markup characters are taken out.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstSentence, listComponents } from '../src/system.ts';

describe('firstSentence', () => {
  it('reads the first sentence after the title, as before', () => {
    assert.equal(firstSentence('# Button\n\nUse Button for the main action. Never two in a row.\n'), 'Use Button for the main action.');
    assert.equal(firstSentence('Buttons trigger actions!\n'), 'Buttons trigger actions!');
  });

  it('skips headings below the title instead of gluing them to the sentence', () => {
    assert.equal(firstSentence('# Button\n\n## Usage\n\nUse it for primary actions. Not for links.\n'), 'Use it for primary actions.');
    assert.equal(firstSentence('Usage\n=====\n\nUse it for primary actions.\n'), 'Use it for primary actions.');
  });

  it('keeps a link\'s text and leaves its address out, even one with a dot', () => {
    assert.equal(firstSentence('See [the guide](https://example.com/a.b) before using it. More.\n'), 'See the guide before using it.');
    assert.equal(firstSentence('![Preview](shot.png)\n\nCards group content.\n'), 'Cards group content.');
  });

  it('takes out markup characters only, not underscores in names or a # in a color', () => {
    assert.equal(firstSentence('Set `aria_label` on icon-only buttons. More.\n'), 'Set aria_label on icon-only buttons.');
    assert.equal(firstSentence('Pick **one** primary per _view_, filled with #0055ff. More.\n'), 'Pick one primary per view, filled with #0055ff.');
  });

  it('skips comments, front matter and code blocks', () => {
    assert.equal(firstSentence('<!-- imported -->\nBadges show a status.\n'), 'Badges show a status.');
    assert.equal(firstSentence('---\ntitle: Badge\n---\n\nBadges show a status.\n'), 'Badges show a status.');
    assert.equal(firstSentence('# Tabs\n\n```tsx\n<Tabs a.b="c" />\n```\n\nTabs switch views.\n'), 'Tabs switch views.');
  });

  it('reads a quote or a list item as its text, CRLF too', () => {
    assert.equal(firstSentence('# Alert\r\n\r\n> Use alerts sparingly. They interrupt.\r\n'), 'Use alerts sparingly.');
    assert.equal(firstSentence('# Menu\n\n- Use for up to seven actions.\n- Group the rest.\n'), 'Use for up to seven actions.');
  });

  it('does not end a sentence at e.g. or i.e.', () => {
    assert.equal(firstSentence('Use short labels, e.g. Save or Send. Long ones wrap.\n'), 'Use short labels, e.g. Save or Send.');
  });

  it('gives nothing for a note with no prose, and at most 280 characters', () => {
    assert.equal(firstSentence('# Button\n\n## Usage\n'), undefined);
    assert.equal(firstSentence(`${'a'.repeat(300)}.`)!.length, 280);
    assert.ok(firstSentence(`${'word '.repeat(100)}end.`)!.length <= 280);
  });

  it('keeps the text of a code span as written: tags, generics and underscores', () => {
    assert.equal(firstSentence('Use `<Button>` for the main action. More.\n'), 'Use <Button> for the main action.');
    assert.equal(firstSentence('Pass an `Array<string>` of ids.\n'), 'Pass an Array<string> of ids.');
    assert.equal(firstSentence('Call `__init__` first.\n'), 'Call __init__ first.');
    assert.equal(firstSentence('Use ``a ` b`` and `*x*`. More.\n'), 'Use a ` b and *x*.');
    assert.equal(firstSentence('Set `a. b` once. More.\n'), 'Set a. b once.');
  });

  it('takes out only what looks like a tag, not text between a < and a >', () => {
    assert.equal(firstSentence('Shows when count < 5 or > 10.\n'), 'Shows when count < 5 or > 10.');
    assert.equal(firstSentence('Wrap it in <kbd>Enter</kbd> or <br/> a line. More.\n'), 'Wrap it in Enter or a line.');
  });

  it('does not read <!-- inside a code span as a comment', () => {
    assert.equal(firstSentence('Write `<!--` before the note. Then close it.\n'), 'Write <!-- before the note.');
    assert.equal(firstSentence('<!-- a\n`b` -->\nBadges show a status.\n'), 'Badges show a status.');
    assert.equal(firstSentence('Badges <!-- hidden --> show a status.\n'), 'Badges show a status.');
  });

  it('reads two --- rules as rules unless the text between them is front matter at the very start', () => {
    assert.equal(firstSentence('---\n\nButtons trigger actions. More.\n\n---\n\nAfter.\n'), 'Buttons trigger actions.');
    assert.equal(firstSentence('---\nUse it for actions.\n\n---\n'), 'Use it for actions.');
    assert.equal(firstSentence('---\ntitle: Badge\ntags:\n  - status\n# a comment\n---\nBadges show a status.\n'), 'Badges show a status.');
    assert.equal(firstSentence('Intro text.\n\n---\ntitle: x\n---\n'), 'Intro text.');
  });

  it('skips an indented code block, with spaces or a tab, but not an indented line that continues the paragraph', () => {
    assert.equal(firstSentence('# Button\n\n    <Button a.b="c" />. Not prose.\n\nUse it for actions. More.\n'), 'Use it for actions.');
    assert.equal(firstSentence('# Button\n\n\tconst x = 1. y\n\nUse it for actions.\n'), 'Use it for actions.');
    assert.equal(firstSentence('Use it for\n    primary actions. More.\n'), 'Use it for primary actions.');
  });

  it('skips a table without leading pipes', () => {
    assert.equal(firstSentence('# Button\n\nVariant | Use\n--- | ---\nprimary | The main action.\n\nButtons trigger actions. More.\n'), 'Buttons trigger actions.');
    assert.equal(firstSentence('Variant | Use\n:-- | --:\n\nButtons trigger actions.\n'), 'Buttons trigger actions.');
    assert.equal(firstSentence('Use a | b here.\n\nMore.\n'), 'Use a | b here.');
  });

  it('takes out a reference image and keeps a reference link\'s text', () => {
    assert.equal(firstSentence('![Preview][shot]\n\nCards group content.\n\n[shot]: shot.png\n'), 'Cards group content.');
    assert.equal(firstSentence('Cards ![icon][i] group content. More.\n'), 'Cards group content.');
    assert.equal(firstSentence('Read [the guide][guide] first. More.\n'), 'Read the guide first.');
  });

  it('skips a link reference definition', () => {
    assert.equal(firstSentence('[guide]: https://example.com/docs\n\nRead the guide first.\n'), 'Read the guide first.');
    assert.equal(firstSentence('# Button\n\n[guide]: https://example.com/docs "The guide"\n[shot]: <shot one.png>\n\nUse it for actions.\n'), 'Use it for actions.');
  });

  it('reads a link whose address has balanced parentheses, or a title', () => {
    assert.equal(firstSentence('Read [the docs](https://example.com/wiki/A_(B)). More.\n'), 'Read the docs.');
    assert.equal(firstSentence('![Shot](a_(1).png)\n\nCards group content.\n'), 'Cards group content.');
    assert.equal(firstSentence('Read [the docs](https://x.y/a "The docs") first. More.\n'), 'Read the docs first.');
    assert.equal(firstSentence('Read [the docs](<https://x.y/a b>) first.\n'), 'Read the docs first.');
  });

  it('reads a 64 KB note of unclosed markup in linear time', () => {
    for (const unit of ['__a ', '[a ', '**a ', '*a ', '_a ', '![a ', '[a](', '`a ', '<a ', '<!-- ', 'e.g. ', '``a ` ', '[a](b(', '[a](<', '[a](b "', '![a][', '[a]: ', 'a | ', '    a\n', '|-|']) {
      const text = unit.repeat(Math.ceil(65536 / unit.length));
      const start = performance.now();
      firstSentence(text);
      const ms = performance.now() - start;
      assert.ok(ms < 200, `${JSON.stringify(unit)} x ${text.length} chars took ${ms.toFixed(0)} ms`);
    }
  });

  it('is what the component catalogue lists as the summary', () => {
    const files = new Map([['components/Button/README.md', '# Button\n\n## Usage\n\nSee [docs](https://x.y/z) first.\n']]);
    assert.equal(listComponents(files)[0]!.summary, 'See docs first.');
  });
});
