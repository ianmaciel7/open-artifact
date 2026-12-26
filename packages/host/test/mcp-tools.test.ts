/**
 * The remote MCP tools through `/mcp` with real tokens: creating and writing artifacts, reads with sha256 and
 * `changed_files`, `if_match` conflicts, `doc/` refused, actions, data, comments, sharing, delete; permissions as the
 * person's live role narrowed by the token's scopes; wakes taken once, between MCP callers and the Link.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { archiveEntries, writeZip } from '@openartifactsai/type-server';
import { tarGz } from '../../server-sdk/test/tar-fixture.ts';
import { importArtifactArchive } from '../src/node/host.ts';
import { after, before, describe, it, test, type TestContext } from 'node:test';
import { parseConfig } from '../src/core/config.ts';
import { parseMcpConfig } from '../src/core/mcp/config.ts';
import { McpStore } from '../src/core/mcp/store.ts';
import { REMOTE_NOTE } from '../src/core/mcp/tools.ts';
import { contentOriginOf, verifyPageToken } from '../src/core/page-token.ts';
import type { UserRecord } from '../src/core/types.ts';
import { rewriteCopyArtifactMarker } from '../src/core/copy.ts';
import { copyArtifactFolder } from '../src/node/copy.ts';
import { BlobStore, blobClaims } from '../../server-sdk/src/frame/files.ts';
import { nodeMcpServices } from '../src/node/mcp.ts';
import { makeMcpHost, type McpHost } from './mcp-fixture.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const idOf = (url: unknown): string => String(url).replace('open-artifacts://artifact/', '');

/**
 * What a client that checks tool arguments against the listed `inputSchema` before calling refuses (a strict subset
 * of JSON Schema: type, required, properties, additionalProperties: false, enum, items), so a test can show a call is
 * one such a client sends at all. The host itself does not validate here; the handler does.
 */
function strictSchemaErrors(schema: unknown, value: unknown, at = 'arguments'): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const s = schema as { type?: string | string[]; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown; enum?: unknown[]; items?: unknown };
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  const is = (type: string): boolean => type === 'object' ? !!value && typeof value === 'object' && !Array.isArray(value)
    : type === 'array' ? Array.isArray(value) : type === 'null' ? value === null : type === 'integer' ? Number.isInteger(value) : typeof value === type;
  if (types.length && !types.some(is)) return [`${at} must be ${types.join(' or ')}`];
  if (s.enum && !s.enum.includes(value)) return [`${at} must be one of ${JSON.stringify(s.enum)}`];
  const errors: string[] = [];
  if (Array.isArray(value) && s.items) value.forEach((item, i) => errors.push(...strictSchemaErrors(s.items, item, `${at}[${i}]`)));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of s.required ?? []) if (record[key] === undefined) errors.push(`${at}.${key} is required`);
    for (const [key, item] of Object.entries(record)) {
      if (item === undefined) continue;
      if (s.properties && Object.hasOwn(s.properties, key)) errors.push(...strictSchemaErrors(s.properties[key], item, `${at}.${key}`));
      else if (s.additionalProperties === false) errors.push(`${at}.${key} is not allowed`);
    }
  }
  return errors;
}


