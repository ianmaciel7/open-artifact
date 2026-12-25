/**
 * "Finish setting up" (#64, PR #258 QA): the request can't be undone, so one confirmation sends it once. The shared
 * ConfirmDialog closes as soon as Confirm is pressed, before the agent answers: the page itself keeps the dialog
 * from reopening and a second confirmation from sending while the first is on its way. A request that failed can be
 * sent again, only through a new confirmation, and a confirmation made when the viewer may no longer ask for it
 * (editing back on, not the owner, edit access taken away) sends nothing.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { finishSetupAllowed, finishSetupConfirmation, finishSetupLabel, type ConfirmationState } from '../src/lib/finish-setup.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Result = { status: string; drafted?: true } | null;

/** A confirmation whose sends wait until the test answers them. */
function harness(options: { allowed?: () => boolean } = {}) {
  const answers: Deferred<Result>[] = [];
  const states: ConfirmationState[] = [];
  const confirmation = finishSetupConfirmation({
    allowed: options.allowed ?? (() => true),
    send: () => {
      const answer = deferred<Result>();
      answers.push(answer);
      return answer.promise;
    },
    onChange: (state) => states.push(state),
  });
  return { confirmation, answers, states };
}

/** What the shared ConfirmDialog does on Confirm: it calls `onConfirm()`, then closes without waiting. */
function pressConfirm(confirmation: ReturnType<typeof finishSetupConfirmation>): Promise<unknown> {
  const outcome = confirmation.confirm();
  confirmation.close();
  return outcome;
}

describe('Finish setting up confirmation', () => {
  it('Cancel sends nothing, and a stale Confirm after it sends nothing either', async () => {
    const { confirmation, answers } = harness();
    assert.equal(confirmation.open(), true);
    assert.equal(confirmation.state.open, true);
    confirmation.close();
    assert.equal(confirmation.state.open, false);
    assert.equal(await confirmation.confirm(), 'closed');
    assert.equal(answers.length, 0);
  });

  it('a second confirmation while the first is on its way sends nothing', async () => {
    const { confirmation, answers } = harness();
    confirmation.open();
    const first = pressConfirm(confirmation);
    assert.equal(answers.length, 1);
    assert.deepEqual(confirmation.state, { open: false, pending: true, sent: false });
    // The dialog closed at once: reopening it is refused while the request is pending…
    assert.equal(confirmation.open(), false);
    assert.equal(confirmation.state.open, false);
    // …and a Confirm that still reaches the handler (a second press, a stale dialog) does not send again.
    assert.equal(await confirmation.confirm(), 'pending');
    assert.equal(answers.length, 1);
    answers[0]!.resolve({ status: 'delivered' });
    assert.equal(await first, 'sent');
    assert.deepEqual(confirmation.state, { open: false, pending: false, sent: true });
    // Once sent, it stays sent.
    assert.equal(confirmation.open(), false);
    assert.equal(await confirmation.confirm(), 'already-sent');
    assert.equal(answers.length, 1);
  });

  for (const [name, answer] of [
    ['failed', { status: 'failed' }],
    ['not sent (no agent, not the owner)', null],
  ] as const) {
    it(`after a send that was ${name}, only a new confirmation sends again`, async () => {
      const { confirmation, answers } = harness();
      confirmation.open();
      const first = pressConfirm(confirmation);
      answers[0]!.resolve(answer);
      assert.equal(await first, 'failed');
      assert.deepEqual(confirmation.state, { open: false, pending: false, sent: false });
      // No retry without the dialog.
      assert.equal(await confirmation.confirm(), 'closed');
      assert.equal(answers.length, 1);
      assert.equal(confirmation.open(), true);
      const second = pressConfirm(confirmation);
      assert.equal(answers.length, 2);
      answers[1]!.resolve({ status: 'delivered' });
      assert.equal(await second, 'sent');
    });
  }

  it('a send that throws clears the guard, so a new confirmation can try again', async () => {
    let calls = 0;
    const confirmation = finishSetupConfirmation({
      allowed: () => true,
      send: async () => {
        calls += 1;
        if (calls === 1) throw new Error('host gone');
        return { status: 'delivered' };
      },
    });
    confirmation.open();
    assert.equal(await pressConfirm(confirmation), 'failed');
    assert.equal(confirmation.state.pending, false);
    confirmation.open();
    assert.equal(await pressConfirm(confirmation), 'sent');
    assert.equal(calls, 2);
  });

  it('a confirmation made after the viewer lost the right to ask sends nothing', async () => {
    let allowed = true;
    const { confirmation, answers } = harness({ allowed: () => allowed });
    assert.equal(confirmation.open(), true);
    allowed = false;
    assert.equal(await pressConfirm(confirmation), 'not-allowed');
    assert.equal(answers.length, 0);
    assert.equal(confirmation.state.open, false);
    // Nor does the dialog open again meanwhile.
    assert.equal(confirmation.open(), false);
  });

  for (const [answer, expected, accepted] of [
    [{ status: 'delivered' }, 'Sent to the agent', true],
    [{ status: 'queued' }, 'Queued for the agent', true],
    [{ status: 'staged' }, 'Request prepared', true],
    [{ status: 'delivered', drafted: true }, 'In the conversation: send it there', true],
    [{ status: 'failed' }, 'Finish setting up', false],
    [null, 'Finish setting up', false],
  ] as const) {
    it(`shows ${expected} for ${JSON.stringify(answer)}, and keeps the confirmation guard`, async () => {
      const { confirmation, answers } = harness();
      assert.equal(finishSetupLabel(confirmation.state), 'Finish setting up');
      confirmation.open();
      const first = pressConfirm(confirmation);
      assert.equal(finishSetupLabel(confirmation.state), 'Sending…');
      assert.equal(confirmation.open(), false);
      answers[0]!.resolve(answer);
      assert.equal(await first, accepted ? 'sent' : 'failed');
      assert.equal(finishSetupLabel(confirmation.state), expected);
      assert.equal(confirmation.open(), !accepted);
      assert.equal(answers.length, 1);
    });
  }

  it('reports each change of state, so the trigger is disabled while the request is pending', async () => {
    const { confirmation, answers, states } = harness();
    confirmation.open();
    const first = pressConfirm(confirmation);
    assert.ok(states.some((state) => state.pending && !state.open));
    answers[0]!.resolve({ status: 'delivered' });
    await first;
    assert.deepEqual(states.at(-1), { open: false, pending: false, sent: true });
  });
});

describe('who may finish setting up', () => {
  const base = { readOnly: true, readOnlyReason: 'off' as const, previewing: false, isOwner: true, hasAgent: true, canEdit: true };

  it('the owner with an agent, editing off and edit access kept', () => {
    assert.equal(finishSetupAllowed(base), true);
  });

  for (const [name, change] of [
    ['editing back on', { readOnly: false, readOnlyReason: null }],
    ['editing synced from code', { readOnlyReason: 'code' as const }],
    ['a version of the history shown', { previewing: true }],
    ['not the owner', { isOwner: false }],
    ['no agent', { hasAgent: false }],
    ['edit access taken away', { canEdit: false }],
  ] as const) {
    it(`not with ${name}`, () => {
      assert.equal(finishSetupAllowed({ ...base, ...change }), false);
    });
  }
});
