import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deadline, MemoryCallCounter, SampleCache, sampleCacheKey, SampleFailure, SampleLimiter, SharedRun } from '../src/index.ts';

const answer = (text: string) => ({ text, truncated: false, modelTierApplied: 'default' as const });

test('cache key: equal parts are equal, every part counts', async () => {
  const parts = { scope: 'art\nsrc', verb: 'sample' as const, input: 'hi', modelTier: 'default' as const };
  const key = await sampleCacheKey(parts);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(await sampleCacheKey({ ...parts }), key);
  const variants = [
    { ...parts, scope: 'other' },
    { ...parts, verb: 'json' as const },
    { ...parts, input: 'hi!' },
    { ...parts, input: [{ role: 'user' as const, content: 'hi' }] },
    { ...parts, modelTier: 'quick' as const },
    { ...parts, model: 'm' },
    { ...parts, effort: 'low' as const },
    { ...parts, images: [{ mediaType: 'image/png' as const, data: 'AA==' }] },
  ];
  for (const variant of variants) assert.notEqual(await sampleCacheKey(variant), key, JSON.stringify(variant));
  // inheritModel only matters for inherit.
  assert.equal(await sampleCacheKey({ ...parts, inheritModel: 'x' }), key);
  const inherit = { ...parts, modelTier: 'inherit' as const };
  assert.notEqual(await sampleCacheKey({ ...inherit, inheritModel: 'a' }), await sampleCacheKey({ ...inherit, inheritModel: 'b' }));
});

test('cache: valid while younger than both gcTimes; oldest entries go first', () => {
  let now = 0;
  const cache = new SampleCache({ now: () => now, maxEntries: 2 });
  cache.set('k', answer('a'), 1000);
  now = 500;
  assert.equal(cache.get('k', 1000)?.text, 'a');
  assert.equal(cache.get('k', 400), null); // the asking call wants fresher
  assert.equal(cache.size, 1); // but the entry stays for others
  now = 1000;
  assert.equal(cache.get('k', 5000), null); // its own gcTime ran out
  assert.equal(cache.size, 0);
  cache.set('a', answer('a'), 10_000);
  cache.set('b', answer('b'), 10_000);
  cache.set('c', answer('c'), 10_000);
  assert.equal(cache.get('a', 10_000), null);
  assert.equal(cache.get('c', 10_000)?.text, 'c');
});

function controlled() {
  let emit!: (text: string) => void;
  let finish!: (text: string) => void;
  let fail!: (error: unknown) => void;
  let signal!: AbortSignal;
  let runs = 0;
  const run = new SharedRun((onDelta, s) => {
    runs++;
    emit = onDelta;
    signal = s;
    return new Promise((resolve, reject) => {
      finish = (text) => resolve(answer(text));
      fail = reject;
    });
  });
  return { run, emit: (t: string) => emit(t), finish: (t: string) => finish(t), fail: (e: unknown) => fail(e), signal: () => signal, runs: () => runs };
}

test('single flight: a joiner gets the text so far, then the rest and the same answer', async () => {
  const c = controlled();
  const first: string[] = [];
  const second: string[] = [];
  const a = c.run.join((d) => first.push(d));
  c.emit('Hel');
  const b = c.run.join((d) => second.push(d));
  c.emit('lo');
  c.finish('Hello');
  assert.deepEqual((await a).text, 'Hello');
  assert.deepEqual((await b).text, 'Hello');
  assert.deepEqual(first, ['Hel', 'lo']);
  assert.deepEqual(second, ['Hel', 'lo']);
  assert.equal(c.runs(), 1);
  assert.equal(c.run.done, true);
  await c.run.settled;
});

test('single flight: one joiner leaving does not stop the others; the last one stops the run', async () => {
  const c = controlled();
  const one = new AbortController();
  const two = new AbortController();
  const a = c.run.join(() => {}, one.signal);
  const b = c.run.join(() => {}, two.signal);
  c.emit('part');
  one.abort();
  const left = await a.catch((e: SampleFailure) => e);
  assert.equal((left as SampleFailure).code, 'cancelled');
  assert.equal((left as SampleFailure).text, 'part');
  assert.equal(c.signal().aborted, false);
  two.abort();
  await b.catch(() => {});
  assert.equal(c.signal().aborted, true);
  c.fail(new Error('aborted'));
  await c.run.settled;
});

test('single flight: a failure reaches every joiner', async () => {
  const c = controlled();
  const a = c.run.join(() => {});
  const b = c.run.join(() => {});
  c.fail(new SampleFailure('rate_limited', 'slow'));
  assert.equal(((await a.catch((e) => e)) as SampleFailure).code, 'rate_limited');
  assert.equal(((await b.catch((e) => e)) as SampleFailure).code, 'rate_limited');
});

test('limiter: two at once, then a FIFO queue of four, then rate_limited', async () => {
  const limiter = new SampleLimiter({ perHour: 0 });
  const r1 = await limiter.acquire('art');
  const r2 = await limiter.acquire('art');
  const order: number[] = [];
  let waits = 0;
  const queued = [1, 2, 3, 4].map((n) => limiter.acquire('art', { onWait: () => waits++ }).then((release) => (order.push(n), release)));
  assert.equal(waits, 4);
  assert.deepEqual(limiter.state('art'), { running: 2, waiting: 4, hour: { calls: 2, limit: 0 } });
  await assert.rejects(limiter.acquire('art'), (e: SampleFailure) => e.code === 'rate_limited');
  // Another artifact is not affected.
  (await limiter.acquire('other'))();
  r1();
  r2();
  const releases = await Promise.all(queued.slice(0, 2));
  assert.deepEqual(order, [1, 2]);
  releases.forEach((release) => release());
  (await Promise.all(queued.slice(2))).forEach((release) => release());
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.deepEqual(limiter.state('art').running, 0);
});

