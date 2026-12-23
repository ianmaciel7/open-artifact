/**
 * client/imports.ts, the module behind `/_/openartifacts:<name>` and `/_/openartifacts:use`, against a fake injected
 * runtime (`globalThis.openArtifacts`). `sample` is itself a function (`await sample(prompt)`), so its reference must
 * stay callable: before the handshake, after it, and when the grant arrives late. Every other reference stays an
 * object. Each test imports a fresh copy of the module, since it keeps one reference per name.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

type Imports = typeof import('../src/frame/client/imports.ts');
type Calls = unknown[][];

let copy = 0;
const fresh = (): Promise<Imports> => import(`../src/frame/client/imports.ts?copy=${++copy}`) as Promise<Imports>;

/** A `sample` like the runtime's: a frozen function with `json` and `limits` on it. */
function fakeSample(calls: Calls): object {
  return Object.freeze(Object.assign(async (...args: unknown[]) => (calls.push(['call', ...args]), { text: 'reply' }), {
    json: async (...args: unknown[]) => (calls.push(['json', ...args]), { ok: true }),
    limits: async () => ({ maxTokens: 1 }),
  }));
}

/**
 * The injected runtime: `initial` are the namespaces it exposes as own properties (this page's initial grants);
 * `use(name)` answers `grants[name]` (or null) once `release()` is called.
 */
function install(initial: Record<string, unknown>, grants: Record<string, unknown>): { release(): void } {
  let release!: () => void;
  const handshake = new Promise<void>((resolve) => (release = resolve));
  (globalThis as { openArtifacts?: unknown }).openArtifacts = Object.freeze({
    ...initial,
    contract: '0.0.0',
    hot: {},
    use: async (name: string) => (await handshake, Object.hasOwn(grants, name) ? grants[name] : null),
  });
  return { release };
}

afterEach(() => {
  delete (globalThis as { openArtifacts?: unknown }).openArtifacts;
});

describe('capability imports: sample stays callable', () => {
  it('an initial sample grant: the reference is a function that calls it, with json and limits', async () => {
    const calls: Calls = [];
    const sample = fakeSample(calls);
    install({ sample }, { sample }).release();
    const { at, default: use } = await fresh();
    const ref = at('sample') as unknown as ((...a: unknown[]) => Promise<unknown>) & Record<string, (...a: unknown[]) => Promise<unknown>>;
    assert.equal(typeof ref, 'function');
    assert.equal((ref as unknown as { available: boolean }).available, true);
    assert.deepEqual(await ref('hi', { maxTokens: 5 }), { text: 'reply' });
    assert.deepEqual(await ref.json!('as json'), { ok: true });
    assert.deepEqual(await ref.limits!(), { maxTokens: 1 });
    assert.equal(await use('sample'), ref, 'use() resolves to the same reference');
    assert.deepEqual(calls, [['call', 'hi', { maxTokens: 5 }], ['json', 'as json']]);
  });

  it('a grant that arrives after the handshake: calls made before it wait, then reach sample', async () => {
    const calls: Calls = [];
    const frame = install({}, { sample: fakeSample(calls) });
    const { at } = await fresh();
    const ref = at('sample') as unknown as ((...a: unknown[]) => Promise<unknown>) & { json(...a: unknown[]): Promise<unknown>; available: boolean };
    assert.equal(typeof ref, 'function');
    assert.equal(ref.available, false);
    const early = ref('before');
    const earlyJson = ref.json('before json');
    assert.deepEqual(calls, [], 'nothing is called before the grant');
    frame.release();
    assert.deepEqual(await early, { text: 'reply' });
    assert.deepEqual(await earlyJson, { ok: true });
    assert.equal(ref.available, true);
    assert.deepEqual(await ref('after'), { text: 'reply' });
    assert.deepEqual(calls, [['call', 'before'], ['json', 'before json'], ['call', 'after']]);
  });

  it('a default import of sample (`/_/openartifacts:sample`) can be awaited as a call once use() settles', async () => {
    const calls: Calls = [];
    const frame = install({}, { sample: fakeSample(calls) });
    const { default: use } = await fresh();
    const pending = use('sample');
    frame.release();
    const ref = (await pending) as unknown as (...a: unknown[]) => Promise<unknown>;
    assert.deepEqual(await ref('prompt'), { text: 'reply' });
    assert.deepEqual(calls, [['call', 'prompt']]);
  });

  it('sample not granted: a call rejects with not_granted, not a TypeError', async () => {
    install({}, {}).release();
    const { default: use } = await fresh();
    const ref = (await use('sample')) as unknown as ((...a: unknown[]) => Promise<unknown>) & { json(...a: unknown[]): Promise<unknown>; available: boolean };
    assert.equal(typeof ref, 'function');
    assert.equal(ref.available, false);
    await assert.rejects(ref('hi'), (e: { code?: string }) => e.code === 'not_granted');
    await assert.rejects(ref.json('hi'), (e: { code?: string }) => e.code === 'not_granted');
  });

  it('other references stay objects: db is not callable and its members still work', async () => {
    const db = Object.freeze({ version: async () => 7, collection: (name: string) => ({ name }) });
    install({ db }, { db }).release();
    const { at } = await fresh();
    const ref = at('db') as unknown as { available: boolean; version(): Promise<number>; collection(n: string): { name: string } };
    assert.equal(typeof ref, 'object');
    assert.equal(ref.available, true);
    assert.equal(await ref.version(), 7);
    assert.deepEqual(ref.collection('votes'), { name: 'votes' });
    assert.deepEqual(Object.keys(ref), ['version', 'collection']);
  });
});
