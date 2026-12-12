/**
 * Settings → Sharing and the library's sharing, without a DOM: what a site offers in words, which sites can be the
 * default and when "None" means something, the automatic sharing switch, what turning a site off asks first, a site
 * turned off by this computer's setup, the address typed and plain http; and the library's Shared filter and its sites,
 * from `shares` and, without them, from the older fields.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SiteCaps, SitesView, SiteView } from '@openartifactsai/protocol';
import { isShared, NO_FILTERS, sharedOn, sharingSites, siteLabel, visibleArtifacts } from '../src/filters.ts';
import { en, fallbackTranslate, zh, type Key } from '../src/i18n.ts';
import { pageView } from '../src/library/shape.ts';
import type { PageArtifact } from '../src/library/routes.ts';
import {
  accountLines,
  autoShareOf,
  defaultChoices,
  fallbackDefault,
  mayAskPlainHttp,
  offByPreset,
  offersNone,
  removeTurnsAutoOff,
  secondSignIn,
  signInHost,
  siteAddressOf,
  siteHost,
  siteOffers,
  syncWords,
  turnOffPlan,
} from '../src/settings/logic/index.ts';

const t = fallbackTranslate;
const say = (lang: Record<Key, string>) => (key: Key, vars: Record<string, string> = {}) => lang[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');

const SNAPSHOT: SiteCaps = { snapshot: { access: ['link'], roles: ['viewer'], copy: true } };
const LIVE: SiteCaps = { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], people: ['email'] } };

const site = (id: string, over: Partial<SiteView> = {}): SiteView => ({
  id,
  name: id === 'local' ? 'This network' : id === 'official' ? 'Open Artifacts' : id,
  url: id === 'local' ? null : id === 'official' ? 'https://open-artifacts.ai' : `https://${id}.example.com`,
  builtin: id === 'local' || id === 'official',
  isDefault: false,
  enabled: true,
  account: null,
  state: 'signed_out',
  caps: id === 'local' ? { live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter', 'editor'] } } : SNAPSHOT,
  signedIn: [],
  shared: 0,
  ...over,
});

/** This network, the official site (the default) and `work`, a live site. */
const view = (over: Partial<SitesView> = {}, sites: SiteView[] = [site('local'), site('official', { isDefault: true }), site('work', { caps: LIVE })]): SitesView => ({
  enabled: true,
  sites,
  defaultSite: sites.find((s) => s.isDefault)?.id ?? null,
  autoShare: 'manual',
  ...over,
});

describe('what a site offers, in words', () => {
  it('says the official site of today: read-only snapshots, comment and edit coming soon', () => {
    const caps: SiteCaps = { snapshot: { access: ['link'], roles: ['viewer'], copy: true }, upcoming: { roles: ['commenter', 'editor'] } };
    assert.deepEqual(siteOffers({ id: 'official', caps }, t), ['Read-only snapshots', 'Coming soon: comment, edit']);
    assert.deepEqual(siteOffers({ id: 'official', caps }, say(zh)), ['只读快照', '即将开放：评论、编辑']);
  });

  it('says a live site by its roles, and snapshots with more than viewing by theirs', () => {
    assert.deepEqual(siteOffers({ id: 'work', caps: LIVE }, t), ['Collaboration: view, comment, edit']);
    assert.deepEqual(siteOffers({ id: 'work', caps: { live: { access: ['link'], roles: ['commenter', 'viewer'] } } }, t), ['Collaboration: view, comment']);
    assert.deepEqual(siteOffers({ id: 'team', caps: { snapshot: { access: ['link'], roles: ['viewer', 'commenter'] } } }, t), ['Snapshots: view, comment']);
    assert.deepEqual(siteOffers({ id: 'both', caps: { ...LIVE, ...SNAPSHOT } }, t), ['Collaboration: view, comment, edit', 'Read-only snapshots']);
  });

  it('says what an upgrade adds, leaving out what the site offers already', () => {
    const caps: SiteCaps = { ...SNAPSHOT, upgrade: { roles: ['viewer', 'commenter', 'editor'], people: true, url: 'https://open-artifacts.ai/account/plan' } };
    assert.deepEqual(siteOffers({ id: 'official', caps }, t), ['Read-only snapshots', 'Paid: comment, edit, sharing with people by name']);
    const live: SiteCaps = { ...SNAPSHOT, upcoming: { live: true, access: ['public', 'link'] } };
    assert.deepEqual(siteOffers({ id: 'official', caps: live }, t), ['Read-only snapshots', 'Coming soon: collaboration, public']);
  });

  it("says this network its own way, and nothing for a site that offers nothing", () => {
    assert.deepEqual(siteOffers(site('local'), t), ['People on the same network open it with a link, over plain HTTP']);
    assert.deepEqual(siteOffers({ id: 'odd', caps: {} }, t), []);
  });

  it("names a site by its host", () => {
    assert.equal(siteHost({ url: 'https://artifacts.acme.com' }), 'artifacts.acme.com');
    assert.equal(siteHost({ url: 'http://10.0.0.2:8080' }), '10.0.0.2:8080');
    assert.equal(siteHost({ url: null }), '');
  });
});

