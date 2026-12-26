import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUILTIN_START, builtinStartOf, NO_PROJECT, TAKE_OVER_OTHER_HOME, projectChoices, projectName, type AdapterInfo, type ArtifactView, type ShareView } from '@openartifactsai/protocol';
import {
  addressWithout,
  addressWithoutThread,
  ASK_BESIDE_MIN,
  agentNameOf,
  appendSent,
  askOpensByItself,
  assignableSessions,
  handOverChoices,
  handOverPick,
  modelGroups,
  modelPick,
  recentSessions,
  offersAppDefault,
  canOpenSession,
  commentsButtonOf,
  countText,
  deliveryOf,
  devBoot,
  givenLink,
  isShared,
  isWorking,
  leastRole,
  shownAddresses,
  sortedGuests,
  takeOverText,
  withBrief,
  ownerState,
  pageAddress,
  pageOriginOf,
  panelOf,
  parseSent,
  showsComments,
  switchPool,
  type Owner,
} from '../src/shell/model.ts';
import { latestLoads } from '../src/home/model.ts';
import { useShell } from '../src/shell/store.ts';

const owner = (patch: Partial<Owner> = {}): Owner => ({ harness: 'dsh', session: 's1', workspace: null, live: true, status: 'idle', ...patch });

const artifact = (id: string, patch: Partial<ArtifactView> = {}): ArtifactView => ({
  id,
  url: `open-artifacts://artifact/${id}`,
  title: id,
  type: 'design',
  typeTitle: 'Design',
  typeMissing: false,
  root: `/tmp/${id}`,
  view_url: '',
  page_url: '',
  owner: null,
  pinned: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  openedAt: null,
  contentAt: null,
  thumbnail: null,
  shared: false,
  open: false,
  ...patch,
});

