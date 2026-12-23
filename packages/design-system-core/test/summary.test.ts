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

  it('is what the component catalogue lists as the summary', () => {
    const files = new Map([['components/Button/README.md', '# Button\n\n## Usage\n\nSee [docs](https://x.y/z) first.\n']]);
    assert.equal(listComponents(files)[0]!.summary, 'See docs first.');
  });
});
