import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, beforeEach, describe, it } from 'node:test';
import { findAuthoredLink } from '../src/lib/authored-links.ts';
import type { BoardOp } from '../src/lib/ops.ts';

// The paste's toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    // Non-media clipboard tests do not use the browser-only video placement service.
    if (specifier === './videos.ts' && context.parentURL?.endsWith('/services/clipboard.ts')) {
      return { url: 'data:text/javascript,export function placeVideos() { throw new Error("Unexpected video paste") }', shortCircuit: true };
    }
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let pasteAsLayers: typeof import('../src/services/paste-into.ts').pasteAsLayers;
let templateOf: typeof import('../src/services/agent.ts').templateOf;
let useDocument: typeof import('../src/state/document.ts').useDocument;
let pastePayload: typeof import('../src/services/clipboard.ts').pastePayload;
let textMarkup: typeof import('../src/services/clipboard.ts').textMarkup;
let useView: typeof import('../src/state/view.ts').useView;
let toasts: typeof import('./toast-stub.ts').toasts;

const BOARD = 'a.dc.html';
const LINK_ID = 'e_4c3d36eab1ef4b0eb723f15fe425b2c5';
const MARKED = `<p><b id="label" data-oa-selection-id="${LINK_ID}">hi</b></p>`;
const SOURCE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>A</title>
  <script src="./support.js"></script>
</head>
<body>
<x-dc><div class="box" style="width: 200px; height: 100px">${MARKED}</div></x-dc>
<script type="text/x-dc" data-dc-script data-props='{}'>
class Component extends DCLogic {}
</script>
</body>
</html>
`;

before(async () => {
  (globalThis as { location?: unknown }).location = { pathname: '/project' };
  ({ pastePayload, textMarkup } = await import('../src/services/clipboard.ts'));
  ({ useView } = await import('../src/state/view.ts'));
  ({ pasteAsLayers } = await import('../src/services/paste-into.ts'));
  ({ templateOf } = await import('../src/services/agent.ts'));
  ({ useDocument } = await import('../src/state/document.ts'));
  ({ toasts } = await import('./toast-stub.ts'));
});

beforeEach(() => {
  useDocument.getState().load({
    title: 'Paste',
    readOnly: false,
    canvas: { text: JSON.stringify({ boards: { [BOARD]: { x: 0, y: 0, w: 400, h: 300 } }, order: [BOARD] }), hash: '1' },
    boards: { [BOARD]: { text: SOURCE, hash: 'a' } },
  });
  useDocument.setState({ undo: [], redo: [] });
  useView.getState().select({ kind: 'none' });
  toasts.length = 0;
});

/** Pastes one copied element into the div, which is not positioned yet, while inserts go through `insert`. */
function pasteWith(insert: (run: () => ReturnType<ReturnType<typeof useDocument.getState>['editBoard']>) => ReturnType<ReturnType<typeof useDocument.getState>['editBoard']>) {
  const editBoard = useDocument.getState().editBoard;
  useDocument.setState({ editBoard: (path: string, op: BoardOp, options?: { coalesce?: string }) => (op.kind === 'insert' ? insert(() => editBoard(path, op, options)) : editBoard(path, op, options)) });
  const model = templateOf(SOURCE);
  const container = [...model.tidOf.keys()].find((element) => element.tag === 'div')!;
  const payload = { kind: 'elements' as const, board: 'b.dc.html', html: [MARKED], boxes: [{ left: 0, top: 0, width: 40, height: 20, computed: {} }] };
  try {
    return pasteAsLayers(payload, BOARD, { model, container, box: { x: 0, y: 0, w: 200, h: 100 }, anchor: true });
  } finally {
    useDocument.setState({ editBoard });
  }
}

describe('pasting into an artboard as layers', () => {
  it('positions the container and inserts the layers as one undo step', () => {
    pasteWith((run) => run());
    const source = useDocument.getState().boards[BOARD]!.source!;
    assert.match(source, /position: relative/);
    assert.match(source, /<p\b/);
    assert.equal(useDocument.getState().undo.length, 1);
    assert.equal(toasts.at(-1)?.title, 'Pasted into a');
  });

  it('takes back the container’s position when the insert changes nothing', () => {
    pasteWith(() => null);
    assert.equal(useDocument.getState().boards[BOARD]!.source, SOURCE);
    assert.equal(useDocument.getState().undo.length, 0);
    assert.equal(toasts.at(-1)?.title, 'Could not paste: nothing changed.');
  });

  it('takes back the container’s position when the insert throws', () => {
    pasteWith(() => {
      throw new Error('broken');
    });
    assert.equal(useDocument.getState().boards[BOARD]!.source, SOURCE);
    assert.equal(useDocument.getState().undo.length, 0);
    assert.equal(toasts.at(-1)?.title, 'Couldn’t paste.');
  });
});

describe('pasting copied Design identities', () => {
  it('pastes positioned layers without breaking the original link', () => {
    pasteWith((run) => run());
    const model = templateOf(useDocument.getState().boards[BOARD]!.source!);
    assert.equal(model.elements.filter((node) => node.tag === 'b').length, 2);
    assert.equal((model.text.match(/id="label"/g) ?? []).length, 2);
    assert.deepEqual(findAuthoredLink(LINK_ID, [[BOARD, model]])?.item.path, [0, 0, 0]);
  });

  it('pastes ordinary elements repeatedly without moving the link', () => {
    const payload = { kind: 'elements' as const, board: BOARD, html: [MARKED] };
    pastePayload(payload);
    pastePayload(payload);
    const model = templateOf(useDocument.getState().boards[BOARD]!.source!);
    assert.equal(model.elements.filter((node) => node.tag === 'b').length, 3);
    assert.equal((model.text.match(/id="label"/g) ?? []).length, 3);
    assert.deepEqual(findAuthoredLink(LINK_ID, [[BOARD, model]])?.item.path, [0, 0, 0]);
  });

  it('pastes an artboard without reusing its stable element identities', () => {
    const { boards, canvas } = useDocument.getState();
    pastePayload({ kind: 'objects', boards: [{ path: BOARD, entry: canvas.boards[BOARD]!, source: boards[BOARD]!.source! }], notes: [] });
    const project = Object.entries(useDocument.getState().boards).map(([path, file]) => [path, templateOf(file.source!)] as const);
    assert.equal(project.length, 2);
    assert.deepEqual(findAuthoredLink(LINK_ID, project)?.item.path, [0, 0, 0]);
    assert.equal(findAuthoredLink(LINK_ID, project)?.board, BOARD);
    assert.match(project.find(([path]) => path !== BOARD)![1].text, /id="label"/);
  });

  it('drops clipboard link identities from pasted text markup while keeping native ids', () => {
    assert.equal(textMarkup(MARKED), '<p><b id="label">hi</b></p>');
  });
});