describe('shell model', () => {
  it('keeps inactive toolbar slots during restoration and clears the old frame report on every boot', t => {
    t.after(() => useShell.setState(useShell.getInitialState(), true));
    const store = useShell.getState();
    const boot = devBoot(artifact('refresh'), { page: 'http://localhost/board', page_url: 'http://localhost/board' }, null);
    const comments = { available: true, on: true, open: true, count: 2, pageButton: false };
    store.setBoot(boot);
    const gen = useShell.getState().bootGen;
    store.setReport({ ready: true, saved: 'saved', history: true, comments });
    store.setPageReady(true);
    store.setFrameLoading();
    store.setReport({ ready: false });
    assert.equal(useShell.getState().pageReady, false);
    assert.deepEqual(useShell.getState().rememberedChrome, { history: true, comments: { ...comments, on: false, open: false } });
    store.setReport({ ready: true, saved: 'saved', comments: { ...comments, pageButton: true } });
    assert.deepEqual(useShell.getState().rememberedChrome, {});
    store.setBoot(boot);
    assert.equal(useShell.getState().bootGen, gen + 1);
    assert.deepEqual(useShell.getState().report, {});
  });

  it('passes the page unread mark on, but does not keep it for the next opening', t => {
    t.after(() => useShell.setState(useShell.getInitialState(), true));
    const store = useShell.getState();
    store.setBoot(devBoot(artifact('unread'), { page: 'http://localhost/doc', page_url: 'http://localhost/doc' }, null));
    const comments = { available: true, on: true, open: false, count: 1, pageButton: false, unread: true };
    store.setReport({ ready: true, comments });
    assert.equal(useShell.getState().report.comments?.unread, true);
    assert.deepEqual(useShell.getState().rememberedChrome.comments, { available: true, pageButton: false, count: 1, on: false, open: false });
  });

  it('opens the linked slide in the editor frame and scopes slide links to decks', () => {
    const boot = { id: 'deck', page: 'http://localhost:8000/', type: 'slides' };
    const address = 'http://localhost:8100/a/deck';
    for (const hash of ['#slide-~7', '#slide-~intro', '#slide-2']) {
      assert.equal(new URL(pageAddress(boot, address + hash)!).hash, hash);
    }
    assert.equal(new URL(pageAddress(boot, address + '#unknown')!).hash, '');
    assert.equal(new URL(pageAddress({ ...boot, type: 'design' }, address + '#slide-1')!).hash, '');
  });

  it('opens a board at the element a link points at, and nothing else', () => {
    const boot = { id: 'board', page: 'http://localhost:8000/', type: 'whiteboard' };
    const address = 'http://localhost:8100/a/board';
    assert.equal(new URL(pageAddress(boot, address + '#element=e12')!).hash, '#element=e12');
    assert.equal(new URL(pageAddress(boot, address + '#element=a/b')!).hash, '');
    assert.equal(new URL(pageAddress({ ...boot, type: 'slides' }, address + '#element=e12')!).hash, '');
  });

  it('hands a design its page or a readable place link, and nothing else', () => {
    const boot = { id: 'canvas', page: 'http://localhost:8000/', type: 'design' };
    const address = 'http://localhost:8100/a/canvas';
    for (const hash of ['#page=review', '#page-review', '#artboard-screens-sign-in', '#play-main']) {
      assert.equal(new URL(pageAddress(boot, address + hash)!).hash, hash);
    }
    assert.equal(new URL(pageAddress(boot, address + '#page=review&x=1')!).hash, '#page=review');
    assert.equal(new URL(pageAddress(boot, address + '#artboard-a=b')!).hash, '');
  });

  it('hands a sheet the page of a sheet link, with the cells it points at', () => {
    const boot = { id: 'book', page: 'http://localhost:8000/', type: 'sheets' };
    const address = 'http://localhost:8100/a/book';
    const pageOf = (hash: string) => new URLSearchParams(new URL(pageAddress(boot, address + hash)!).hash.slice(1)).get('page');
    assert.equal(pageOf('#sheet-sht_a.0'), 'sht_a.0');
    assert.equal(pageOf('#sheet-sht_a.0~A2-D2'), 'sht_a.0~A2-D2');
    assert.equal(pageOf('#page=sht_a.0'), 'sht_a.0');
  });
  it('names the agent: host, then boot, then fallback', () => {
    assert.equal(agentNameOf({ origin: 'x', caps: {}, agentName: 'Helper', declared: false, via: 'frame', theme: null, destinations: [] }, { agentName: 'Boot' }, 'Agent'), 'Helper');
    assert.equal(agentNameOf(null, { agentName: 'Boot' }, 'Agent'), 'Boot');
    assert.equal(agentNameOf(null, { agentName: '' }, 'Agent'), 'Agent');
  });

  it('is working when the owner runs, or with no owner when the page says busy', () => {
    assert.equal(isWorking(owner({ status: 'running' }), {}), true);
    // The session runs a turn about another artifact: this one's page does not show it at work.
    assert.equal(isWorking(owner({ status: 'running', working: false }), {}), false);
    assert.equal(isWorking(owner({ status: 'running', working: true }), {}), true);
    assert.equal(isWorking(owner({ status: 'running', live: false }), {}), false);
    assert.equal(isWorking(null, { agent: { available: true, listening: true, busy: true } }), true);
    // A page still saying busy after its type server stopped mid-turn: the owner's idle wins.
    assert.equal(isWorking(owner({ status: 'idle' }), { agent: { available: true, listening: true, busy: true } }), false);
    assert.equal(ownerState(null, {}), 'none');
    assert.equal(ownerState(owner({ live: false }), {}), 'offline');
    assert.equal(ownerState(owner(), {}), 'idle');
  });

  it('opens sessions only with a sessions host and an owner session', () => {
    const host = { origin: 'x', caps: { sessions: true }, agentName: null, declared: false, via: 'frame' as const, theme: null, destinations: [] };
    assert.equal(canOpenSession(host, owner()), true);
    assert.equal(canOpenSession(host, owner({ session: null })), false);
    assert.equal(canOpenSession({ ...host, caps: {} }, owner()), false);
    assert.equal(canOpenSession(null, owner()), false);
  });

  it('turns comment mode on and off, or only shows and hides the list for a viewer and a list-only page', () => {
    const comments = { available: true, on: true, open: false, count: 2, pageButton: false };
    assert.deepEqual(commentsButtonOf(comments, false), { pressed: true, press: { cmd: 'comments_mode', on: false }, menu: true });
    assert.deepEqual(commentsButtonOf(comments, true), { pressed: false, press: { cmd: 'comments_list', open: true }, menu: true });
    assert.deepEqual(commentsButtonOf({ ...comments, listOnly: true }, false), { pressed: false, press: { cmd: 'comments_list', open: true }, menu: false });
    assert.deepEqual(commentsButtonOf({ ...comments, listOnly: true, open: true }, false), { pressed: true, press: { cmd: 'comments_list', open: false }, menu: false });
  });

  it('shows comments only without a page button, and caps the count', () => {
    const comments = { available: true, on: false, open: false, count: 3, pageButton: false };
    assert.equal(showsComments({ comments }), true);
    assert.equal(showsComments({ comments: { ...comments, pageButton: true } }), false);
    assert.equal(countText(0), '');
    assert.equal(countText(7), '7');
    assert.equal(countText(120), '99+');
  });

  it('switches within the owner session when it has several artifacts', () => {
    const library = [
      artifact('a', { owner: owner(), contentAt: '2026-01-02T00:00:00Z' }),
      artifact('b', { owner: owner(), contentAt: '2026-01-03T00:00:00Z' }),
      artifact('c', { contentAt: '2026-01-04T00:00:00Z' }),
    ];
    const pool = switchPool(library, owner());
    assert.equal(pool.inSession, true);
    assert.deepEqual(pool.list.map((a) => a.id), ['b', 'a']);
    const all = switchPool(library, null);
    assert.equal(all.inSession, false);
    assert.deepEqual(all.list.map((a) => a.id), ['c', 'b', 'a']);
  });

  it('builds the page address with open_artifacts_shell, open_artifacts_id and the comment thread', () => {
    const src = pageAddress({ page: 'http://art.frame.localhost:4800/index.html?x=1', id: 'art_1' }, 'http://127.0.0.1:4800/a/art_1?comment=t9');
    const url = new URL(src!);
    assert.equal(url.searchParams.get('open_artifacts_shell'), 'http://127.0.0.1:4800');
    assert.equal(url.searchParams.get('open_artifacts_id'), 'art_1');
    // Under their names before the rename too, for a page on an older SDK or runtime.
    assert.equal(url.searchParams.get('open_artifact_shell'), 'http://127.0.0.1:4800');
    assert.equal(url.searchParams.get('open_artifact_id'), 'art_1');
    assert.equal(url.searchParams.get('comment'), 't9');
    assert.equal(url.searchParams.get('x'), '1');
    assert.equal(pageAddress({ page: null, id: 'art_1' }, 'http://h/a/art_1'), null);
    assert.equal(addressWithoutThread('http://h/a/art_1?comment=t9&chat=1#z'), '/a/art_1?chat=1#z');
    assert.equal(addressWithoutThread('http://h/a/art_1'), null);
    assert.equal(pageOriginOf('http://p.localhost:9/x', 'http://h/a/1'), 'http://p.localhost:9');
    assert.equal(pageOriginOf(null, 'http://h/a/1'), 'http://h');
  });

  it('reads sharing state and picks the least-rights link', () => {
    const view: ShareView = { lan: true, links: { editor: { on: true }, commenter: { on: true }, viewer: { on: false } } };
    assert.equal(leastRole(view), 'commenter');
    assert.equal(leastRole({ lan: false, links: {} }), null);
    assert.equal(isShared(view, {}, null), true);
    assert.equal(isShared(null, { shareOn: true }, null), true);
    assert.equal(isShared(null, {}, { shared: false }), false);
  });

  it("gives out the least role's network link, not 127.0.0.1, for the title menu's Copy link as for the Export tab's", () => {
    const off: ShareView = {
      lan: false,
      links: {
        editor: { on: true, url: 'http://192.168.1.5:4800/s/e' },
        commenter: { on: true, url: 'http://192.168.1.5:4800/s/c' },
        viewer: { on: false, url: 'http://192.168.1.5:4800/s/v' },
      },
    };
    assert.deepEqual(givenLink(off), { which: 'commenter', url: 'http://192.168.1.5:4800/s/c' });
    // Every link off: none to give, the Shell's own address is left.
    assert.equal(givenLink({ lan: true, links: { editor: { on: false, url: 'http://x/s/e' } } }), null);
    // A link that is on but has no address yet gives nothing either.
    assert.equal(givenLink({ lan: true, links: { viewer: { on: true } } }), null);
    const cloud = { url: 'https://oa.example/a/art_1', access: 'restricted', owner: { id: 'u', name: 'Ada' }, members: [], canManage: true, settings: { viewersCanExport: true, editorsCanAskAgent: true } } as unknown as NonNullable<ShareView['cloud']>;
    assert.deepEqual(givenLink({ lan: false, links: off.links, cloud }), { which: 'cloud', url: 'https://oa.example/a/art_1' });
  });

  it('tracks sent messages', () => {
    assert.equal(deliveryOf('live'), 'delivered');
    assert.equal(deliveryOf('wait'), 'delivered');
    assert.equal(deliveryOf('inbox'), 'inbox');
    assert.equal(deliveryOf('failed'), 'failed');
    let list = appendSent([], { text: 'a', at: '1', delivery: 'delivered' }, 2);
    list = appendSent(list, { text: 'b', at: '2', delivery: 'inbox' }, 2);
    list = appendSent(list, { text: 'c', at: '3', delivery: 'failed' }, 2);
    assert.deepEqual(list.map((m) => m.text), ['b', 'c']);
    assert.deepEqual(parseSent(JSON.stringify(list)), list);
    assert.deepEqual(parseSent('[{"text":1},{"text":"x","at":"t"}]'), [{ text: 'x', at: 't', delivery: 'delivered' }]);
    assert.deepEqual(parseSent('nope'), []);
  });
});

