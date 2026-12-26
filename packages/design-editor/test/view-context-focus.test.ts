import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import { elementPath, parseDcDocument, parseTemplate } from '@openartifactsai/dc';
import { emptyCanvas, validateViewContext } from '@openartifactsai/design-core';
import { registerFrame } from '../src/services/frames.ts';
import { viewportSize } from '../src/services/viewport.ts';
import { useDocument } from '../src/state/document.ts';
import { NO_SELECTION, useView } from '../src/state/view.ts';

function firstSelection(source: string): { tid: number; path: number[]; instance: number } {
  const model = parseTemplate(parseDcDocument(source).template?.text ?? '');
  const entry = model.tidOf.entries().next().value;
  assert.ok(entry);
  const [element, tid] = entry;
  return { tid, path: elementPath(model, element), instance: 0 };
}

const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let currentViewContext: typeof import('../src/services/agent.ts').currentViewContext;
before(async () => {
  ({ currentViewContext } = await import('../src/services/agent.ts'));
});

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

function makeBoard(x: number, y = 0, w = 390, h = 600, page = 'main') {
  return { x, y, w, h, page };
}

function withCanvasFixture(run: (cleanup: (fn: () => void) => void) => void): void {
  const prevView = useView.getState();
  const prevDoc = useDocument.getState();
  const prevSize = { ...viewportSize };
  const cleanups: (() => void)[] = [];
  try {
    const canvas = emptyCanvas();
    canvas.pages = [{ id: 'main', name: 'Main' }];
    const names = [
      'A.dc.html',
      'B.dc.html',
      'C.dc.html',
      'D.dc.html',
      'E.dc.html',
      'F.dc.html',
      'Focused.dc.html',
    ];
    names.forEach((name, index) => {
      canvas.boards[name] = makeBoard(index * 450);
    });
    canvas.order = names;
    useDocument.setState({
      canvas,
      boards: Object.fromEntries(names.map((name) => [name, { source: '<x-dc><div>hi</div></x-dc>', saved: '<x-dc><div>hi</div></x-dc>', hash: null, pending: [] }])),
      edits: 0,
      save: 'saved',
    });
    viewportSize.width = 4000;
    viewportSize.height = 800;
    useView.setState({
      mode: 'canvas',
      focused: null,
      page: 'main',
      camera: { x: 0, y: 0, zoom: 1 },
      selection: NO_SELECTION,
      frames: {},
      screen: null,
    });
    run((fn) => cleanups.push(fn));
  } finally {
    while (cleanups.length) cleanups.pop()!();
    viewportSize.width = prevSize.width;
    viewportSize.height = prevSize.height;
    useView.setState(prevView);
    useDocument.setState(prevDoc);
  }
}

