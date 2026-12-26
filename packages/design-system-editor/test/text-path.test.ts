import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTextPath } from '../src/lib/text-path.ts';

test('TSV paths use the same text-file path as CSV', () => {
  for (const path of ['assets/Other/rows.tsv', 'assets/Other/ROWS.TSV', 'tables/rows.Csv']) {
    assert.equal(isTextPath(path), true, path);
  }
});

test('existing supported text paths are still recognized', () => {
  for (const ext of ['md', 'mdx', 'json', 'htm', 'html', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'txt', 'svg', 'xml', 'csv', 'yml', 'yaml']) {
    assert.equal(isTextPath('assets/Other/fixture.' + ext), true, ext);
  }
});

test('binary paths and partial suffixes remain outside the text path', () => {
  for (const path of ['rows.xlsx', 'rows.tsv.zip', 'rows.tsv.bak', 'rows.tsvx', 'image.png', 'file.pdf', 'track.mp4', 'tsv']) {
    assert.equal(isTextPath(path), false, path);
  }
});
