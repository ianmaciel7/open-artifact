/**
 * "Finish setting up" (issue #64): before the page sends the request, it says what Claude's help article says about
 * the same button (support.claude.com, "Move from standalone Claude Design to Claude"): it can't be undone, the
 * system's own navigation or interactive pages may not come back as they were, and duplicating first keeps a copy.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FINISH_SETUP_NOTICE, REQUESTS } from '../src/lib/requests.ts';

describe('Finish setting up notice', () => {
  it('says the reorganization is not undone, what may not come back, and how to keep a copy', () => {
    const { title, description, confirmLabel } = FINISH_SETUP_NOTICE;
    assert.equal(title, 'Finish setting up?');
    assert.match(description, /reorganize/i);
    assert.match(description, /Undo can.t take it back/);
    assert.match(description, /navigation or interactive pages may not come back as they were/);
    assert.match(description, /duplicate the design system first/i);
    assert.equal(confirmLabel, 'Finish setting up');
  });

  it('leaves the request the agent gets as it was', () => {
    assert.match(REQUESTS.finishSetup, /^Finish setting up this design system/);
    assert.match(REQUESTS.finishSetup, /remove `editing`/);
  });
});
