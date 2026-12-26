import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardApi, boardViewportEvidence, frameOf, registerFrame } from '../src/services/frames.ts';

function fakeFrame(width: number, scrollWidth: number, overflowX = 'hidden'): HTMLIFrameElement {
  const root = { clientWidth: width, clientHeight: 600, scrollWidth, scrollHeight: 600 };
  const style = { overflowX, overflowY: 'auto' };
  return {
    contentWindow: { __dc: { invalidate() {} } },
    contentDocument: {
      scrollingElement: root,
      defaultView: { getComputedStyle: () => style },
    },
  } as unknown as HTMLIFrameElement;
}

describe('frame registry lifecycle stack', () => {
  it('falls back to the mounted canvas frame when the focused frame unmounts', () => {
    const path = 'Fallback.dc.html';
    const canvas = fakeFrame(390, 520, 'hidden');
    const focused = fakeFrame(1440, 1440, 'auto');
    const dropCanvas = registerFrame(path, canvas);
    const dropFocused = registerFrame(path, focused);

    assert.equal(frameOf(path), focused);
    assert.deepEqual(boardViewportEvidence(path), { width: 1440, findings: [] });

    dropFocused();
    assert.equal(frameOf(path), canvas);
    assert.deepEqual(boardViewportEvidence(path), {
      width: 390,
      findings: [{ axis: 'x', excess: 130, behavior: 'clipped' }],
    });

    dropCanvas();
    assert.equal(frameOf(path), null);
    assert.equal(boardApi(path), null);
    assert.equal(boardViewportEvidence(path), null);
  });

  it('keeps the newer frame active when an earlier frame unmounts first', () => {
    const path = 'Order.dc.html';
    const first = fakeFrame(390, 390, 'auto');
    const second = fakeFrame(768, 768, 'auto');
    const dropFirst = registerFrame(path, first);
    const dropSecond = registerFrame(path, second);

    dropFirst();
    assert.equal(frameOf(path), second);

    dropSecond();
    assert.equal(frameOf(path), null);
  });

  it('tracks duplicate registrations of the same iframe with independent idempotent cleanups', () => {
    const path = 'Dup.dc.html';
    const iframe = fakeFrame(390, 390, 'auto');
    const dropOne = registerFrame(path, iframe);
    const dropTwo = registerFrame(path, iframe);

    dropOne();
    dropOne(); // idempotent: must not remove the second entry
    assert.equal(frameOf(path), iframe);

    dropTwo();
    dropTwo();
    assert.equal(frameOf(path), null);
  });

  it('isolates registrations per board path', () => {
    const a = fakeFrame(390, 390, 'auto');
    const b = fakeFrame(768, 768, 'auto');
    const dropA = registerFrame('A.dc.html', a);
    const dropB = registerFrame('B.dc.html', b);

    dropA();
    assert.equal(frameOf('A.dc.html'), null);
    assert.equal(frameOf('B.dc.html'), b);

    dropB();
    assert.equal(frameOf('B.dc.html'), null);
  });
});