describe('home model', () => {
  it('starts the built-ins whose editors open blank blank, and makes the others empty for an agent', () => {
    assert.deepEqual([...BUILTIN_START.blank], ['docs', 'sheets', 'whiteboard', 'slides', 'design-system']);
    assert.deepEqual([...BUILTIN_START.agent], ['design', 'data', 'motion', 'page']);
    for (const id of BUILTIN_START.blank) assert.equal(builtinStartOf(id), 'blank', id);
    for (const id of BUILTIN_START.agent) assert.equal(builtinStartOf(id), 'agent', id);
    assert.equal(builtinStartOf('notes'), null);
  });
});

describe('the page report (chrome protocol)', async () => {
  const { CHROME_REQUEST } = await import('@openartifactsai/protocol');
  const { MAX_FORMATS, MAX_VARIANTS, exportEntries, exportRequestId, hasExportTab, hasExports, menuActions, normalizeReport, offersArchive, renameAnswer, saveIndicator, unansweredRename } = await import('../src/shell/model.ts');

  it('keeps v1 reports as they are', () => {
    const v1 = { comments: { available: true, on: false, open: false, count: 2, pageButton: false }, history: true, exports: true };
    assert.deepEqual(normalizeReport(v1), v1);
    assert.deepEqual(normalizeReport(null), {});
    assert.equal(hasExports(normalizeReport(v1)), true);
  });

  it('drops bad entries one at a time and caps the lists', () => {
    const report = normalizeReport({
      saved: 'saving',
      actions: [{ id: 'save_now' }, { id: 'Bad id' }, { id: 'save_now', label: 'again' }, { id: 'zoom', label: ' Zoom\u0007 in ', why: 'nope' }, ...Array.from({ length: 30 }, (_, i) => ({ id: `a${i}` }))],
      formats: [{ format: 'pdf', interactive: true }, { format: 'PDF!' }, { format: 'png', variants: [{ id: 'slide' }, { id: 'all', label: 'Every slide' }, { id: 'X' }] }],
      shareNotice: { text: 'Contains secrets', tone: 'warning' },
      hasContent: true,
    });
    assert.equal(report.saved, 'saving');
    assert.equal(report.actions?.length, 18);
    assert.deepEqual(report.actions?.slice(0, 2), [{ id: 'save_now' }, { id: 'zoom', label: 'Zoom  in' }]);
    assert.deepEqual(report.formats, [
      { format: 'pdf', interactive: true },
      { format: 'png', variants: [{ id: 'slide' }, { id: 'all', label: 'Every slide' }] },
    ]);
    assert.deepEqual(report.shareNotice, { text: 'Contains secrets', tone: 'warning' });
    assert.equal(normalizeReport({ saved: 'lost' }).saved, undefined);
  });

  it('keeps the Dev panel’s report only as `{open, window, waiting}`: the bar’s Dev button is drawn from it and from nothing else', () => {
    assert.deepEqual(normalizeReport({ dev: { open: false } }), { dev: { open: false } });
    assert.deepEqual(normalizeReport({ dev: { open: false, waiting: 3 } }), { dev: { open: false, waiting: 3 } });
    for (const waiting of [0, -1, 1.5, '3', NaN]) assert.deepEqual(normalizeReport({ dev: { open: false, waiting } }), { dev: { open: false } });
    assert.deepEqual(normalizeReport({ dev: { open: false, window: `dev-${'a1'.repeat(10)}` } }), { dev: { open: false, window: `dev-${'a1'.repeat(10)}` } });
    for (const window of [true, 1, '', '_top', 'dev-short', `dev-${'a'.repeat(21)}`, null]) assert.deepEqual(normalizeReport({ dev: { open: true, window } }), { dev: { open: true } });
    assert.deepEqual(normalizeReport({ dev: { open: true, questions: ['never kept'], owner: true } }), { dev: { open: true } });
    for (const dev of [true, 'open', 1, null, {}, { open: 'yes' }, []]) assert.equal('dev' in normalizeReport({ dev }), false, JSON.stringify(dev));
  });

  it('shows save state: read-only always, saving only with save_now, a retry when save_now runs', () => {
    assert.equal(saveIndicator({ saved: 'readonly' }), 'readonly');
    assert.deepEqual(normalizeReport({ ready: false, saved: 'saved' }), { ready: false, saved: 'saved' });
    assert.equal(normalizeReport({ ready: 'later' }).ready, undefined);
    assert.equal(normalizeReport({ saved: 'loading' }).saved, undefined);
    assert.equal(saveIndicator({ saved: 'saving' }), 'none');
    assert.equal(saveIndicator({ saved: 'saving', actions: [{ id: 'save_now' }] }), 'saving');
    assert.equal(saveIndicator({ saved: 'unsaved' }), 'unsaved');
    assert.equal(saveIndicator({ saved: 'unsaved', actions: [{ id: 'save_now' }] }), 'retry');
    assert.equal(saveIndicator({ saved: 'unsaved', actions: [{ id: 'save_now', disabled: true }] }), 'unsaved');
    assert.equal(saveIndicator({ saved: 'saved', actions: [{ id: 'save_now' }] }), 'none');
  });

  it('lists one export row per format or variant', () => {
    const rows = exportEntries({ formats: [{ format: 'pdf', interactive: true }, { format: 'png', variants: [{ id: 'this_slide' }, { id: 'all', label: 'All', disabled: true }] }] });
    assert.deepEqual(
      rows.map((r) => [r.label, r.variant, r.disabled, r.interactive]),
      [
        ['PDF', undefined, false, true],
        ['PNG · This slide', 'this_slide', false, false],
        ['PNG · All', 'all', true, false],
      ],
    );
    assert.ok(exportEntries({ hasContent: false, formats: [{ format: 'pdf' }] }).every((r) => r.disabled));
  });

  it('gives a variant its own description, else the format\'s', () => {
    const report = normalizeReport({
      formats: [{
        format: 'pptx',
        label: 'PowerPoint',
        description: 'Editable slides',
        variants: [{ id: 'current', label: 'Current fonts' }, { id: 'pictures', label: 'Slides as pictures', description: ' Each slide as one picture\u0007 ' }, { id: 'long', description: 'x'.repeat(300) }],
      }],
    });
    assert.equal(report.formats?.[0]?.variants?.[1]?.description, 'Each slide as one picture');
    assert.equal(report.formats?.[0]?.variants?.[2]?.description?.length, 160);
    assert.deepEqual(
      exportEntries(report).slice(0, 2).map((r) => [r.label, r.description]),
      [
        ['PowerPoint · Current fonts', 'Editable slides'],
        ['PowerPoint · Slides as pictures', 'Each slide as one picture'],
      ],
    );
  });

  it('shows the print dialog row as PDF, with no download arrow', () => {
    const [row] = exportEntries(normalizeReport({ formats: [{ format: 'print' }] }));
    assert.deepEqual([row?.label, row?.prints, row?.more, row?.kind], ['PDF', true, false, 'PDF print']);
    assert.equal(exportEntries({ formats: [{ format: 'pdf' }] })[0]?.prints, false);
  });

  it('keeps up to 16 variants (Design has 9 PNG sizes) and drops the rest', () => {
    const variants = Array.from({ length: 20 }, (_, i) => ({ id: `png_${i}`, label: `@${i}x` }));
    const report = normalizeReport({ formats: [{ format: 'png', variants }] });
    assert.equal(report.formats?.[0]?.variants?.length, MAX_VARIANTS);
    const nine = normalizeReport({ formats: [{ format: 'png', variants: variants.slice(0, 9) }] });
    assert.equal(exportEntries(nine).length, 9);
    const many = normalizeReport({ formats: Array.from({ length: 12 }, (_, i) => ({ format: `f${i}` })) });
    assert.equal(many.formats?.length, MAX_FORMATS);
  });

  it('carries the page\'s own disabled reason and the chevron', () => {
    const report = normalizeReport({
      formats: [
        { format: 'pdf', more: true, disabled: true, disabledReason: ' Wait for the  render\u0007 ', why: 'other' },
        { format: 'png', disabledReason: 'x'.repeat(300), variants: [{ id: 'sel', disabled: true, disabledReason: 'Select an artboard first' }, { id: 'all' }] },
        { format: 'html', interactive: true, more: 'yes' },
      ],
    });
    assert.equal(report.formats?.[0]?.disabledReason, 'Wait for the  render');
    assert.equal(report.formats?.[0]?.more, true);
    assert.equal(report.formats?.[1]?.disabledReason?.length, 160);
    assert.equal(report.formats?.[2]?.more, undefined);
    const rows = exportEntries(report);
    assert.deepEqual(
      rows.map((r) => [r.key, r.disabled, r.disabledReason, r.more, r.why]),
      [
        ['pdf', true, 'Wait for the  render', true, 'other'],
        ['png:sel', true, 'Select an artboard first', false, undefined],
        ['png:all', false, undefined, false, undefined],
        ['html', false, undefined, true, undefined],
      ],
    );
  });

  it('offers the folder zip on every page but a read-only one, so the Export tab is nearly always there', () => {
    assert.equal(offersArchive({}), true);
    assert.equal(offersArchive({ saved: 'saving' }), true);
    assert.equal(offersArchive({ saved: 'readonly' }), false);
    assert.equal(hasExportTab({}), true);
    assert.equal(hasExportTab({ saved: 'readonly' }), false);
    assert.equal(hasExportTab({ saved: 'readonly', formats: [{ format: 'pdf' }] }), true);
    assert.equal(hasExportTab({ saved: 'readonly', exports: true }), true);
  });

  it('hides actions the Shell draws itself, and makes request ids the page accepts', () => {
    assert.deepEqual(menuActions({ actions: [{ id: 'chat_toggle' }, { id: 'open_find' }] }).map((a) => a.id), ['open_find']);
    assert.match(exportRequestId(), CHROME_REQUEST);
    const sizes: number[] = [];
    const id = exportRequestId(n => {
      sizes.push(n);
      return sizes.length === 1 ? new Uint8Array(n).fill(247).fill(248, 22) : new Uint8Array(n);
    });
    assert.equal(id, '9'.repeat(22) + 'AA');
    assert.deepEqual(sizes, [24, 2]);
    assert.throws(() => exportRequestId(n => new Uint8Array(n).fill(255)), /Unable to generate/);
  });

  it('counts a rename as saved only when the page says so, or reports the new title when it does not answer', () => {
    assert.equal(renameAnswer('done'), 'done');
    assert.equal(renameAnswer('refused'), 'refused');
    for (const state of ['failed', 'started', undefined, 1]) assert.equal(renameAnswer(state), 'failed');
    // No answer in time: a page that saves renames without answering has the new title by then.
    assert.equal(unansweredRename('Field notes, December', 'Field notes, December'), 'done');
    assert.equal(unansweredRename(' Field notes, December ', 'Field notes, December'), 'done');
    // The page put the old title back, or never reported one.
    assert.equal(unansweredRename('Field notes', 'Field notes, December'), 'failed');
    assert.equal(unansweredRename(undefined, 'Field notes, December'), 'failed');
  });
});

