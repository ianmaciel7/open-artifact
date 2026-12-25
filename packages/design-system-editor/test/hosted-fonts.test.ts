/**
 * Hosted (Google) families of a design system (#33): a stylesheet that fails to load is not a loaded family. Its link
 * goes away and the families it served are forgotten, so the next sync looks them up and links them again, once. Links
 * and families it did not serve are left alone, and an error from a link that is no longer on the page changes nothing.
 * The DOM here is a small fake (no browser): links are EventTargets in a head list.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, describe, it } from 'node:test';
import type { NormalizedTokens } from '@openartifactsai/design-system-core';

class FakeLink extends EventTarget {
  rel = '';
  href = '';
  dataset: Record<string, string> = {};
  readonly head: FakeLink[];
  constructor(head: FakeLink[]) {
    super();
    this.head = head;
  }
  get isConnected(): boolean {
    return this.head.includes(this);
  }
  remove(): void {
    const at = this.head.indexOf(this);
    if (at >= 0) this.head.splice(at, 1);
  }
}

const head: FakeLink[] = [];
const hostedLinks = (): FakeLink[] => head.filter((link) => link.dataset.hostedFont !== undefined);
const unescape = (value: string): string => value.replace(/\\(.)/g, '$1');
Object.assign(globalThis, {
  CSS: { escape: (value: string) => value.replace(/["\\]/g, '\\$&') },
  document: {
    head: { append: (link: FakeLink) => head.push(link) },
    createElement: () => new FakeLink(head),
    querySelector: (selector: string) => {
      const url = /^link\[data-hosted-font="(.*)"\]$/.exec(selector)?.[1];
      return url === undefined ? null : head.find((link) => link.dataset.hostedFont === unescape(url)) ?? null;
    },
  },
});

// The service takes the real catalog and stylesheet URLs from the ui package's font module; the package's index also
// exports `.tsx` components, which the test runner can't load.
const fontsModule = import.meta.resolve('@openartifactsai/ui/fonts');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: fontsModule, shortCircuit: true };
    return next(specifier, context);
  },
});

const { syncHostedFonts, useHostedFonts } = await import('../src/services/fonts.ts');

/** Tokens whose family stacks start with `families` (the only fields the sync reads). */
const tokens = (...families: string[]): NormalizedTokens =>
  ({ families: Object.fromEntries(families.map((family, i) => [`f${i}`, `"${family}", serif`])), groups: [], fonts: [] }) as unknown as NormalizedTokens;

/** Waits for the catalog lookups the sync started. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(check(), 'timed out');
}
const linkOf = (family: string): FakeLink | undefined => hostedLinks().find((link) => link.href === useHostedFonts.getState().urls[family]);

describe('hosted fonts service', () => {
  beforeEach(() => {
    head.length = 0;
    useHostedFonts.setState({ urls: {} });
  });

  it('a stylesheet that fails is removed and forgotten; the next sync links it again and it stays', async () => {
    syncHostedFonts(tokens('Lora'));
    await until(() => hostedLinks().length === 1);
    const first = hostedLinks()[0]!;
    const url = first.href;
    assert.equal(useHostedFonts.getState().urls.Lora, url);
    first.dispatchEvent(new Event('error'));
    assert.deepEqual(hostedLinks(), [], 'the failed link is taken off the page');
    assert.deepEqual(useHostedFonts.getState().urls, {}, 'and its family is no longer a loaded one');
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(hostedLinks(), [], 'no retry by itself: only the next sync links it again');

    syncHostedFonts(tokens('Lora'));
    await until(() => hostedLinks().length === 1);
    const second = hostedLinks()[0]!;
    assert.notEqual(second, first);
    assert.equal(second.href, url);
    assert.equal(useHostedFonts.getState().urls.Lora, url);
    second.dispatchEvent(new Event('load'));
    assert.deepEqual(hostedLinks(), [second], 'a stylesheet that loads stays');
  });

  it('leaves unrelated links and families alone, and forgets every family the failed URL served', async () => {
    const other = new FakeLink(head);
    other.rel = 'stylesheet';
    other.href = 'https://example.test/page.css';
    head.push(other);
    // Two spellings of one catalog family share a stylesheet URL.
    syncHostedFonts(tokens('Cardo', 'cardo', 'Merriweather'));
    await until(() => Object.keys(useHostedFonts.getState().urls).length === 3);
    const urls = { ...useHostedFonts.getState().urls };
    assert.equal(urls.Cardo, urls.cardo);
    assert.equal(hostedLinks().length, 2);
    linkOf('Cardo')!.dispatchEvent(new Event('error'));
    assert.deepEqual(useHostedFonts.getState().urls, { Merriweather: urls.Merriweather });
    assert.deepEqual(hostedLinks().map((link) => link.href), [urls.Merriweather]);
    assert.ok(other.isConnected, 'a link the service did not make stays');

    // Only the forgotten families are looked up again.
    syncHostedFonts(tokens('Cardo', 'cardo', 'Merriweather'));
    await until(() => Object.keys(useHostedFonts.getState().urls).length === 3);
    assert.deepEqual(useHostedFonts.getState().urls, urls);
    assert.deepEqual(hostedLinks().map((link) => link.href).sort(), [urls.Cardo, urls.Merriweather].sort());
  });

  it('ignores an error from a link no longer on the page', async () => {
    syncHostedFonts(tokens('Lato'));
    await until(() => hostedLinks().length === 1);
    const link = hostedLinks()[0]!;
    const urls = { ...useHostedFonts.getState().urls };
    link.remove();
    link.dispatchEvent(new Event('error'));
    assert.deepEqual(useHostedFonts.getState().urls, urls, 'a stale error forgets nothing');
  });

  it('a later sync neither looks up nor links a family that loaded again', async () => {
    syncHostedFonts(tokens('Oswald'));
    await until(() => hostedLinks().length === 1);
    const link = hostedLinks()[0]!;
    syncHostedFonts(tokens('Oswald'));
    syncHostedFonts(tokens('Oswald'));
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(hostedLinks(), [link]);

    link.dispatchEvent(new Event('error'));
    syncHostedFonts(tokens('Oswald'));
    syncHostedFonts(tokens('Oswald'));
    await until(() => hostedLinks().length === 1);
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(hostedLinks().length, 1, 'one new link after a failure, not one per sync');
  });
});
