import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ExportFonts } from '../src/lib/export-fonts.ts';

it('embeds offline fonts for the text used, caches downloads and writes license notices', async () => {
  const calls: string[] = [];
  const fonts = new ExportFonts(async input => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('https://fonts.googleapis.com')) return new Response("@font-face{font-family:'Source Serif 4';src:url(https://fonts.gstatic.com/a.woff2);unicode-range:U+0020-007F}@font-face{src:url(https://fonts.gstatic.com/unused.woff2);unicode-range:U+3040-309F}");
    return new Response(Uint8Array.of(1, 2));
  });
  const link = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Source+Serif+4">';
  const points = new Set([65]);
  assert.match(await fonts.inline(link, points), /data:font\/woff2;base64,AQI=/);
  await fonts.inline(link, points);
  assert.equal(calls.length, 2);
  assert.match(await fonts.notice(), /Source Serif 4[\s\S]*Copyright[\s\S]*OPEN FONT LICENSE/i);
});

const points = new Set([65]);
const sheetLink = (family: string) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${family}">`;

/**
 * Awaits `work` while holding a handle of this process: the abort that ends these hosts is `AbortSignal.timeout`, whose
 * timer is unref'd. Node 24's test runner waits for a test's promise; Node 22's ends the process as soon as the event
 * loop is empty, and the test is reported cancelled instead of awaited.
 */
async function held<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(() => undefined, 50);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

const never = (signal: AbortSignal | null | undefined) => new Promise<never>((_, reject) => {
  signal?.addEventListener('abort', () => reject(signal.reason));
});
const stalledBody = (signal: AbortSignal | null | undefined) => new ReadableStream<Uint8Array>({
  start(controller) { signal?.addEventListener('abort', () => controller.error(signal.reason)); },
});

it('stops waiting on a font host that never answered', async () => {
  const calls: string[] = [];
  const fonts = new ExportFonts(async (input, init) => {
    calls.push(String(input));
    return never(init?.signal);
  }, 30);
  assert.equal(await held(fonts.inline(sheetLink('A'), points)), sheetLink('A'));
  const started = Date.now();
  assert.equal(await held(fonts.inline(sheetLink('B'), points)), sheetLink('B'));
  assert.ok(Date.now() - started < 25);
  assert.equal(calls.length, 1);
  assert.deepEqual([...fonts.missing], ['A', 'B']);
});

