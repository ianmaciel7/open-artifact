import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDcDocument, supportScriptTag } from '../src/document.ts';
import { decodeEntities } from '../src/html.ts';

/**
 * Regression: the parser found `<head>`, `<x-dc>` and `<title>` with patterns whose time grew with the square of the
 * source when a file repeated a tag's start and never closed it (code scanning: polynomial regular expression on
 * uncontrolled data). An agent's file reaches this parser, so the file's size must bound the time.
 */

/** The patterns the parser used before; what it finds must stay the same on every input. */
const OLD = {
  support(source: string): string | null {
    const head = /<head(?:\s[^>]*)?>([\s\S]*?)<\/head>/i.exec(source)?.[1];
    return head?.match(/<script src="(?:\.\/|(?:\.\.\/)+)support\.js"><\/script>/)?.[0] ?? null;
  },
  templateStart(source: string): number | null {
    const open = /<x-dc(\s[^>]*)?>/i.exec(source);
    if (!open) return null;
    const start = open.index + open[0].length;
    return source.toLowerCase().lastIndexOf('</x-dc>') < start ? null : start;
  },
  title(source: string): string | null {
    const start = OLD.templateStart(source);
    const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(start === null ? source : source.slice(0, start));
    return match ? decodeEntities(match[1]!.trim()) : null;
  },
  head(source: string): { start: number; end: number } | null {
    const open = /<head(\s[^>]*)?>/i.exec(source);
    const close = source.toLowerCase().indexOf('</head>');
    return open && close > open.index ? { start: open.index + open[0].length, end: close } : null;
  },
};

/** A small seeded generator (mulberry32), so a failure can be run again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  '<head', '<HEAD', '<head>', '<head\t', '<head lang="a">', '<header>', '<headx', '</head>', '</HEAD>',
  '<x-dc', '<X-DC>', '<x-dc >', '<x-dc\n id="a">', '<x-dcx>', '</x-dc>',
  '<title', '<title>', '<TITLE a="b">', '<titles>', '</title>', '</TITLE>',
  '<script src="./support.js"></script>', '<script src="../../support.js"></script>',
  '>', '<', ' ', '\n', 'a', '&amp;', 'İ', '<html lang="pt">',
];

describe('document: finding the head, the template and the title', () => {
  it('finds what the old patterns found, on generated sources', () => {
    const seed = Number(process.env.DC_TAGS_SEED ?? Date.now() % 2147483647);
    const next = random(seed);
    for (let round = 0; round < 4000; round += 1) {
      let source = '';
      const length = 1 + Math.floor(next() * 14);
      for (let i = 0; i < length; i += 1) source += PIECES[Math.floor(next() * PIECES.length)];
      const where = `seed ${seed} (DC_TAGS_SEED), round ${round}: ${JSON.stringify(source)}`;
      const doc = parseDcDocument(source);
      assert.equal(supportScriptTag(source), OLD.support(source), `support tag, ${where}`);
      assert.equal(doc.template?.start ?? null, OLD.templateStart(source), `template, ${where}`);
      assert.equal(doc.title, OLD.title(source), `title, ${where}`);
      assert.deepEqual(doc.head ? { start: doc.head.start, end: doc.head.end } : null, OLD.head(source), `head, ${where}`);
    }
  });

  it('reads a source that repeats an unclosed tag start in time that follows its size', () => {
    for (const start of ['<head\t', '<head>a', '<x-dc\t', '<title', '<title>a']) {
      const source = start.repeat(60_000);
      const began = performance.now();
      parseDcDocument(source);
      supportScriptTag(source);
      const took = performance.now() - began;
      assert.ok(took < 1500, `${JSON.stringify(start)} repeated 60000 times took ${Math.round(took)} ms`);
    }
  });
});