describe('the panel an address asks for', () => {
  it('reads ?panel=share|export and drops it from the address', () => {
    assert.equal(panelOf('http://h/a/art_1?panel=share'), 'share');
    assert.equal(panelOf('http://h/a/art_1?chat=1&panel=export'), 'export');
    assert.equal(panelOf('http://h/a/art_1?panel=comments'), null);
    assert.equal(panelOf('http://h/a/art_1'), null);
    assert.equal(addressWithout('http://h/a/art_1?panel=share&chat=1#z', 'panel'), '/a/art_1?chat=1#z');
    assert.equal(addressWithout('http://h/a/art_1?chat=1', 'panel'), null);
  });

  it('an Export tab asked for before the page reports formats shows once they come', () => {
    // A read-only version page has no folder zip, so its Export tab waits for formats.
    const store = useShell.getState();
    store.setReport({ saved: 'readonly' });
    store.openShare('export', { wait: true });
    assert.equal(useShell.getState().shareTab, 'share');
    assert.equal(useShell.getState().exportWanted, true);
    store.setReport({ saved: 'readonly', formats: [{ format: 'pdf' }] });
    assert.equal(useShell.getState().shareTab, 'export');
    assert.equal(useShell.getState().exportWanted, false);

    store.closeShare();
    store.setReport({ saved: 'readonly' });
    store.openShare('export');
    assert.equal(useShell.getState().exportWanted, false, 'only with wait');
    store.openShare('export', { wait: true });
    store.closeShare();
    store.setReport({ saved: 'readonly', formats: [{ format: 'pdf' }] });
    assert.equal(useShell.getState().shareTab, 'share', 'a closed panel forgets it');
    store.closeShare();
  });

  it('opens the Export tab at once on a page with no formats: the folder zip is always there', () => {
    const store = useShell.getState();
    store.setReport({});
    store.openShare('export', { wait: true });
    assert.equal(useShell.getState().shareTab, 'export');
    assert.equal(useShell.getState().exportWanted, false);
    store.closeShare();
  });
});

