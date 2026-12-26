/**
 * The editor's `sample` routes (`_api/sample*`, `src/sample.ts`): the owner's call relayed to the daemon's Type API as
 * `runtime: 'editor'` with no images, streamed back line by line; the tool round, the limits (no images member) and
 * the grant state; the request closing cancels the daemon's call; a viewer who is not the owner, and a server whose
 * daemon serves no sample, get none (and `stores.sample` says so).
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { OpenArtifactsError, type TypeApiSampleRequest } from '@openartifactsai/protocol';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';

const utf8 = new TextEncoder();
const line = (event: unknown): Uint8Array => utf8.encode(`${JSON.stringify(event)}\n`);

describe('the editor’s sample routes', () => {
  let dir: string;
  let assets: string;
  let server: TypeServer;
  let readOnly = false;
  const started: TypeApiSampleRequest[] = [];
  const tools: unknown[] = [];
  let aborted: AbortSignal | null = null;
  /** What the next `sampleStream` does. */
  let next: 'answer' | 'hang' | 'old' = 'answer';
  let state: string = 'granted';
  let limitsError: Error | undefined;

  const daemon = {
    artifact: async () => ({ read_only: readOnly }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
    async sampleStream(request: TypeApiSampleRequest, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
      started.push(request);
      if (next === 'old') throw new OpenArtifactsError('not_found', 'No such route.');
      aborted = signal;
      const hang = next === 'hang';
      return (async function* () {
        yield line({ t: 'start', sample: 'smp_1' });
        yield line({ t: 'delta', text: 'Hel' });
        if (hang) {
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
          return;
        }
        yield line({ t: 'delta', text: 'lo' });
        yield line({ t: 'done', text: 'Hello', truncated: false, modelTierApplied: 'default' });
      })();
    },
    sampleTool: async (body: unknown) => (tools.push(body), { ok: true }),
    sampleLimits: async () => {
      if (limitsError) throw limitsError;
      return { maxPromptBytes: 100, images: { maxCount: 4 }, tools: { maxCount: 16 }, modelTiers: ['default', 'quick'] };
    },
    sampleState: async () => ({ state }),
  } as unknown as TypeApiLike;

  const post = (page: string, route: string, body: unknown): Promise<Response> =>
    fetch(new URL(route, page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const lines = async (res: Response): Promise<Record<string, unknown>[]> =>
    (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const stores = async (page: string): Promise<Record<string, unknown>> => ((await (await fetch(new URL('_api/session', page))).json()) as { stores: Record<string, unknown> }).stores;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-sample-routes-'));
    assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'sheets'), { recursive: true });
    await writeFile(join(assets, 'editors', 'sheets', 'index.html'), '<!doctype html><title>sheets</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads'), daemon });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('streams the owner’s call, relayed as the editor’s, with no images', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    assert.equal((await stores(opened.url)).sample, true);
    const res = await post(opened.url, '_api/sample', { client: 'page-a', input: 'Say hello', modelTier: 'quick', options: { maxTokens: 50 } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /ndjson/);
    const events = await lines(res);
    assert.deepEqual(
      events.map((e) => e.t),
      ['start', 'delta', 'delta', 'done'],
    );
    assert.equal(events.at(-1)!.text, 'Hello');
    const request = started.at(-1)!;
    assert.equal(request.id, 'art_sample1');
    assert.equal(request.view, 'page-a');
    assert.equal(request.runtime, 'editor');
    assert.equal(request.images, false);
    assert.equal(request.input, 'Say hello');
    assert.equal(request.modelTier, 'quick');
  });

  it('refuses a bad call as one error line, before the daemon hears of it', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    const count = started.length;
    const noClient = await lines(await post(opened.url, '_api/sample', { input: 'x' }));
    assert.deepEqual([noClient.length, noClient[0]!.t, noClient[0]!.code], [1, 'error', 'invalid_request']);
    const empty = await lines(await post(opened.url, '_api/sample', { client: 'page-a', input: '' }));
    assert.equal(empty[0]!.code, 'invalid_request');
    assert.equal(started.length, count);
  });

  it('returns stable feedback for an unexpected limits failure', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    limitsError = new Error('Test transport failure');
    try {
      const response = await fetch(new URL('_api/sample/limits?client=page-a', opened.url));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { error: { code: 'upstream_error', message: 'The sample service could not complete the request.' } });
    } finally {
      limitsError = undefined;
    }
  });

  it('the tool round, the limits (no images member) and the grant state', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    const tool = await post(opened.url, '_api/sample/tool', { sample: 'smp_1', round: 1, results: [{ id: 'c1', content: 'a,b' }] });
    assert.deepEqual(await tool.json(), { ok: true });
    assert.deepEqual(tools.at(-1), { id: 'art_sample1', sample: 'smp_1', round: 1, results: [{ id: 'c1', content: 'a,b' }] });
    const limits = (await (await fetch(new URL('_api/sample/limits?client=page-a', opened.url))).json()) as Record<string, unknown>;
    assert.deepEqual(limits, { maxPromptBytes: 100, tools: { maxCount: 16 }, modelTiers: ['default', 'quick'] });
    const badClient = (await (await fetch(new URL('_api/sample/limits?client=a%20b', opened.url))).json()) as { error: { code: string } };
    assert.equal(badClient.error.code, 'invalid_request');
    for (const [daemonSays, pageSees] of [
      ['granted', 'granted'],
      ['denied', 'denied'],
      ['none', 'none'],
      ['strange', 'none'],
    ]) {
      state = daemonSays!;
      assert.deepEqual(await (await fetch(new URL('_api/sample/state', opened.url))).json(), { state: pageSees });
    }
  });

  it('the page going away cancels the daemon’s call', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    next = 'hang';
    aborted = null;
    const controller = new AbortController();
    const res = await fetch(new URL('_api/sample', opened.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client: 'page-a', input: 'Long' }),
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    const deadline = Date.now() + 3000;
    while (!(aborted as AbortSignal | null)?.aborted && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    assert.equal((aborted as AbortSignal | null)?.aborted, true);
    next = 'answer';
  });

  it('a daemon without the route: capability_removed', async () => {
    const opened = await server.open({ id: 'art_sample1', root: join(dir, 'Book'), type: 'sheets', title: 'Book' });
    next = 'old';
    const events = await lines(await post(opened.url, '_api/sample', { client: 'page-a', input: 'x' }));
    next = 'answer';
    assert.deepEqual([events.length, events[0]!.t, events[0]!.code], [1, 'error', 'capability_removed']);
  });

  it('only the owner: a page served as a viewer’s gets no sample', async () => {
    readOnly = true;
    try {
      const opened = await server.open({ id: 'art_sample2', root: join(dir, 'Viewer'), type: 'sheets', title: 'Viewer' });
      assert.equal((await stores(opened.url)).sample, undefined);
      const count = started.length;
      const refused = await post(opened.url, '_api/sample', { client: 'page-a', input: 'x' });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
      assert.equal((await fetch(new URL('_api/sample/state', opened.url))).status, 403);
      assert.equal(started.length, count);
    } finally {
      readOnly = false;
    }
  });

  it('a daemon that serves no sample (or none at all): no sample store, the route is not found', async () => {
    const plain = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads2') });
    await plain.listen();
    try {
      const opened = await plain.open({ root: join(dir, 'Plain'), type: 'sheets', title: 'Plain' });
      assert.equal((await stores(opened.url)).sample, undefined);
      assert.equal((await post(opened.url, '_api/sample', { client: 'page-a', input: 'x' })).status, 404);
    } finally {
      await plain.stop();
    }
  });
});