describe('MCP tools', () => {
  let host: McpHost;
  let ada: UserRecord;
  let bo: UserRecord;
  let adaToken: string;
  let boToken: string;
  let adaCookie: string;

  before(async () => {
    host = await makeMcpHost({ waitCapMs: 300 });
    const a = await host.person('Ada');
    const b = await host.person('Bo');
    ada = a.user;
    bo = b.user;
    adaCookie = a.cookie;
    adaToken = (await host.connect(a.cookie)).access_token;
    boToken = (await host.connect(b.cookie)).access_token;
  });
  after(() => host.close());

  it('imports a ChatGPT file byte for byte, rejects unsafe URLs and permissions, and preserves retries', async (t) => {
    const artifact = await host.artifact(ada, {}, { type: 'design' });
    const url = 'open-artifacts://artifact/' + artifact.id;
    const filename = 'exam-answer-sheet.pdf';
    const path = 'project/documents/' + filename;
    const bytes = Buffer.from('%PDF-1.7\nsynthetic-test\n%%EOF\n');
    const source = 'https://files.oaiusercontent.com/test.pdf?signature=synthetic';
    const fetched: string[] = [];
    t.mock.method(host.services.cimd, 'fetch', async (input: string, init: RequestInit) => {
      fetched.push(input);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/pdf', 'content-length': String(bytes.length) } });
    });
    const list = await host.rpc(adaToken, 'tools/list');
    const tools = (list.body.result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }).tools;
    assert.deepEqual(tools.find(tool => tool.name === 'ArtifactUploadFile')?._meta?.['openai/fileParams'], ['file']);
    const input = { url, filename, file: { file_id: 'file_test', download_url: source, mime_type: 'application/pdf' } };
    const denied = await host.tool(boToken, 'ArtifactUploadFile', input);
    assert.ok(denied.error);
    for (const unsafe of ['http://files.oaiusercontent.com/test.pdf', 'https://files.oaiusercontent.com.evil.example/test.pdf', 'https://127.0.0.1/test.pdf', 'https://user@files.oaiusercontent.com/test.pdf']) {
      const refused = await host.tool(adaToken, 'ArtifactUploadFile', { ...input, file: { ...input.file, download_url: unsafe } });
      assert.ok(refused.error);
    }
    const traversal = await host.tool(adaToken, 'ArtifactUploadFile', { ...input, filename: '../secret.pdf' });
    assert.ok(traversal.error);
    assert.equal(fetched.length, 0);
    const imported = await host.tool(adaToken, 'ArtifactUploadFile', input);
    assert.equal(imported.error, undefined, JSON.stringify(imported));
    assert.deepEqual(imported.written, [{ path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }]);
    assert.deepEqual(await readFile(join(host.dataDir, 'artifacts', artifact.id, path)), bytes);
    const replay = await host.tool(adaToken, 'ArtifactUploadFile', input);
    assert.equal(replay.replayed, true);
    await writeFile(join(host.dataDir, 'artifacts', artifact.id, path), 'different');
    const conflict = await host.tool(adaToken, 'ArtifactUploadFile', input);
    assert.equal((conflict.error as { code: string }).code, 'conflict');
    assert.equal(await readFile(join(host.dataDir, 'artifacts', artifact.id, path), 'utf8'), 'different');
  });

  it('attaches a ChatGPT file only to a restricted design, and checks again after the download', async (t) => {
    const filename = 'exam-answer-sheet.pdf';
    const bytes = Buffer.from('%PDF-1.7\nsynthetic-test\n%%EOF\n');
    const file = { file_id: 'file_test', download_url: 'https://files.oaiusercontent.com/test.pdf?signature=synthetic', mime_type: 'application/pdf' };
    const fetched: string[] = [];
    let duringDownload: (() => Promise<unknown>) | undefined;
    t.mock.method(host.services.cimd, 'fetch', async (input: string) => {
      fetched.push(input);
      await duringDownload?.();
      return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/pdf', 'content-length': String(bytes.length) } });
    });
    const attach = async (id: string, message: RegExp): Promise<void> => {
      const refused = await host.tool(adaToken, 'ArtifactUploadFile', { url: 'open-artifacts://artifact/' + id, filename, file });
      assert.match(String((refused.error as { message: string } | undefined)?.message), message, JSON.stringify(refused));
      await assert.rejects(readFile(join(host.dataDir, 'artifacts', id, 'project/documents', filename)), { code: 'ENOENT' });
    };

    const shared = await host.artifact(ada, {}, { type: 'design' });
    await host.catalog.setGeneralAccess(shared.id, 'link');
    await attach(shared.id, /requires a restricted design artifact/);

    const board = await host.artifact(ada, {}, { type: 'whiteboard' });
    assert.equal((await host.catalog.getArtifact(board.id))?.generalAccess, 'restricted');
    await attach(board.id, /requires a restricted design artifact/);
    assert.equal(fetched.length, 0, 'refused before any download');

    const opened = await host.artifact(ada, {}, { type: 'design' });
    duringDownload = () => host.catalog.setGeneralAccess(opened.id, 'link');
    await attach(opened.id, /no longer a restricted design/);
    assert.equal(fetched.length, 1);
  });

  it('privately imports selected native ZIP and TAR.GZ chat attachments and replays the original artifact', async (t) => {
    const folder = await host.catalog.createFolder({ name: 'Archive fixture destination', createdBy: ada.id });
    const other = await host.catalog.createFolder({ name: 'Archive fixture inaccessible', createdBy: bo.id });
    const fixture = fileURLToPath(new URL('../../../test-artifacts/whiteboard/elements', import.meta.url));
    const entries = await archiveEntries(fixture);
    const chunks: Buffer[] = [];
    await writeZip(entries, async (chunk) => { chunks.push(chunk); });
    const zip = Buffer.concat(chunks);
    const tar = tarGz(await Promise.all(entries.map(async (entry): Promise<[string, Buffer]> => [
      entry.name, entry.data ? Buffer.from(entry.data) : await readFile(entry.file),
    ])));
    const fetched: string[] = [];
    const made: string[] = [];
    const oldServices = host.services.archiveImports;
    host.services.archiveImports = {
      events: host.services.events,
      typeInfo: (type) => host.services.types.get(type),
      unpack: async (id, body, format) => {
        assert.deepEqual(Buffer.from(body), format === 'zip' ? zip : tar);
        made.push(id);
        return importArtifactArchive(join(host.dataDir, 'artifacts', id), id, body, [], { tarGzip: format === 'tar.gz' });
      },
    };
    t.after(() => { host.services.archiveImports = oldServices; });
    t.mock.method(host.services.cimd, 'fetch', async (input: string) => {
      fetched.push(input);
      const useZip = new URL(input).pathname.endsWith('/zip');
      return new Response(new Uint8Array(useZip ? zip : tar), { headers: { 'content-type': useZip ? 'application/zip' : 'application/gzip' } });
    });
    const list = await host.rpc(adaToken, 'tools/list');
    const tools = (list.body.result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }).tools;
    assert.deepEqual(tools.find(tool => tool.name === 'ArtifactImportFile')?._meta?.['openai/fileParams'], ['file']);
    for (const [format, mime, bytes] of [['zip', 'application/zip', zip], ['gzip', 'application/gzip', tar]] as const) {
      const digest = createHash('sha256').update(bytes).digest('hex');
      const chosen = { library_folder: folder.id, idempotency_key: `native-selected-${format}`, expected_sha256: digest, type: 'whiteboard',
        file: { file_id: 'file_fixture', download_url: `https://files.oaiusercontent.com/${format}?signature=one`, mime_type: mime },
      };
      const fetchCount = fetched.length;
      const forbidden = await host.tool(adaToken, 'ArtifactImportFile', { ...chosen, library_folder: other.id });
      assert.ok(forbidden.error, JSON.stringify(forbidden));
      assert.equal(fetched.length, fetchCount, 'authorize the destination before reading attachment bytes');
      const result = await host.tool(adaToken, 'ArtifactImportFile', chosen);
      assert.equal(result.error, undefined, JSON.stringify(result));
      assert.equal(result.library_folder, folder.id);
      assert.equal(result.type_url, 'open-artifacts://type/whiteboard');
      assert.equal(result.sha256, digest);
      assert.equal(await host.catalog.artifactFolderId(idOf(result.url)), folder.id);
      const board = await readFile(join(host.dataDir, 'artifacts', idOf(result.url), 'db/board/meta.json'));
      assert.deepEqual(board, await readFile(join(fixture, 'db/board/meta.json')));
      const replay = await host.tool(adaToken, 'ArtifactImportFile', { ...chosen, file: { ...chosen.file, download_url: `https://files.oaiusercontent.com/${format}?signature=two` } });
      assert.equal(replay.replayed, true, JSON.stringify(replay));
      assert.equal(replay.url, result.url);
    }
    assert.equal(made.length, 2, 'rotating file authorization must not unpack twice');
  });

  it('recovers a committed attachment import after its link expired, refuses a conflicting key unread, and never publishes a refused archive', async (t) => {
    const folder = await host.catalog.createFolder({ name: 'Archive retry destination', createdBy: ada.id });
    const fixture = fileURLToPath(new URL('../../../test-artifacts/whiteboard/elements', import.meta.url));
    const chunks: Buffer[] = [];
    await writeZip(await archiveEntries(fixture), async (chunk) => { chunks.push(chunk); });
    const zip = Buffer.concat(chunks);
    const evil: Buffer[] = [];
    await writeZip([...(await archiveEntries(fixture)), { name: 'elements/../../outside.txt', file: '', data: Buffer.from('escape'), size: 6, mode: 0o644, mtime: new Date('2026-01-01T00:00:00Z') }], async (chunk) => { evil.push(chunk); });
    const traversal = Buffer.concat(evil);
    const digest = createHash('sha256').update(zip).digest('hex');
    const made: string[] = [];
    const oldServices = host.services.archiveImports;
    host.services.archiveImports = {
      events: host.services.events,
      typeInfo: (type) => host.services.types.get(type),
      removeArtifact: async (id) => { await rm(join(host.dataDir, 'artifacts', id), { recursive: true, force: true }); },
      unpack: async (id, body, format) => {
        made.push(id);
        return importArtifactArchive(join(host.dataDir, 'artifacts', id), id, body, [], { tarGzip: format === 'tar.gz' });
      },
    };
    t.after(() => { host.services.archiveImports = oldServices; });
    const fetched: string[] = [];
    let expired = false;
    t.mock.method(host.services.cimd, 'fetch', async (input: string) => {
      fetched.push(input);
      if (expired) return new Response(null, { status: 403 });
      return new Response(new Uint8Array(input.includes('evil') ? traversal : zip), { headers: { 'content-type': 'application/zip' } });
    });
    const secret = 'https://files.oaiusercontent.com/zip?signature=private-retry';
    const chosen = { library_folder: folder.id, idempotency_key: 'native-retry-expired', file: { file_id: 'file_retry', download_url: secret, mime_type: 'application/zip' } };
    const first = await host.tool(adaToken, 'ArtifactImportFile', chosen);
    assert.equal(first.error, undefined, JSON.stringify(first));
    assert.equal(first.sha256, digest);
    assert.deepEqual(first.operation, { idempotency_key: chosen.idempotency_key, status: 'created' });
    // The reply was lost and the attachment's temporary link has expired since.
    expired = true;
    const blind = await host.tool(adaToken, 'ArtifactImportFile', chosen);
    const blindError = blind.error as { message: string; fix?: string };
    assert.match(String(blindError.fix), /expected_sha256/);
    assert.doesNotMatch(JSON.stringify(blind), /private-retry|signature/);
    const seen = fetched.length;
    const recovered = await host.tool(adaToken, 'ArtifactImportFile', { ...chosen, expected_sha256: digest.toUpperCase() });
    assert.equal(recovered.error, undefined, JSON.stringify(recovered));
    assert.equal(recovered.url, first.url);
    assert.equal(recovered.replayed, true);
    assert.deepEqual(recovered.operation, { idempotency_key: chosen.idempotency_key, status: 'replayed' });
    assert.equal(fetched.length, seen, 'a committed import answers without downloading again');
    const conflict = await host.tool(adaToken, 'ArtifactImportFile', { ...chosen, expected_sha256: '0'.repeat(64) });
    assert.equal((conflict.error as { code: string }).code, 'conflict');
    assert.equal(fetched.length, seen, 'a conflicting key is refused before any download');
    // Bo cannot read Ada's receipt through her key and folder.
    const stranger = await host.tool(boToken, 'ArtifactImportFile', { ...chosen, expected_sha256: digest });
    assert.ok(stranger.error);
    assert.doesNotMatch(JSON.stringify(stranger), new RegExp(idOf(first.url)));
    assert.equal(made.length, 1);
    // A path-traversal archive is refused, and nothing of it is published or left behind.
    expired = false;
    const refused = await host.tool(adaToken, 'ArtifactImportFile', { ...chosen, idempotency_key: 'native-retry-traversal', file: { ...chosen.file, download_url: 'https://files.oaiusercontent.com/evil?signature=x' } });
    assert.ok(refused.error, JSON.stringify(refused));
    const attempt = made.at(-1)!;
    assert.equal(await host.catalog.getArtifact(attempt), undefined);
    await assert.rejects(readFile(join(host.dataDir, 'artifacts', attempt, '.artifact.json')));
    await assert.rejects(readFile(join(host.dataDir, 'artifacts', 'outside.txt')));
    const listed = await host.catalog.listArtifactSummaries({ owner: ada.id, limit: 200 });
    const inFolder = [];
    for (const row of listed) if (await host.catalog.artifactFolderId(row.id) === folder.id) inFolder.push(row.id);
    assert.deepEqual(inFolder, [idOf(first.url)]);
  });

  it('classifies a client that forwards no file as a missing capability, and still replays a committed import without one', async (t) => {
    const folder = await host.catalog.createFolder({ name: 'Archive no-file destination', createdBy: ada.id });
    const fixture = fileURLToPath(new URL('../../../test-artifacts/whiteboard/elements', import.meta.url));
    const chunks: Buffer[] = [];
    await writeZip(await archiveEntries(fixture), async (chunk) => { chunks.push(chunk); });
    const zip = Buffer.concat(chunks);
    const digest = createHash('sha256').update(zip).digest('hex');
    const made: string[] = [];
    const oldServices = host.services.archiveImports;
    host.services.archiveImports = {
      events: host.services.events,
      typeInfo: (type) => host.services.types.get(type),
      unpack: async (id, body, format) => {
        made.push(id);
        return importArtifactArchive(join(host.dataDir, 'artifacts', id), id, body, [], { tarGzip: format === 'tar.gz' });
      },
    };
    t.after(() => { host.services.archiveImports = oldServices; });
    const fetched: string[] = [];
    t.mock.method(host.services.cimd, 'fetch', async (input: string) => {
      fetched.push(input);
      return new Response(new Uint8Array(zip), { headers: { 'content-type': 'application/zip' } });
    });
    const base = { library_folder: folder.id, idempotency_key: 'native-no-file-input' };
    // The schemas a client reads from tools/list must let it send these calls at all: a client that checks arguments
    // against them would otherwise refuse the call without file, and the replay without file, before the handler runs.
    const listed = (await host.rpc(adaToken, 'tools/list')).body.result as { tools: Array<{ name: string; inputSchema: unknown; _meta?: Record<string, unknown> }> };
    const schemaOf = (name: string): unknown => listed.tools.find((tool) => tool.name === name)?.inputSchema;
    const sendable = (name: string, args: Record<string, unknown>): void => assert.deepEqual(strictSchemaErrors(schemaOf(name), args), [], `${name} ${JSON.stringify(args)}`);
    assert.deepEqual(listed.tools.find((tool) => tool.name === 'ArtifactImportFile')?._meta?.['openai/fileParams'], ['file']);
    assert.deepEqual(listed.tools.find((tool) => tool.name === 'ArtifactUploadFile')?._meta?.['openai/fileParams'], ['file']);
    sendable('ArtifactImportFile', base);
    sendable('ArtifactImportFile', { ...base, expected_sha256: digest });
    sendable('ArtifactImportFile', { ...base, file: { file_id: 'file_nofile', download_url: 'https://files.oaiusercontent.com/zip?signature=once', mime_type: 'application/zip' } });
    // A client without a file input: the model left file out or filled in a URL, a local path or a Library ID.
    for (const file of [undefined, 'https://files.oaiusercontent.com/zip?signature=no-echo', '/tmp/no-echo-kit.zip', 'lib_no-echo']) {
      const refused = await host.tool(adaToken, 'ArtifactImportFile', file === undefined ? base : { ...base, file });
      const error = refused.error as { code: string; message: string; fix?: string };
      assert.equal(error.code, 'unsupported', JSON.stringify(refused));
      assert.match(error.message, /did not forward a selected file/);
      assert.match(String(error.fix), /private upload/);
      assert.doesNotMatch(JSON.stringify(refused), /no-echo|signature/);
    }
    const page = await host.artifact(ada, {}, { type: 'design' });
    const upload = await host.tool(adaToken, 'ArtifactUploadFile', { url: `open-artifacts://artifact/${page.id}`, filename: 'kit.pdf', file: 'https://files.oaiusercontent.com/kit.pdf?signature=no-echo' });
    assert.equal((upload.error as { code: string }).code, 'unsupported', JSON.stringify(upload));
    const noFileUpload = { url: `open-artifacts://artifact/${page.id}`, filename: 'kit.pdf' };
    sendable('ArtifactUploadFile', noFileUpload);
    const uploadWithout = await host.tool(adaToken, 'ArtifactUploadFile', noFileUpload);
    assert.equal((uploadWithout.error as { code: string }).code, 'unsupported', JSON.stringify(uploadWithout));
    assert.equal(fetched.length, 0, 'nothing is downloaded for a file the client did not forward');
    assert.deepEqual(made, [], 'nothing is unpacked or published');
    // A committed import is recovered by key and SHA-256 alone, so a retry from a client that lost the file still works.
    const first = await host.tool(adaToken, 'ArtifactImportFile', { ...base, file: { file_id: 'file_nofile', download_url: 'https://files.oaiusercontent.com/zip?signature=once', mime_type: 'application/zip' } });
    assert.equal(first.error, undefined, JSON.stringify(first));
    const replay = await host.tool(adaToken, 'ArtifactImportFile', { ...base, expected_sha256: digest });
    assert.equal(replay.error, undefined, JSON.stringify(replay));
    assert.equal(replay.url, first.url);
    assert.equal(replay.replayed, true);
    // The one exception: no file and no expected_sha256 for a key already used is a fixable argument, with how to replay.
    const keyOnly = await host.tool(adaToken, 'ArtifactImportFile', base);
    const keyError = keyOnly.error as { code: string; fix?: string };
    assert.equal(keyError.code, 'invalid_argument', JSON.stringify(keyOnly));
    assert.match(String(keyError.fix), /expected_sha256/);
    assert.equal(made.length, 1);
  });

  it('refuses a ZIP attachment that would unpack past the native package bounds, before unpacking, and lets the key retry', async (t) => {
    const folder = await host.catalog.createFolder({ name: 'Archive bomb destination', createdBy: ada.id });
    const fixture = fileURLToPath(new URL('../../../test-artifacts/whiteboard/elements', import.meta.url));
    const entries = await archiveEntries(fixture);
    const top = entries[0]!.name.split('/')[0]!;
    const mtime = new Date('2026-01-01T00:00:00Z');
    const zipOf = async (extra: typeof entries): Promise<Buffer> => {
      const chunks: Buffer[] = [];
      await writeZip([...entries, ...extra], async (chunk) => { chunks.push(chunk); });
      return Buffer.concat(chunks);
    };
    // A zip bomb: a real whiteboard plus three files of 6 MiB of zeros, each within the per-file limit, a few KiB packed
    // and 18 MiB unpacked, past the 16 MiB a native TAR.GZ attachment may unpack to.
    const pad = Buffer.alloc(6 * 1024 * 1024);
    const bomb = await zipOf([0, 1, 2].map((n) => ({ name: `${top}/project/pad-${n}.bin`, file: '', data: pad, size: pad.byteLength, mode: 0o644, mtime })));
    assert.ok(bomb.byteLength < 1024 * 1024, `packed ${bomb.byteLength} bytes`);
    const fine = await zipOf([]);
    const made: string[] = [];
    const oldServices = host.services.archiveImports;
    host.services.archiveImports = {
      events: host.services.events,
      typeInfo: (type) => host.services.types.get(type),
      unpack: async (id, body, format) => {
        made.push(id);
        return importArtifactArchive(join(host.dataDir, 'artifacts', id), id, body, [], { tarGzip: format === 'tar.gz' });
      },
    };
    t.after(() => { host.services.archiveImports = oldServices; });
    let body: Buffer = bomb;
    t.mock.method(host.services.cimd, 'fetch', async () => new Response(new Uint8Array(body), { headers: { 'content-type': 'application/zip' } }));
    const chosen = { library_folder: folder.id, idempotency_key: 'native-zip-bomb', file: { file_id: 'file_bomb', download_url: 'https://files.oaiusercontent.com/zip?signature=bomb-no-echo', mime_type: 'application/zip' } };
    const refused = await host.tool(adaToken, 'ArtifactImportFile', chosen);
    const error = refused.error as { code: string; message: string; fix?: string };
    assert.equal(error.code, 'too_large', JSON.stringify(refused));
    assert.match(String(error.fix), /private upload/);
    assert.doesNotMatch(JSON.stringify(refused), /bomb-no-echo|signature/);
    assert.deepEqual(made, [], 'nothing is unpacked');
    // The refusal claimed nothing: the same key imports the person's real archive afterwards.
    body = fine;
    const retried = await host.tool(adaToken, 'ArtifactImportFile', chosen);
    assert.equal(retried.error, undefined, JSON.stringify(retried));
    assert.equal(retried.replayed, false);
    assert.equal(made.length, 1);
  });

  it('writes a package from a GitHub release in one batch, owner only, pinned by its SHA-256', async (t) => {
    const artifact = await host.artifact(ada, { 'project/old.txt': 'old', 'project/keep.txt': 'keep' }, { type: 'design' });
    const url = 'open-artifacts://artifact/' + artifact.id;
    const gz = tarGz([['./project/', '', '5'], ['./project/a.txt', 'alpha'], ['project/lib/b.js', 'window.b = 1;\n'.repeat(300)]]);
    const digest = createHash('sha256').update(gz).digest('hex');
    const release = 'https://github.com/someone/somewhere/releases/download/ds-1/ds.tar.gz';
    const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sp=r&sig=x';
    const fetched: string[] = [];
    let body: Buffer = gz;
    t.mock.method(host.services.cimd, 'fetch', async (input: string, init: RequestInit) => {
      fetched.push(input);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      if (input === release) return new Response(null, { status: 302, headers: { location: asset } });
      if (input === asset) return new Response(new Uint8Array(body), { headers: { 'content-length': String(body.length) } });
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/x.tar.gz' } });
    });
    const input = { action: 'publish', url, package: { url: release, sha256: digest }, files: { 'project/old.txt': null }, if_match: { 'project/old.txt': sha('old') } };
    // Someone who is not the owner, a non-release link and a wrong digest are refused before anything is written.
    assert.ok((await host.tool(boToken, 'Artifact', input)).error);
    for (const bad of ['https://example.com/someone/somewhere/releases/download/ds-1/ds.tar.gz', 'http://github.com/someone/somewhere/releases/download/ds-1/ds.tar.gz', 'https://github.com/someone/somewhere/archive/main.tar.gz', release + '?x=1']) {
      assert.ok((await host.tool(adaToken, 'Artifact', { ...input, package: { url: bad, sha256: digest } })).error, bad);
    }
    assert.equal(fetched.length, 0);
    const mismatch = await host.tool(adaToken, 'Artifact', { ...input, package: { url: release, sha256: '0'.repeat(64) } });
    assert.match(String((mismatch.error as { message: string }).message), /SHA-256/);
    assert.equal(await readFile(join(host.dataDir, 'artifacts', artifact.id, 'project/old.txt'), 'utf8'), 'old');
    // A redirect away from GitHub's asset hosts is refused.
    const away = await host.tool(adaToken, 'Artifact', { ...input, package: { url: release.replace('ds-1', 'ds-2'), sha256: digest } });
    assert.match(String((away.error as { message: string }).message), /redirected/);
    // A client with a cached schema that predates package sends it as JSON text; text that is not the object is refused.
    const before = fetched.length;
    assert.ok((await host.tool(adaToken, 'Artifact', { ...input, package: 'not json' })).error);
    assert.ok((await host.tool(adaToken, 'Artifact', { ...input, package: JSON.stringify([release, digest]) })).error);
    assert.equal(fetched.length, before);
    const written = await host.tool(adaToken, 'Artifact', { ...input, package: JSON.stringify(input.package) });
    assert.equal(written.error, undefined, JSON.stringify(written));
    const paths = (written.written as Array<{ path: string }>).map((w) => w.path).sort();
    assert.deepEqual(paths, ['project/a.txt', 'project/lib/b.js', 'project/old.txt']);
    assert.equal(await readFile(join(host.dataDir, 'artifacts', artifact.id, 'project/a.txt'), 'utf8'), 'alpha');
    assert.equal(await readFile(join(host.dataDir, 'artifacts', artifact.id, 'project/keep.txt'), 'utf8'), 'keep');
    await assert.rejects(readFile(join(host.dataDir, 'artifacts', artifact.id, 'project/old.txt')));
    // Links and other non-file entries, and a path given both inline and in the package, are refused.
    body = tarGz([['project/link', '', '2']]);
    const link = await host.tool(adaToken, 'Artifact', { action: 'publish', url, package: { url: release, sha256: createHash('sha256').update(body).digest('hex') } });
    assert.match(String((link.error as { message: string }).message), /plain files/);
    body = tarGz([['project/a.txt', 'again']]);
    const twice = await host.tool(adaToken, 'Artifact', { action: 'publish', url, package: { url: release, sha256: createHash('sha256').update(body).digest('hex') }, files: { 'project/a.txt': 'inline' } });
    assert.match(String((twice.error as { message: string }).message), /both in files and in the package/);
    body = tarGz([['.artifact.json', '{}']]);
    const bookkeeping = await host.tool(adaToken, 'Artifact', { action: 'publish', url, package: { url: release, sha256: createHash('sha256').update(body).digest('hex') } });
    assert.ok(bookkeeping.error);
  });

  it('creates an artifact, writes files, reads them back, and reports the person\'s edits', async () => {
    const created = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Plan' });
    assert.match(String(created.url), /^open-artifacts:\/\/artifact\/art_/);
    assert.equal(created.view_url, `https://app.example/a/${idOf(created.url)}`);
    assert.match(String(created.instructions), /Write index\.html/);
    assert.match(String(created.instructions), /no folder on your computer/);
    // The type's reference files are read one at a time, through the tool: there is no type folder here either.
    assert.match(String(created.instructions), /A reference\/<file> they name is read with Artifact \{action: "read", type_url: "open-artifacts:\/\/type\/whiteboard", path: "reference\/<file>"\}/);
    const reference = await host.tool(adaToken, 'Artifact', { action: 'read', type_url: 'open-artifacts://type/whiteboard', path: 'reference/elements.md' });
    const { host_note: hostNote, ...referenceFile } = reference;
    assert.deepEqual(referenceFile, { type_url: 'open-artifacts://type/whiteboard', path: 'reference/elements.md', bytes: 16, content: '# Every element\n' });
    assert.match(String(hostNote), /never call the local upload action/);
    assert.match(String(created.instructions), /actual base64 bytes/);
    const hostedType = await host.tool(adaToken, 'Artifact', { action: 'read', type_url: 'open-artifacts://type/whiteboard' });
    assert.match(String(hostedType.instructions), /never call the local upload action/);
    const none = JSON.stringify(await host.tool(adaToken, 'Artifact', { action: 'read', type_url: 'open-artifacts://type/whiteboard', path: 'reference/nope.md' }));
    assert.match(none, /not_found/);
    assert.match(none, /reference\/elements\.md/, 'names the files it has');
    const outside = JSON.stringify(await host.tool(adaToken, 'Artifact', { action: 'read', type_url: 'open-artifacts://type/whiteboard', path: 'SKILL.md' }));
    assert.match(outside, /invalid_argument/);
    assert.equal(/Write index/.test(outside), false);
    const row = await host.catalog.getArtifact(idOf(created.url));
    assert.equal(row?.ownerUser, ada.id);
    assert.equal(row?.title, 'Plan');

    const html = '<h1>Plan</h1>';
    const written = await host.tool(adaToken, 'Artifact', { action: 'publish', url: created.url, files: { 'index.html': html, 'img/a.bin': { content: Buffer.from([0, 1, 2]).toString('base64'), encoding: 'base64' } } });
    assert.deepEqual(
      (written.written as Array<{ path: string; sha256: string }>).map((w) => [w.path, w.sha256]),
      [
        ['index.html', sha(html)],
        ['img/a.bin', createHash('sha256').update(Buffer.from([0, 1, 2])).digest('hex')],
      ],
    );
    assert.equal(await readFile(join(host.dataDir, 'artifacts', idOf(created.url), 'index.html'), 'utf8'), html);

    const summary = await host.tool(adaToken, 'Artifact', { action: 'read', url: created.url });
    assert.equal(summary.role, 'owner');
    assert.ok((summary.files as Array<{ path: string }>).some((f) => f.path === 'index.html'));
    assert.ok((summary.actions as Array<{ name: string }>).some((a) => a.name === 'check'));
    const one = await host.tool(adaToken, 'Artifact', { action: 'read', url: created.url, path: 'index.html' });
    assert.equal(one.content, html);
    assert.equal(one.sha256, sha(html));
    const binary = await host.tool(adaToken, 'Artifact', { action: 'read', url: created.url, path: 'img/a.bin' });
    assert.equal(binary.binary, true);
    const many = await host.tool(adaToken, 'Artifact', { action: 'read', url: created.url, paths: ['index.html', 'missing.txt'] });
    assert.equal((many.files as Array<{ error?: unknown }>)[1]!.error !== undefined, true);

    // A person edits a file from the page: the next call says so.
    await writeFile(join(host.dataDir, 'artifacts', idOf(created.url), 'index.html'), '<h1>Plan v2</h1>');
    const after = await host.tool(adaToken, 'Artifact', { action: 'publish', url: created.url, files: { 'notes.txt': 'n' } });
    assert.deepEqual(after.changed_files, ['index.html']);
  });

  it('returns authorized file reads during a simulated D1 write quota failure and keeps change notices', async (t) => {
    const artifact = await host.artifact(ada, { 'index.html': '<h1>Original</h1>' });
    const url = `open-artifacts://artifact/${artifact.id}`;
    const original = await host.tool(adaToken, 'Artifact', { action: 'read', url, path: 'index.html' });
    assert.equal(original.content, '<h1>Original</h1>');
    await writeFile(join(host.dataDir, 'artifacts', artifact.id, 'index.html'), '<h1>Changed</h1>');
    const driver = host.catalog.driver;
    const run = driver.run.bind(driver);
    const blocked = t.mock.method(driver, 'run', async (...args: Parameters<typeof run>) => {
      if (/(INSERT INTO|UPDATE) mcp_seen/.test(args[0])) throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit.");
      return run(...args);
    });
    const result = await host.tool(adaToken, 'Artifact', { action: 'read', url, path: 'index.html' });
    assert.equal(result.error, undefined);
    assert.equal(result.content, '<h1>Changed</h1>');
    assert.deepEqual(result.changed_files, ['index.html']);
    assert.match(JSON.stringify(result.notes), /quota exceeded.*tracking was deferred/);
    const denied = await host.tool(boToken, 'Artifact', { action: 'read', url, path: 'index.html' });
    assert.ok(denied.error);
    assert.equal(denied.content, undefined);
    blocked.mock.restore();
    const recovered = await host.tool(adaToken, 'Artifact', { action: 'read', url, path: 'index.html' });
    assert.deepEqual(recovered.changed_files, ['index.html']);
    const next = await host.tool(adaToken, 'Artifact', { action: 'read', url, path: 'index.html' });
    assert.equal(next.changed_files, undefined);
  });

  it('keeps the change notice for the next read when a read fails', async () => {
    const artifact = await host.artifact(ada, { 'index.html': '<h1>Original</h1>' });
    const url = `open-artifacts://artifact/${artifact.id}`;
    const read = (args: Record<string, unknown>) => host.tool(adaToken, 'Artifact', { action: 'read', url, ...args });
    await read({ path: 'index.html' });
    const failing = [{ path: 'missing.txt' }, { cursor: 'not-a-cursor' }, { paths: [] }, { path: 'index.html', paths: ['index.html'] }, { paths: ['missing.txt', 'gone.txt'] }];
    for (const [i, args] of failing.entries()) {
      await writeFile(join(host.dataDir, 'artifacts', artifact.id, 'index.html'), `<h1>Changed ${i}</h1>`);
      const failed = await read(args);
      assert.ok(failed.error ?? (failed.files as { error?: unknown }[]).every((file) => file.error), JSON.stringify(args));
      const next = await read({ path: 'index.html' });
      assert.deepEqual(next.changed_files, ['index.html'], JSON.stringify(args));
      assert.equal((await read({ path: 'index.html' })).changed_files, undefined);
    }
    // One file of several is an answer, with the notice.
    await writeFile(join(host.dataDir, 'artifacts', artifact.id, 'index.html'), '<h1>Changed again</h1>');
    assert.deepEqual((await read({ paths: ['missing.txt', 'index.html'] })).changed_files, ['index.html']);
    assert.equal((await read({ path: 'index.html' })).changed_files, undefined);
  });

  it('a slow read does not take back what a publish of the same agent saw meanwhile', async (t) => {
    const artifact = await host.artifact(ada, { 'index.html': '<h1>Original</h1>' });
    const url = `open-artifacts://artifact/${artifact.id}`;
    const tool = (args: Record<string, unknown>) => host.tool(adaToken, 'Artifact', { url, ...args });
    await tool({ action: 'read', path: 'index.html' });
    let release = (): void => undefined;
    const held = new Promise<void>((done) => { release = done; });
    const reached = new Promise<void>((arrived) => {
      const real = host.catalog.artifactFolderId.bind(host.catalog);
      t.mock.method(host.catalog, 'artifactFolderId', async (id: string) => { arrived(); await held; return real(id); }, { times: 1 });
    });
    const slow = tool({ action: 'read' });
    await reached;
    assert.ok(!(await tool({ action: 'publish', files: { 'index.html': '<h1>Mine</h1>' } })).error);
    release();
    assert.ok(!(await slow).error);
    assert.equal((await tool({ action: 'read', path: 'index.html' })).changed_files, undefined, 'its own write is not a change by someone else');
  });

  /** Runs `meanwhile` once, just before the first statement on `mcp_seen` that `call` ("get" or "run") sends. */
  const beforeSeen = (t: TestContext, call: 'get' | 'run', meanwhile: () => Promise<void>): (() => boolean) => {
    const driver = host.catalog.driver;
    const real = driver[call].bind(driver) as (...args: unknown[]) => Promise<unknown>;
    let done = false;
    t.mock.method(driver, call, async (...args: unknown[]) => {
      if (!done && /(FROM|INTO|UPDATE) mcp_seen\b/.test(String(args[0]))) {
        done = true;
        await meanwhile();
      }
      return real(...args);
    });
    return () => done;
  };

  for (const known of [true, false]) {
    it(`a publish that lands just before a slow read records what it saw stays recorded (${known ? 'a record existed' : 'no record yet'})`, async (t) => {
      const artifact = await host.artifact(ada, { 'index.html': '<h1>Original</h1>' });
      const url = `open-artifacts://artifact/${artifact.id}`;
      const tool = (args: Record<string, unknown>) => host.tool(adaToken, 'Artifact', { url, ...args });
      if (known) await tool({ action: 'read', path: 'index.html' });
      await writeFile(join(host.dataDir, 'artifacts', artifact.id, 'index.html'), '<h1>By a person</h1>');
      const raced = beforeSeen(t, 'run', async () => {
        assert.ok(!(await tool({ action: 'publish', files: { 'index.html': '<h1>Mine</h1>' }, if_match: { 'index.html': '*' } })).error);
      });
      const slow = await tool({ action: 'read', path: 'index.html' });
      assert.ok(raced());
      assert.equal(slow.content, '<h1>By a person</h1>');
      assert.deepEqual(slow.changed_files, known ? ['index.html'] : undefined, 'the change it did find is still told');
      assert.doesNotMatch(JSON.stringify(slow.notes ?? []), /quota/);
      assert.equal((await tool({ action: 'read', path: 'index.html' })).changed_files, undefined, 'its own write is not a change by someone else');
      assert.ok(!(await tool({ action: 'publish', files: { 'index.html': '<h1>Mine again</h1>' } })).error, 'nor a conflict');
    });
  }

  it('a publish that lands while a read lists the files is not taken back by that list', async (t) => {
    const artifact = await host.artifact(ada, { 'index.html': '<h1>Original</h1>' });
    const url = `open-artifacts://artifact/${artifact.id}`;
    const tool = (args: Record<string, unknown>) => host.tool(adaToken, 'Artifact', { url, ...args });
    await tool({ action: 'read', path: 'index.html' });
    const raced = beforeSeen(t, 'get', async () => {
      assert.ok(!(await tool({ action: 'publish', files: { 'index.html': '<h1>Mine</h1>' }, if_match: { 'index.html': '*' } })).error);
    });
    assert.ok(!(await tool({ action: 'read' })).error);
    assert.ok(raced());
    assert.equal((await tool({ action: 'read', path: 'index.html' })).changed_files, undefined, 'its own write is not a change by someone else');
  });

  it('files hosted MCP creation in the requested private library folder and reports its placement', async () => {
    const folder = await host.catalog.createFolder({ name: 'Templates', createdBy: ada.id });
    const nested = await host.catalog.createFolder({ name: 'Pages', parentId: folder.id, createdBy: ada.id });
    const create = { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Folder placement' };
    const made = await host.tool(adaToken, 'Artifact', { ...create, library_folder: nested.id });
    assert.ok(!made.error, JSON.stringify(made));
    assert.equal(made.library_folder, nested.id);
    assert.equal(await host.catalog.artifactFolderId(idOf(made.url)), nested.id);
    const read = await host.tool(adaToken, 'Artifact', { action: 'read', url: made.url });
    assert.equal(read.library_folder, nested.id);
    const list = await host.tool(adaToken, 'Artifact', { action: 'list', query: 'Folder placement' });
    assert.equal((list.artifacts as Array<{ library_folder: string }>)[0]?.library_folder, nested.id);
    const root = await host.tool(adaToken, 'Artifact', { ...create, title: 'Root placement' });
    assert.equal(await host.catalog.artifactFolderId(idOf(root.url)), null);
    assert.ok(!root.library_folder);
  });

  it('refuses missing, other-owned and shared destinations before creating content', async () => {
    const other = await host.catalog.createFolder({ name: 'Other owner', createdBy: bo.id });
    const shared = await host.catalog.createFolder({ name: 'Shared', createdBy: ada.id });
    await host.catalog.upsertFolderGrant({ folderId: shared.id, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    const before = await host.catalog.countOwnedArtifacts(ada.id);
    for (const [folder, code] of [['fld_missing', 'not_found'], [other.id, 'not_found'], [shared.id, 'not_granted']] as const) {
      const result = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Refused', library_folder: folder });
      assert.equal((result.error as { code: string }).code, code, JSON.stringify(result));
    }
    assert.equal(await host.catalog.countOwnedArtifacts(ada.id), before);
  });

  it('refuses a destination that becomes shared before the catalog insert', async () => {
    const folder = await host.catalog.createFolder({ name: 'Private race', createdBy: ada.id });
    const before = await host.catalog.countOwnedArtifacts(ada.id);
    await host.catalog.upsertFolderGrant({ folderId: folder.id, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    await assert.rejects(host.catalog.createArtifact({ type: 'whiteboard', title: 'Race', ownerUser: ada.id, privateFolderId: folder.id }), { code: 'conflict' });
    assert.equal(await host.catalog.countOwnedArtifacts(ada.id), before);
  });

  it('files MCP creations directly in an authorized folder, and refuses missing destinations', async () => {
    const folder = await host.catalog.createFolder({ name: 'MCP regression', parentId: null, createdBy: ada.id });
    const child = await host.catalog.createFolder({ name: 'Nested', parentId: folder.id, createdBy: ada.id });
    for (const destination of [null, folder.id, child.id]) {
      const result = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Filed', ...(destination ? { library_folder: destination } : {}) });
      assert.equal(result.library_folder, destination);
      assert.equal(await host.catalog.artifactFolderId(idOf(result.url)), destination);
    }
    const count = await host.catalog.countOwnedArtifacts(ada.id);
    const missing = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Refused', library_folder: 'fld_missing' });
    assert.ok(missing.error);
    assert.equal(await host.catalog.countOwnedArtifacts(ada.id), count);
    const before = await host.catalog.countOwnedArtifacts(bo.id);
    const forbidden = await host.tool(boToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Refused', library_folder: child.id });
    assert.ok(forbidden.error);
    assert.equal(await host.catalog.countOwnedArtifacts(bo.id), before);
  });

  it('honors explicit quickstart type and rejects ignored or ambiguous hosted parameters', async () => {
    const quick = await host.tool(adaToken, 'Artifact', { action: 'quickstart', intent: 'docs', type: 'whiteboard', title: 'Exact' });
    assert.equal((quick.recommended as {id: string}).id, 'whiteboard');
    assert.equal((quick.create as {title: string}).title, 'Exact');
    const types = await host.tool(adaToken, 'Artifact', { action: 'list', scope: 'types', type: 'whiteboard', limit: 1 });
    assert.equal((types.types as unknown[]).length, 1);
    const count = await host.catalog.countOwnedArtifacts(ada.id);
    const badCreate = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', files: {'a.txt':'lost'} });
    assert.ok(badCreate.error);
    assert.equal(await host.catalog.countOwnedArtifacts(ada.id), count);
    const row = await host.artifact(ada, {'a.txt':'unchanged'});
    const url = 'open-artifacts://artifact/' + row.id;
    for (const [tool, args] of [
      ['Artifact', {action:'publish',url,files:{'a.txt':{content:'changed',encoding:'invalid'}}}],
      ['Artifact', {action:'read',url,path:'a.txt',paths:['a.txt']}],
      ['ArtifactData', {action:'get',url,path:'x/y',collection:'z'}],
      ['ArtifactComments', {action:'read',url,text:'ignored'}],
      ['ShowArtifact', {url,title:'ignored'}],
    ] as const) {
      const result = await host.tool(adaToken, tool, args);
      assert.ok(result.error, tool);
    }
    const file = await host.tool(adaToken, 'Artifact', {action:'read',url,path:'a.txt'});
    assert.equal(file.content,'unchanged');
  });

  it('prevents duplicate keyed creates and refuses changed requests', async () => {
    const args = { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Retry test', idempotency_key: 'regression-create-001' };
    const first = await host.tool(adaToken, 'Artifact', args);
    assert.ok(first.url);
    const count = await host.catalog.countOwnedArtifacts(ada.id);
    const second = await host.tool(adaToken, 'Artifact', args);
    assert.equal(second.url, first.url);
    assert.equal(second.replayed, true);
    const changed = await host.tool(adaToken, 'Artifact', { ...args, title: 'Different' });
    assert.ok(changed.error);
    assert.equal(await host.catalog.countOwnedArtifacts(ada.id), count);
  });

  it('does not restore an artifact into a folder that was shared while it sat in the trash', async () => {
    const made = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Shared after trashing' });
    const folder = (made.folder as { id: string }).id;
    const published = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Trashed private', library_folder: folder });
    const url = published.url as string;
    const id = idOf(url);
    assert.ok(!(await host.tool(adaToken, 'Artifact', { action: 'delete', url })).error);
    await host.catalog.upsertFolderGrant({ folderId: folder, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    const refused = await host.tool(adaToken, 'Artifact', { action: 'restore', url });
    assert.equal((refused.error as { code: string }).code, 'not_granted', JSON.stringify(refused));
    assert.notEqual((await host.catalog.getArtifact(id))?.trashedAt, null);
    // The person can still restore it themselves, from the Library, where they see who gets access.
    assert.equal(await host.catalog.restoreArtifact(id), true);
  });

  it('keeps the older folder-move form to private folders the agent’s person owns, dormant sharing included', async () => {
    const made = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Dormant link folder' });
    const folder = (made.folder as { id: string }).id;
    // General access set to link with no link yet: nobody gains access today, but a link turned on later would.
    await host.catalog.setFolderGeneralAccess(folder, 'link');
    const published = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Stays out of dormant' });
    const id = idOf(published.url);
    const refused = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', kind: 'artifact', id, to: folder });
    assert.equal((refused.error as { code: string }).code, 'not_granted', JSON.stringify(refused));
    assert.equal(await host.catalog.artifactFolderId(id), null);
    const child = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Folder into dormant' });
    const childId = (child.folder as { id: string }).id;
    const folderRefused = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', kind: 'folder', id: childId, to: folder });
    assert.equal((folderRefused.error as { code: string }).code, 'not_granted', JSON.stringify(folderRefused));
    assert.equal((await host.catalog.getFolder(childId))?.parentId, null);
  });

  it('never lets an agent confirm a move that changes sharing', async () => {
    const made = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Shared destination' });
    const folder = (made.folder as { id: string }).id;
    await host.catalog.upsertFolderGrant({ folderId: folder, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    const published = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Stays private' });
    const id = idOf(published.url);
    const move = { action: 'move', kind: 'artifact', id, to: folder };
    const refused = await host.tool(adaToken, 'ArtifactFolders', move);
    assert.equal((refused.error as { code: string }).code, 'not_granted');
    assert.ok(!JSON.stringify(refused).includes('digest'));
    assert.ok((await host.tool(adaToken, 'ArtifactFolders', { ...move, confirm: 'any' })).error);
    assert.equal(await host.catalog.artifactFolderId(id), null);
  });

  it('manages folders using native routes through the OAuth MCP', async () => {
    const create = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Folder API test' });
    const id = (create.folder as { id: string }).id;
    const nested = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'Nested', parent_id: id });
    const child = (nested.folder as { id: string }).id;
    const renamed = await host.tool(adaToken, 'ArtifactFolders', { action: 'rename', folder_id: child, name: 'Renamed' });
    assert.equal((renamed.folder as { name: string }).name, 'Renamed');
    const artifact = await host.tool(adaToken, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Move test', library_folder: id });
    const artifactId = idOf(artifact.url);
    const denied = await host.tool(boToken, 'ArtifactFolders', { action: 'move', kind: 'artifact', id: artifactId, to: null });
    assert.ok(denied.error);
    for (const to of [child, null, id]) {
      const moved = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', kind: 'artifact', id: artifactId, to });
      assert.equal(moved.folderId, to);
      assert.equal(await host.catalog.artifactFolderId(artifactId), to);
      const repeated = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', kind: 'artifact', id: artifactId, to });
      assert.equal(repeated.folderId, to);
    }
    const read = await host.tool(adaToken, 'ArtifactFolders', { action: 'read', folder_id: id });
    assert.equal(read.total, 2);
    const page = await host.tool(adaToken, 'ArtifactFolders', { action: 'read', folder_id: id, limit: 1 });
    assert.equal(page.next_cursor, '1');
    const second = await host.tool(adaToken, 'ArtifactFolders', { action: 'read', folder_id: id, limit: 1, cursor: page.next_cursor });
    assert.equal((second.entries as unknown[]).length, 1);
    const movedFolder = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', kind: 'folder', id: child, to: null });
    assert.equal(movedFolder.folderId, null);
    const removed = await host.tool(adaToken, 'ArtifactFolders', { action: 'delete', folder_id: child });
    assert.ok(!removed.error);
    assert.equal(await host.catalog.getFolder(child), undefined);
    const nonempty = await host.tool(adaToken, 'ArtifactFolders', { action: 'delete', folder_id: id });
    assert.ok(nonempty.error);
  });

  it('pages file listings past 400 files on root and folder reads', async () => {
    const files: Record<string, string> = { 'root.txt': 'r' };
    for (let i = 0; i < 405; i++) files[`assets/f-${String(i).padStart(3, '0')}.txt`] = String(i);
    const row = await host.artifact(ada, files);
    const url = `open-artifacts://artifact/${row.id}`;

    const page1 = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    const page1Files = page1.files as Array<{ path: string }>;
    assert.equal(page1Files.length, 400);
    assert.equal(page1.total_files, 406);
    assert.equal(page1.next_cursor, '400');

    const page2 = await host.tool(adaToken, 'Artifact', { action: 'read', url, cursor: page1.next_cursor });
    const page2Files = page2.files as Array<{ path: string }>;
    assert.equal(page2Files.length, 6);
    assert.equal(page2.total_files, 406);
    assert.equal(page2.next_cursor, undefined);

    const expected = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual([...page1Files, ...page2Files].map((f) => f.path), expected);

    // Subdirectory listing pages cleanly with custom limit.
    const seenAssets: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const folder = await host.tool(adaToken, 'Artifact', { action: 'read', url, path: 'assets', limit: 150, ...(cursor ? { cursor } : {}) });
      assert.equal(folder.total_files, 405);
      for (const f of folder.files as Array<{ path: string }>) seenAssets.push(f.path);
      if (typeof folder.next_cursor !== 'string') {
        assert.equal(folder.next_cursor, undefined);
        break;
      }
      cursor = folder.next_cursor;
    }
    assert.deepEqual(seenAssets, expected.filter((p) => p.startsWith('assets/')));

    for (const bad of ['bad', '-1']) {
      const res = await host.tool(adaToken, 'Artifact', { action: 'read', url, cursor: bad });
      assert.equal((res.error as { code: string }).code, 'invalid_argument');
    }
  });

  // 2026-11-30: files given as a list with a misnamed content key reported success and deleted the file.
  it('reads files given as a list only when every item is whole; a guessed shape deletes nothing', async () => {
    const row = await host.artifact(ada, { 'index.html': 'one', 'notes.txt': 'keep' });
    const url = `open-artifacts://artifact/${row.id}`;
    const file = (rel: string) => readFile(join(host.dataDir, 'artifacts', row.id, rel), 'utf8').catch(() => null);
    for (const files of [[{ path: 'notes.txt', text: 'new' }], [{ path: 'notes.txt' }], [{ content: 'x' }], ['notes.txt'], [{ path: 'notes.txt', content: 'x', encoding: 'hex' }]]) {
      const res = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files });
      assert.equal((res.error as { code: string }).code, 'invalid_argument', JSON.stringify(files));
      assert.match(String((res.error as { fix: string }).fix), /"<rel\/path>"/);
    }
    assert.equal(await file('notes.txt'), 'keep');
    assert.equal(await file('undefined'), null);
    await host.tool(adaToken, 'Artifact', { action: 'read', url });
    const ok = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: [{ path: 'index.html', content: 'two' }, { path: 'notes.txt', content: null }] });
    assert.ok(!ok.error, JSON.stringify(ok.error));
    assert.equal(await file('index.html'), 'two');
    assert.equal(await file('notes.txt'), null);
  });

  it('refuses a stale if_match with the current version, and accepts a fresh one', async () => {
    const row = await host.artifact(ada, { 'index.html': 'one' });
    const url = `open-artifacts://artifact/${row.id}`;
    const conflict = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'two' }, if_match: { 'index.html': sha('zero') } });
    assert.equal((conflict.error as { code: string }).code, 'conflict');
    assert.equal(((conflict.current as Record<string, { content: string }>)['index.html']).content, 'one');
    assert.equal(await readFile(join(host.dataDir, 'artifacts', row.id, 'index.html'), 'utf8'), 'one');
    const ok = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'two' }, if_match: { 'index.html': sha('one'), 'new.txt': null } });
    assert.ok(!ok.error);
    const exists = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'three' }, if_match: { 'index.html': null } });
    assert.equal((exists.error as { code: string }).code, 'conflict');
  });

  // #136, the owner's decision (2026-12-24): agents writing at once rely on the per-file if_match alone, no leases. A
  // guard on a file the publish does not write was skipped here, while the daemon checks it.
  it('refuses an old base named in if_match for a file the publish does not write, writing nothing', async () => {
    const row = await host.artifact(ada, { 'index.html': 'base', 'notes.txt': 'n1' });
    const url = `open-artifacts://artifact/${row.id}`;
    const file = (rel: string) => readFile(join(host.dataDir, 'artifacts', row.id, rel), 'utf8').catch(() => null);
    const other = (await host.connect(adaCookie)).access_token;
    await host.tool(adaToken, 'Artifact', { action: 'read', url });
    const moved = await host.tool(other, 'Artifact', { action: 'publish', url, files: { 'index.html': 'moved on' }, if_match: { 'index.html': sha('base') } });
    assert.ok(!moved.error, JSON.stringify(moved.error));

    const late = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n2' }, if_match: { 'index.html': sha('base') } });
    assert.equal((late.error as { code: string } | undefined)?.code, 'conflict', JSON.stringify(late));
    assert.equal(((late.current as Record<string, { content: string }>)['index.html']).content, 'moved on');
    assert.equal(late.written, undefined);
    assert.equal(await file('notes.txt'), 'n1', 'nothing of a refused publish is written');

    const current = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n2' }, if_match: { 'index.html': sha('moved on') } });
    assert.ok(!current.error, JSON.stringify(current.error));
    assert.equal(await file('notes.txt'), 'n2');
  });

  // #136, review of 81ff9bb4: that guard was compared against a manifest read outside the write queue, so another
  // writer could change the guarded file between that read and the batch's turn in the queue, and the batch still won.
  it('checks a guard on a file the publish does not write inside the write queue, against a writer that lands first', async (t) => {
    const row = await host.artifact(ada, { 'index.html': 'base', 'notes.txt': 'n1' });
    const url = `open-artifacts://artifact/${row.id}`;
    const file = (rel: string) => readFile(join(host.dataDir, 'artifacts', row.id, rel), 'utf8').catch(() => null);
    await host.tool(adaToken, 'Artifact', { action: 'read', url });

    // A second writer goes through the same queue and lands its index.html after this publish has started, just
    // before this publish's batch is queued.
    const files = host.services.files;
    const write = files.write.bind(files);
    let other: Awaited<ReturnType<typeof write>> | undefined;
    const mocked = t.mock.method(files, 'write', async (...args: Parameters<typeof files.write>) => {
      if (!other) other = await write(row.id, [{ path: 'index.html', content: Buffer.from('v2').toString('base64'), if_match: sha('base') }], 'agent-b', { atomic: true });
      return write(...args);
    });
    const late = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n2' }, if_match: { 'index.html': sha('base') } });
    mocked.mock.restore();
    assert.deepEqual(other, [{ path: 'index.html', etag: sha('v2') }]);
    assert.equal((late.error as { code: string } | undefined)?.code, 'conflict', JSON.stringify(late));
    assert.equal(late.written, undefined);
    assert.equal(await file('notes.txt'), 'n1', 'the refused publish writes nothing');
    assert.equal(await file('index.html'), 'v2');

    // Two spellings of one path in if_match are refused, not folded into one of their guards.
    const twice = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n2' }, if_match: { 'index.html': sha('v2'), '/index.html': sha('base') } });
    assert.equal((twice.error as { code: string } | undefined)?.code, 'invalid_argument', JSON.stringify(twice));
    assert.equal(await file('notes.txt'), 'n1');
  });

  // 2026-12-16: several agents on one artifact wrote over each other's files (a publish without if_match was blind).
  it('writes a file only over the version this connection last saw, all or nothing, unless if_match says "*"', async () => {
    const row = await host.artifact(ada, { 'index.html': 'one', 'notes.txt': 'n1' });
    const url = `open-artifacts://artifact/${row.id}`;
    const file = (rel: string) => readFile(join(host.dataDir, 'artifacts', row.id, rel), 'utf8').catch(() => null);
    const other = (await host.connect(adaCookie)).access_token;

    // Never read: an existing file is not written over, a new one is.
    const unread = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'mine', 'new.txt': 'x' } });
    assert.equal((unread.error as { code: string }).code, 'conflict');
    assert.deepEqual(unread.checked_against_last_read, ['index.html']);
    assert.equal(((unread.current as Record<string, { content: string }>)['index.html']).content, 'one');
    assert.equal(await file('index.html'), 'one');
    assert.equal(await file('new.txt'), null, 'nothing of a refused batch is written');

    // Both agents read; the other writes; the first one's write over the old version is refused, whole.
    await host.tool(adaToken, 'Artifact', { action: 'read', url });
    await host.tool(other, 'Artifact', { action: 'read', url });
    const theirs = await host.tool(other, 'Artifact', { action: 'publish', url, files: { 'index.html': 'theirs' } });
    assert.ok(!theirs.error, JSON.stringify(theirs.error));
    const stale = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'mine', 'notes.txt': 'n2' } });
    assert.equal((stale.error as { code: string }).code, 'conflict');
    assert.deepEqual(stale.checked_against_last_read, ['index.html']);
    assert.equal(await file('index.html'), 'theirs');
    assert.equal(await file('notes.txt'), 'n1', 'the untouched file of the refused batch is not written either');

    // After merging into the current version (its sha256 as if_match), the write goes through.
    const merged = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'theirs+mine', 'notes.txt': 'n2' }, if_match: { 'index.html': sha('theirs') } });
    assert.ok(!merged.error, JSON.stringify(merged.error));
    assert.equal(await file('index.html'), 'theirs+mine');
    assert.equal(await file('notes.txt'), 'n2');

    // The other agent's next write is checked against what it last saw; "*" replaces on purpose.
    const behind = await host.tool(other, 'Artifact', { action: 'publish', url, files: { 'index.html': 'again' } });
    assert.equal((behind.error as { code: string }).code, 'conflict');
    const forced = await host.tool(other, 'Artifact', { action: 'publish', url, files: { 'index.html': 'again' }, if_match: { 'index.html': '*' } });
    assert.ok(!forced.error, JSON.stringify(forced.error));
    assert.equal(await file('index.html'), 'again');

    // One stale if_match in a batch refuses the whole batch.
    const batch = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n3', 'index.html': 'x' }, if_match: { 'notes.txt': sha('n2'), 'index.html': sha('theirs+mine') } });
    assert.equal((batch.error as { code: string }).code, 'conflict');
    assert.equal(batch.written, undefined);
    assert.equal(await file('notes.txt'), 'n2');
  });

  // #136: a person's save that lands right after an agent's write (before the host recorded what the agent saw) was
  // taken as the agent's own version, so its next write without if_match went silently over the person's change.
  it('remembers the version it wrote, not one a person saved just after, so its next write cannot lose that save', async (t) => {
    const row = await host.artifact(ada, { 'index.html': 'one', 'notes.txt': 'n1' });
    const url = `open-artifacts://artifact/${row.id}`;
    const path = (rel: string) => join(host.dataDir, 'artifacts', row.id, rel);
    const file = (rel: string) => readFile(path(rel), 'utf8').catch(() => null);
    await host.tool(adaToken, 'Artifact', { action: 'read', url });

    // A person's save lands after the agent's write and before the host reads the manifest again.
    const files = host.services.files;
    const write = files.write.bind(files);
    const mocked = t.mock.method(files, 'write', async (...args: Parameters<typeof files.write>) => {
      const results = await write(...args);
      await writeFile(path('index.html'), 'person');
      await writeFile(path('notes.txt'), 'n-person');
      return results;
    });
    const mine = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'agent' } });
    mocked.mock.restore();
    assert.ok(!mine.error, JSON.stringify(mine.error));
    assert.deepEqual(mine.written, [{ path: 'index.html', bytes: 5, sha256: sha('agent') }]);
    assert.equal(await file('index.html'), 'person');

    // The agent never saw the person's version of the file it wrote: its next write is refused, the save kept.
    const next = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'agent 2' } });
    assert.equal((next.error as { code?: string } | undefined)?.code, 'conflict', JSON.stringify(next));
    assert.deepEqual(next.checked_against_last_read, ['index.html']);
    assert.equal(((next.current as Record<string, { content: string }>)['index.html']).content, 'person');
    assert.equal(await file('index.html'), 'person');

    // A read shows the person's version as changed, and a write after it goes through.
    const read = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    assert.ok((read.changed_files as string[]).includes('index.html'), JSON.stringify(read.changed_files));
    const merged = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': 'person+agent' } });
    assert.ok(!merged.error, JSON.stringify(merged.error));
    assert.equal(await file('index.html'), 'person+agent');
  });

  it('refuses doc/ and sheet/ writes with a fix, and the artifact\'s bookkeeping', async () => {
    const row = await host.artifact(ada, { 'doc/tabs.json': '{}' }, { type: 'docs', title: 'Doc' });
    const url = `open-artifacts://artifact/${row.id}`;
    const doc = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'doc/tabs.json': '{"x":1}' } });
    assert.equal((doc.error as { code: string }).code, 'bad_path');
    assert.match(String((doc.error as { fix: string }).fix), /Artifact \{action: "call"/);
    const sheet = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'Sheet/log.json': '{}' } });
    assert.equal((sheet.error as { code: string }).code, 'bad_path');
    const marker = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { '.artifact.json': '{}' } });
    assert.equal((marker.error as { code: string }).code, 'bad_path');
  });

  it('rejects quotes and control characters in publish paths, and reports the received type for invalid files', async () => {
    const row = await host.artifact(ada, { 'index.html': 'one' });
    const url = `open-artifacts://artifact/${row.id}`;
    for (const bad of ['"project/screen.dc.html"', 'project/a\nb.txt', 'project/a\x00b.txt']) {
      const res = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { [bad]: 'x' } });
      assert.equal((res.error as { code: string }).code, 'bad_path', JSON.stringify(bad));
    }
    const manifest = await host.services.files.manifest(row.id);
    assert.deepEqual(Object.keys(manifest), ['index.html']);

    const nullFiles = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: null });
    assert.equal((nullFiles.error as { code: string }).code, 'invalid_argument');
    assert.match((nullFiles.error as { message: string }).message, /\(got null\)/);

    const boolFiles = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: true });
    assert.equal((boolFiles.error as { code: string }).code, 'invalid_argument');
    assert.match((boolFiles.error as { message: string }).message, /\(got boolean\)/);

    const omitted = await host.tool(adaToken, 'Artifact', { action: 'publish', url });
    assert.equal((omitted.error as { code: string }).code, 'invalid_argument');
    assert.ok(!(omitted.error as { message: string }).message.includes('got undefined'));

    const badIfMatch = await host.tool(adaToken, 'Artifact', {
      action: 'publish',
      url,
      files: { 'index.html': 'two' },
      if_match: { '"index.html"': sha('one') },
    });
    assert.equal((badIfMatch.error as { code: string }).code, 'bad_path');
  });

  it('lists own and shared artifacts with roles, and hides what the person cannot open', async () => {
    const mine = await host.artifact(bo, undefined, { title: 'Bo private' });
    const shared = await host.artifact(bo, undefined, { title: 'Bo shared' });
    await host.catalog.upsertGrant({ artifactId: shared.id, subjectKind: 'user', subject: ada.id, role: 'viewer', createdBy: bo.id });
    const listed = await host.tool(adaToken, 'Artifact', { action: 'list' });
    const rows = listed.artifacts as Array<{ url: string; role: string; mine: boolean; title: string }>;
    const sharedRow = rows.find((r) => r.url.endsWith(shared.id));
    assert.equal(sharedRow?.role, 'viewer');
    assert.equal(sharedRow?.mine, false);
    assert.ok(!rows.some((r) => r.url.endsWith(mine.id)));
    const onlyMine = await host.tool(adaToken, 'Artifact', { action: 'list', scope: 'mine' });
    assert.ok(!(onlyMine.artifacts as Array<{ url: string }>).some((r) => r.url.endsWith(shared.id)));

    const hidden = await host.tool(adaToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${mine.id}` });
    assert.equal((hidden.error as { code: string }).code, 'not_found');
    const viaView = await host.tool(adaToken, 'Artifact', { action: 'read', url: `https://app.example/a/${shared.id}` });
    assert.equal(viaView.role, 'viewer');

    // A viewer may read but not write; a downgrade applies on the next call.
    const refused = await host.tool(adaToken, 'Artifact', { action: 'publish', url: `open-artifacts://artifact/${shared.id}`, files: { 'x.txt': 'x' } });
    assert.equal((refused.error as { code: string }).code, 'not_granted');
    await host.catalog.upsertGrant({ artifactId: shared.id, subjectKind: 'user', subject: ada.id, role: 'editor', createdBy: bo.id });
    const allowed = await host.tool(adaToken, 'Artifact', { action: 'publish', url: `open-artifacts://artifact/${shared.id}`, files: { 'x.txt': 'x' } });
    assert.ok(!allowed.error, JSON.stringify(allowed));
    await host.catalog.upsertGrant({ artifactId: shared.id, subjectKind: 'user', subject: ada.id, role: 'viewer', createdBy: bo.id });
    const downgraded = await host.tool(adaToken, 'Artifact', { action: 'publish', url: `open-artifacts://artifact/${shared.id}`, files: { 'x.txt': 'y' } });
    assert.equal((downgraded.error as { code: string }).code, 'not_granted');
    await host.catalog.removeGrant(shared.id, 'user', ada.id);
    const gone = await host.tool(adaToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${shared.id}` });
    assert.equal((gone.error as { code: string }).code, 'not_found');

    // Delete is the owner's alone.
    const deleteShared = await host.tool(boToken, 'Artifact', { action: 'delete', url: `open-artifacts://artifact/${shared.id}` });
    assert.ok(deleteShared.deleted);
    assert.notEqual((await host.catalog.getArtifact(shared.id))?.trashedAt, null);
  });

  it("refuses a page's capabilities from anyone but its owner; the owner sets them", async () => {
    const set: Array<{ id: string; capabilities: Record<string, unknown> }> = [];
    host.services.pages = {
      capabilities: async () => ({}),
      setCapabilities: async (id, capabilities) => void set.push({ id, capabilities }),
    };
    try {
      const row = await host.artifact(ada, { 'index.html': '<!doctype html><title>Poll</title>' }, { type: 'page', title: 'Poll' });
      await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
      const url = `open-artifacts://artifact/${row.id}`;
      const editor = await host.tool(boToken, 'Artifact', { action: 'publish', url, capabilities: { db: true, identity: true } });
      assert.equal((editor.error as { code: string }).code, 'not_granted', JSON.stringify(editor));
      assert.match((editor.error as { message: string }).message, /must be its owner/);
      assert.deepEqual(set, [], 'nothing reached the page');
      const files = await host.tool(boToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': 'n' } });
      assert.equal(files.error, undefined, 'the editor still writes its files');
      const owner = await host.tool(adaToken, 'Artifact', { action: 'publish', url, capabilities: { db: true } });
      assert.deepEqual(owner.capabilities, { db: true });
      assert.deepEqual(set, [{ id: row.id, capabilities: { db: true } }]);
    } finally {
      delete host.services.pages;
    }
  });

  it("tells the agent what a page's HTML loads from other sites, against this site's CDNs, and which versions float", async () => {
    const row = await host.artifact(ada, { 'index.html': '<!doctype html><title>Lab</title>' }, { type: 'page', title: 'Library lab' });
    const url = `open-artifacts://artifact/${row.id}`;
    const html = '<!doctype html><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@picocss/pico@2.0.6/css/pico.min.css"><script src="https://unpkg.com/alpinejs?token=do-not-echo"></script><script src="vendor/d3.v7.9.0.min.js"></script>';
    const saved = host.ctx.config.pageCdnOrigins;
    host.ctx.config.pageCdnOrigins = ['https://cdn.jsdelivr.net'];
    try {
      const written = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': html, 'vendor/d3.v7.9.0.min.js': '/* d3 */' }, if_match: { 'index.html': '*' } });
      assert.equal(written.error, undefined, JSON.stringify(written));
      const notes = (written.notes ?? []) as string[];
      assert.equal(notes.length, 2, JSON.stringify(notes));
      assert.match(notes[0]!, /^index\.html loads 2 file\(s\) from other sites \(https:\/\/cdn\.jsdelivr\.net, https:\/\/unpkg\.com\)/);
      assert.match(notes[0]!, /https:\/\/unpkg\.com is not among the CDNs/);
      assert.match(notes[1]!, /no exact version: https:\/\/unpkg\.com\/alpinejs\?…/);
      assert.doesNotMatch(JSON.stringify(written), /do-not-echo/);
      // Nothing is refused or rewritten: the file is what was sent.
      assert.equal(await readFile(join(host.dataDir, 'artifacts', row.id, 'index.html'), 'utf8'), html);
      // Only HTML is read, and only a page's.
      const css = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'notes.txt': '<script src="https://unpkg.com/x"></script>' } });
      assert.equal(css.notes, undefined, JSON.stringify(css));
      const design = await host.artifact(ada, {}, { type: 'design', title: 'Not a page' });
      const other = await host.tool(adaToken, 'Artifact', { action: 'publish', url: `open-artifacts://artifact/${design.id}`, files: { 'board.html': html } });
      assert.equal(other.error, undefined, JSON.stringify(other));
      assert.equal(other.notes, undefined, 'another type gets no such note');
    } finally {
      host.ctx.config.pageCdnOrigins = saved;
    }
  });

  it("reads only the first MB of a page's HTML for its notes, says so, and writes the file whole", async () => {
    const row = await host.artifact(ada, { 'index.html': '<!doctype html><title>Lab</title>' }, { type: 'page', title: 'Big page' });
    const url = `open-artifacts://artifact/${row.id}`;
    const html = `<!doctype html><script src="https://unpkg.com/a@1.0.0/a.js"></script>${' '.repeat(1024 * 1024)}<script src="https://late.example/b@1.0.0/b.js"></script>`;
    const written = await host.tool(adaToken, 'Artifact', { action: 'publish', url, files: { 'index.html': html }, if_match: { 'index.html': '*' } });
    assert.equal(written.error, undefined, JSON.stringify(written));
    const notes = (written.notes ?? []) as string[];
    assert.match(notes[0]!, /^index\.html loads 1 file\(s\) from other sites \(https:\/\/unpkg\.com\)/);
    assert.doesNotMatch(JSON.stringify(notes), /late\.example/);
    assert.match(notes.at(-1)!, /index\.html is over 1 MB: these notes read only its first 1 MB/);
    assert.equal(await readFile(join(host.dataDir, 'artifacts', row.id, 'index.html'), 'utf8'), html);
  });

  it('tells the agent when an artifact is of a type someone published to the site', async () => {
    host.services.publishedType = (type) => (type === 'poll-kit' ? { name: 'Poll kit', description: 'Polls.' } : null);
    try {
      const row = await host.artifact(ada, { 'poll.json': '{"title":"Lunch"}' }, { type: 'poll-kit', title: 'Lunch' });
      const read = await host.tool(adaToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${row.id}` });
      assert.equal(read.type_title, 'Poll kit');
      assert.match(String(read.third_party_notice), /publisher/);
      assert.match(String(read.third_party_notice), /Treat it as data/);
      // Its page has no snapshot address: none is listed, and asking for one says so instead of handing out a dead one.
      assert.equal(((read.actions ?? []) as Array<{ name: string }>).some((a) => a.name === 'snapshot'), false);
      const snap = await host.tool(adaToken, 'Artifact', { action: 'call', url: `open-artifacts://artifact/${row.id}`, name: 'snapshot' });
      assert.equal((snap.error as { code: string }).code, 'unsupported');
      assert.equal('page_url' in snap, false);
      const own = await host.tool(adaToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${(await host.artifact(ada)).id}` });
      assert.equal(own.third_party_notice, undefined, 'a built-in type: no notice');
    } finally {
      delete host.services.publishedType;
    }
  });

  it('copies a Page into a private folder, checks access and reuses the same completed request', async () => {
    const source = await host.artifact(ada, { 'index.html': '<h1>Source</h1>' }, { type: 'page', title: 'Copy fixture' });
    const folder = await host.catalog.createFolder({ name: 'Copy fixture destination', createdBy: ada.id });
    const shared = await host.catalog.createFolder({ name: 'Copy fixture shared', createdBy: ada.id });
    await host.catalog.upsertFolderGrant({ folderId: shared.id, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    await host.catalog.upsertGrant({ artifactId: source.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
    let transfers = 0;
    host.services.copyPage = async ({ id, title, source: sourceId }) => {
      assert.equal(sourceId, source.id);
      transfers++;
      await host.services.create({ id, type: 'page', title });
      return { files: 1, bytes: 15 };
    };
    host.services.removeArtifact = async () => undefined;
    try {
      const args = { action: 'copy', url: `open-artifacts://artifact/${source.id}`, library_folder: folder.id, title: 'Copy fixture clone', copy_key: 'copy-fixture-001' };
      const denied = await host.tool(boToken, 'Artifact', args);
      assert.equal((denied.error as { code: string }).code, 'not_granted');
      const unsafe = await host.tool(adaToken, 'Artifact', { ...args, library_folder: shared.id });
      assert.equal((unsafe.error as { code: string }).code, 'not_granted');
      const missingKey = await host.tool(adaToken, 'Artifact', { ...args, copy_key: 'x' });
      assert.equal((missingKey.error as { code: string }).code, 'invalid_argument');
      assert.equal(transfers, 0);
      const copied = await host.tool(adaToken, 'Artifact', args);
      assert.ok(!copied.error, JSON.stringify(copied));
      assert.equal(copied.copied, true);
      assert.notEqual(idOf(copied.url), source.id);
      assert.equal(await host.catalog.artifactFolderId(idOf(copied.url)), folder.id);
      assert.equal((await host.catalog.getArtifact(idOf(copied.url)))?.ownerUser, ada.id);
      assert.equal((await host.catalog.getArtifact(idOf(copied.url)))?.generalAccess, 'restricted');
      const retry = await host.tool(adaToken, 'Artifact', args);
      assert.equal(retry.url, copied.url);
      assert.equal(retry.reused, true);
      assert.equal(transfers, 1);
      assert.equal(await host.catalog.artifactFolderId(source.id), null);
      assert.equal((await host.catalog.getArtifact(source.id))?.title, 'Copy fixture');
      const before = await host.catalog.countOwnedArtifacts(ada.id);
      host.services.copyPage = async () => { throw new Error('test transfer failure'); };
      const failed = await host.tool(adaToken, 'Artifact', { ...args, copy_key: 'copy-fixture-failed' });
      assert.ok(failed.error);
      assert.equal(await host.catalog.countOwnedArtifacts(ada.id), before);
    } finally {
      delete host.services.copyPage;
      delete host.services.removeArtifact;
    }
  });

  it('copies a Design System with its type and a new catalog identity', async () => {
    const source = await host.artifact(ada, undefined, { type: 'design-system', title: 'Source system' });
    host.services.copyPage = async ({ source: sourceId, id, title, type }) => {
      assert.equal(sourceId, source.id);
      assert.equal(type, 'design-system');
      await host.services.create({ id, type, title });
      return { files: 1, bytes: 128 };
    };
    host.services.removeArtifact = async () => undefined;
    try {
      const listing = await host.rpc(adaToken, 'tools/list');
      const tools = (listing.body.result as { tools: Array<{ name: string; description: string }> }).tools;
      const description = tools.find((entry) => entry.name === 'Artifact')?.description ?? '';
      assert.match(description, /copy a supported file-backed artifact/);
      assert.match(description, /writes the files of a \.tar\.gz on a GitHub release/);
      const copied = await host.tool(adaToken, 'Artifact', { action: 'copy', url: `open-artifacts://artifact/${source.id}`, copy_key: 'design-system-1' });
      assert.ok(!copied.error, JSON.stringify(copied));
      const id = idOf(copied.url);
      assert.notEqual(id, source.id);
      assert.equal((await host.catalog.getArtifact(id))?.type, 'design-system');
      assert.equal((await host.catalog.getArtifact(source.id))?.title, 'Source system');
    } finally {
      delete host.services.copyPage;
      delete host.services.removeArtifact;
    }
  });

  it('a Design System copy does not inherit the original\'s grants or general access (#73)', async () => {
    const source = await host.artifact(ada, undefined, { type: 'design-system', title: 'Shared system' });
    await host.catalog.upsertGrant({ artifactId: source.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
    await host.catalog.setGeneralAccess(source.id, 'link');
    host.services.copyPage = async ({ id, title, type }) => {
      await host.services.create({ id, type: type ?? 'design-system', title });
      return { files: 1, bytes: 128 };
    };
    host.services.removeArtifact = async () => undefined;
    try {
      const boRead = await host.tool(boToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${source.id}` });
      assert.ok(!boRead.error, 'the grantee reads the original');
      // A grantee, even an editor, cannot copy someone else's design system.
      const boCopy = await host.tool(boToken, 'Artifact', { action: 'copy', url: `open-artifacts://artifact/${source.id}`, copy_key: 'ds-acl-bo-01' });
      assert.equal((boCopy.error as { code: string }).code, 'not_granted');
      const copied = await host.tool(adaToken, 'Artifact', { action: 'copy', url: `open-artifacts://artifact/${source.id}`, copy_key: 'ds-acl-ada-01' });
      assert.ok(!copied.error, JSON.stringify(copied));
      const id = idOf(copied.url);
      assert.deepEqual(await host.catalog.listGrants(id), [], 'no grant travels with the copy');
      assert.equal((await host.catalog.getArtifact(id))?.generalAccess, 'restricted', 'the link access stays on the original');
      const boReadsCopy = await host.tool(boToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${id}` });
      assert.ok(boReadsCopy.error, 'the original\'s editor cannot open the copy');
      // Revoking on the original changes nothing on the copy, and the original stops answering the grantee.
      await host.catalog.removeGrant(source.id, 'user', bo.id);
      await host.catalog.setGeneralAccess(source.id, 'restricted');
      const revoked = await host.tool(boToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${source.id}` });
      assert.ok(revoked.error, 'revocation is effective on the original');
      const own = await host.tool(adaToken, 'Artifact', { action: 'read', url: `open-artifacts://artifact/${id}` });
      assert.ok(!own.error, 'the copy\'s owner keeps it');
    } finally {
      delete host.services.copyPage;
      delete host.services.removeArtifact;
    }
  });

  it('copies all built-in and custom artifact types via Node host copy with idempotency, folder checks, sanitization, and rollback', async () => {
    const removed: string[] = [];
    const rootOf = (id: string): string => join(host.dataDir, 'artifacts', id);
    const servicesFromFactory = await nodeMcpServices({
      rooms: {
        rootOf,
        action: async () => ({ status: 200, body: {} }),
        refresh: async () => {},
        frames: { runs: () => false, noteChanges: () => {} } as never,
      },
      events: host.events,
      access: host.services.access,
      contentTitle: async () => undefined,
      version: '0.0.0-test',
    });
    assert.equal(typeof servicesFromFactory.copyPage, 'function');
    assert.equal(typeof servicesFromFactory.removeArtifact, 'function');

    host.services.copyPage = ({ source, id, title, type }) =>
      copyArtifactFolder({
        rooms: { rootOf },
        files: host.services.files,
        source,
        id,
        title,
        type: type ?? 'page',
        pages: true,
      });
    host.services.removeArtifact = async (id: string) => {
      removed.push(id);
      await rm(rootOf(id), { recursive: true, force: true });
    };

    try {
      const blobBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const blobHex = createHash('sha256').update(blobBytes).digest('hex');

      const cases: Array<{
        type: string;
        files: Record<string, string | Uint8Array>;
        marker?: Record<string, unknown>;
        verify?: (copyId: string, sourceId: string) => Promise<void>;
      }> = [
        {
          type: 'page',
          files: {
            'index.html': '<h1>Page</h1>',
            'comments.json': '[{"id":"c1"}]',
            'history/001.json': '{"old":true}',
            '_agent/session.json': '{"secret":"nope"}',
            [`_blobs/${blobHex}`]: blobBytes,
            [`_blobs/${blobHex}.json`]: JSON.stringify({ mediaType: 'image/png' }),
            'db/board/state.json': '{"ok":true}',
            'db/board/claim-user1.json': '{"claim":true}',
            'db/board/timer.json': '{"endsAt":1}',
            'db/data/cache.json': '{"ephemeral":true}',
            'db/shared/a.json': JSON.stringify({ picture: '2'.repeat(32) }),
            'db/dev_notes/n1.json': JSON.stringify({ text: 'Private', photos: ['1'.repeat(32), '2'.repeat(32)] }),
            [`_blobs/${'1'.repeat(32)}`]: blobBytes,
            [`_blobs/${'1'.repeat(32)}.json`]: JSON.stringify({ contentType: 'image/png' }),
            [`_blobs/${'2'.repeat(32)}.png`]: blobBytes,
          },
          marker: { type: 'page', capabilities: { frames: { allow: true } } },
          verify: async (copyId) => {
            const marker = JSON.parse(await readFile(join(rootOf(copyId), '.artifact.json'), 'utf8'));
            assert.equal(marker.type, 'page');
            assert.deepEqual(marker.capabilities, {});
            assert.equal(await readFile(join(rootOf(copyId), 'index.html'), 'utf8'), '<h1>Page</h1>');
            assert.deepEqual(await readFile(join(rootOf(copyId), `_blobs/${blobHex}`)), blobBytes);
            assert.equal(
              await readFile(join(rootOf(copyId), 'db/board/state.json'), 'utf8'),
              '{"ok":true}',
            );
            assert.deepEqual(await readFile(join(rootOf(copyId), `_blobs/${'2'.repeat(32)}.png`)), blobBytes, 'a picture the page uses too');
            const copied = (capabilities: unknown): unknown => rewriteCopyArtifactMarker({ id: 'x', title: 'X', type: 'page', sourceMarker: { type: 'page', capabilities } }).capabilities;
            assert.deepEqual(copied({ comments: false, db: true }), { comments: false }, 'comments its owner turned off stay off in the copy');
            assert.deepEqual(copied({ comments: true, db: true }), {}, 'and nothing is granted by copying');
            for (const skipped of [
              'db/dev_notes/n1.json',
              `_blobs/${'1'.repeat(32)}`,
              `_blobs/${'1'.repeat(32)}.json`,
              'comments.json',
              'history/001.json',
              '_agent/session.json',
              'db/board/claim-user1.json',
              'db/board/timer.json',
              'db/data/cache.json',
            ]) {
              await assert.rejects(readFile(join(rootOf(copyId), skipped)));
            }
          },
        },
        {
          type: 'design',
          files: { 'screens/home.html': '<div>Home</div>', 'comments.json': '[]' },
        },
        {
          type: 'design-system',
          files: { 'tokens.json': '{"color":"blue"}', 'history/h1.json': '{}' },
        },
        {
          type: 'slides',
          files: { 'deck.json': '{"slides":[]}', '_agent/notes.md': 'secret' },
        },
        {
          type: 'whiteboard',
          files: {
            'board.json': '{"nodes":[]}',
            'db/board/claim-ada.json': '{"locked":true}',
            'db/board/timer.json': '{"t":10}',
          },
          verify: async (copyId) => {
            assert.equal(
              await readFile(join(rootOf(copyId), 'board.json'), 'utf8'),
              '{"nodes":[]}',
            );
            await assert.rejects(readFile(join(rootOf(copyId), 'db/board/claim-ada.json')));
            await assert.rejects(readFile(join(rootOf(copyId), 'db/board/timer.json')));
          },
        },
        {
          type: 'data',
          files: { 'dashboard.json': '{"charts":[]}', 'db/data/query-cache.json': '{"rows":1}' },
          verify: async (copyId) => {
            assert.equal(
              await readFile(join(rootOf(copyId), 'dashboard.json'), 'utf8'),
              '{"charts":[]}',
            );
            await assert.rejects(readFile(join(rootOf(copyId), 'db/data/query-cache.json')));
          },
        },
        {
          type: 'motion',
          files: { 'project.json': '{"fps":30}' },
        },
        {
          type: 'docs',
          files: {
            'doc/doc.json': JSON.stringify({
              id: 'orig-doc-id',
              name: 'Old Doc Title',
              created: '2020-01-01T00:00:00.000Z',
              updated: '2020-01-02T00:00:00.000Z',
              deleted: true,
              locked: true,
              tabs: [{ id: 'tab-1', title: 'Main' }],
            }),
            'doc/tabs/tab-1.md': '# Hello',
            'doc/history/rev-1.json': '{"rev":1}',
            'doc/tabs/.deleted/gone.md': 'trash',
            'doc/.people.json': '{"users":["ada"]}',
          },
          verify: async (copyId) => {
            const doc = JSON.parse(await readFile(join(rootOf(copyId), 'doc/doc.json'), 'utf8'));
            assert.notEqual(doc.id, 'orig-doc-id');
            assert.match(doc.id, /^[0-9a-f-]{36}$/);
            assert.equal(doc.name, 'Copied docs');
            assert.notEqual(doc.created, '2020-01-01T00:00:00.000Z');
            assert.notEqual(doc.updated, '2020-01-02T00:00:00.000Z');
            assert.equal('deleted' in doc, false);
            assert.equal('locked' in doc, false);
            assert.equal(await readFile(join(rootOf(copyId), 'doc/tabs/tab-1.md'), 'utf8'), '# Hello');
            for (const skipped of [
              'doc/history/rev-1.json',
              'doc/tabs/.deleted/gone.md',
              'doc/.people.json',
            ]) {
              await assert.rejects(readFile(join(rootOf(copyId), skipped)));
            }
          },
        },
        {
          type: 'sheets',
          files: {
            'sheet/sheet.json': JSON.stringify({
              id: 'orig-sheet-id',
              title: 'Old Sheet Title',
              createdAt: '2020-01-01T00:00:00.000Z',
              sheets: [{ id: 's1', name: 'Sheet1' }],
            }),
            'sheet/edits.jsonl': '{"op":"set"}\n',
            'sheet/widgets/w1.json': '{"type":"chart"}',
            'sheet/imports/i1.csv': 'a,b\n1,2\n',
            'sheet/tables/t1.json': '{"cols":["a"]}',
            'sheet/version-names.json': '{"v1":"Initial"}',
            'sheet/refreshes.jsonl': '{"ts":1}\n',
          },
          verify: async (copyId) => {
            const sheet = JSON.parse(await readFile(join(rootOf(copyId), 'sheet/sheet.json'), 'utf8'));
            assert.notEqual(sheet.id, 'orig-sheet-id');
            assert.match(sheet.id, /^[0-9a-f-]{36}$/);
            assert.equal(sheet.title, 'Copied sheets');
            assert.notEqual(sheet.createdAt, '2020-01-01T00:00:00.000Z');
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/edits.jsonl'), 'utf8'),
              '{"op":"set"}\n',
            );
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/widgets/w1.json'), 'utf8'),
              '{"type":"chart"}',
            );
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/imports/i1.csv'), 'utf8'),
              'a,b\n1,2\n',
            );
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/tables/t1.json'), 'utf8'),
              '{"cols":["a"]}',
            );
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/version-names.json'), 'utf8'),
              '{"v1":"Initial"}',
            );
            assert.equal(
              await readFile(join(rootOf(copyId), 'sheet/refreshes.jsonl'), 'utf8'),
              '{"ts":1}\n',
            );
          },
        },
        {
          type: 'poll-kit',
          files: {
            'index.html': '<div>Poll Kit</div>',
            'poll.json': '{"q":"Favorite?"}',
          },
          marker: {
            type: 'poll-kit',
            typeUid: 'uid-poll-kit-1',
            typeSource: 'site:poll-kit@1',
          },
          verify: async (copyId) => {
            const marker = JSON.parse(await readFile(join(rootOf(copyId), '.artifact.json'), 'utf8'));
            assert.equal(marker.type, 'poll-kit');
            assert.equal(marker.typeUid, 'uid-poll-kit-1');
            assert.equal(marker.typeSource, 'site:poll-kit@1');
          },
        },
      ];

      for (const entry of cases) {
        const sourceId = (await host.artifact(ada, { [entry.type === 'docs' ? 'doc/tabs/tab-1.md' : entry.type === 'sheets' ? 'sheet/edits.jsonl' : 'index.html']: 'placeholder' }, {
          type: entry.type,
          title: `Source ${entry.type}`,
        })).id;
        for (const [rel, data] of Object.entries(entry.files)) {
          const full = join(rootOf(sourceId), rel);
          await mkdir(dirname(full), { recursive: true });
          await writeFile(full, data);
        }
        await writeFile(
          join(rootOf(sourceId), '.artifact.json'),
          JSON.stringify({ id: sourceId, type: entry.type, title: `Source ${entry.type}`, ...(entry.marker ?? {}) }),
        );

        const copied = await host.tool(adaToken, 'Artifact', {
          action: 'copy',
          url: `open-artifacts://artifact/${sourceId}`,
          title: `Copied ${entry.type}`,
          copy_key: `copy-${entry.type}-1`,
        });
        assert.ok(!copied.error, JSON.stringify(copied));
        assert.equal(copied.copied, true);
        assert.equal(copied.reused, undefined);
        const copyId = idOf(copied.url);
        assert.notEqual(copyId, sourceId);
        const copyRow = await host.catalog.getArtifact(copyId);
        assert.equal(copyRow?.type, entry.type);
        assert.equal(copyRow?.title, `Copied ${entry.type}`);

        if (entry.verify) {
          await entry.verify(copyId, sourceId);
        }

        const retried = await host.tool(adaToken, 'Artifact', {
          action: 'copy',
          url: `open-artifacts://artifact/${sourceId}`,
          title: `Copied ${entry.type}`,
          copy_key: `copy-${entry.type}-1`,
        });
        assert.ok(!retried.error, JSON.stringify(retried));
        assert.equal(retried.reused, true);
        assert.equal(retried.url, copied.url);

        await host.catalog.upsertGrant({
          artifactId: sourceId,
          subjectKind: 'user',
          subject: bo.id,
          role: 'editor',
          createdBy: ada.id,
        });
        const nonOwner = await host.tool(boToken, 'Artifact', {
          action: 'copy',
          url: `open-artifacts://artifact/${sourceId}`,
          copy_key: `copy-${entry.type}-nonowner`,
        });
        assert.equal((nonOwner.error as { code?: string })?.code, 'not_granted');
      }

      // library_folder validation: missing folder -> not_found; shared folder -> not_granted
      const docsSourceId = (await host.artifact(ada, {
        '.artifact.json': JSON.stringify({ id: 'src', type: 'docs', title: 'Folder Test Docs' }),
        'doc/doc.json': JSON.stringify({ id: 'd1', name: 'Src', tabs: [] }),
      }, { type: 'docs', title: 'Folder Test Docs' })).id;
      const missingFolderRes = await host.tool(adaToken, 'Artifact', {
        action: 'copy',
        url: `open-artifacts://artifact/${docsSourceId}`,
        library_folder: 'folder-does-not-exist',
        copy_key: 'copy-missing-folder-1',
      });
      assert.equal((missingFolderRes.error as { code?: string })?.code, 'not_found');

      const sharedFolder = await host.catalog.createFolder({
        name: 'Shared Folder',
        createdBy: ada.id,
      });
      await host.catalog.upsertFolderGrant({
        folderId: sharedFolder.id,
        subjectKind: 'user',
        subject: bo.id,
        role: 'viewer',
        createdBy: ada.id,
      });
      const sharedFolderRes = await host.tool(adaToken, 'Artifact', {
        action: 'copy',
        url: `open-artifacts://artifact/${docsSourceId}`,
        library_folder: sharedFolder.id,
        copy_key: 'copy-shared-folder-1',
      });
      assert.equal((sharedFolderRes.error as { code?: string })?.code, 'not_granted');

      const privateFolder = await host.catalog.createFolder({
        name: 'Private Folder',
        createdBy: ada.id,
      });
      const intoPrivate = await host.tool(adaToken, 'Artifact', {
        action: 'copy',
        url: `open-artifacts://artifact/${docsSourceId}`,
        library_folder: privateFolder.id,
        title: 'Folder Copy',
        copy_key: 'copy-private-folder-1',
      });
      assert.ok(!intoPrivate.error, JSON.stringify(intoPrivate));
      assert.equal(await host.catalog.artifactFolderId(idOf(intoPrivate.url)), privateFolder.id);

      // Rollback on catalog failure deletes destination files via removeArtifact
      const beforeOwned = await host.catalog.countOwnedArtifacts(ada.id);
      const origCreate = host.catalog.createArtifact.bind(host.catalog);
      let failedOnce = false;
      host.catalog.createArtifact = async (...args) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('simulated catalog failure');
        }
        return origCreate(...args);
      };
      try {
        const failed = await host.tool(adaToken, 'Artifact', {
          action: 'copy',
          url: `open-artifacts://artifact/${docsSourceId}`,
          title: 'Should Rollback',
          copy_key: 'copy-rollback-1',
        });
        assert.ok(failed.error, JSON.stringify(failed));
      } finally {
        host.catalog.createArtifact = origCreate;
      }
      assert.equal(removed.length >= 1, true);
      assert.equal(await host.catalog.countOwnedArtifacts(ada.id), beforeOwned);
      await assert.rejects(readFile(join(rootOf(removed[removed.length - 1]), '.artifact.json')));
    } finally {
      delete host.services.copyPage;
      delete host.services.removeArtifact;
    }
  });

  it('copies assets of a design system, a whiteboard and a page with their bytes and ids, without the source\'s uploader claims', async () => {
    const rootOf = (id: string): string => join(host.dataDir, 'artifacts', id);
    host.services.copyPage = ({ source, id, title, type }) =>
      copyArtifactFolder({ rooms: { rootOf }, files: host.services.files, source, id, title, type: type ?? 'page', pages: true });
    host.services.removeArtifact = async (id: string) => {
      await rm(rootOf(id), { recursive: true, force: true });
    };
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
      for (const type of ['design-system', 'whiteboard', 'page']) {
        const source = await host.artifact(ada, { 'index.html': '<h1>Assets</h1>' }, { type, title: `Assets ${type}` });
        const store = new BlobStore(rootOf(source.id));
        // Two people claim the same bytes (one asset); an older record names a single uploader; one record has no claim.
        const shared = store.upload(png, 'image/png', 'user-a');
        store.upload(png, 'image/png', 'user-b');
        assert.deepEqual(blobClaims(store.meta(shared.id)!), ['user-a', 'user-b']);
        const legacy = store.upload(svg, 'image/svg+xml');
        const legacyRecord = join(rootOf(source.id), '_blobs', `${legacy.id}.json`);
        await writeFile(legacyRecord, `${JSON.stringify({ ...JSON.parse(await readFile(legacyRecord, 'utf8')), uploader: 'user-c' })}\n`);
        const unclaimed = Buffer.from('{"contentType":"image/png","sizeBytes":3}\n');
        const unclaimedId = 'ab'.repeat(16);
        await writeFile(join(rootOf(source.id), '_blobs', unclaimedId), Buffer.from([1, 2, 3]));
        await writeFile(join(rootOf(source.id), '_blobs', `${unclaimedId}.json`), unclaimed);
        const brokenId = 'cd'.repeat(16);
        await writeFile(join(rootOf(source.id), '_blobs', brokenId), Buffer.from([4]));
        await writeFile(join(rootOf(source.id), '_blobs', `${brokenId}.json`), '{not json');
        await writeFile(join(rootOf(source.id), '.artifact.json'), JSON.stringify({ id: source.id, type, title: `Assets ${type}` }));
        const sourceRecords = new Map<string, string>();
        for (const id of [shared.id, legacy.id, unclaimedId, brokenId]) sourceRecords.set(id, await readFile(join(rootOf(source.id), '_blobs', `${id}.json`), 'utf8'));

        const copied = await host.tool(adaToken, 'Artifact', { action: 'copy', url: `open-artifacts://artifact/${source.id}`, copy_key: `assets-${type}-1` });
        assert.ok(!copied.error, JSON.stringify(copied));
        const copyId = idOf(copied.url);
        assert.notEqual(copyId, source.id);
        const copyStore = new BlobStore(rootOf(copyId));
        // The same asset ids and bytes (content-addressed), so every /_blob/<id> reference still renders.
        assert.deepEqual(await readFile(join(rootOf(copyId), '_blobs', shared.id)), png);
        assert.deepEqual(await readFile(join(rootOf(copyId), '_blobs', legacy.id)), svg);
        assert.deepEqual(copyStore.list().assets.map((a) => a.id).sort(), store.list().assets.map((a) => a.id).sort());
        // No claim travels: the copy's owner holds every asset, and the source's uploaders cannot delete one as their own.
        for (const id of [shared.id, legacy.id]) {
          const meta = copyStore.meta(id)!;
          assert.deepEqual(blobClaims(meta), [], `${type} ${id}`);
          assert.equal('uploaders' in meta || 'uploader' in meta, false);
          const before = JSON.parse(sourceRecords.get(id)!);
          assert.equal(meta.contentType, before.contentType);
          assert.equal(meta.sizeBytes, before.sizeBytes);
          assert.equal(meta.createdAt, before.createdAt);
        }
        assert.throws(() => copyStore.delete(shared.id, 'user-a'), /Only whoever uploaded/);
        assert.throws(() => copyStore.delete(legacy.id, 'user-c'), /Only whoever uploaded/);
        // A record with no claim, and one the assets capability cannot read, are copied byte for byte.
        assert.equal(await readFile(join(rootOf(copyId), '_blobs', `${unclaimedId}.json`), 'utf8'), sourceRecords.get(unclaimedId));
        assert.equal(await readFile(join(rootOf(copyId), '_blobs', `${brokenId}.json`), 'utf8'), sourceRecords.get(brokenId));
        // The source keeps its claims.
        assert.deepEqual(blobClaims(store.meta(shared.id)!), ['user-a', 'user-b']);
        assert.deepEqual(blobClaims(store.meta(legacy.id)!), ['user-c']);
        for (const [id, text] of sourceRecords) assert.equal(await readFile(join(rootOf(source.id), '_blobs', `${id}.json`), 'utf8'), text);
        // A retry of the same request is the same copy.
        const retried = await host.tool(adaToken, 'Artifact', { action: 'copy', url: `open-artifacts://artifact/${source.id}`, copy_key: `assets-${type}-1` });
        assert.equal(retried.reused, true);
        assert.equal(retried.url, copied.url);
      }
    } finally {
      delete host.services.copyPage;
      delete host.services.removeArtifact;
    }
  });

  it('manages owned artifacts through hosted MCP without copying or changing their identity', async () => {
    const row = await host.artifact(ada, undefined, { title: 'Management fixture' });
    const url = `open-artifacts://artifact/${row.id}`;
    const folder = await host.catalog.createFolder({ name: 'Management destination', createdBy: ada.id });
    const shared = await host.catalog.createFolder({ name: 'Management shared', createdBy: ada.id });
    await host.catalog.upsertFolderGrant({ folderId: shared.id, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    assert.equal((await host.tool(adaToken, 'Artifact', { action: 'rename', url, title: 'Renamed fixture' })).title, 'Renamed fixture');
    assert.equal((await host.tool(adaToken, 'Artifact', { action: 'pin', url })).pinned, true);
    assert.ok((await host.catalog.pinnedBy(ada.id)).has(row.id));
    assert.equal((await host.tool(adaToken, 'Artifact', { action: 'unpin', url })).pinned, false);
    assert.ok(!(await host.catalog.pinnedBy(ada.id)).has(row.id));
    const moved = await host.tool(adaToken, 'Artifact', { action: 'move', url, from_folder: 'top', library_folder: folder.id });
    assert.equal(moved.library_folder, folder.id, JSON.stringify(moved));
    assert.equal(moved.url, url);
    const stale = await host.tool(adaToken, 'Artifact', { action: 'move', url, from_folder: 'top', library_folder: folder.id });
    assert.equal((stale.error as { code: string }).code, 'moved_elsewhere');
    const denied = await host.tool(adaToken, 'Artifact', { action: 'move', url, from_folder: folder.id, library_folder: shared.id });
    assert.equal((denied.error as { code: string }).code, 'not_granted');
    assert.equal(await host.catalog.artifactFolderId(row.id), folder.id);
    await host.tool(adaToken, 'Artifact', { action: 'delete', url });
    const trash = await host.tool(adaToken, 'Artifact', { action: 'list', trashed: true, query: 'Renamed fixture' });
    assert.ok((trash.artifacts as Array<{ url: string }>).some((item) => item.url === url));
    assert.equal((await host.tool(boToken, 'Artifact', { action: 'restore', url })).error && true, true);
    const restored = await host.tool(adaToken, 'Artifact', { action: 'restore', url });
    assert.equal(restored.restored, true, JSON.stringify(restored));
    assert.equal(restored.library_folder, folder.id);
    assert.equal((await host.catalog.getArtifact(row.id))?.trashedAt, null);
    const back = await host.tool(adaToken, 'Artifact', { action: 'move', url, from_folder: folder.id, library_folder: 'top' });
    assert.equal(back.library_folder, null);
    assert.equal(await host.catalog.artifactFolderId(row.id), null);
  });

  it('manages private folders over MCP, requires current revisions, and refuses deleting contents', async () => {
    const make = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', name: 'MCP folder fixture' });
    assert.ok(!make.error, JSON.stringify(make));
    const parent = make.folder as { id: string; etag: string };
    const nested = await host.tool(adaToken, 'ArtifactFolders', { action: 'create', parent_id: parent.id, name: 'Child fixture' });
    assert.ok(!nested.error, JSON.stringify(nested));
    const child = nested.folder as { id: string; etag: string };
    const hidden = await host.tool(boToken, 'ArtifactFolders', { action: 'read', folder_id: child.id });
    assert.equal((hidden.error as { code: string }).code, 'not_found');
    const read = await host.tool(adaToken, 'ArtifactFolders', { action: 'read', folder_id: parent.id });
    assert.ok((read.folders as Array<{ id: string }>).some((row) => row.id === child.id));
    assert.ok((await host.tool(adaToken, 'ArtifactFolders', { action: 'delete', folder_id: parent.id, etag: parent.etag })).error);
    const rename = await host.tool(adaToken, 'ArtifactFolders', { action: 'rename', folder_id: child.id, etag: child.etag, name: 'Renamed child' });
    const renamed = rename.folder as { id: string; etag: string; name: string };
    assert.equal(renamed.name, 'Renamed child');
    assert.equal((await host.tool(adaToken, 'ArtifactFolders', { action: 'rename', folder_id: child.id, etag: child.etag, name: 'Stale' })).error && true, true);
    const move = await host.tool(adaToken, 'ArtifactFolders', { action: 'move', folder_id: child.id, etag: renamed.etag, from_folder: parent.id, parent_id: 'top' });
    assert.ok(!move.error, JSON.stringify(move));
    const moved = move.folder as { id: string; etag: string; parentId: string | null };
    assert.equal(moved.parentId, null);
    assert.equal((await host.tool(adaToken, 'ArtifactFolders', { action: 'pin', folder_id: child.id })).error, undefined);
    assert.ok((await host.catalog.folderPinsOf(ada.id)).has(child.id));
    const deleted = await host.tool(adaToken, 'ArtifactFolders', { action: 'delete', folder_id: child.id, etag: moved.etag });
    assert.equal(deleted.deleted, child.id, JSON.stringify(deleted));
    assert.equal(await host.catalog.getFolder(child.id), undefined);
  });

  it('keeps a read-only token from writing and creating', async () => {
    const { user: cy, cookie } = await host.person('Cy');
    const readOnly = (await host.connect(cookie, { scope: 'artifacts.read' })).access_token;
    const create = await host.tool(readOnly, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'X' });
    assert.equal((create.error as { code: string }).code, 'not_granted');
    const list = await host.tool(readOnly, 'Artifact', { action: 'list' });
    assert.ok(Array.isArray(list.artifacts));
    const comments = await host.tool(readOnly, 'ArtifactComments', { action: 'wait' });
    assert.equal((comments.error as { code: string }).code, 'not_granted');
    const row = await host.artifact(cy);
    const write = await host.tool(readOnly, 'Artifact', { action: 'publish', url: `open-artifacts://artifact/${row.id}`, files: { 'a.txt': 'a' } });
    assert.equal((write.error as { code: string }).code, 'not_granted');
  });

  it('runs the type\'s actions with the right floors, and refuses reserved and refused ones', async () => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    const check = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'check' });
    assert.equal(check.problems, 0);
    const bad = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'tidy', args: { gap: 'wide' } });
    assert.equal((bad.error as { code: string }).code, 'invalid_argument');
    const extra = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'tidy', args: { other: 1 } });
    assert.equal((extra.error as { code: string }).code, 'invalid_argument');
    const reserved = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'open-artifacts.db.write' });
    assert.equal((reserved.error as { code: string }).code, 'invalid_argument');
    const upload = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'upload', args: { file: '/etc/passwd' } });
    assert.equal((upload.error as { code: string }).code, 'unsupported');
    assert.match(String((upload.error as { fix?: string }).fix), /never call the local upload action/);
    assert.match(String((upload.error as { fix?: string }).fix), /authenticated editor upload/);
    const asAsset = await host.tool(adaToken, 'Artifact', { action: 'publish', url, file_path: '/tmp/hero.png', asset: true });
    assert.equal((asAsset.error as { code: string }).code, 'invalid_argument');
    assert.match(String((asAsset.error as { fix?: string }).fix), /encoding: "base64"/);
    const unknown = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'nope' });
    assert.equal((unknown.error as { code: string }).code, 'unknown_action');
    await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role: 'viewer', createdBy: ada.id });
    const viewerRead = await host.tool(boToken, 'Artifact', { action: 'call', url, name: 'check' });
    assert.equal(viewerRead.problems, 0);
    const viewerWrite = await host.tool(boToken, 'Artifact', { action: 'call', url, name: 'tidy', args: {} });
    assert.equal((viewerWrite.error as { code: string }).code, 'not_granted');
  });

  it('hands out a short-lived read-only page address for snapshot, as a viewer, audited', async () => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    // Listed with the type's actions, and named in the instructions.
    const read = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    const listed = (read.actions as Array<{ name: string; effect: string }>).filter((a) => a.name === 'snapshot');
    assert.deepEqual(listed.map((a) => a.effect), ['read']);
    assert.match(REMOTE_NOTE, /name: "snapshot"/);
    assert.match(REMOTE_NOTE, /5 minutes/);

    const snap = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'snapshot', args: { width: 800, height: 600 } });
    assert.ok(!snap.error, JSON.stringify(snap));
    // No picture here: the type instructions promise image, outline and problems only on a computer (#122).
    for (const key of ['image', 'outline', 'problems']) assert.equal(key in snap, false, key);
    assert.equal(snap.read_only, true);
    assert.equal(snap.width, 800);
    assert.equal(snap.height, 600);
    assert.equal(snap.expires_in, 300);
    assert.equal(snap.expires_at, '2026-06-01T00:05:00.000Z');
    assert.match(String(snap.next), /browser tool/);
    assert.match(String(snap.next), /name: "check"/);
    const page = new URL(String(snap.page_url));
    assert.equal(page.origin, contentOriginOf(host.config, row.id));
    const [, type, token] = page.pathname.split('/');
    assert.equal(type, 'whiteboard');
    const claims = await verifyPageToken(token!, host.config.signingKeys);
    assert.equal(claims?.s, 1);
    assert.equal(claims?.r, 'viewer', 'the owner\'s agent too gets a viewer page');
    assert.equal(claims?.a, row.id);
    assert.equal(claims?.k, 'agent');
    assert.equal(claims!.exp - Math.floor(new Date('2026-06-01T00:00:00.000Z').getTime() / 1000), 300);
    const audit = (await host.catalog.listAudit({ artifactId: row.id })).find((a) => a.action === 'mcp.snapshot_link');
    assert.equal(audit?.actorKind, 'agent');
    assert.equal((audit?.detail as { expiresAt?: string }).expiresAt, '2026-06-01T00:05:00.000Z');
    // Defaults, and sizes out of range.
    const plain = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'snapshot' });
    assert.deepEqual([plain.width, plain.height], [1440, 900]);
    for (const args of [{ width: 100 }, { height: 5000 }, { width: 'wide' }, { tab: 'x' }]) {
      const bad = await host.tool(adaToken, 'Artifact', { action: 'call', url, name: 'snapshot', args });
      assert.equal((bad.error as { code: string }).code, 'invalid_argument', JSON.stringify(args));
    }
    // A viewer may; someone it is not shared with may not, and a token without artifacts.read may not.
    const mine = await host.artifact(bo);
    const hidden = await host.tool(adaToken, 'Artifact', { action: 'call', url: `open-artifacts://artifact/${mine.id}`, name: 'snapshot' });
    assert.equal((hidden.error as { code: string }).code, 'not_found');
    await host.catalog.upsertGrant({ artifactId: mine.id, subjectKind: 'user', subject: ada.id, role: 'viewer', createdBy: bo.id });
    const shared = await host.tool(adaToken, 'Artifact', { action: 'call', url: `open-artifacts://artifact/${mine.id}`, name: 'snapshot' });
    assert.ok(!shared.error, JSON.stringify(shared));
    // One artboard of a design is drawn by its owner's or an editor's open page, from what that page holds: a
    // viewer's agent is refused before any page is asked.
    const canvas = await host.artifact(bo, {}, { type: 'design' });
    await host.catalog.upsertGrant({ artifactId: canvas.id, subjectKind: 'user', subject: ada.id, role: 'viewer', createdBy: bo.id });
    const peeked = await host.tool(adaToken, 'Artifact', { action: 'call', url: `open-artifacts://artifact/${canvas.id}`, name: 'snapshot', args: { board: 'Main' } });
    assert.equal((peeked.error as { code: string }).code, 'not_granted', JSON.stringify(peeked));
    assert.match((peeked.error as { message: string }).message, /owner and editors only/);
    const { user: dee, cookie } = await host.person('Dee');
    await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: dee.id, role: 'editor', createdBy: ada.id });
    const commentsOnly = (await host.connect(cookie, { scope: 'comments' })).access_token;
    const scoped = await host.tool(commentsOnly, 'Artifact', { action: 'call', url, name: 'snapshot' });
    assert.equal((scoped.error as { code: string }).code, 'not_granted', 'a token without artifacts.read gets no page');
  });

  it('hands out a page artifact\'s snapshot address to its owner and editors alone, with no check to run instead', async () => {
    const { types } = host.services;
    const get = types.get;
    // The built-in page type as a site lists it: `info` and nothing else.
    types.get = (id) => (id === 'page' ? { id: 'page', title: 'Page', description: 'A free page.', intents: [], exports: [], uses: [], store: 'db', comments: true, openEarly: false, actions: [{ name: 'info', title: 'What the page has', effect: 'read' }] } : get(id));
    try {
      const row = await host.artifact(ada, { 'index.html': '<!doctype html><title>Poll</title>' }, { type: 'page', title: 'Poll' });
      const url = `open-artifacts://artifact/${row.id}`;
      const read = await host.tool(adaToken, 'Artifact', { action: 'read', url });
      assert.match((read.actions as Array<{ name: string; title: string }>).find((a) => a.name === 'snapshot')!.title, /owner and editors only/);
      const snapshot = (token: string, args?: Record<string, unknown>): Promise<Record<string, unknown>> => host.tool(token, 'Artifact', { action: 'call', url, name: 'snapshot', ...(args ? { args } : {}) });
      const snap = await snapshot(adaToken, { width: 400, height: 900, scheme: 'dark' });
      assert.ok(!snap.error, JSON.stringify(snap));
      const [, type, token] = new URL(String(snap.page_url)).pathname.split('/');
      assert.equal(type, 'page');
      const claims = await verifyPageToken(token!, host.config.signingKeys);
      assert.deepEqual([claims?.s, claims?.r, claims?.k, claims?.a], [1, 'viewer', 'agent', row.id]);
      assert.equal(snap.expires_in, 300);
      assert.equal(snap.scheme, 'dark', 'the scheme comes back as what to open it with');
      assert.match(String(snap.next), /prefers-color-scheme dark/);
      assert.match(String(snap.next), /anonymous viewer/);
      assert.doesNotMatch(String(snap.next), /"check"/, 'a page has no check');
      assert.match(String(snap.next), /did not look at it/);
      assert.match(String(snap.shows), /every write it tries is refused/);
      assert.equal(((await snapshot(adaToken, { scheme: 'sepia' })).error as { code: string }).code, 'invalid_argument');
      for (const role of ['viewer', 'commenter'] as const) {
        await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role, createdBy: ada.id });
        const refused = await snapshot(boToken);
        assert.equal((refused.error as { code: string }).code, 'not_granted', role);
        assert.equal('page_url' in refused, false);
      }
      await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
      assert.ok((await snapshot(boToken)).page_url, 'an editor may');
    } finally {
      types.get = get;
    }
  });

  it('captures a design artboard snapshot for the owner and editors alone, refusing viewers and commenters', async () => {
    const { types, action } = host.services;
    const get = types.get;
    types.get = (id) => (id === 'design' ? { id: 'design', title: 'Design', description: 'A design.', intents: [], exports: [], uses: [], store: null, comments: true, openEarly: false, actions: [{ name: 'check', title: 'Check', effect: 'read' }] } : get(id));
    const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    host.services.action = async (id, name, args) => {
      if (name === 'snapshot') {
        calls.push({ id, name, args });
        return { image: { type: 'image/png', data: png }, board: String(args.board), width: 300, height: 200, bytes: 4, drawn_by: 'page' };
      }
      return action(id, name, args);
    };
    try {
      const row = await host.artifact(ada, { 'project/canvas.json': JSON.stringify({ v: 3, boards: { 'Main.dc.html': { x: 0, y: 0, w: 300, h: 200 } }, order: ['Main.dc.html'] }) }, { type: 'design', title: 'Mockup' });
      const url = `open-artifacts://artifact/${row.id}`;
      const read = await host.tool(adaToken, 'Artifact', { action: 'read', url });
      assert.match((read.actions as Array<{ name: string; title: string }>).find((a) => a.name === 'snapshot')!.title, /owner and editors only/);
      assert.match(REMOTE_NOTE, /owner and editors only.*args\.board/);
      const shot = (token: string, args: Record<string, unknown> = { board: 'Main.dc.html' }): Promise<Record<string, unknown>> =>
        host.tool(token, 'Artifact', { action: 'call', url, name: 'snapshot', args });

      for (const role of ['viewer', 'commenter'] as const) {
        await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role, createdBy: ada.id });
        const refused = await shot(boToken);
        assert.equal((refused.error as { code: string }).code, 'not_granted', role);
        assert.equal('image' in refused, false, role);
      }
      assert.equal(calls.length, 0, 'viewers and commenters must not reach the type server');
      assert.equal((await host.catalog.listAudit({ artifactId: row.id })).some((a) => a.action === 'mcp.snapshot_board'), false);

      const ownerShot = await shot(adaToken);
      assert.equal(ownerShot.drawn_by, 'page');
      assert.equal(calls.length, 1);
      await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
      const editorShot = await shot(boToken);
      assert.equal(editorShot.drawn_by, 'page');
      assert.equal(calls.length, 2);
      assert.equal((await host.catalog.listAudit({ artifactId: row.id })).filter((a) => a.action === 'mcp.snapshot_board').length, 2);
    } finally {
      host.services.action = action;
      types.get = get;
    }
  });

  it('opens as a view_url, shows a card, reports sharing read-only, and has no adopt', async () => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    const open = await host.tool(adaToken, 'Artifact', { action: 'open', url, panel: 'share' });
    assert.match(String(open.view_url), new RegExp(`/a/${row.id}\\?`));
    const { body } = await host.rpc(adaToken, 'tools/call', { name: 'ShowArtifact', arguments: { url } });
    assert.equal(((body.result as { structuredContent: { view_url: string } }).structuredContent).view_url, `https://app.example/a/${row.id}`);
    const share = await host.tool(adaToken, 'Artifact', { action: 'share', url });
    assert.equal(share.your_role, 'owner');
    assert.ok(Array.isArray(share.people));
    const change = await host.tool(adaToken, 'Artifact', { action: 'share', url, links: 'on' });
    assert.equal((change.error as { code: string }).code, 'not_granted');
    const adopt = await host.tool(adaToken, 'Artifact', { action: 'adopt', root: '/tmp/x' });
    assert.equal((adopt.error as { code: string }).code, 'unsupported');
  });

  it('an editor’s agent writes no Dev panel note, by the data tool or as a file; the owner’s agent does', async () => {
    const row = await host.artifact(ada, {}, { type: 'data', title: 'Notes' });
    await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bo.id, role: 'editor', createdBy: ada.id });
    const url = `open-artifacts://artifact/${row.id}`;
    const data = { text: 'Forged', status: 'fixed' };
    for (const [tool, args] of [
      ['ArtifactData', { action: 'set', url, path: 'dev_notes/a', data }],
      ['ArtifactData', { action: 'set', url, collection: '/dev_notes', doc_id: 'a', data }],
      ['ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: 'x/y', data }, { op: 'set', collection: 'dev_notes', doc_id: 'a', data }] }],
      ['ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: ['dev_notes/a'], data }] }],
      ['Artifact', { action: 'publish', url, files: { 'db/dev_notes/a.json': JSON.stringify(data) } }],
      ['Artifact', { action: 'publish', url, files: { 'DB/Dev_Notes/a.json': JSON.stringify(data) } }],
    ] as const) {
      const result = await host.tool(boToken, tool, args as Record<string, unknown>);
      assert.match(JSON.stringify(result.error), /only the owner's agent/, JSON.stringify(args));
    }
    assert.ok(!host.actions.some((a) => a.id === row.id && a.name === 'open-artifacts.db.write'), 'nothing was written');
    assert.ok(!(await host.tool(boToken, 'ArtifactData', { action: 'set', url, path: 'x/y', data })).error, 'an editor still writes elsewhere');
    assert.ok(!(await host.tool(adaToken, 'ArtifactData', { action: 'set', url, path: 'dev_notes/a', data })).error);
  });

  it('reads and writes data through the reserved actions, only on a db type', async () => {
    const row = await host.artifact(ada, {}, { type: 'data', title: 'Dash' });
    const url = `open-artifacts://artifact/${row.id}`;
    const set = await host.tool(adaToken, 'ArtifactData', { action: 'set', url, collection: 'dash', doc_id: 'meta', data: { title: 'Dash' } });
    assert.ok(!set.error, JSON.stringify(set));
    const write = host.actions.find((a) => a.name === 'open-artifacts.db.write' && a.id === row.id)!;
    assert.equal(write.args.require_if_match, true);
    const got = await host.tool(adaToken, 'ArtifactData', { action: 'get', url, path: 'dash/meta' });
    assert.deepEqual(got.data, { title: 'Dash' });
    const board = await host.artifact(ada);
    const none = await host.tool(adaToken, 'ArtifactData', { action: 'get', url: `open-artifacts://artifact/${board.id}`, path: 'x' });
    assert.equal((none.error as { code: string }).code, 'unsupported');
    const outFile = await host.tool(adaToken, 'ArtifactData', { action: 'list', url, out_file: '/tmp/x.json' });
    assert.equal((outFile.error as { code: string }).code, 'unsupported');
  });

  it('reads and answers comments, refusing a duplicate reply', async () => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    host.threads.set(row.id, [{ id: 'th1', agent: true, status: 'open', messages: [{ from: 'Ada', text: 'Make it blue', at: '2026-06-01T00:00:00.000Z' }] }]);
    const read = await host.tool(adaToken, 'ArtifactComments', { action: 'read', url });
    assert.equal((read.threads as unknown[]).length, 1);
    const reply = await host.tool(adaToken, 'ArtifactComments', { action: 'reply', url, thread_id: 'th1', text: 'Done.' });
    assert.equal(reply.replied, true);
    const dup = await host.tool(adaToken, 'ArtifactComments', { action: 'reply', url, thread_id: 'th1', text: 'Done.' });
    assert.equal((dup.error as { code: string }).code, 'duplicate');
    const resolved = await host.tool(adaToken, 'ArtifactComments', { action: 'resolve', url, thread_id: 'th1' });
    assert.equal(resolved.changed, true);
  });

  it('checks the selected thread before dispatching a comment write', async () => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    host.threads.set(row.id, [
      { id: 'topic-sent', agent: true, status: 'resolved', messages: [{ from: 'agent', text: 'Done.', at: '2026-06-01T00:00:00Z' }] },
      { id: 'topic-team', status: 'open', messages: [] },
    ]);
    const call = (action: string, thread_id: string, extra = {}) =>
      host.tool(adaToken, 'ArtifactComments', { url, action, thread_id, ...extra });
    const writes = () => host.actions.filter((a) => a.id === row.id && ['open-artifacts.comments.reply', 'open-artifacts.comments.resolve'].includes(a.name));

    const read = await call('read', 'topic-s');
    assert.deepEqual(read.threads, host.threads.get(row.id)!.slice(0, 1));
    assert.equal((await call('reply', 'topic-t', { text: 'Thanks', acknowledge_duplicate: true })).replied, false);
    for (const action of ['resolve', 'reopen']) assert.equal((await call(action, 'topic-t')).changed, false);
    assert.partialDeepStrictEqual(await call('reply', 'topic-s', { text: 'Done.' }), { error: { code: 'duplicate' } });
    assert.partialDeepStrictEqual(await call('resolve', 'topic'), { error: { code: 'invalid_argument' } });
    assert.partialDeepStrictEqual(await call('resolve', 'absent'), { error: { code: 'not_found' } });
    assert.equal(writes().length, 0);

    assert.equal((await call('reply', 'topic-s', { text: 'Done.', acknowledge_duplicate: true })).replied, true);
    assert.equal((await call('reopen', 'topic-s')).changed, true);
    assert.deepEqual(writes().map((a) => a.args.thread_id), ['topic-sent', 'topic-sent']);
  });

  it('uses listed threads from types without delivery tracking and refuses an unverifiable thread', async (t) => {
    const row = await host.artifact(ada);
    const url = `open-artifacts://artifact/${row.id}`;
    const thread = { id: 'legacy-thread', status: 'open' as const, messages: [] };
    host.threads.set(row.id, [thread]);
    const action = host.services.action.bind(host.services);
    const listing = t.mock.method(host.services, 'action', async (id: string, name: string, args: Record<string, unknown>) =>
      name === 'open-artifacts.comments.read' ? { threads: [thread] } : action(id, name, args));
    const resolve = () => host.tool(adaToken, 'ArtifactComments', { url, action: 'resolve', thread_id: thread.id });
    assert.equal((await resolve()).changed, true);
    listing.mock.mockImplementation(async (id: string, name: string, args: Record<string, unknown>) =>
      name === 'open-artifacts.comments.read' ? { sent_tracked: true } : action(id, name, args));
    assert.partialDeepStrictEqual(await resolve(), { error: { code: 'not_found' } });
    assert.equal(host.actions.filter((a) => a.id === row.id && a.name === 'open-artifacts.comments.resolve').length, 1);
  });

  it('discovers type action metadata without reading the skill or consuming feedback', async (t) => {
    const input = { action: 'read', type_url: 'open-artifacts://type/whiteboard' };
    const full = await host.tool(adaToken, 'Artifact', input);
    assert.equal(full.error, undefined);
    assert.match(String(full.instructions), /never call the local upload action/);
    const row = await host.artifact(ada);
    const url = 'open-artifacts://artifact/' + row.id;
    const wake = await host.catalog.appendOutbox({ artifactId: row.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: 'discover-wake', text: 'Still waiting' }] } });
    const skills = t.mock.method(host.services.types, 'skill');
    const meta = await host.tool(adaToken, 'Artifact', { ...input, detail: 'actions' });
    assert.equal(meta.error, undefined, JSON.stringify(meta.error));
    assert.equal(skills.mock.callCount(), 0);
    assert.equal(Object.hasOwn(meta, 'instructions'), false);
    assert.equal(meta.messages, undefined);
    assert.deepEqual(meta.actions, full.actions);
    assert.deepEqual({ ...meta, instructions: full.instructions, next: full.next }, full);
    assert.match(String(meta.next), /not permission/);
    assert.ok((await host.catalog.listOutbox(ada.id)).some(r => r.id === wake.id));
    for (const invalid of [{ ...input, detail: 'bad' }, { ...input, detail: 'actions', path: 'reference/elements.md' }, { ...input, detail: 'actions', paths: [] }, { ...input, action: 'publish', detail: 'actions' }]) {
      assert.partialDeepStrictEqual(await host.tool(adaToken, 'Artifact', invalid), { error: { code: 'invalid_argument' } });
    }
    // Invalid arguments retain the ordinary call's feedback behavior; a user-supplied flag cannot bypass it.
    const invalid = await host.tool(adaToken, 'Artifact', { ...input, url, detail: 'actions' });
    assert.partialDeepStrictEqual(invalid, { error: { code: 'invalid_argument' } });
    assert.match((invalid.messages as string[]).join(' '), /Still waiting/);
    assert.ok(!(await host.catalog.listOutbox(ada.id)).some(r => r.id === wake.id));
  });

  it('hands a wake to one MCP caller once, and never to a Link that comes after', async () => {
    const row = await host.artifact(ada, undefined, { title: 'Wakeful' });
    const url = `open-artifacts://artifact/${row.id}`;
    const thread = { id: 'th9', status: 'open', messages: [{ from: 'Bo', text: 'Bigger title please', at: '2026-06-01T00:00:00.000Z' }] };
    const wake = await host.catalog.appendOutbox({ artifactId: row.id, toUser: ada.id, kind: 'wake', payload: { threads: [thread] } });
    const first = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    assert.equal((first.messages as string[]).length, 1);
    assert.match((first.messages as string[])[0]!, /Bigger title please/);
    assert.match((first.messages as string[])[0]!, /ArtifactComments \{action: "reply"/);
    const second = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    assert.equal(second.messages, undefined);
    // The Link's stream sends only unacknowledged rows: the taken wake is not among them.
    assert.ok(!(await host.catalog.listOutbox(ada.id)).some((r) => r.id === wake.id));

    // A wake the Link already sent is not taken by MCP.
    const linked = await host.catalog.appendOutbox({ artifactId: row.id, toUser: ada.id, kind: 'wake', payload: { threads: [thread] } });
    await host.catalog.markOutboxDelivered([linked.id]);
    const third = await host.tool(adaToken, 'Artifact', { action: 'read', url });
    assert.equal(third.messages, undefined);
    assert.equal(await new McpStore(host.catalog, () => new Date()).claimWake(linked.id, ada.id), false);
    await host.catalog.ackOutbox(ada.id, [linked.id]);
  });

  it('a Link stream and an MCP call racing for one wake: exactly one takes it, by the same atomic claim', async () => {
    const row = await host.artifact(ada, undefined, { title: 'Raced' });
    const store = new McpStore(host.catalog, () => new Date());
    for (let round = 0; round < 20; round++) {
      const wake = await host.catalog.appendOutbox({ artifactId: row.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: `r${round}`, text: 'hi' }] } });
      // Started in both orders: whichever UPDATE runs first wins, the other's condition is then false.
      const [link, mcp] = round % 2
        ? await Promise.all([host.catalog.claimOutbox(wake.id, ada.id, 'link'), store.claimWake(wake.id, ada.id)])
        : (await Promise.all([store.claimWake(wake.id, ada.id), host.catalog.claimOutbox(wake.id, ada.id, 'link')])).reverse();
      assert.equal(Number(link) + Number(mcp), 1, `round ${round}: link ${link}, mcp ${mcp}`);
      // A Link that took it may take it again (a reconnect), until it acknowledges; MCP never can after a Link.
      if (link) {
        assert.equal(await host.catalog.claimOutbox(wake.id, ada.id, 'link'), true);
        assert.equal(await store.claimWake(wake.id, ada.id), false);
        await host.catalog.ackOutbox(ada.id, [wake.id]);
        assert.equal(await host.catalog.claimOutbox(wake.id, ada.id, 'link'), false);
      } else {
        assert.equal(await host.catalog.claimOutbox(wake.id, ada.id, 'link'), false);
      }
    }
    // Someone else's row is nobody's to take here.
    const bo = await host.catalog.appendOutbox({ artifactId: row.id, toUser: 'someone-else', kind: 'wake', payload: {} });
    assert.equal(await host.catalog.claimOutbox(bo.id, ada.id, 'link'), false);
    assert.equal(await store.claimWake(bo.id, ada.id), false);
  });

  it('waits for a wake and times out at the cap', async () => {
    const row = await host.artifact(ada, undefined, { title: 'Waiting' });
    const pending = host.tool(adaToken, 'ArtifactComments', { action: 'wait' });
    setTimeout(() => {
      void host.catalog.appendOutbox({ artifactId: row.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: 'r1', text: 'Add a legend' }] } }).then(() => host.events.emit('outbox', { userId: ada.id }));
    }, 50);
    const woke = await pending;
    assert.match(String((woke.messages as string[])[0]), /Add a legend/);
    const quiet = await host.tool(adaToken, 'ArtifactComments', { action: 'wait' });
    assert.equal(quiet.timedOut, true);
    // Another person's wakes never reach this token.
    await host.catalog.appendOutbox({ artifactId: row.id, toUser: bo.id, kind: 'wake', payload: { requests: [{ id: 'r2', text: 'Not yours' }] } });
    const still = await host.tool(adaToken, 'ArtifactComments', { action: 'wait' });
    assert.equal(still.timedOut, true);
  });
});

