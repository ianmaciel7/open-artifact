import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InspectArgsError, INSPECT_LIMITS, inspectRead, inspectResult, planInspect } from '../src/inspect.ts';

const board = 'Main.dc.html';
const source = `<!doctype html><html><body><x-dc>
<helmet><title>Main</title><style>.card { padding: 8px }</style></helmet>
<div class="card" style="display:flex; gap: 12px">
  <h1>Hello   world</h1>
  <img src="a.png" alt="A cat">
  <ul><li>One</li><li>Two</li></ul>
</div>
<p>After</p>
</x-dc><script type="text/x-dc" data-dc-script data-props='{}'>class Component extends DCLogic {}</script></body></html>`;

test('the tree is the template by element, with the addresses a selection has', () => {
  const plan = planInspect(board, source);
  assert.equal(plan.target, null);
  assert.equal(plan.truncated, false);
  assert.equal(plan.total, 7);
  assert.deepEqual(plan.tree.map((node) => node.tag), ['div', 'p']);
  const card = plan.tree[0]!;
  assert.equal(card.class, 'card');
  assert.equal(card.style, 'display:flex; gap: 12px');
  assert.deepEqual(card.children!.map((node) => [node.tag, node.kind, node.label]), [['h1', 'text', 'Hello world'], ['img', 'image', 'A cat'], ['ul', 'other', 'One Two']]);
  // The helmet and what it holds have tids but are not listed: the path still counts them.
  assert.match(card.address!, /^Main\.dc\.html#\d+:1$/);
  assert.match(card.children![2]!.children![1]!.address!, /^Main\.dc\.html#\d+:1\/2\/1$/);
  assert.equal(plan.tids.length, 7);
});

test('element starts the tree there, and depth cuts it and says how much it left out', () => {
  const whole = planInspect(board, source);
  const list = whole.tree[0]!.children![2]!;
  const plan = planInspect(board, source, { element: list.address, depth: 0 });
  assert.equal(plan.tree.length, 1);
  assert.equal(plan.tree[0]!.tag, 'ul');
  assert.equal(plan.tree[0]!.children, undefined);
  assert.equal(plan.tree[0]!.more, 2);
  assert.equal(plan.truncated, true);
  assert.deepEqual(plan.tids, [plan.target]);
});

test('an element of another artboard, a stale one, or a wrong depth is refused with what to change', () => {
  assert.throws(() => planInspect(board, source, { element: 'Other.dc.html#1:0' }), (error: unknown) => error instanceof InspectArgsError && /another artboard/.test(error.message));
  assert.throws(() => planInspect(board, source, { element: 'Main.dc.html#1:5/5' }), (error: unknown) => error instanceof InspectArgsError && /as it is now/.test(error.message));
  assert.throws(() => planInspect(board, source, { element: 4 }), InspectArgsError);
  assert.throws(() => planInspect(board, source, { depth: INSPECT_LIMITS.depth + 1 }), InspectArgsError);
});

test('more elements than the limit: the rest is left out and counted', () => {
  const many = `<x-dc><div>${'<span>x</span>'.repeat(INSPECT_LIMITS.elements + 20)}</div></x-dc>`;
  const plan = planInspect(board, many);
  assert.equal(plan.tids.length, INSPECT_LIMITS.elements);
  assert.equal(plan.tree[0]!.more, 21);
  assert.equal(plan.truncated, true);
});

test('measured: boxes by element, loops counted, and the computed style of the element asked for without inert values', () => {
  const whole = planInspect(board, source);
  const heading = whole.tree[0]!.children![0]!;
  const plan = planInspect(board, source, { element: heading.address });
  const tid = plan.target!;
  const read = { rects: { [tid]: [{ x: 10.04, y: 20, width: 100.26, height: 30 }] }, width: 320, height: 240, computed: { display: 'block', 'font-size': '32px', 'box-shadow': 'none', 'margin-top': '0px', 'BAD NAME': 'x', color: 7 } };
  const result = inspectResult(plan, read);
  assert.equal(result.measured, true);
  assert.deepEqual(result.size, { width: 320, height: 240 });
  assert.deepEqual(result.tree[0]!.box, { x: 10, y: 20, width: 100.3, height: 30 });
  assert.equal(result.tree[0]!.drawn, undefined);
  assert.deepEqual(result.computed, { display: 'block', 'font-size': '32px' });

  const all = inspectResult(whole, { rects: { ...Object.fromEntries(whole.tids.map((tid) => [tid, []])), [whole.tids[0]!]: [{ x: 0, y: 0, width: 5, height: 5 }, { x: 0, y: 9, width: 5, height: 5 }] }, width: 1, height: 1 });
  assert.equal(all.tree[0]!.drawn, 2);
  assert.equal(all.tree[1]!.drawn, 0);
  assert.equal(all.tree[1]!.box, undefined);
  assert.equal(all.computed, undefined);
});

test('not measured: the tree alone, and why', () => {
  const plan = planInspect(board, source);
  const hosted = inspectResult(plan, null, 'No browser here.');
  assert.equal(hosted.measured, false);
  assert.equal(hosted.unavailable, 'No browser here.');
  assert.deepEqual(hosted.tree, plan.tree);
  const asleep = inspectResult(plan, null);
  assert.equal(asleep.measured, false);
  assert.match(asleep.unavailable!, /not running/);
});

test('an incomplete answer from the artboard measures nothing', () => {
  const plan = planInspect(board, source);
  const box = { x: -4, y: 0, width: 0, height: 0 };
  const full = (): Record<string, unknown[]> => Object.fromEntries(plan.tids.map((tid) => [tid, [box]]));
  const first = plan.tids[0]!;
  // Whole: every element has its list (an empty one is "not drawn"), a 0 × 0 box and a negative place are real.
  const ok = inspectResult(plan, { rects: { ...full(), [first]: [] }, width: 880, height: 560 });
  assert.equal(ok.measured, true);
  assert.equal(ok.tree[0]!.drawn, 0);
  assert.deepEqual(ok.size, { width: 880, height: 560 });
  const { [first]: _gone, ...missing } = full();
  const cases: Array<[string, unknown]> = [
    ['an element with no list', { rects: missing, width: 880, height: 560 }],
    ['no lists at all', { rects: {}, width: 880, height: 560 }],
    ['a place that is not a number', { rects: { ...full(), [first]: [{ ...box, x: Number.NaN }] }, width: 880, height: 560 }],
    ['a second place that is not a box', { rects: { ...full(), [first]: [box, { x: 1 }] }, width: 880, height: 560 }],
    ['a list that is not one', { rects: { ...full(), [first]: box }, width: 880, height: 560 }],
    ['no artboard size', { rects: full() }],
    ['a negative artboard size', { rects: full(), width: -1, height: 560 }],
  ];
  for (const [what, read] of cases) {
    const result = inspectResult(plan, read);
    assert.equal(result.measured, false, what);
    assert.match(result.unavailable!, /incomplete measures/, what);
    assert.deepEqual(result.tree, plan.tree, what);
    assert.equal(result.size, undefined, what);
  }
});

test('the page expression names the artboard and the elements as data', () => {
  const text = inspectRead({ board: 'A"b.dc.html', tids: [1, 2], target: 2 });
  assert.match(text, /getAttribute\('data-board'\) === "A\\"b\.dc\.html"/);
  assert.match(text, /dc\.rects\(\[1,2\]\)/);
  assert.match(text, /dc\.inspect\(2\)/);
  assert.match(inspectRead({ board, tids: [], target: null }), /const target = null;/);
});
