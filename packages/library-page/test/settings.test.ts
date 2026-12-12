/**
 * The settings view's parts that run without a DOM: the routes it may call, its logic from the `./settings` entry, the
 * store's settings state, its words, and that its CSS covers every class it draws.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SHARES_ROUTES, SITES_ROUTES } from '@openartifactsai/protocol';
import type { PageApi } from '../src/api.ts';
import { en, zh } from '../src/i18n.ts';
import { SETTINGS_ROUTES, settingsRouteOf } from '../src/library/index.ts';
import { DEFAULT_USAGE_SORT, draftProblem, emptyDraft, limitsRequestOf, runtimeStanding, siteTypeOffer, sortUsageRows, usageCsv, type UsageRow } from '../src/settings/logic/index.ts';
import { SETTINGS_EN, SETTINGS_ZH } from '../src/settings/words.ts';
import { createPageStore, type PageHost } from '../src/store.ts';
import { PAGE_CSS } from '../src/styles.ts';

describe('settings routes', () => {
  it('lists every route the view calls, each with its method', () => {
    assert.ok(Object.isFrozen(SETTINGS_ROUTES));
    assert.deepEqual(Object.keys(SETTINGS_ROUTES).sort(), [
      'grants.list',
      'grants.revoke',
      'models.catalog',
      'models.list',
      'models.remove',
      'models.set',
      'models.test',
      'remotes.sync',
      'runtime.check',
      'runtime.status',
      'runtime.update',
      'sites',
      'sites.add',
      'sites.add.cancel',
      'sites.add.wait',
      'sites.default',
      'sites.probe',
      'sites.remove',
      'sites.settings',
      'sites.signin',
      'sites.signout',
      'types',
      'types.disable',
      'types.enable',
      'types.install',
      'types.new',
      'types.preview',
      'types.sites',
      'types.trust',
      'types.uninstall',
      'types.update',
      'usage.summary',
    ]);
    const reads = Object.entries(SETTINGS_ROUTES).filter(([, method]) => method === 'GET').map(([name]) => name).sort();
    assert.deepEqual(reads, ['grants.list', 'models.catalog', 'models.list', 'runtime.status', 'sites', 'types', 'types.sites', 'usage.summary']);
    assert.ok(Object.values(SETTINGS_ROUTES).every((method) => method === 'GET' || method === 'POST'));
  });

  it("has every route of the daemon's sites, and none of an artifact's shares (the Shell's own)", () => {
    for (const name of Object.values(SITES_ROUTES)) assert.ok(settingsRouteOf(name), name);
    assert.equal(SETTINGS_ROUTES[SITES_ROUTES.list], 'GET');
    for (const name of Object.values(SHARES_ROUTES)) assert.equal(settingsRouteOf(name), null, name);
  });

  it("takes only the table's names", () => {
    assert.equal(settingsRouteOf('models.list'), 'models.list');
    assert.equal(settingsRouteOf('types'), 'types');
    for (const name of ['artifacts', 'models.list ', 'toString', '__proto__', 'constructor', '', 42, null, undefined, { name: 'types' }]) {
      assert.equal(settingsRouteOf(name), null, String(name));
    }
  });
});

describe('settings logic, from its own entry', () => {
  it('checks the limits before it writes them', () => {
    assert.deepEqual(limitsRequestOf({ perArtifactPerHour: ' 30 ', maxOutputTokens: '4096' }), { request: { limits: { perArtifactPerHour: 30, maxOutputTokens: 4096 } } });
    assert.deepEqual(limitsRequestOf({ perArtifactPerHour: '0', maxOutputTokens: '1' }), { request: { limits: { perArtifactPerHour: 0, maxOutputTokens: 1 } } });
    assert.deepEqual(limitsRequestOf({ perArtifactPerHour: '1.5', maxOutputTokens: '4096' }), { problem: 'perArtifactPerHour' });
    assert.deepEqual(limitsRequestOf({ perArtifactPerHour: '10', maxOutputTokens: '0' }), { problem: 'maxOutputTokens' });
  });

  it('says the first problem of a source draft', () => {
    const draft = { ...emptyDraft('openai'), name: 'Work', models: { default: 'gpt-x', quick: '', complex: '' } };
    assert.equal(draftProblem(draft, []), null);
    assert.equal(draftProblem({ ...draft, name: ' ' }, []), 'sourceNameMissing');
    assert.equal(draftProblem({ ...draft, baseUrl: 'ftp://example.com' }, []), 'sourceEndpointBad');
    assert.equal(draftProblem({ ...draft, models: { default: '', quick: '', complex: '' } }, []), 'sourceModelMissing');
  });

  it("offers a site's type by how it stands here", () => {
    const page = 'https://types.example.com/t/chart';
    assert.deepEqual(siteTypeOffer({ page, standing: 'new', local: null }), { action: 'install', open: { url: page, auto: true } });
    assert.deepEqual(siteTypeOffer({ page, standing: 'clash', local: { id: 'chart', version: '1.0.0', scope: 'user' } }), {
      action: 'install-as',
      open: { url: page, auto: false },
    });
    assert.deepEqual(siteTypeOffer({ page, standing: 'update', local: { id: 'chart', version: '1.0.0', scope: 'user', installedFrom: page } }), { action: 'update', open: { update: 'chart' } });
    assert.deepEqual(siteTypeOffer({ page, standing: 'installed', local: null }), { action: 'none', label: 'installed' });
  });

  it('describes how the runtime stands in About, offering only a newer version', () => {
    const t = ((key: string, params?: Record<string, string>) => (params?.version ? `${key}:${params.version}` : key)) as never;
    const base = { running: '0.25.0', policy: { update: 'prompt', source: 'default' }, check: { at: '2026-12-07T01:33:12Z', available: '0.25.1' }, pending: null } as never;
    assert.deepEqual(runtimeStanding(base, t), { tone: 'info', text: 'updateAvailable:0.25.1' });
    assert.deepEqual(runtimeStanding({ ...(base as object), running: '0.25.1' } as never, t), { tone: 'success', text: 'versionUpToDate' });
    assert.deepEqual(runtimeStanding({ ...(base as object), pending: '0.25.1' } as never, t), { tone: 'info', text: 'versionPending:0.25.1' });
    assert.deepEqual(runtimeStanding({ ...(base as object), policy: { update: 'bundled', source: 'adapter' } } as never, t), { tone: 'info', text: 'versionPolicyBundled' });
  });

  it('sorts the usage rows and exports them as CSV', () => {
    const totals = (calls: number, tokens: number) => ({ calls, input: tokens, output: 0, estimated: 0, unreported: 0 });
    const row = (artifactId: string, title: string, calls: number, tokens: number): UsageRow => ({
      artifactId,
      title,
      source: 'Work',
      today: totals(0, 0),
      month: totals(calls, tokens),
      total: totals(calls, tokens),
    });
    const rows = [row('a', 'Few calls, many tokens', 1, 900), row('b', '=Many calls', 5, 100)];
    assert.deepEqual(sortUsageRows(rows, DEFAULT_USAGE_SORT).map((r) => r.artifactId), ['a', 'b']);
    assert.deepEqual(sortUsageRows(rows, { by: 'calls', period: 'month' }).map((r) => r.artifactId), ['b', 'a']);
    const csv = usageCsv(rows).split('\r\n');
    assert.equal(csv[0]?.split(',').slice(0, 4).join(','), 'artifact_id,title,source,today_calls');
    // A title that starts like a formula is written as text.
    assert.match(csv[2] ?? '', /^b,'=Many calls,Work,/);
  });
});

describe('settings state in the store', () => {
  const store = (events: (onEvent: () => void) => void) =>
    createPageStore({
      api: {
        list: async () => ({ artifacts: [], types: [] }),
        events(onEvent: () => void) {
          events(onEvent);
          return () => {};
        },
      } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as unknown as PageHost,
      t: (key) => key,
      eventDelayMs: 0,
    });

  it('opens a section, the first one, and closes again', () => {
    const page = store(() => {});
    assert.equal(page.getState().settings, null);
    page.getState().openSettings();
    assert.equal(page.getState().settings, '');
    page.getState().openSettings('usage');
    assert.equal(page.getState().settings, 'usage');
    page.getState().closeSettings();
    assert.equal(page.getState().settings, null);
  });

  it('closes a menu or a dialog that was open', () => {
    const page = store(() => {});
    page.setState({ menuFor: 'a', dialog: { kind: 'rename', artifact: { id: 'a' } } as never });
    page.getState().openSettings('types');
    assert.equal(page.getState().menuFor, null);
    assert.equal(page.getState().dialog, null);
  });

  it('counts the library events, so the sections read again', () => {
    let fire = () => {};
    const page = store((onEvent) => (fire = onEvent));
    const stop = page.getState().watchEvents();
    assert.equal(page.getState().changes, 0);
    fire();
    fire();
    assert.equal(page.getState().changes, 2);
    stop();
  });
});

describe('settings words', () => {
  const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it('has every word in both languages, with the same placeholders', () => {
    assert.deepEqual(Object.keys(SETTINGS_EN).sort(), Object.keys(SETTINGS_ZH).sort());
    for (const [key, text] of Object.entries(SETTINGS_ZH)) {
      const english = SETTINGS_EN[key as keyof typeof SETTINGS_EN];
      assert.ok(text.trim() && english.trim(), key);
      assert.deepEqual(params(text), params(english), key);
    }
  });

  it("are the page's words as they are, none of them taken by a word of the page's own", () => {
    for (const [key, text] of Object.entries(SETTINGS_ZH)) assert.equal((zh as Record<string, string>)[key], text, key);
    for (const [key, text] of Object.entries(SETTINGS_EN)) assert.equal((en as Record<string, string>)[key], text, key);
  });
});

describe('settings CSS', () => {
  const SETTINGS = fileURLToPath(new URL('../src/settings', import.meta.url));

  it('styles every class the view draws', () => {
    const used = new Set<string>();
    for (const name of readdirSync(SETTINGS).filter((n) => n.endsWith('.tsx'))) {
      const text = readFileSync(join(SETTINGS, name), 'utf8');
      // A class is named in a className value: "…", or {…} up to its first closing brace.
      for (const m of text.matchAll(/className=(?:"([^"]*)"|\{([^}]*)\})/g)) {
        for (const c of (m[1] ?? m[2] ?? '').matchAll(/oa-set-[a-z-]+/g)) used.add(c[0]);
      }
    }
    assert.ok(used.size > 40, `only ${used.size} classes found`);
    const missing = [...used].filter((c) => !new RegExp(`\\.${c}(?![a-z-])`).test(PAGE_CSS));
    assert.deepEqual(missing, []);
  });

  it('reads the success and warning tokens, each with a fallback, and the dark ones too', () => {
    assert.match(PAGE_CSS, /var\(--oa-page-success,#1f8a4c\)/);
    assert.match(PAGE_CSS, /var\(--oa-page-warning,#b26b00\)/);
    assert.match(PAGE_CSS, /:where\(\.oa-page\)\[data-theme=dark\]\{--oa-set-success:var\(--oa-page-success,#4cc38a\);--oa-set-warning:var\(--oa-page-warning,#e0a43c\)\}/);
  });
});
