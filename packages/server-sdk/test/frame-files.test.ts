/**
 * FileStore's hash cache on a filesystem with a coarse clock. ext4 stamps files at the kernel tick (a few ms), so two
 * writes of equally long content inside one tick share mtime and size there; a fine-grained filesystem never does.
 * Here every stat reports its mtime rounded down to the second, which makes that the case on any machine.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { FileStore } from '../src/frame/files.ts';
import { FrameCore } from '../src/frame/core.ts';

/** `node:fs` as a writable object: its typings mark the exports read-only. */
const writableFs = fs as { statSync: typeof fs.statSync };
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('FileStore on a coarse clock', () => {
  const realStat = fs.statSync;
  let root = '';

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'oa-files-'));
    writableFs.statSync = ((...args: Parameters<typeof realStat>) => {
      const st = realStat(...args);
      if (st && typeof st.mtimeMs === 'number') Object.defineProperty(st, 'mtimeMs', { value: Math.floor(st.mtimeMs / 1000) * 1000 });
      return st;
    }) as typeof realStat;
    syncBuiltinESMExports();
  });

  after(() => {
    writableFs.statSync = realStat;
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  });

  it('a page that publishes twice within one tick sees its own second write and can publish again', () => {
    const store = new FileStore(root);
    const first = store.publish({ 'a.txt': { data: Buffer.from('one'), ifMatch: null } });
    const second = store.publish({ 'a.txt': { data: Buffer.from('two'), ifMatch: first.shas['a.txt'] } });
    assert.equal(store.manifest().files['a.txt']?.sha256, sha('two'));
    assert.notEqual(second.version, first.version);
    const third = store.publish({ 'a.txt': { data: Buffer.from('six'), ifMatch: second.shas['a.txt'] } });
    assert.equal(third.changed[0]?.sha256, sha('six'));
  });

  it('a Page external write refreshes the manifest before the ordered rewire/files events', () => {
    const path = join(root, 'index.html');
    const stamp = new Date('2020-01-01T00:00:00Z');
    const put = (text: string): void => { writeFileSync(path, text); utimesSync(path, stamp, stamp); };
    put('one');
    const store = new FileStore(root, { ownIndex: true });
    const base = store.manifest();
    assert.equal(base.files['index.html']?.sha256, sha('one'));
    const events: unknown[] = [];
    const core = {
      pageMode: true, files: store, ver: base.ver, brokerGen: 1,
      rewire(reason: string): void { events.push({ t: 'rewired', reason, brokerGen: ++this.brokerGen }); },
      broadcast(event: unknown): void { events.push(event); },
    };
    const changed = (paths: string[]): boolean => FrameCore.prototype.filesChanged.call(core as unknown as FrameCore, paths);
    put('two');
    assert.equal(changed(['index.html']), true);
    const next = store.manifest();
    assert.notEqual(next.ver, base.ver);
    assert.equal(next.files['index.html']?.sha256, sha('two'));
    assert.deepEqual(events, [{ t: 'rewired', reason: 'files', brokerGen: 2 }, { t: 'files', ver: next.ver, paths: ['index.html'] }]);
    assert.equal(changed(['index.html']), false);
    assert.equal(events.length, 2);
    put('six');
    assert.equal(changed([]), true);
    assert.equal(store.manifest().files['index.html']?.sha256, sha('six'));
    assert.equal(core.brokerGen, 3);
    assert.equal(events.length, 4);
  });
});
