import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PreviewDocuments, PreviewErrorGate, previewDocumentId, previewErrorScript, type PreviewDocument } from '../src/lib/preview-errors.ts';

function display() {
  const messages: string[] = [];
  const listeners = new Map<string, (event: object) => void>();
  const window = {
    parent: { postMessage(value: { id: string; openArtifactsPreviewError: string }) {
      assert.equal(value.id, 'preview-1');
      messages.push(value.openArtifactsPreviewError);
    } },
    addEventListener(name: string, callback: (event: object) => void, capture?: boolean) {
      if (name === 'error') assert.equal(capture, true, 'resource failures never bubble');
      listeners.set(name, callback);
    },
  };
  const script = previewErrorScript('preview-1').replace(/^<script>|<\/script>$/g, '');
  runInNewContext(script, { window });
  return { window, messages, listeners };
}

test('reports a missing required bundle without exposing its URL', () => {
  const { messages, listeners } = display();
  listeners.get('error')!({ target: { src: 'private-url', getAttribute: () => 'components/bundle.js' } });
  listeners.get('error')!({ target: { getAttribute: () => null } }); // Optional image, not a dependency.
  assert.deepEqual(messages, ['Could not load preview dependency: components/bundle.js']);
});

test('still reports bounded runtime errors and rejected promises', () => {
  const { window, messages, listeners } = display();
  listeners.get('error')!({ target: window, message: 'test runtime error' });
  listeners.get('unhandledrejection')!({ reason: new Error('x'.repeat(700)) });
  assert.deepEqual(messages, ['test runtime error', 'x'.repeat(600)]);
});

/** The messages a preview document's real error script posts, for a document `id`. */
function errorsFrom(id: string, message: string): unknown[] {
  const posted: unknown[] = [];
  const listeners = new Map<string, (event: object) => void>();
  const window = {
    parent: { postMessage: (value: unknown) => posted.push(value) },
    addEventListener: (name: string, callback: (event: object) => void) => listeners.set(name, callback),
  };
  runInNewContext(previewErrorScript(id).replace(/^<script>|<\/script>$/g, ''), { window });
  listeners.get('error')!({ target: window, message });
  return posted;
}

test('a preview frame refuses a late error from the document it replaced, and takes the new one', () => {
  const gate = new PreviewErrorGate();
  const first = previewDocumentId('preview-1', 1);
  const second = previewDocumentId('preview-1', 2);
  assert.notEqual(first, second);
  gate.load(first);
  const [late] = errorsFrom(first, 'old document error');
  // The srcdoc changes before the old document's message is handled; the frame's window is the same.
  gate.load(second);
  assert.equal(gate.receive(late), null);
  const [current] = errorsFrom(second, 'new document error');
  assert.equal(gate.receive(current), 'new document error');
});

test('a preview frame with no document takes no error, nor anything that is not one', () => {
  const gate = new PreviewErrorGate();
  const [message] = errorsFrom(previewDocumentId('preview-1', 1), 'x');
  assert.equal(gate.receive(message), null);
  gate.load(previewDocumentId('preview-1', 1));
  assert.equal(gate.receive(message), 'x');
  assert.equal(gate.receive({ id: previewDocumentId('preview-1', 1), openArtifactsPreviewError: 3 }), null);
  assert.equal(gate.receive(null), null);
  assert.equal(gate.receive('x'), null);
  gate.load(null);
  assert.equal(gate.receive(message), null);
});

/**
 * A preview card as the component wires it: its document from `PreviewDocuments`, and, each time
 * that document changes (the layout effect), the gate loads it and the shown error is cleared.
 */
function card() {
  const documents = new PreviewDocuments('preview-1', (component, preview, head, id) => `${head}|${component}|${preview}|${id}`);
  const gate = new PreviewErrorGate();
  let doc: PreviewDocument | null = null;
  let shown: string | null = null;
  return {
    render(width: number): PreviewDocument | null {
      const next = documents.current({ preview: '<button>Go</button>', width, component: 'Button', head: '<style></style>' });
      if (next !== doc) {
        doc = next;
        gate.load(doc?.id ?? null);
        shown = null;
      }
      return doc;
    },
    receive(message: unknown): void {
      const failure = gate.receive(message);
      if (failure !== null) shown = failure;
    },
    get shown() {
      return shown;
    },
  };
}

test('a preview frame unmounted at width 0 drops its error, and the frame mounted again shows only its own', () => {
  const preview = card();
  const first = preview.render(100)!;
  const [old] = errorsFrom(first.id, 'old document error');
  preview.receive(old);
  assert.equal(preview.shown, 'old document error');
  // Width 0: the iframe leaves the page, with no document and no error.
  assert.equal(preview.render(0), null);
  assert.equal(preview.shown, null);
  // Wide again, with the same markup and head: a new frame, a new document.
  const second = preview.render(100)!;
  assert.notEqual(second.id, first.id);
  assert.equal(preview.shown, null);
  preview.receive(old);
  assert.equal(preview.shown, null);
  const [current] = errorsFrom(second.id, 'new document error');
  preview.receive(current);
  assert.equal(preview.shown, 'new document error');
});

test('a preview frame resized from 100 to 120 keeps its document and its error', () => {
  const preview = card();
  const first = preview.render(100)!;
  const [failure] = errorsFrom(first.id, 'error');
  preview.receive(failure);
  const resized = preview.render(120);
  assert.equal(resized, first);
  assert.equal(preview.shown, 'error');
});

test('a preview frame makes a new document when its markup or head changes, and none without markup', () => {
  const documents = new PreviewDocuments('preview-1', (component, preview, head, id) => `${head}|${component}|${preview}|${id}`);
  const first = documents.current({ preview: '<a>1</a>', width: 100, component: 'Link', head: 'h' })!;
  const edited = documents.current({ preview: '<a>2</a>', width: 100, component: 'Link', head: 'h' })!;
  assert.notEqual(edited.id, first.id);
  assert.equal(edited.srcDoc, `h|Link|<a>2</a>|${edited.id}`);
  const rethemed = documents.current({ preview: '<a>2</a>', width: 100, component: 'Link', head: 'h2' })!;
  assert.notEqual(rethemed.id, edited.id);
  assert.equal(documents.current({ preview: null, width: 100, component: 'Link', head: 'h2' }), null);
});
