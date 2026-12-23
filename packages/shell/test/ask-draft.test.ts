/**
 * The Chat pane's draft (`shell/ask-draft.ts`): what outlives the pane on a page with a Dev panel, which closes the pane
 * without a word. The pane itself in a browser: e2e/beside-dev-panel.test.mjs.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearDraft, leaveDraft, moveDraft, requestKey, takeDraft } from '../src/shell/ask-draft.ts';

const message = { id: 'm1', thread_id: 't1', reply_to: null, sender_id: 'grant_a', text: 'Hi', sent_at: '2026-01-01T00:00:00Z', receipts: [] };

describe('the Chat draft past its pane', () => {
  it('comes back with the message it answers and the key of the send not confirmed', () => {
    const draft = takeDraft('art_a');
    draft.setState({ text: '@Dot yes', replyTo: message, offeredFor: 'art_a' });
    const key = requestKey(draft, 'same');
    leaveDraft(draft, true);
    const again = takeDraft('art_a');
    assert.equal(again.getState().text, '@Dot yes');
    assert.equal(again.getState().replyTo?.id, 'm1');
    assert.equal(again.getState().offeredFor, 'art_a');
    assert.equal(requestKey(again, 'same'), key, 'the same send is not a second message');
    assert.notEqual(requestKey(again, 'changed'), key);
  });

  it('a send that ends with the pane closed, or opened again, leaves nothing to send', () => {
    const draft = takeDraft('art_b');
    draft.setState({ text: 'Once', busy: true });
    leaveDraft(draft, true);
    const again = takeDraft('art_b');
    assert.equal(again.getState().busy, true, 'still on its way: it is not sent meanwhile');
    clearDraft(draft);
    draft.setState({ busy: false });
    assert.deepEqual([again.getState().text, again.getState().busy], ['', false]);
  });

  it('a page without a Dev panel keeps nothing, and a send that ends later touches no newer draft', () => {
    const draft = takeDraft('art_c');
    draft.setState({ text: 'Once', busy: true });
    leaveDraft(draft, false);
    const next = takeDraft('art_c');
    assert.deepEqual([next.getState().text, next.getState().busy], ['', false]);
    next.setState({ text: 'New' });
    clearDraft(draft);
    assert.equal(next.getState().text, 'New');
  });

  it('is of one artifact: another starts empty, and a pane that moves to another keeps only the text', () => {
    const draft = takeDraft('art_d');
    draft.setState({ text: 'Text', replyTo: message, offeredFor: 'art_d' });
    requestKey(draft, 'same');
    leaveDraft(draft, true);
    assert.equal(takeDraft('art_e').getState().text, '');
    moveDraft(draft, 'art_e');
    const { id, text, replyTo, offeredFor, request } = draft.getState();
    assert.deepEqual([id, text, replyTo, offeredFor, request], ['art_e', 'Text', null, null, null]);
  });
});
