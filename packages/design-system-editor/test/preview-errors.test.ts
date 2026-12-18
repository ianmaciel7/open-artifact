import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { previewErrorScript } from '../src/lib/preview-errors.ts';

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
