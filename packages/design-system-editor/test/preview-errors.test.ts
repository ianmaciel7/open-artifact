import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PreviewErrorGate, previewDocumentId, previewErrorScript } from '../src/lib/preview-errors.ts';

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
