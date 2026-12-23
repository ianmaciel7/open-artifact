/**
 * Opening an artifact (#94): the Shell's boot asks for its independent reads together, not one after another, reads
 * the owner's agent tokens once, and answers exactly as before. Counted, not timed: each read is held for one turn of
 * the event loop, and the test looks at how many were waiting at once.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { allInOrder, shellBoot } from '../src/core/app/views.ts';
import type { UserPrincipal } from '../src/core/types.ts';
import { bootOf, cookiesSet, makeApp, type TestApp } from './app-fixture.ts';

/** Wraps async reads so each waits a turn before it runs; `peak` is the most waiting at once. */
function tracker() {
  let inFlight = 0;
  const state = { peak: 0, calls: {} as Record<string, number> };
  const wrap = <A extends unknown[], R>(name: string, run: (...args: A) => R | Promise<R>) =>
    async (...args: A): Promise<R> => {
      state.calls[name] = (state.calls[name] ?? 0) + 1;
      inFlight++;
      state.peak = Math.max(state.peak, inFlight);
      try {
        await new Promise((done) => setImmediate(done));
        return await run(...args);
      } finally {
        inFlight--;
      }
    };
  return { state, wrap };
}

/** The boot without the page's address, which the fake host mints anew (a counter) for every boot. */
function withoutPage(boot: ShellBoot): Omit<ShellBoot, 'page' | 'pageUrl'> {
  const { page: _page, pageUrl: _pageUrl, ...rest } = boot;
  return rest;
}