test('limiter: one call with images at a time; a text call may pass a waiting image call', async () => {
  const limiter = new SampleLimiter({ perHour: 0 });
  const image1 = await limiter.acquire('art', { images: true });
  let image2Started = false;
  const image2 = limiter.acquire('art', { images: true }).then((r) => ((image2Started = true), r));
  const text = await limiter.acquire('art');
  assert.equal(image2Started, false);
  text();
  image1();
  (await image2)();
  assert.equal(image2Started, true);
});

test('limiter: a waiting call that is cancelled leaves the queue', async () => {
  const limiter = new SampleLimiter({ perHour: 0, maxRunning: 1 });
  const release = await limiter.acquire('art');
  const controller = new AbortController();
  const waiting = limiter.acquire('art', { signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, (e: SampleFailure) => e.code === 'cancelled');
  assert.equal(limiter.state('art').waiting, 0);
  release();
  assert.equal(limiter.state('art').running, 0);
});

test('limiter: the hourly cap counts started calls, through the counter', async () => {
  let now = 1_000_000;
  const counter = new MemoryCallCounter();
  const limiter = new SampleLimiter({ perHour: 3, counter, now: () => now });
  counter.add('art', now - 10); // seeded from earlier usage
  (await limiter.acquire('art'))();
  (await limiter.acquire('art'))();
  assert.equal(limiter.hourCalls('art'), 3);
  await assert.rejects(limiter.acquire('art'), (e: SampleFailure) => e.code === 'rate_limited' && /3 model calls/.test(e.message));
  now += 3_600_001;
  assert.equal(limiter.hourCalls('art'), 0);
  (await limiter.acquire('art'))();
});

test('limiter: queued waiters cannot exceed the hourly cap when slots free up', async () => {
  const limiter = new SampleLimiter({ maxRunning: 1, maxWaiting: 4, perHour: 2 });
  const r1 = await limiter.acquire('art');
  const w2 = limiter.acquire('art');
  const w3 = limiter.acquire('art');
  const w4 = limiter.acquire('art');

  // Releasing r1 starts w2 (call #2 of 2).
  r1();
  const r2 = await w2;
  assert.equal(limiter.hourCalls('art'), 2);

  // Releasing r2 must reject remaining queued calls w3 and w4 instead of bypassing perHour.
  r2();
  await assert.rejects(w3, (e: SampleFailure) => e.code === 'rate_limited');
  await assert.rejects(w4, (e: SampleFailure) => e.code === 'rate_limited');
  assert.equal(limiter.hourCalls('art'), 2);
  assert.equal(limiter.state('art').running, 0);
  assert.equal(limiter.state('art').waiting, 0);
});

test('single flight: an aborted run is immediately done and rejects new joiners before settling', async () => {
  const c = controlled();
  const one = new AbortController();
  const a = c.run.join(() => {}, one.signal);
  one.abort();
  await a.catch(() => {});
  assert.equal(c.signal().aborted, true);
  assert.equal(c.run.done, true);
  await assert.rejects(c.run.join(() => {}), (e: SampleFailure) => e.code === 'upstream_error');
  c.fail(new Error('aborted'));
  await c.run.settled;
});

test('cache: negative maxEntries clamps to 0 without hanging', () => {
  const cache = new SampleCache({ maxEntries: -1 });
  cache.set('k', answer('a'), 10_000);
  assert.equal(cache.size, 0);
  assert.equal(cache.get('k', 10_000), null);
});

test('deadline: pre-aborted parent does not schedule timers and clears timers on abort', () => {
  const timers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  const ac = new AbortController();
  ac.abort(new Error('already gone'));
  const d = deadline(ac.signal, { timeoutMs: 60_000, idleMs: 60_000 });
  assert.equal(d.signal.aborted, true);
  assert.equal(d.reason(), null);
  assert.equal(timers(), before);
  d.dispose();

  const ac2 = new AbortController();
  const d2 = deadline(ac2.signal, { timeoutMs: 60_000, idleMs: 60_000 });
  assert.equal(timers(), before + 2);
  ac2.abort(new Error('cancelled'));
  assert.equal(d2.signal.aborted, true);
  assert.equal(d2.reason(), null);
  assert.equal(timers(), before);
  d2.dispose();
});

test('deadline: running out of time clears the idle timer too, before dispose', async () => {
  const timers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  const d = deadline(new AbortController().signal, { timeoutMs: 10, idleMs: 60_000 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(d.reason(), 'timeout');
  assert.equal(timers(), before);
  d.dispose();
});

test('deadline: a touch after dispose starts no timer and aborts nothing', async () => {
  // A source's sign of life can arrive after its round is over. It must not bring the idle timer back.
  const timers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  const d = deadline(new AbortController().signal, { timeoutMs: 60_000, idleMs: 15 });
  d.dispose();
  for (let i = 0; i < 5; i++) d.touch();
  assert.equal(timers(), before);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(d.signal.aborted, false);
  assert.equal(d.reason(), null);
});