describe('the Share tab', () => {
  const guest = (id: string, patch: Partial<NonNullable<ShareView['guests']>[number]> = {}) => ({
    id,
    name: id,
    role: 'viewer' as const,
    joined: '2026-01-01T00:00:00Z',
    online: false,
    active: true,
    ...patch,
  });

  it('lists the people who joined online first, then the most recently seen', () => {
    const view: ShareView = {
      lan: true,
      links: {},
      guests: [
        guest('old', { seen: '2026-01-02T00:00:00Z' }),
        guest('never'),
        guest('here', { online: true, seen: '2026-01-01T00:00:00Z' }),
        guest('new', { seen: '2026-01-05T00:00:00Z' }),
      ],
    };
    assert.deepEqual(sortedGuests(view).map((g) => g.id), ['here', 'new', 'old', 'never']);
    assert.deepEqual(sortedGuests({ lan: false, links: {} }), []);
    assert.equal(view.guests?.[0]?.id, 'old', 'leaves the view alone');
  });

  it('names the network addresses with the port, the Tailscale one on its own line', () => {
    const view: ShareView = { lan: true, links: {}, port: 4801, addresses: ['192.168.1.5', '100.64.0.7', 'fe80::1'], tailnet: { address: '100.64.0.7', links: {} } };
    assert.deepEqual(shownAddresses(view), ['192.168.1.5:4801', '[fe80::1]:4801']);
    assert.deepEqual(shownAddresses({ lan: true, links: {}, addresses: ['10.0.0.2'] }), ['10.0.0.2']);
    assert.deepEqual(shownAddresses({ lan: true, links: {}, port: 80, addresses: ['100.64.0.7'], tailnet: { address: '100.64.0.7', links: {} } }), ['100.64.0.7:80']);
  });
});