describe('the default site', () => {
  it('offers the sites that can be shared to: on, on the web, offering something, and the default it has whatever it is', () => {
    const sites = [
      site('local'),
      site('official', { isDefault: true }),
      site('off', { enabled: false }),
      site('broken', { state: 'unsupported', caps: {} }),
      site('down', { state: 'offline' }),
      site('work', { caps: LIVE }),
    ];
    assert.deepEqual(defaultChoices(view({}, sites)).map((s) => s.id), ['official', 'down', 'work']);
    // A default that cannot be shared to any more is still shown as the default.
    const odd = sites.map((s) => (s.id === 'broken' ? { ...s, isDefault: true } : { ...s, isDefault: false }));
    assert.deepEqual(defaultChoices(view({ defaultSite: 'broken' }, odd)).map((s) => s.id), ['official', 'broken', 'down', 'work']);
  });

  it('offers None only when choosing none leaves none: the daemon uses the official site while it is on, else the only added one', () => {
    assert.equal(fallbackDefault(view()), 'official');
    assert.equal(offersNone(view()), false);
    const officialOff = [site('local'), site('official', { enabled: false }), site('work', { caps: LIVE, isDefault: true })];
    assert.equal(fallbackDefault(view({}, officialOff)), 'work');
    assert.equal(offersNone(view({}, officialOff)), false);
    const two = [site('local'), site('official', { enabled: false }), site('work', { caps: LIVE, isDefault: true }), site('team')];
    assert.equal(fallbackDefault(view({}, two)), null);
    assert.equal(offersNone(view({}, two)), true);
    // No default now: None is what the menu shows.
    assert.equal(offersNone(view({ defaultSite: null }, [site('local'), site('official')])), true);
  });
});

describe('automatic sharing', () => {
  it('can be turned on only when the default site shares live and sharing to the web is on', () => {
    assert.deepEqual(autoShareOf(view()), { on: false, disabled: true, block: 'notLive', site: 'Open Artifacts' });
    const live = view({ defaultSite: 'work' }, [site('local'), site('official'), site('work', { caps: LIVE, isDefault: true })]);
    assert.deepEqual(autoShareOf(live), { on: false, disabled: false, block: null, site: 'work' });
    assert.equal(autoShareOf({ ...live, enabled: false }).block, 'webOff');
    assert.equal(autoShareOf({ ...live, enabled: false }).disabled, true);
    assert.equal(autoShareOf(view({ defaultSite: null }, [site('local')])).block, 'noDefault');
  });

  it('can always be turned off, saying why it waits', () => {
    const state = autoShareOf(view({ autoShare: 'auto' }));
    assert.equal(state.on, true);
    assert.equal(state.disabled, false);
    assert.equal(state.block, 'notLive');
  });
});

