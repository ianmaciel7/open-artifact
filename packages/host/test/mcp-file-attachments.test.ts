import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentPath, fetchAttachment, MAX_ATTACHMENT_BYTES } from '../src/core/mcp/file-attachments.ts';

const file = { file_id: 'file_fixture', download_url: 'https://files.oaiusercontent.com/fixture?sig=test' };
const path = attachmentPath('fixture.pdf');
const pdf = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');

test('attachment import accepts bytes from an approved file host and rejects unsupported names', async () => {
  assert.deepEqual(await fetchAttachment(file, path, { fetch: async () => new Response(pdf, { headers: { 'content-type': 'application/pdf' } }) }), pdf);
  for (const name of ['../fixture.pdf', '.hidden.pdf', 'test.html', 'test.svg', 'test.exe', 'UPPER.PDF', 'test/other.pdf']) assert.throws(() => attachmentPath(name));
  const png = Uint8Array.of(137,80,78,71,13,10,26,10,1);
  const jpeg = Uint8Array.of(255,216,255,224,1);
  for (const [name, bytes] of [['fixture.png', png], ['fixture.jpg', jpeg]] as const) {
    assert.deepEqual(await fetchAttachment(file, attachmentPath(name), { fetch: async () => new Response(bytes) }), bytes);
  }
});

test('attachment import rejects redirects, oversized, incomplete and mismatched bodies and private resolution', async () => {
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/file' } }) }), /redirected/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(null, { status: 403 }) }), /refused/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(pdf, { headers: { 'content-length': String(MAX_ATTACHMENT_BYTES + 1) } }) }), /limit/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(pdf, { headers: { 'content-length': String(pdf.length + 1) } }) }), /incomplete/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response('<html>not a pdf</html>') }), /MIME type|file type/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(Uint8Array.of(1,2,3)) }), /file type/);
  await assert.rejects(fetchAttachment(file, path, { lookup: async () => ['127.0.0.1'], fetch: async () => { throw new Error('Must not fetch'); } }), /unsafe address/);
  await assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(new Uint8Array(MAX_ATTACHMENT_BYTES + 1)) }), /limit/);
});