describe('peers and following', async () => {
  const { MAX_CHROME_PEERS } = await import('@openartifactsai/protocol');
  const { followedPeer, inkOnColor, normalizeReport, offersFollow, ownName, peerColorOf, peerInitials } = await import('../src/shell/model.ts');

  it('keeps valid peers once each, and following as a key or null', () => {
    const report = normalizeReport({
      peers: [
        { key: 'p1', name: '  Ada Lovelace ', color: '#DC3C3D', self: true, followsYou: true },
        { key: 'p1', name: 'Again' },
        { key: 'bad key', name: 'Spaces' },
        { key: 'p2', name: '' },
        { key: 'p3', name: 'Grace', color: 'red', self: 'yes' },
      ],
      following: 'p3',
    });
    assert.deepEqual(report.peers, [
      { key: 'p1', name: 'Ada Lovelace', color: '#dc3c3d', self: true, followsYou: true },
      { key: 'p3', name: 'Grace' },
    ]);
    assert.equal(report.following, 'p3');
    assert.equal(offersFollow(report), true);
    assert.equal(followedPeer(report)?.name, 'Grace');
    assert.equal(normalizeReport({ following: null }).following, null);
    assert.equal(offersFollow(normalizeReport({ following: null })), true);
    assert.equal(offersFollow(normalizeReport({ following: 'no way' })), false);
    assert.equal(followedPeer(normalizeReport({ peers: [], following: 'gone' })), null);
  });

  it('lists at most MAX_CHROME_PEERS', () => {
    const peers = Array.from({ length: MAX_CHROME_PEERS + 5 }, (_, i) => ({ key: `p${i}`, name: `P ${i}` }));
    assert.equal(normalizeReport({ peers }).peers?.length, MAX_CHROME_PEERS);
  });

  it('draws avatars from names and colours', () => {
    assert.equal(peerInitials('ada lovelace byron'), 'AL');
    assert.equal(peerInitials('宝玉'), '宝');
    assert.equal(peerInitials('  '), '?');
    assert.equal(peerColorOf({ key: 'x', color: '#123456' }), '#123456');
    assert.equal(peerColorOf({ key: 'x' }), peerColorOf({ key: 'x' }));
    assert.equal(inkOnColor('#fbb315'), '#0b0b0b');
    assert.equal(inkOnColor('#257de0'), '#ffffff');
  });

  it('names the viewer only by a name of their own', () => {
    assert.equal(ownName('  Ada '), 'Ada');
    assert.equal(ownName('You'), '');
    assert.equal(ownName(''), '');
  });
});

