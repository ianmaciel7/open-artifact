/** #92: late rename replies must not rewind the title or metadata supplied by a newer library read. */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import type { ArtifactDetail, ShellBoot } from '@openartifactsai/protocol';

// The UI entry includes TSX, but actions only use toast/errorToast.
const UI_STUB = 'data:text/javascript,export const toast = { add() {} }; export const errorToast = () => {};';
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === '@openartifactsai/ui' ? { url: UI_STUB, shortCircuit: true } : nextResolve(specifier, context),
});
const win = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { window: win, location: new URL('http://fixture.invalid/a/art_a') });
const { rename, refreshArtifact } = await import('../src/shell/actions.ts');
const { useShell } = await import('../src/shell/store.ts');
const boot = { id: 'art_a', title: 'Initial', type: 'page', typeTitle: 'Page' } as ShellBoot;
const row = (title: string, pinned = false) => ({ id: boot.id, title, pinned, requests: [] }) as unknown as ArtifactDetail;
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const originalFetch = globalThis.fetch;
type Reply = { resolve: (answer: Response) => void; reject: (error: Error) => void };
let reads: Reply[] = [], writes: Reply[] = [];
const current = () => useShell.getState().artifact!;

beforeEach(() => {
  reads = []; writes = [];
  useShell.getState().setBoot(boot);
  useShell.getState().setArtifact(row('Initial'));
  globalThis.fetch = (_url, init) => new Promise<Response>((resolve, reject) =>
    (init?.method === 'POST' ? writes : reads).push({ resolve, reject }));
});
afterEach(async () => {
  // Settle even background reconciliation reads, without a network.
  for (const reply of [...reads, ...writes]) reply.resolve(json(current()));
  await tick();
});
after(() => { globalThis.fetch = originalFetch; useShell.setState(useShell.getInitialState(), true); });

describe('rename and detail response ordering', () => {
  for (const failure of [false, true]) {
    it(`keeps the newer detail after a late rename ${failure ? 'failure' : 'success'}`, async () => {
      const changing = rename('Middle');
      const reading = refreshArtifact();
      reads[0]!.resolve(json(row('Latest', true)));
      await reading;
      if (failure) writes[0]!.reject(new Error('refused'));
      else writes[0]!.resolve(json(row('Middle')));
      await changing;
      assert.equal(current().title, 'Latest');
      assert.equal(current().pinned, true);
    });
  }

  it('discards a detail read started before the rename', async () => {
    const reading = refreshArtifact(), changing = rename('New');
    writes[0]!.resolve(json(row('New')));
    await changing;
    reads[0]!.resolve(json(row('Initial')));
    await reading;
    assert.equal(current().title, 'New');
  });

  for (const failure of [false, true]) {
    it(`does not rewind after a second rename succeeds and the first ${failure ? 'fails' : 'answers'}`, async () => {
      const first = rename('First'), second = rename('Second');
      writes[1]!.resolve(json(row('Second')));
      await second;
      if (failure) writes[0]!.reject(new Error('old refusal'));
      else writes[0]!.resolve(json(row('First')));
      await first;
      assert.equal(current().title, 'Second');
      // If the older mutation actually landed last on the host, still converge to the host's canonical title.
      assert.equal(reads.length, 1);
      reads[0]!.resolve(json(row('Host authority', true)));
      await tick();
      assert.equal(current().title, 'Host authority');
      assert.equal(current().pinned, true);
    });
  }

  it('does not apply replies from a prior boot of the same ID', async () => {
    const changing = rename('First'), reading = refreshArtifact();
    useShell.getState().setBoot({ ...boot, title: 'Restart' });
    useShell.getState().setArtifact(row('Restart', true));
    writes[0]!.resolve(json(row('First')));
    reads[0]!.resolve(json(row('Initial')));
    await Promise.all([changing, reading]);
    assert.equal(current().title, 'Restart');
    assert.equal(current().pinned, true);
  });

  it('only merges the returned title, not unrelated metadata', async () => {
    const changing = rename('First');
    useShell.getState().mergeArtifact({ pinned: true });
    writes[0]!.resolve(json(row('Canonical')));
    await changing;
    assert.equal(current().title, 'Canonical');
    assert.equal(current().pinned, true);
  });

  it('rolls back a current refusal and ignores empty or unchanged input', async () => {
    const changing = rename('First');
    writes[0]!.reject(new Error('refused'));
    await changing;
    assert.equal(current().title, 'Initial');
    await rename('');
    await rename('Initial');
    assert.equal(writes.length, 1);
  });
});