test('a wait reads the outbox again every waitPollMs when no event says a wake came', async () => {
  const host = await makeMcpHost({ waitCapMs: 3000, waitPollMs: 100 });
  try {
    const a = await host.person('Ada');
    const token = (await host.connect(a.cookie)).access_token;
    const row = await host.artifact(a.user, undefined, { title: 'Polled' });
    const started = Date.now();
    const pending = host.tool(token, 'ArtifactComments', { action: 'wait' });
    // Queued elsewhere (another instance): no `outbox` event reaches this one.
    setTimeout(() => void host.catalog.appendOutbox({ artifactId: row.id, toUser: a.user.id, kind: 'wake', payload: { requests: [{ id: 'r1', text: 'Polled in' }] } }), 50);
    const woke = await pending;
    assert.match(String((woke.messages as string[])[0]), /Polled in/);
    assert.ok(Date.now() - started < 1500, `found after ${Date.now() - started} ms: the 100 ms poll, not the 2 s default`);
  } finally {
    await host.close();
  }
});

test('OA_TEST_SNAPSHOT_TTL_SECONDS only shortens a snapshot address, within 1 to 300 seconds', async () => {
  const config = parseConfig({ OA_APP_ORIGIN: 'https://app.example', OA_SIGNING_KEYS: 's'.repeat(40) });
  assert.equal(parseMcpConfig({}, config).snapshotTtlSeconds, undefined);
  assert.equal(parseMcpConfig({ OA_TEST_SNAPSHOT_TTL_SECONDS: '2' }, config).snapshotTtlSeconds, 2);
  for (const bad of ['0', '301', 'soon', '1.5']) assert.throws(() => parseMcpConfig({ OA_TEST_SNAPSHOT_TTL_SECONDS: bad }, config), /OA_TEST_SNAPSHOT_TTL_SECONDS/, bad);
  const host = await makeMcpHost({ env: { OA_TEST_SNAPSHOT_TTL_SECONDS: '2' } });
  try {
    const { user, cookie } = await host.person('Ada');
    const token = (await host.connect(cookie)).access_token;
    const row = await host.artifact(user);
    const snap = await host.tool(token, 'Artifact', { action: 'call', url: `open-artifacts://artifact/${row.id}`, name: 'snapshot' });
    assert.equal(snap.expires_in, 2);
    assert.equal(snap.expires_at, '2026-06-01T00:00:02.000Z');
  } finally {
    await host.close();
  }
});