describe('the Ask pane for an artifact no session owns', () => {
  it('lists the sessions online now, busy first, then by name; not offline ones or ones with no session id', () => {
    const at = (key: string, harness: string, session: string | null, live: boolean, status: 'running' | 'idle' | 'offline', title?: string) => ({
      key,
      harness,
      session,
      workspace: '/w',
      live,
      status,
      ...(title ? { title } : {}),
    });
    const listed = assignableSessions({
      harnesses: [
        { name: 'claude-code', title: 'Claude Code', agentName: 'Claude', connected: true, sessions: [] },
        { name: 'myide', title: 'myide', agentName: 'Agent', connected: true, sessions: [] },
      ],
      sessions: [
        at('myide:b', 'myide', 'b', true, 'idle'),
        at('claude-code:a', 'claude-code', 'a', true, 'idle', 'Landing page'),
        at('claude-code:off', 'claude-code', 'off', false, 'offline'),
        at('claude-code:busy', 'claude-code', 'busy', true, 'running'),
        at('myide:ws:x', 'myide', null, true, 'idle'),
      ],
    });
    assert.deepEqual(listed, [
      { key: 'claude-code:busy', label: 'Claude Code · busy', running: true },
      { key: 'claude-code:a', label: 'Claude Code · Landing page', running: false },
      { key: 'myide:b', label: 'myide · b', running: false },
    ]);
    assert.deepEqual(assignableSessions(null), []);
    assert.deepEqual(assignableSessions({ harnesses: [], sessions: [] }), []);
  });

  it('offers the sessions online, the apps that start a session, and names the agent apps that offer neither', () => {
    const adapter = (id: string, harness: string, caps: AdapterInfo['caps'], polling = false): AdapterInfo => ({ id, harness, caps, sessions: [], polling });
    const choices = handOverChoices({
      harnesses: [
        { name: 'dsh', title: 'DeepSeek Harness', agentName: 'Agent', connected: true, sessions: [] },
        { name: 'cursor', title: 'Cursor', agentName: 'Cursor', connected: true, sessions: [] },
        { name: 'copilot', title: 'GitHub Copilot', agentName: 'Copilot', connected: true, sessions: [] },
        { name: 'viewer', title: 'Viewer', agentName: 'Agent', connected: true, sessions: [] },
      ],
      adapters: [
        // Two windows of one app: offered once.
        adapter('c2', 'dsh', { tools: 'native', sessions: { start: true, models: true } }),
        adapter('c3', 'dsh', { tools: 'native', sessions: { start: true } }),
        // An agent app with no session online and no way to start one: named, for the prompt to be pasted there.
        adapter('c4', 'cursor', { tools: 'mcp' }),
        // One with a session online is picked by its session.
        adapter('c5', 'copilot', { tools: 'mcp' }),
        // A host that only shows pages is no agent app.
        adapter('c6', 'viewer', { open: true }),
        // A polling adapter cannot be called.
        adapter('c7', 'poller', { tools: 'cli', sessions: { start: true } }, true),
      ],
      sessions: [{ key: 'copilot:a', harness: 'copilot', session: 'a', workspace: null, live: true, status: 'idle', title: 'Landing page' }],
    });
    assert.deepEqual(choices, {
      sessions: [{ key: 'copilot:a', label: 'GitHub Copilot · Landing page', running: false }],
      apps: [{ adapter: 'c2', harness: 'dsh', label: 'DeepSeek Harness', models: true }],
      recent: [],
      idle: ['Cursor', 'poller'],
    });
    // Apps the daemon starts itself are offered too, once, and not also named for the prompt to be pasted into.
    const withStarters = handOverChoices({
      harnesses: [{ name: 'cursor', title: 'Cursor', agentName: 'Cursor', connected: true, sessions: [] }],
      adapters: [adapter('c2', 'dsh', { tools: 'native', sessions: { start: true } }), adapter('c4', 'cursor', { tools: 'mcp' })],
      sessions: [],
      starters: [
        { id: 'profile:antigravity', harness: 'antigravity', title: 'Antigravity', models: true },
        { id: 'profile:cursor', harness: 'cursor', title: 'Cursor', models: false },
        { id: 'profile:dsh', harness: 'dsh', title: 'DSH', models: false },
      ],
    });
    assert.deepEqual(withStarters.apps, [
      { adapter: 'profile:antigravity', harness: 'antigravity', label: 'Antigravity', models: true },
      { adapter: 'profile:cursor', harness: 'cursor', label: 'Cursor', models: false },
      { adapter: 'c2', harness: 'dsh', label: 'dsh', models: false },
    ]);
    assert.deepEqual(withStarters.idle, []);
    assert.deepEqual(handOverChoices(null), { sessions: [], apps: [], recent: [], idle: [] });
    // An older daemon lists no adapters.
    assert.deepEqual(handOverChoices({ harnesses: [], sessions: [] } as never), { sessions: [], apps: [], recent: [], idle: [] });
    // Sessions seen lately that the daemon can wake, in its order: named by the app, then the session's title, else
    // the folder it works in, else the start of its id.
    const withRecent = handOverChoices({
      harnesses: [{ name: 'codex', title: 'Codex', agentName: 'Codex', connected: false, sessions: [] }],
      adapters: [],
      sessions: [],
      recent: [
        { key: 'antigravity:c1', harness: 'antigravity', harnessTitle: 'Antigravity', session: 'c1', workspace: '/Users/me/site', seenAt: '2026-12-03T10:00:00.000Z' },
        { key: 'antigravity:0123456789ab', harness: 'antigravity', harnessTitle: 'Antigravity', session: '0123456789ab', workspace: null, seenAt: '2026-12-03T09:00:00.000Z' },
        { key: 'codex:t1', harness: 'codex', session: 't1', workspace: 'C:\\work\\app', title: 'Fix the header', seenAt: '2026-12-03T08:00:00.000Z' },
        { key: '', harness: 'codex', session: 't2', workspace: null, seenAt: '2026-12-03T07:00:00.000Z' },
      ],
    });
    assert.deepEqual(withRecent.recent, [
      { key: 'antigravity:c1', label: 'Antigravity · site', running: false, seenAt: '2026-12-03T10:00:00.000Z' },
      { key: 'antigravity:0123456789ab', label: 'Antigravity · 01234567', running: false, seenAt: '2026-12-03T09:00:00.000Z' },
      { key: 'codex:t1', label: 'Codex · Fix the header', running: false, seenAt: '2026-12-03T08:00:00.000Z' },
    ]);
    assert.deepEqual(recentSessions({ harnesses: [], recent: [{ key: 'x:1', harness: 'x', session: '1', workspace: 'C:\\work\\app', seenAt: '' }] })[0]!.label, 'x · app');

    // The picker holds the first session online, else the first app, else the session seen last, and keeps the
    // person's choice while it is offered.
    assert.equal(handOverPick(choices, ''), 'session:copilot:a');
    assert.equal(handOverPick(choices, 'app:c2'), 'app:c2');
    assert.equal(handOverPick(choices, 'session:gone'), 'session:copilot:a');
    assert.equal(handOverPick({ sessions: [], apps: choices.apps, recent: withRecent.recent, idle: [] }, ''), 'app:c2');
    assert.equal(handOverPick({ sessions: [], apps: choices.apps, recent: withRecent.recent, idle: [] }, 'session:codex:t1'), 'session:codex:t1');
    assert.equal(handOverPick({ sessions: [], apps: [], recent: withRecent.recent, idle: [] }, ''), 'session:antigravity:c1');
    assert.equal(handOverPick({ sessions: [], apps: [], recent: [], idle: [] }, 'app:c2'), '');
  });

  it('picks a new session\'s model and effort: the person\'s while still listed, else the app\'s default, else the first', () => {
    const list = {
      models: [
        { id: 'a/chat', label: 'Chat', group: 'A' },
        { id: 'a/think', label: 'Think', group: 'A', efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }], defaultEffort: 'high' },
        { id: 'b/plain', label: 'Plain', group: 'B', efforts: [{ id: 'on', label: 'On' }] },
      ],
      default: { model: 'a/think', effort: 'max' },
    };
    // Nothing chosen: the app's default model and the effort it said for it.
    assert.deepEqual(modelPick(list), { model: 'a/think', effort: 'max' });
    // The person's choice holds while it is listed; an effort the model does not offer falls back to the default's.
    assert.deepEqual(modelPick(list, { model: 'a/think', effort: 'low' }), { model: 'a/think', effort: 'low' });
    assert.deepEqual(modelPick(list, { model: 'a/think', effort: 'gone' }), { model: 'a/think', effort: 'max' });
    // Another model: its own default effort, else its first; none for a model that offers none.
    assert.deepEqual(modelPick({ ...list, default: { model: 'a/chat' } }, { model: 'a/think' }), { model: 'a/think', effort: 'high' });
    assert.deepEqual(modelPick(list, { model: 'b/plain', effort: 'low' }), { model: 'b/plain', effort: 'on' });
    assert.deepEqual(modelPick(list, { model: 'a/chat', effort: 'low' }), { model: 'a/chat', effort: '' });
    // A model no longer listed: back to the default; a default that is not listed: the first.
    assert.deepEqual(modelPick(list, { model: 'gone', effort: 'low' }), { model: 'a/think', effort: 'max' });
    assert.deepEqual(modelPick({ models: list.models, default: { model: 'gone' } }), { model: 'a/chat', effort: '' });
    // An app that names no default: the picker offers the app's own, which sends no model, and starts on it; the
    // person's choice of a listed model still holds, and so does going back to the app's own.
    assert.equal(offersAppDefault(list), false);
    assert.equal(offersAppDefault({ models: list.models }), true);
    assert.equal(offersAppDefault({ models: [] }), false);
    assert.equal(offersAppDefault(null), false);
    assert.deepEqual(modelPick({ models: list.models }), { model: '', effort: '' });
    assert.deepEqual(modelPick({ models: list.models }, { model: 'a/think', effort: 'low' }), { model: 'a/think', effort: 'low' });
    assert.deepEqual(modelPick({ models: list.models }, { model: '', effort: '' }), { model: '', effort: '' });
    // Nothing listed (still asked, or an app that lists none): nothing to say.
    assert.deepEqual(modelPick(null), { model: '', effort: '' });
    assert.deepEqual(modelPick({ models: [] }, { model: 'a/chat' }), { model: '', effort: '' });

    assert.deepEqual(
      modelGroups(list).map((g) => [g.group, g.models.map((m) => m.id)]),
      [['A', ['a/chat', 'a/think']], ['B', ['b/plain']]],
    );
    assert.deepEqual(modelGroups({ models: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }] }).map((g) => [g.group, g.models.length]), [['', 2]]);
    assert.deepEqual(modelGroups(null), []);
  });

  it('opens the Ask pane by itself only for an empty artifact no session owns, beside the page, until the person closed it', () => {
    const wide = { width: 1280, barHidden: false, closed: false };
    const empty = { empty: true, owner: null };
    assert.equal(askOpensByItself(empty, wide), true);
    assert.equal(askOpensByItself({ empty: false, owner: null }, wide), false, 'written: the editor keeps the width');
    assert.equal(askOpensByItself({ ...empty, owner: { harness: 'dsh', key: 'dsh:s1' } }, wide), false, 'it has its session');
    assert.equal(askOpensByItself({ ...empty, cloud: {} as never }, wide), false, 'a site has no session to hand it to');
    assert.equal(askOpensByItself({ ...empty, typeServer: { role: 'owner' } }, wide), false, 'a type server has no Ask pane');
    assert.equal(askOpensByItself(empty, { ...wide, width: ASK_BESIDE_MIN - 1 }), false, 'it would cover the page');
    assert.equal(askOpensByItself(empty, { ...wide, width: ASK_BESIDE_MIN }), true);
    assert.equal(askOpensByItself(empty, { ...wide, barHidden: true }), false, 'no bar, no pane');
    assert.equal(askOpensByItself(empty, { ...wide, closed: true }), false, 'the person closed it');
  });

  it('the take-over prompt names the artifact and says to adopt it first', () => {
    const text = takeOverText({ url: 'open-artifacts://artifact/art_1', title: 'Notes', typeTitle: 'Docs', root: '/w/notes' });
    assert.ok(text.includes('Artifact {action: "adopt", url: "open-artifacts://artifact/art_1"}'));
    assert.match(text, /Docs "Notes", folder \/w\/notes/);
    assert.match(text, /read it before you change it/);
    // An agent on another home than the app's stops rather than adopt the folder (a copy the app never sees).
    assert.ok(text.endsWith(TAKE_OVER_OTHER_HOME), text);
  });

  it('what the person says an empty artifact should be goes before its hand-over prompt', () => {
    const prompt = 'Take over artifact open-artifacts://artifact/art_1 (Design (canvas) "Untitled design", folder /w/d): …';
    assert.equal(withBrief('  A landing page for a note app\n', prompt), `A landing page for a note app\n\n${prompt}`);
    assert.equal(withBrief('', prompt), prompt);
    assert.equal(withBrief(' \n ', prompt), prompt);
  });
});

