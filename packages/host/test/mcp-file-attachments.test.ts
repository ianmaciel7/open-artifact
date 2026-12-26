import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { writeZip } from '@openartifactsai/type-server';
import { artifactImportFileTool, artifactUploadFileTool, attachmentPath, fetchArchiveAttachment, fetchAttachment, MAX_ARCHIVE_ATTACHMENT_FILES, MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES, MAX_ATTACHMENT_BYTES } from '../src/core/mcp/file-attachments.ts';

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
  // The same file object in both tools (each with its own description).
  const { description: importNote, ...importFile } = artifactImportFileTool.inputSchema.properties.file;
  const { description: uploadNote, ...uploadFile } = artifactUploadFileTool.inputSchema.properties.file;
  assert.deepEqual(importFile, uploadFile);
  assert.equal(importFile.type, 'object');
  assert.equal(importFile.additionalProperties, false);
  assert.deepEqual(artifactImportFileTool.inputSchema.properties.file.required, ['download_url', 'file_id']);
  // file is optional in the schema: a replay by idempotency_key + expected_sha256 needs none, and a client that cannot
  // forward files must still reach the tool to be told so; the handler requires it otherwise.
  assert.deepEqual(artifactImportFileTool.inputSchema.required, ['library_folder', 'idempotency_key']);
  assert.deepEqual(artifactUploadFileTool.inputSchema.required, ['url', 'filename']);
  assert.match(importNote, /expected_sha256/);
  assert.match(uploadNote, /cannot forward files/);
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

test('a declared MIME type is compared without regard to case or surrounding spaces, and nothing else is loosened', async () => {
  const zip = Uint8Array.of(80, 75, 5, 6, ...new Uint8Array(18));
  const gzip = new Uint8Array(gzipSync(new Uint8Array(1024)));
  for (const [declared, body, format] of [['Application/ZIP', zip, 'zip'], [' APPLICATION/X-GZIP ', gzip, 'gzip'], ['Application/Octet-Stream', zip, 'zip']] as const) {
    assert.deepEqual(await fetchArchiveAttachment({ ...file, mime_type: declared }, { fetch: async () => new Response(body) }), { bytes: body, format }, declared);
  }
  assert.deepEqual(await fetchAttachment({ ...file, mime_type: 'Application/PDF' }, path, { fetch: async () => new Response(pdf) }), pdf);
  // Another format, a parameter, another type and a non-string are still refused.
  await assert.rejects(fetchArchiveAttachment({ ...file, mime_type: 'Application/GZIP' }, { fetch: async () => new Response(zip) }), /does not match the archive format/);
  await assert.rejects(fetchArchiveAttachment({ ...file, mime_type: 'application/zip; foo=bar' }, { fetch: async () => { throw new Error('Must not fetch'); } }), /MIME type/);
  await assert.rejects(fetchAttachment({ ...file, mime_type: 'IMAGE/PNG' }, path, { fetch: async () => { throw new Error('Must not fetch'); } }), /MIME type/);
  await assert.rejects(fetchAttachment({ ...file, mime_type: 7 }, path, { fetch: async () => { throw new Error('Must not fetch'); } }), /MIME type/);
});

/** A body whose cancel never settles (a stalled transport) and that records whether it was asked to cancel. */
function stallingBody(chunks: Uint8Array[], end = true): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next) controller.enqueue(next);
      else if (end) controller.close();
      else return new Promise<void>(() => undefined); // more is coming, slowly
    },
    cancel() { cancelled = true; return new Promise<void>(() => undefined); },
  });
  return { body, cancelled: () => cancelled };
}

const within = <T>(promise: Promise<T>, ms: number): Promise<T> => Promise.race([
  promise,
  new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`still waiting after ${ms} ms`)), ms).unref()),
]);

test('a refused download never waits on a body cancel that hangs, and aborts only on failure', async () => {
  const signals: AbortSignal[] = [];
  const fetchWith = (body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) => async (_: string, init?: RequestInit) => {
    signals.push(init!.signal!);
    return new Response(body, { headers });
  };
  // Over the limit while streaming.
  const big = stallingBody([new Uint8Array(MAX_ATTACHMENT_BYTES), new Uint8Array(1)], false);
  await within(assert.rejects(fetchAttachment(file, path, { fetch: fetchWith(big.body) }), /limit/), 2000);
  await new Promise((resolve) => setTimeout(resolve, 20)); // the cancel is requested, not awaited
  assert.equal(big.cancelled(), true);
  assert.equal(signals.at(-1)!.aborted, true);
  // Wrong MIME before the body is read, and a redirect: refused at once too.
  const html = stallingBody([pdf], false);
  await within(assert.rejects(fetchAttachment(file, path, { fetch: fetchWith(html.body, { 'content-type': 'text/html' }) }), /MIME/), 2000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(html.cancelled(), true);
  const moved = stallingBody([]);
  await within(assert.rejects(fetchAttachment(file, path, { fetch: async () => new Response(moved.body, { status: 302, headers: { location: 'https://evil.example/' } }) }), /redirected/), 2000);
  // Success reads to the end and neither cancels nor aborts.
  const fine = stallingBody([pdf]);
  assert.deepEqual(await within(fetchAttachment(file, path, { fetch: fetchWith(fine.body) }), 2000), pdf);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fine.cancelled(), false);
  assert.equal(signals.at(-1)!.aborted, false);
});

test('the download deadline holds against a fetch adapter or a body that ignores the abort signal', async () => {
  await within(assert.rejects(fetchAttachment(file, path, { timeoutMs: 50, fetch: () => new Promise<Response>(() => undefined) }), /failed or expired/), 2000);
  const silent = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
  await within(assert.rejects(fetchArchiveAttachment(file, { timeoutMs: 50, fetch: async () => new Response(silent) }), /interrupted/), 2000);
});