describe('opening an artifact', () => {
  let app: TestApp;
  let ada: Awaited<ReturnType<TestApp['person']>>;
  let board: Awaited<ReturnType<TestApp['artifact']>>;
  /** Ada as the boot sees her once signed in. */
  let principal: UserPrincipal;

  before(async () => {
    app = await makeApp();
    ada = await app.person('Ada');
    board = await app.artifact(ada.user, { title: 'Plan' });
    principal = { kind: 'user', id: ada.user.id, name: 'Ada', email: 'ada@example.com', emailVerified: true, siteRole: 'member' };
    await app.catalog.issueAgentToken({ userId: ada.user.id, label: "Ada's Claude", scopes: [], accessTtlMs: 3600_000 });
  });
  after(() => app.close());

  it("the boot's reads go out together, the agent tokens once, and the boot is the same", async () => {
    const plain = await shellBoot(app.ctx, board, principal, 'owner');
    const { state, wrap } = tracker();
    const catalog = app.catalog;
    const ctx = {
      ...app.ctx,
      pageFor: wrap('pageFor', app.ctx.pageFor),
      linkOnline: wrap('linkOnline', (userId: string) => app.ctx.linkOnline?.(userId) ?? false),
      catalog: Object.assign(Object.create(catalog) as typeof catalog, {
        getUser: wrap('getUser', catalog.getUser.bind(catalog)),
        listAgentTokens: wrap('listAgentTokens', catalog.listAgentTokens.bind(catalog)),
      }),
    };
    const boot = await shellBoot(ctx, board, principal, 'owner');
    assert.deepEqual(withoutPage(boot), withoutPage(plain));
    assert.equal(boot.agentName, "Ada's Claude");
    assert.deepEqual(boot.cloud?.agent, { state: 'offline', name: "Ada's Claude" });
    assert.deepEqual(state.calls, { pageFor: 1, getUser: 1, listAgentTokens: 1, linkOnline: 1 });
    assert.equal(state.peak, 4, 'the page address, the owner, their agent tokens and their presence are asked for at once');
  });

  it('the Shell page reads its built page alongside the boot', async () => {
    const { state, wrap } = tracker();
    const { pageFor, shellHtml } = app.ctx;
    app.ctx.pageFor = wrap('pageFor', pageFor);
    app.ctx.shellHtml = wrap('shellHtml', shellHtml);
    try {
      const response = await app.fetch(`/a/${board.id}`, { cookie: ada.cookie });
      assert.equal(response.status, 200);
      const boot = bootOf(await response.text()) as ShellBoot;
      assert.equal(boot.id, board.id);
      assert.equal(boot.agentName, "Ada's Claude");
    } finally {
      app.ctx.pageFor = pageFor;
      app.ctx.shellHtml = shellHtml;
    }
    assert.deepEqual(state.calls, { pageFor: 1, shellHtml: 1 });
    assert.equal(state.peak, 2);
  });

  it('the Shell page says how long each phase took in Server-Timing, with names and durations only', async () => {
    const parse = (header: string | null): Record<string, number> => {
      assert.ok(header, 'a Server-Timing header');
      const phases: Record<string, number> = {};
      for (const part of header.split(',')) {
        const [name, ...params] = part.trim().split(';');
        assert.deepEqual(params.length, 1, `only a duration: ${part}`);
        const match = /^dur=(\d+(?:\.\d)?)$/.exec(params[0]!);
        assert.ok(match, `a duration rounded to 0.1 ms: ${part}`);
        phases[name!] = Number(match[1]);
      }
      return phases;
    };
    const { pageFor } = app.ctx;
    // The page address takes at least 30 ms, so the boot phase does too, and the total holds every phase.
    app.ctx.pageFor = async (...args) => {
      await new Promise((done) => setTimeout(done, 30));
      return pageFor(...args);
    };
    let response: Response;
    try {
      response = await app.fetch(`/a/${board.id}`, { cookie: ada.cookie });
    } finally {
      app.ctx.pageFor = pageFor;
    }
    assert.equal(response.status, 200);
    const header = response.headers.get('server-timing');
    const phases = parse(header);
    assert.deepEqual(Object.keys(phases), ['access', 'boot', 'shell', 'total']);
    assert.ok(phases.boot! >= 25, `boot ${phases.boot}`);
    for (const name of ['access', 'boot', 'shell'] as const) assert.ok(phases.total! >= phases[name]!, `total ${phases.total} holds ${name} ${phases[name]}`);
    assert.doesNotMatch(String(header), new RegExp(`${board.id}|Plan|Ada|desc=`));
    await response.text();
    // A page that opens nothing says nothing about how long finding out took.
    const bo = await app.person('Bo');
    const refused = await app.fetch(`/a/${board.id}`, { cookie: bo.cookie });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get('server-timing'), null);
    const signedOut = await app.fetch(`/a/${board.id}`);
    assert.equal(signedOut.headers.get('server-timing'), null);
  });

  it('Server-Timing goes with every page that opens, signed out or a guest, and with no refusal, sign-in or trash page', async () => {
    const phases = (response: Response): string[] | null => response.headers.get('server-timing')?.split(',').map((part) => part.trim().split(';')[0]!) ?? null;
    const opens = ['access', 'boot', 'shell', 'total'];
    // A public artifact opens for someone signed out (as a viewer): the page that opens has the header.
    const open = await app.artifact(ada.user, { title: 'Public plan', generalAccess: 'public' });
    const anonymous = await app.fetch(`/a/${open.id}`);
    assert.equal(anonymous.status, 200);
    assert.deepEqual(phases(anonymous), opens);
    assert.doesNotMatch(String(anonymous.headers.get('server-timing')), new RegExp(`${open.id}|Public|Ada|desc=`));
    await anonymous.text();
    // A guest who joined through a link opens the artifact the link is for, and only that one.
    const linked = await app.artifact(ada.user, { title: 'Linked plan', generalAccess: 'link' });
    const link = await app.catalog.createLink(linked.id, 'commenter', { enabled: true });
    const joined = await app.fetch(`/s/${link.token}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(joined.status, 303);
    const guest = Object.entries(cookiesSet(joined)).map(([k, v]) => `${k}=${v}`).join('; ');
    const asGuest = await app.fetch(`/a/${linked.id}`, { cookie: guest });
    assert.equal(asGuest.status, 200);
    assert.deepEqual(phases(asGuest), opens);
    await asGuest.text();
    // The guest's cookie is for that artifact alone: anywhere else they are signed out and sent to sign in.
    const guestElsewhere = await app.fetch(`/a/${board.id}`, { cookie: guest });
    assert.equal(guestElsewhere.status, 303);
    assert.equal(guestElsewhere.headers.get('server-timing'), null, 'a guest on another artifact');
    // Signed out, an artifact that is not public sends to sign-in, whether or not it exists: no header either way.
    const missing = 'art_' + '0'.repeat(board.id.length - 4);
    for (const id of [board.id, missing]) {
      const signedOut = await app.fetch(`/a/${id}`);
      assert.ok(signedOut.status >= 300 && signedOut.status < 400, `${id}: ${signedOut.status}`);
      assert.equal(signedOut.headers.get('server-timing'), null, `signed out, ${id}`);
    }
    // Signed in, one that does not exist is refused like one not shared: no header.
    const notFound = await app.fetch(`/a/${missing}`, { cookie: ada.cookie });
    assert.equal(notFound.status, 403);
    assert.equal(notFound.headers.get('server-timing'), null, 'an artifact that does not exist');
    // The owner of an artifact in the trash gets the trash page (404), with no header.
    const gone = await app.artifact(ada.user, { title: 'Old plan' });
    await app.catalog.trashArtifact(gone.id);
    const trashed = await app.fetch(`/a/${gone.id}`, { cookie: ada.cookie });
    assert.equal(trashed.status, 404);
    assert.equal(trashed.headers.get('server-timing'), null, 'a trashed artifact');
  });

  it("the artifact's detail reads its view, its requests and the owner's agent together", async () => {
    const before = await (await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: ada.cookie })).json();
    const { state, wrap } = tracker();
    const catalog = app.catalog;
    const originals = { listGrants: catalog.listGrants, requestsOf: catalog.requestsOf, listAgentTokens: catalog.listAgentTokens };
    catalog.listGrants = wrap('listGrants', originals.listGrants.bind(catalog));
    catalog.requestsOf = wrap('requestsOf', originals.requestsOf.bind(catalog));
    catalog.listAgentTokens = wrap('listAgentTokens', originals.listAgentTokens.bind(catalog));
    try {
      const detail = await (await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: ada.cookie })).json();
      assert.deepEqual(detail, before);
    } finally {
      Object.assign(catalog, originals);
    }
    assert.deepEqual(state.calls, { listGrants: 1, requestsOf: 1, listAgentTokens: 1 });
    assert.equal(state.peak, 3);
  });

  it('a boot whose reads fail says the first failure in the order they were asked for, as before', async () => {
    const late = (message: string) => async () => {
      await new Promise((done) => setTimeout(done, 20));
      throw new Error(message);
    };
    const catalog = app.catalog;
    const ctx = {
      ...app.ctx,
      pageFor: late('no page'),
      catalog: Object.assign(Object.create(catalog) as typeof catalog, {
        getUser: async () => {
          throw new Error('no user');
        },
      }),
    };
    await assert.rejects(shellBoot(ctx, board, principal, 'owner'), /no page/);
  });
});

describe('allInOrder', () => {
  it('answers in order', async () => {
    const slow = new Promise<string>((done) => setTimeout(() => done('a'), 10));
    assert.deepEqual(await allInOrder([slow, Promise.resolve(2)] as const), ['a', 2]);
  });

  it('rejects with the first failure in the list, not the first to fail', async () => {
    const lateFailure = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('first')), 10));
    const quickFailure = Promise.reject(new Error('second'));
    await assert.rejects(allInOrder([lateFailure, quickFailure] as const), /first/);
  });
});