describe("the library's projects", () => {
  const list = [
    artifact('plan', { project: '/code/shop', root: '/home/me/OpenArtifacts/shop/plan' }),
    artifact('board', { project: '/code/shop', root: '/code/shop/artifacts/board' }),
    artifact('deck', { project: '/work/app' }),
    artifact('page', { project: '/play/app' }),
    artifact('note', { project: null }),
    artifact('old'),
  ];

  it('offers the projects by name, tells two of one name apart, and puts the artifacts of none last', () => {
    assert.equal(projectName('/code/shop/'), 'shop');
    assert.deepEqual(projectChoices(list, 'en'), [
      { project: '/play/app', label: 'app (play)', count: 1 },
      { project: '/work/app', label: 'app (work)', count: 1 },
      { project: '/code/shop', label: 'shop', count: 2 },
      { project: NO_PROJECT, label: '', count: 2 },
    ]);
    assert.deepEqual(projectChoices([artifact('a'), artifact('b', { project: null })], 'en'), [], 'no projects: nothing to choose between');
  });
});

describe('latestLoads', () => {
  /** A load whose answer comes when the test says. */
  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  }

  it('drops an older answer that arrives after a later load started (the trash read before a move, then after it)', async () => {
    const loads = latestLoads();
    const shown: string[][] = [];
    const before = deferred<string[]>();
    const after = deferred<string[]>();
    const first = loads.run(() => before.promise, (list) => shown.push(list), () => assert.fail('no failure'));
    const second = loads.run(() => after.promise, (list) => shown.push(list), () => assert.fail('no failure'));
    after.resolve(['art_1']);
    await second;
    before.resolve([]);
    await first;
    assert.deepEqual(shown, [['art_1']]);
  });

  it('shows answers in turn when each load ends before the next starts', async () => {
    const loads = latestLoads();
    const shown: number[] = [];
    await loads.run(async () => 1, (n) => shown.push(n), () => {});
    await loads.run(async () => 2, (n) => shown.push(n), () => {});
    assert.deepEqual(shown, [1, 2]);
  });

  it("reports only the latest load's failure, not an older one's", async () => {
    const loads = latestLoads();
    const failed: unknown[] = [];
    const shown: number[] = [];
    const older = deferred<number>();
    const first = loads.run(() => older.promise, (n) => shown.push(n), (error) => failed.push(error));
    await loads.run(async () => 2, (n) => shown.push(n), (error) => failed.push(error));
    older.reject(new Error('offline'));
    await first;
    assert.deepEqual(shown, [2]);
    assert.equal(failed.length, 0);
    await loads.run(() => Promise.reject<number>(new Error('down')), (n) => shown.push(n), (error) => failed.push((error as Error).message));
    assert.deepEqual(failed, ['down']);
  });

  it('says the list was asked for as soon as a load starts, before any answer', () => {
    const loads = latestLoads();
    assert.equal(loads.asked, false);
    void loads.run(() => new Promise<never>(() => {}), () => {}, () => {});
    assert.equal(loads.asked, true);
  });
});
