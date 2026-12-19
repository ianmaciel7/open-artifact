import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { artifactImportFileTool, artifactUploadFileTool, attachmentPath, fetchArchiveAttachment, fetchAttachment, MAX_ATTACHMENT_BYTES } from '../src/core/mcp/file-attachments.ts';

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

test('archive tool describes a selected ChatGPT file, not a plain URL input', () => {
  assert.deepEqual(artifactImportFileTool._meta['openai/fileParams'], ['file']);
  assert.deepEqual(artifactImportFileTool.inputSchema.properties.file, artifactUploadFileTool.inputSchema.properties.file);
  assert.deepEqual(artifactImportFileTool.inputSchema.properties.file.required, ['download_url', 'file_id']);
  assert.deepEqual(artifactImportFileTool.inputSchema.required, ['library_folder', 'idempotency_key', 'file']);
  assert.ok(!('url' in artifactImportFileTool.inputSchema.properties));
  assert.equal(artifactImportFileTool.annotations.destructiveHint, false);
});

test('archive transport accepts ZIP and gzip bytes without depending on the optional file name', async () => {
  const zip = Uint8Array.of(80, 75, 5, 6, ...new Uint8Array(18));
  const gzip = new Uint8Array(gzipSync(new Uint8Array(1024)));
  for (const [format, body, contentType] of [['zip', zip, 'application/zip'], ['gzip', gzip, 'application/x-gzip']] as const) {
    const fetched = await fetchArchiveAttachment({ ...file, mime_type: 'application/octet-stream' }, {
      fetch: async (target, init) => {
        assert.equal(target, file.download_url);
        assert.equal(init?.redirect, 'manual');
        assert.equal(init?.credentials, 'omit');
        return new Response(body, { headers: { 'content-type': contentType } });
      },
    });
    assert.deepEqual(fetched, { bytes: body, format });
  }
});

test('archive transport checks MIME against the actual envelope and retains the attachment bounds', async () => {
  const zip = Uint8Array.of(80, 75, 5, 6, ...new Uint8Array(18));
  await assert.rejects(fetchArchiveAttachment(file, { fetch: async () => new Response(pdf) }), /not a ZIP or gzip/);
  await assert.rejects(fetchArchiveAttachment({ ...file, mime_type: 'application/gzip' }, {
    fetch: async () => new Response(zip),
  }), /does not match the archive format/);
  await assert.rejects(fetchArchiveAttachment(file, {
    fetch: async () => new Response(null, { status: 302 }),
  }), /redirected/);
  await assert.rejects(fetchArchiveAttachment(file, {
    fetch: async () => new Response(zip, { headers: { 'content-length': String(MAX_ATTACHMENT_BYTES + 1) } }),
  }), /8 MiB/);
  for (const name of ['fixture.zip', 'fixture.tar.gz']) assert.throws(() => attachmentPath(name), /PDF, JPG or PNG/);
});