describe('turning a site off', () => {
  it('asks nothing for a site with no shares that is not the default', () => {
    const plan = turnOffPlan(view(), 'work')!;
    assert.equal(plan.ask, false);
    assert.equal(plan.shared, 0);
    assert.equal(plan.isDefault, false);
  });

  it('asks about its shares: hide only, or stop them too', () => {
    const plan = turnOffPlan(view({}, [site('local'), site('official', { isDefault: true }), site('work', { caps: LIVE, shared: 3 })]), 'work')!;
    assert.equal(plan.ask, true);
    assert.equal(plan.shared, 3);
  });

  it('asks for another default first when there is one, else says there will be none and automatic sharing stops', () => {
    const plan = turnOffPlan(view(), 'official')!;
    assert.equal(plan.isDefault, true);
    assert.deepEqual(plan.nextDefaults.map((s) => s.id), ['work']);
    assert.equal(plan.autoStops, false);
    const alone = view({ autoShare: 'auto' }, [site('local'), site('official', { isDefault: true }), site('off', { enabled: false })]);
    const last = turnOffPlan(alone, 'official')!;
    assert.deepEqual(last.nextDefaults, []);
    assert.equal(last.autoStops, true);
    assert.equal(turnOffPlan({ ...alone, autoShare: 'manual' }, 'official')!.autoStops, false);
  });

  it('has no plan for this network or a site that is not there', () => {
    assert.equal(turnOffPlan(view(), 'local'), null);
    assert.equal(turnOffPlan(view(), 'nowhere'), null);
  });

  it("knows the official site turned off by this computer's setup", () => {
    assert.equal(offByPreset(site('official', { preset: true, enabled: false })), true);
    assert.equal(offByPreset(site('official', { enabled: false })), false, 'turned off by the person');
    assert.equal(offByPreset(site('work', { preset: true, enabled: false })), false, 'an added preset site the person turned off');
  });
});

describe('adding a site', () => {
  it('reads a bare host as https, and offers plain http only beyond this computer', () => {
    assert.equal(siteAddressOf(' artifacts.acme.com '), 'https://artifacts.acme.com');
    assert.equal(siteAddressOf('http://10.0.0.2:8080'), 'http://10.0.0.2:8080');
    assert.equal(siteAddressOf(''), '');
    assert.equal(mayAskPlainHttp('http://10.0.0.2:8080'), true);
    assert.equal(mayAskPlainHttp('http://example.com'), true);
    assert.equal(mayAskPlainHttp('http://127.0.0.1:4000'), false);
    assert.equal(mayAskPlainHttp('http://localhost:4000'), false);
    assert.equal(mayAskPlainHttp('https://example.com'), false);
    assert.equal(mayAskPlainHttp('not an address'), false);
  });
});

