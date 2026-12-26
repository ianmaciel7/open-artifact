import assert from 'node:assert/strict';
import test from 'node:test';
import { toolCallContent } from '../src/mcp.ts';

test('toolCallContent strips raw image base64 from both text content and structuredContent', () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const result = toolCallContent({ image: { id: 'chatimg_1', type: 'image/png', bytes: 68, data } }, true) as {
    content: Array<Record<string, string>>;
    structuredContent?: { image?: { id: string; data: string } };
  };
  assert.deepEqual(result.content[1], { type: 'image', data, mimeType: 'image/png' });
  assert.ok(!result.content[0]!.text!.includes(data));
  assert.ok(result.structuredContent?.image);
  assert.equal(result.structuredContent.image.id, 'chatimg_1');
  assert.ok(!result.structuredContent.image.data.includes(data));
});
