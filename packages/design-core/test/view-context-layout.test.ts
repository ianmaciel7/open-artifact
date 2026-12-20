import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildViewContext, validateViewContext, type ViewContextInput } from '../src/view-context.ts';

const input: ViewContextInput = { mode: 'canvas', page: null, visible: [], selectedBoards: [], selectedElements: [], errored: [], dirty: false };
describe('viewport layout context', () => {
  it('distinguishes unavailable from measured zero overflow at multiple widths', () => {
    const context = buildViewContext({ ...input, layout: [
      { board: 'narrow.dc.html', measurement: { width: 390, findings: [{ axis: 'x', excess: 20, behavior: 'clipped' }] } },
      { board: 'medium.dc.html', measurement: { width: 768, findings: [{ axis: 'y', excess: 40, behavior: 'scrollable' }] } },
      { board: 'wide.dc.html', measurement: { width: 1440, findings: [] } },
      { board: 'unmounted.dc.html', measurement: null },
    ] });
    assert.equal(context.layout?.length, 4);
    assert.deepEqual(context.layout?.[2]?.measurement?.findings, []);
    assert.equal(context.layout?.[3]?.measurement, null);
    assert.deepEqual(validateViewContext(JSON.parse(JSON.stringify(context))), context);
  });
  it('caps payload and rejects invalid received evidence', () => {
    const context = buildViewContext({ ...input, layout: Array.from({ length: 8 }, (_, i) => ({ board: 'board' + i + '.dc.html', measurement: null })) });
    assert.equal(context.layout?.length, 5);
    assert.equal(validateViewContext({ ...context, layout: [...context.layout!, ...context.layout!] }), null);
    assert.equal(validateViewContext({ ...context, layout: [{ ...context.layout![0], measurement: { width: -1, findings: [] } }] }), null);
  });
});
