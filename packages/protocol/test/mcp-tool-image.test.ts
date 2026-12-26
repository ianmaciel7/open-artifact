/** A tool result's picture (`image: {contentType, base64}`) goes out as an MCP image block, its bytes once. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolCallContent } from '../src/mcp.ts';

type Block = { type: string; text?: string; data?: string; mimeType?: string };

test('a result with an image: the text names it, the image block carries it', () => {
  const out = toolCallContent({ board: 'Main.dc.html', image: { contentType: 'image/png', base64: 'AAAA' }, messages: ['one waiting'] }) as { content: Block[]; isError: boolean };
  assert.equal(out.isError, false);
  assert.deepEqual(out.content.map((block) => block.type), ['text', 'image', 'text']);
  assert.deepEqual(JSON.parse(out.content[0]!.text!), { board: 'Main.dc.html', image: { contentType: 'image/png', in: 'the image block after this text' } });
  assert.deepEqual(out.content[1], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
  assert.equal(out.content[2]!.text, 'one waiting');
});

test('anything else under image stays as it is: a path, another content type, empty bytes', () => {
  for (const image of ['/tmp/shot.png', { contentType: 'text/html', base64: 'AAAA' }, { contentType: 'image/png', base64: '' }, null]) {
    const out = toolCallContent({ image }) as { content: Block[] };
    assert.equal(out.content.length, 1, JSON.stringify(image));
    assert.deepEqual(JSON.parse(out.content[0]!.text!), { image });
  }
});

test('structured content names the image too, without its bytes', () => {
  const out = toolCallContent({ image: { contentType: 'image/jpeg', base64: 'BBBB' } }, true) as { structuredContent: { image: unknown } };
  assert.deepEqual(out.structuredContent.image, { contentType: 'image/jpeg', in: 'the image block after this text' });
});