it('keeps asking a host that answered but sent a font too slowly', async () => {
  const fontCalls: string[] = [];
  const fonts = new ExportFonts(async (input, init) => {
    const url = new URL(String(input));
    if (url.host === 'fonts.googleapis.com') {
      return new Response(`@font-face{src:url(https://fonts.gstatic.com/${url.searchParams.get('family')}.woff2);unicode-range:U+0020-007F}`);
    }
    fontCalls.push(url.pathname);
    return new Response(stalledBody(init?.signal));
  }, 30);
  assert.equal(await held(fonts.inline(sheetLink('A'), points)), sheetLink('A'));
  assert.equal(await held(fonts.inline(sheetLink('B'), points)), sheetLink('B'));
  assert.deepEqual(fontCalls, ['/A.woff2', '/B.woff2']);
});

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u32 = (...values: number[]): number[] => values.flatMap((value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
/** A TrueType font with one table, OS/2, whose `fsType` is `fsType` (all the embedding check reads). */
const truetype = (fsType: number): Uint8Array<ArrayBuffer> => Uint8Array.from([
  ...u32(0x00010000), ...u16(1, 0, 0, 0), ...Array.from('OS/2', (char) => char.charCodeAt(0)), ...u32(0, 28, 10), ...u16(4, 500, 400, 5, fsType),
]);

// #34: the one-file HTML keeps its fonts, so a font file is inlined only when its own embedding flags allow it. One
// that does not (Restricted License, bitmap only) or that cannot be read keeps its Google Fonts link, and is named.
it('leaves a font file whose flags forbid embedding linked, and names its family apart from offline ones', async () => {
  const files: Record<string, Uint8Array<ArrayBuffer>> = {
    Restricted: truetype(0x0002),
    Bitmap: truetype(0x0200),
    Damaged: truetype(0).slice(0, 20),
    Editable: truetype(0x0008),
    Print: truetype(0x0004),
  };
  const fonts = new ExportFonts(async (input) => {
    const url = new URL(String(input));
    if (url.host === 'fonts.googleapis.com') {
      return new Response(`@font-face{font-family:x;src:url(https://fonts.gstatic.com/${url.searchParams.get('family')}.ttf);unicode-range:U+0020-007F}`);
    }
    return new Response(files[url.pathname.slice(1, -'.ttf'.length)]);
  });
  for (const family of ['Restricted', 'Bitmap', 'Damaged']) {
    assert.equal(await fonts.inline(sheetLink(family), points), sheetLink(family), `${family} keeps its link`);
  }
  for (const family of ['Editable', 'Print']) assert.match(await fonts.inline(sheetLink(family), points), /<style>@font-face\{font-family:x;src:url\("data:font\/ttf;base64,/, family);
  assert.deepEqual([...fonts.notEmbeddable], ['Restricted', 'Bitmap', 'Damaged']);
  assert.deepEqual([...fonts.missing], [], 'they were downloaded: not a network problem');
  const notice = await fonts.notice();
  assert.match(notice, /Editable[\s\S]*Print/);
  assert.doesNotMatch(notice, /Restricted|Bitmap|Damaged/, 'the notice lists only embedded families');
  // The answer is kept for the export: the same file is not downloaded or embedded later.
  assert.equal(await fonts.inline(sheetLink('Restricted'), points), sheetLink('Restricted'));
});

// #34: one link can name several families. Only the family whose own file forbids embedding is named as not embedded;
// the others in that link stay linked with it, so they need a network connection.
it('names only the blocked family of a stylesheet link that names several', async () => {
  const fonts = new ExportFonts(async (input) => {
    const url = new URL(String(input));
    if (url.host === 'fonts.googleapis.com') {
      return new Response([
        "@font-face{font-family:'Open Sans';src:url(https://fonts.gstatic.com/open.ttf);unicode-range:U+0020-007F}",
        "@font-face{font-family:'Locked';src:url(https://fonts.gstatic.com/locked.ttf);unicode-range:U+0020-007F}",
        '@font-face{font-family:"Bitmap Only";src:url(https://fonts.gstatic.com/bitmap.ttf);unicode-range:U+0020-007F}',
      ].join(''));
    }
    return new Response({ '/open.ttf': truetype(0), '/locked.ttf': truetype(0x0002), '/bitmap.ttf': truetype(0x0200) }[url.pathname]);
  });
  const link = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Open+Sans&amp;family=Locked&amp;family=Bitmap+Only:wght@400">';
  assert.equal(await fonts.inline(link, points), link, 'the link is kept');
  assert.deepEqual([...fonts.notEmbeddable], ['Locked', 'Bitmap Only']);
  assert.deepEqual([...fonts.missing], ['Open Sans'], 'left linked with them');
  assert.equal(await fonts.notice(), '');
});

// #34: a link whose families mix a blocked file and a failed download keeps the known reason for the blocked one:
// only the family whose download failed needs a network connection.
it('keeps the blocked family apart when another family of the same link fails to download', async () => {
  const fonts = new ExportFonts(async (input) => {
    const url = new URL(String(input));
    if (url.host === 'fonts.googleapis.com') {
      return new Response([
        "@font-face{font-family:'Locked';src:url(https://fonts.gstatic.com/locked.ttf);unicode-range:U+0020-007F}",
        "@font-face{font-family:'Open';src:url(https://fonts.gstatic.com/open.ttf);unicode-range:U+0020-007F}",
      ].join(''));
    }
    if (url.pathname === '/open.ttf') return new Response('gone', { status: 404 });
    // The blocked file answers after the failed one, so a failure seen first must not hide it.
    await new Promise(resolve => setTimeout(resolve, 20));
    return new Response(truetype(0x0002));
  });
  const link = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Locked&amp;family=Open">';
  assert.equal(await fonts.inline(link, points), link, 'the link is kept');
  assert.deepEqual([...fonts.notEmbeddable], ['Locked']);
  assert.deepEqual([...fonts.missing], ['Open']);
  assert.equal(await fonts.notice(), '');
});