describe("the library's sharing", () => {
  const item = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
    id,
    root: `/work/${id}`,
    type: 'design',
    typeTitle: 'Design',
    sessionId: '',
    ownerStatus: null,
    title: id,
    openedAt: '2026-11-14T11:00:00.000Z',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    pinned: false,
    shared: false,
    thumbnail: null,
    openable: true,
    viewUrl: '',
    ...over,
  });
  const list = [
    item('web-only', { shares: [{ site: 'official', sync: 'snapshot', url: 'https://openartifacts.net/a/x' }], webShare: { url: 'https://openartifacts.net/a/x', manage: '' } }),
    item('lan', { shared: true, shares: [{ site: 'local', sync: 'live', url: 'http://192.168.1.2:4800/s/abc' }] }),
    item('work', { shares: [{ site: 'work', sync: 'live', url: 'https://work.example.com/a/1' }] }),
    item('nowhere', { shares: [] }),
    // An older daemon: no `shares`, the older fields only.
    item('old-lan', { shared: true }),
    item('old-web', { webShare: { url: 'https://openartifacts.net/a/y', manage: '' } }),
    item('old-none'),
  ];
  const query = { query: '', now: Date.parse('2026-11-14T12:00:00.000Z'), locale: 'en' };
  const ids = (filters: Partial<typeof NO_FILTERS>) => visibleArtifacts(list, { ...query, filters: { ...NO_FILTERS, sort: 'name', ...filters } }).map((a) => a.id);

  it('counts a share on any site, and the older fields where there are no shares', () => {
    assert.deepEqual(ids({ sharing: 'shared' }), ['lan', 'old-lan', 'old-web', 'web-only', 'work']);
    assert.deepEqual(ids({ sharing: 'private' }), ['nowhere', 'old-none']);
    assert.equal(isShared(item('x', { shared: true, shares: [] })), false, 'shares win over the older field');
  });

  it('narrows to one site, and lists the sites with how many, this network first', () => {
    assert.deepEqual(ids({ sharing: 'shared', site: 'official' }), ['web-only']);
    assert.deepEqual(ids({ sharing: 'shared', site: 'local' }), ['lan', 'old-lan']);
    assert.deepEqual(ids({ sharing: 'shared', site: 'web' }), ['old-web']);
    assert.deepEqual([...sharingSites(list)], [
      ['local', 2],
      ['official', 1],
      ['work', 1],
      ['web', 1],
    ]);
    assert.deepEqual(sharedOn(item('both', { shared: true, webShare: { url: 'u', manage: '' } })), ['local', 'web']);
  });

  it('names the sites in the words of the page', () => {
    assert.equal(siteLabel(t, 'local'), 'This network');
    assert.equal(siteLabel(t, 'official'), 'Open Artifacts');
    assert.equal(siteLabel(t, 'web'), 'the web');
    assert.equal(siteLabel(t, 'work'), 'work');
    assert.equal(siteLabel(t, 'https://share.acme.com'), 'share.acme.com');
    assert.equal(en['card.sharedOn'].includes('{sites}') && zh['card.sharedOn'].includes('{sites}'), true);
  });

  it("reads the daemon's shares into the page's shape, and leaves them out for an answer without them", () => {
    const view = pageView(
      {
        id: 'a',
        shares: [
          { site: 'official', sync: 'snapshot', url: 'https://openartifacts.net/a/x', access: 'link', role: 'viewer', state: 'on' },
          { site: 'local', sync: 'live', url: null, access: 'restricted', state: 'on' },
          { site: '', sync: 'live', url: null, access: 'link', state: 'on' },
        ],
      },
      'dsh',
    );
    assert.deepEqual(view.shares, [
      { site: 'official', sync: 'snapshot', url: 'https://openartifacts.net/a/x' },
      { site: 'local', sync: 'live', url: null },
    ]);
    assert.equal('shares' in pageView({ id: 'b' }, 'dsh'), false);
  });
});

describe('a site with both ways: its accounts, the second sign-in, removing the default site', () => {
  const BOTH: SiteCaps = { ...SNAPSHOT, ...LIVE };
  const en_ = say(en);
  const zh_ = say(zh);
  const two = (over: Partial<SiteView> = {}) => site('official', { caps: BOTH, liveUrl: 'https://live.example.com', ...over });

  it('one line per way when the two accounts differ; one when they are the same person; "not signed in" for none', () => {
    const pat = { name: 'Pat', email: 'pat@example.com' };
    const kim = { name: 'Kim' };
    assert.deepEqual(accountLines(two({ account: pat, accounts: { snapshot: pat, live: kim }, signedIn: ['snapshot', 'live'] }), en_), [
      'The version I update: signed in as Pat (pat@example.com)',
      'Live: signed in as Kim',
    ]);
    assert.deepEqual(accountLines(two({ account: pat, accounts: { snapshot: pat, live: pat }, signedIn: ['snapshot', 'live'] }), en_), ['Signed in as Pat (pat@example.com)']);
    assert.deepEqual(accountLines(two({ account: pat, accounts: { snapshot: pat }, signedIn: ['snapshot'] }), en_), ['The version I update: signed in as Pat (pat@example.com)']);
    assert.deepEqual(accountLines(two({ account: kim, accounts: { snapshot: pat, live: kim }, signedIn: ['snapshot', 'live'] }), zh_), ['我更新的版本：以 Pat (pat@example.com) 登录', '实时：以 Kim 登录']);
    assert.deepEqual(accountLines(site('work', { caps: LIVE, account: kim, signedIn: ['live'] }), en_), ['Signed in as Kim']);
    assert.deepEqual(accountLines(site('work', { caps: LIVE }), en_), [en.sharingSignedOut]);
    assert.deepEqual(accountLines(site('local'), en_), []);
  });

  it('signed in for one way only: the other is offered, approved at its own origin (live at the Link endpoint)', () => {
    assert.deepEqual(secondSignIn(two({ signedIn: ['snapshot'], state: 'ready' })), { sync: 'live', host: 'live.example.com' });
    assert.deepEqual(secondSignIn(two({ signedIn: ['live'], state: 'ready' })), { sync: 'snapshot', host: 'open-artifacts.ai' });
    assert.equal(secondSignIn(two({ signedIn: ['snapshot', 'live'] })), null, 'both');
    assert.equal(secondSignIn(two({ signedIn: [] })), null, 'neither: the ordinary sign-in');
    assert.equal(secondSignIn(site('work', { caps: LIVE, signedIn: ['live'] })), null, 'one way only');
    assert.equal(secondSignIn(two({ signedIn: ['snapshot'], enabled: false })), null, 'turned off');
    assert.equal(signInHost(two(), 'live'), 'live.example.com');
    assert.equal(signInHost(site('official', { caps: BOTH }), 'live'), 'open-artifacts.ai');
    assert.equal(signInHost(two(), undefined), 'open-artifacts.ai');
  });

  it('removing the default site that automatic sharing goes to turns it off; any other removal does not', () => {
    const def = site('work', { caps: LIVE, isDefault: true });
    assert.equal(removeTurnsAutoOff({ autoShare: 'auto', defaultSite: 'work' }, def), true);
    assert.equal(removeTurnsAutoOff({ autoShare: 'manual', defaultSite: 'work' }, def), false);
    assert.equal(removeTurnsAutoOff({ autoShare: 'auto', defaultSite: 'official' }, site('work', { caps: LIVE })), false);
  });
});

