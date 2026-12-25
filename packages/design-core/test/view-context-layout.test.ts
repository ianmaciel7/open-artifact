import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildViewContext, validateViewContext, type LayoutEvidence, type ViewContextInput } from '../src/view-context.ts';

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

describe('layout evidence projection', () => {
  const measurement = { width: 390, findings: [{ axis: 'x', excess: 20, behavior: 'clipped', rawContent: 'synthetic content' }], note: 'x'.repeat(100000) } as const;
  const incoming = { board: 'test.dc.html', measurement, note: 'outside record' };
  const expected = [{ board: 'test.dc.html', measurement: { width: 390, findings: [{ axis: 'x', excess: 20, behavior: 'clipped' }] } }];
  it('projects only measurement primitives in the builder', () => {
    const context = buildViewContext({ ...input, layout: [incoming as unknown as LayoutEvidence] });
    assert.deepEqual(context.layout, expected);
    assert.ok(JSON.stringify(context.layout).length < 200);
  });
  it('projects only layout DTO primitives in the receiver', () => {
    const context = validateViewContext({ ...buildViewContext(input), layout: [incoming] });
    assert.deepEqual(context?.layout, expected);
    assert.ok(JSON.stringify(context?.layout).length < 200);
  });
  it('does not retain aliases to incoming layout objects', () => {
    const raw = JSON.parse(JSON.stringify(incoming));
    const built = buildViewContext({ ...input, layout: [raw] });
    const validated = validateViewContext({ ...buildViewContext(input), layout: [raw] });
    raw.board = 'elsewhere.dc.html';
    raw.measurement.width = 1440;
    raw.measurement.findings[0].excess = 99;
    assert.deepEqual(built.layout, expected);
    assert.deepEqual(validated?.layout, expected);
  });
  it('preserves absence, null and measured empty findings', () => {
    const absent = validateViewContext(buildViewContext(input));
    assert.equal(absent?.layout, undefined);
    const context = validateViewContext({ ...buildViewContext(input), layout: [
      { board: 'unmounted.dc.html', measurement: null, note: 'ignore' },
      { board: 'wide.dc.html', measurement: { width: 1440, findings: [], note: 'ignore' } },
    ] });
    assert.deepEqual(context?.layout, [
      { board: 'unmounted.dc.html', measurement: null },
      { board: 'wide.dc.html', measurement: { width: 1440, findings: [] } },
    ]);
  });
  it('still rejects invalid axis, duplicate axes, excess and width', () => {
    const record = buildViewContext(input);
    const valid = { axis: 'x', excess: 10, behavior: 'clipped' };
    for (const m of [
      { width: 0, findings: [] }, { width: 1000001, findings: [] },
      { width: 390, findings: [{ ...valid, axis: 'z' }] },
      { width: 390, findings: [valid, valid] },
      { width: 390, findings: [{ ...valid, excess: NaN }] },
    ]) assert.equal(validateViewContext({ ...record, layout: [{ board: 'test.dc.html', measurement: m }] }), null);
  });
});