test('refusals name no attachment URL or file bytes', async () => {
  const secret = 'https://files.oaiusercontent.com/private-fixture?sig=do-not-echo';
  const cases: Array<() => Promise<unknown>> = [
    () => fetchAttachment({ ...file, download_url: secret }, path, { fetch: async () => new Response(null, { status: 403 }) }),
    () => fetchAttachment({ ...file, download_url: secret }, path, { fetch: async () => { throw new Error(`fetch failed for ${secret}`); } }),
    () => fetchArchiveAttachment({ ...file, download_url: secret }, { fetch: async () => new Response('do-not-echo-bytes') }),
    () => fetchAttachment({ ...file, download_url: secret.replace('files.oaiusercontent.com', 'evil.example') }, path, { fetch: async () => new Response(pdf) }),
  ];
  for (const run of cases) {
    await assert.rejects(run(), (error: Error) => !/do-not-echo|oaiusercontent|evil\.example/.test(`${error.message} ${JSON.stringify(error)}`));
  }
});

test('a client that forwards no selected file gets a capability refusal offering the private upload, before any download', async () => {
  // What a client without a file input sends: nothing, or a value the model filled in by itself.
  const secret = 'https://files.oaiusercontent.com/private?sig=do-not-echo';
  const notForwarded: unknown[] = [undefined, null, secret, '/home/someone/kit-do-not-echo.zip', 'lib_do-not-echo', [], {}, { file_id: 'file_do-not-echo' }, { file_id: 'file_x', download_url: 42 }];
  let fetched = 0;
  const deps = { fetch: async () => { fetched += 1; return new Response(pdf); } };
  for (const value of notForwarded) {
    for (const run of [() => fetchAttachment(value, path, deps), () => fetchArchiveAttachment(value, deps)]) {
      await assert.rejects(run(), (error: Error & { code?: string; fix?: string }) => {
        assert.equal(error.code, 'unsupported', JSON.stringify(value));
        assert.match(error.message, /did not forward a selected file/);
        assert.match(String(error.fix), /private upload/);
        assert.doesNotMatch(`${error.message} ${error.fix} ${JSON.stringify(error)}`, /do-not-echo|oaiusercontent/);
        return true;
      });
    }
  }
  assert.equal(fetched, 0);
  // A forwarded file object that is malformed stays an invalid argument, not a missing capability.
  for (const value of [{ file_id: 'not-a-file-id', download_url: file.download_url }, { download_url: file.download_url }]) {
    await assert.rejects(fetchArchiveAttachment(value, deps), (error: Error & { code?: string }) => error.code === 'invalid_argument');
  }
});

/** A real deflated ZIP of in-memory files under one top folder, as an artifact export writes it. */
async function zipOf(files: Array<[string, Uint8Array]>): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  const mtime = new Date('2026-01-01T00:00:00Z');
  await writeZip(files.map(([name, data]) => ({ name: `kit/${name}`, file: '', data, size: data.byteLength, mode: 0o644, mtime })), async (chunk) => { chunks.push(chunk); });
  return new Uint8Array(Buffer.concat(chunks));
}

test('a ZIP attachment that would unpack past the TAR.GZ bounds is refused as too large, before anything is unpacked', async () => {
  const zipResponse = (body: Uint8Array<ArrayBuffer>) => ({ fetch: async () => new Response(body, { headers: { 'content-type': 'application/zip' } }) });
  // A zip bomb: a few KiB packed that inflate to one byte more than an attachment may unpack to.
  const bomb = await zipOf([['.artifact.json', new TextEncoder().encode('{"type":"design-system"}')], ['project/zeros.bin', new Uint8Array(MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES)]]);
  assert.ok(bomb.byteLength < MAX_ATTACHMENT_BYTES / 100, 'packed far below the 8 MiB download limit');
  await assert.rejects(fetchArchiveAttachment(file, zipResponse(bomb)), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'too_large');
    assert.match(error.message, /16 MiB/);
    return true;
  });
  // More files than a native package may hold.
  const many = await zipOf(Array.from({ length: MAX_ARCHIVE_ATTACHMENT_FILES + 1 }, (_, i): [string, Uint8Array] => [`project/f${i}.md`, Uint8Array.of(35)]));
  await assert.rejects(fetchArchiveAttachment(file, zipResponse(many)), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'too_large');
    assert.match(error.message, new RegExp(`${MAX_ARCHIVE_ATTACHMENT_FILES} files`));
    return true;
  });
  // At the bounds it passes the transport, as a TAR.GZ of the same files would.
  const atBounds = await zipOf([['.artifact.json', new TextEncoder().encode('{}')], ['project/zeros.bin', new Uint8Array(MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES - 2)]]);
  assert.equal((await fetchArchiveAttachment(file, zipResponse(atBounds))).format, 'zip');
  assert.equal(MAX_ARCHIVE_ATTACHMENT_UNPACKED_BYTES, 16 * 1024 * 1024);
  assert.equal(MAX_ARCHIVE_ATTACHMENT_FILES, 1000);
});

test('a ZIP attachment whose directory hides its sizes (ZIP64) is refused, not read further', async () => {
  // End record only, saying 0xffff entries at 0xffffffff: the ZIP64 marker values this host never reads.
  const zip64 = Uint8Array.of(80, 75, 5, 6, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0);
  await assert.rejects(fetchArchiveAttachment(file, { fetch: async () => new Response(zip64) }), (error: Error & { code?: string }) => error.code === 'too_large' || error.code === 'invalid_argument');
});