describe('currentViewContext focus mode', () => {
  it('measures only the focused artboard even when five stale canvas selections remain', () => {
    withCanvasFixture((onCleanup) => {
      const stale = ['A.dc.html', 'B.dc.html', 'C.dc.html', 'D.dc.html', 'E.dc.html'];
      for (const board of stale) onCleanup(registerFrame(board, fakeFrame(390, 520, 'hidden')));
      onCleanup(registerFrame('Focused.dc.html', fakeFrame(768, 900, 'auto')));

      useView.setState({ selection: { kind: 'objects', boards: stale, notes: [] } });
      useView.getState().focus('Focused.dc.html');

      const context = currentViewContext();
      assert.equal(context.mode, 'focused');
      assert.deepEqual(context.visibleArtboards, ['Focused.dc.html']);
      assert.deepEqual(context.selectedArtboards, []);
      assert.deepEqual(context.selected, []);
      assert.equal(context.selection, undefined);
      assert.deepEqual(context.layout, [
        {
          board: 'Focused.dc.html',
          measurement: { width: 768, findings: [{ axis: 'x', excess: 132, behavior: 'scrollable' }] },
        },
      ]);
      assert.deepEqual(validateViewContext(JSON.parse(JSON.stringify(context))), context);
      // Canvas selection is preserved for restoring on exit from focus mode.
      assert.deepEqual(useView.getState().selection, { kind: 'objects', boards: stale, notes: [] });
    });
  });

  it('does not read stale element selections or parse hidden board sources in focus mode', () => {
    withCanvasFixture((onCleanup) => {
      let getterCalls = 0;
      const doc = useDocument.getState();
      const boards = { ...doc.boards };
      Object.defineProperty(boards, 'A.dc.html', {
        enumerable: true,
        get() {
          getterCalls++;
          return { source: '<x-dc><div data-tid="1">Hidden</div></x-dc>' };
        },
      });
      useDocument.setState({ boards });
      onCleanup(registerFrame('Focused.dc.html', fakeFrame(1440, 1440, 'auto')));

      useView.setState({
        mode: 'focused',
        focused: 'Focused.dc.html',
        selection: {
          kind: 'elements',
          board: 'A.dc.html',
          items: [{ tid: 1, path: [], instance: 0 }],
        },
      });

      const context = currentViewContext();
      assert.equal(getterCalls, 0);
      assert.deepEqual(context.selectedArtboards, []);
      assert.deepEqual(context.selected, []);
      assert.deepEqual(context.layout, [
        { board: 'Focused.dc.html', measurement: { width: 1440, findings: [] } },
      ]);
    });
  });

  it('returns empty visible and layout lists when focused mode has no focused board', () => {
    withCanvasFixture((onCleanup) => {
      onCleanup(registerFrame('A.dc.html', fakeFrame(390, 520, 'hidden')));
      useView.setState({
        mode: 'focused',
        focused: null,
        selection: { kind: 'objects', boards: ['A.dc.html'], notes: [] },
      });

      const context = currentViewContext();
      assert.equal(context.mode, 'focused');
      assert.deepEqual(context.visibleArtboards, []);
      assert.deepEqual(context.selectedArtboards, []);
      assert.deepEqual(context.selected, []);
      assert.deepEqual(context.layout, []);
    });
  });

  it('reports null measurement when the focused artboard is unmounted', () => {
    withCanvasFixture((onCleanup) => {
      onCleanup(registerFrame('A.dc.html', fakeFrame(390, 520, 'hidden')));
      useView.setState({
        mode: 'focused',
        focused: 'Focused.dc.html',
        selection: { kind: 'objects', boards: ['A.dc.html'], notes: [] },
      });

      const context = currentViewContext();
      assert.deepEqual(context.visibleArtboards, ['Focused.dc.html']);
      assert.deepEqual(context.layout, [{ board: 'Focused.dc.html', measurement: null }]);
    });
  });

  it('preserves canvas mode dedup, priority order, and 5-board layout cap', () => {
    withCanvasFixture((onCleanup) => {
      onCleanup(registerFrame('C.dc.html', fakeFrame(390, 520, 'hidden')));
      onCleanup(registerFrame('A.dc.html', fakeFrame(768, 768, 'auto')));

      const dSource = '<x-dc><div>Card</div></x-dc>';
      const dItem = firstSelection(dSource);
      const cSource = useDocument.getState().boards['C.dc.html']!.source!;
      const cItem = firstSelection(cSource);
      useDocument.setState({
        boards: {
          ...useDocument.getState().boards,
          'D.dc.html': { source: dSource, saved: dSource, hash: null, pending: [] },
        },
      });
      useView.setState({
        mode: 'canvas',
        focused: null,
        selection: {
          kind: 'mixed',
          boards: ['C.dc.html', 'B.dc.html'],
          notes: [],
          elements: [
            { board: 'D.dc.html', items: [dItem] },
            { board: 'C.dc.html', items: [cItem] },
          ],
          primary: { kind: 'board', board: 'C.dc.html' },
        },
      });

      const context = currentViewContext();
      assert.equal(context.mode, 'canvas');
      assert.deepEqual(context.selectedArtboards, ['C.dc.html', 'B.dc.html', 'D.dc.html']);
      assert.deepEqual(
        context.layout?.map((entry) => entry.board),
        ['C.dc.html', 'B.dc.html', 'D.dc.html', 'A.dc.html', 'E.dc.html'],
      );
      assert.deepEqual(context.layout?.[0]?.measurement, {
        width: 390,
        findings: [{ axis: 'x', excess: 130, behavior: 'clipped' }],
      });
      assert.deepEqual(context.layout?.[3]?.measurement, {
        width: 768,
        findings: [],
      });
    });
  });
});