describe("a site's live artifacts and this computer: the sync line", () => {
  const sync = (over: Partial<NonNullable<SiteView['sync']>> = {}): NonNullable<SiteView['sync']> => ({
    remote: 'cloud',
    connected: true,
    reachable: true,
    artifacts: 3,
    pending: 0,
    conflicts: 0,
    lastSyncAt: '2026-12-12T18:00:00.000Z',
    ...over,
  });
  const when = { ago: () => '3 minutes ago', clock: () => '21:00' };
  const words = (s: NonNullable<SiteView['sync']>) => syncWords(s, say(en), when);

  it('says when they last synced, and nothing else when all went up', () => {
    assert.deepEqual(words(sync()), { facts: 'Synced 3 minutes ago', mirror: null, problem: null });
    assert.equal(words(sync({ lastSyncAt: null })).facts, 'Not synced yet');
  });

  it('counts what waits to go up and the conflicting copies kept aside', () => {
    assert.equal(words(sync({ pending: 1, conflicts: 2 })).facts, 'Synced 3 minutes ago · 1 change waiting to go up · 2 conflicting copies kept aside in _agent/conflicts/');
  });

  it('says a spent daily quota first: edits wait here until it resets, changes there still come down', () => {
    const out = words(sync({ pending: 2, writesPausedUntil: '2026-12-13T00:00:00.000Z', error: 'quota', code: 'quota' }));
    assert.equal(out.problem?.kind, 'quota');
    assert.match(out.problem!.text, /daily free quota.*after 21:00/);
  });

  it('says offline, then any other error, with the edits kept', () => {
    assert.equal(words(sync({ reachable: false, error: 'fetch failed', code: 'connect_failed' })).problem?.kind, 'offline');
    assert.deepEqual(words(sync({ error: 'The site refused.', code: 'forbidden' })).problem, { kind: 'forbidden', text: 'Syncing stopped: The site refused.' });
  });

  it('says the offline copy and what could not be copied, in Chinese too', () => {
    assert.equal(words(sync({ mirror: { lastAt: null, copies: 4, deletes: 0, failed: 1 } })).mirror, 'Offline copy: 4 of your artifacts there are kept on this computer too · 1 could not be copied (open-artifacts remote status says why)');
    const zhWords = syncWords(sync({ pending: 1, mirror: { lastAt: null, copies: 2, deletes: 0, failed: 0 } }), say(zh), when);
    assert.equal(zhWords.facts, '3 minutes ago同步过 · 1 处改动等待上传');
    assert.equal(zhWords.mirror, '离线副本：你在那里的 2 个作品也保存在这台电脑上');
  });
});
