/** Project selection gives explicit project identity priority over the legacy folder fallback. */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PROJECT_SETTINGS_FILE, type ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon } from '../src/daemon.ts';

test('list mine does not mix explicitly different projects whose folders are nested', async () => {
  const parent = tempDir('oa-project-parent-');
  const child = join(parent, 'child');
  mkdirSync(join(parent, '.git'));
  mkdirSync(dirname(join(child, PROJECT_SETTINGS_FILE)), { recursive: true });
  writeFileSync(join(child, PROJECT_SETTINGS_FILE), '{}');
  const daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-project-shell-'), homeDir: tempDir('oa-project-no-home-') });
  try {
    const state = (await readDaemon())!;
    const call = (workspace: string, session: string, args: Record<string, unknown>) =>
      api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: args, caller: { harness: 'dsh', session, workspace } });
    const publish = async (workspace: string, session: string, title: string, folder?: string) => {
      const result = await call(workspace, session, { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never', ...(folder ? { folder } : { location: 'home' }) });
      assert.equal(result.error, undefined, JSON.stringify(result.error));
      return String(result.url);
    };
    const parentItem = await publish(parent, 'parent-maker', 'Project scope fixture parent', 'local-item');
    const childItem = await publish(child, 'child-maker', 'Project scope fixture child', 'local-item');
    const parentInChild = await publish(parent, 'parent-maker', 'Project scope fixture parent under child', 'child/parent-item');
    const parentHome = await publish(parent, 'parent-maker', 'Project scope fixture parent at home');
    const list = async (workspace: string, session: string, scope: 'mine' | 'all' = 'mine') => {
      const result = await call(workspace, session, { action: 'list', scope, query: 'Project scope fixture' });
      assert.equal(result.error, undefined, JSON.stringify(result.error));
      return (result.artifacts as Array<{ url: string }>).map(a => a.url).sort();
    };
    assert.deepEqual(await list(parent, 'peer'), [parentItem, parentInChild, parentHome].sort());
    assert.deepEqual(await list(child, 'peer'), [childItem]);
    assert.deepEqual(await list(child, 'parent-maker'), [childItem, parentItem, parentInChild, parentHome].sort(), 'same-session ownership remains visible');
    assert.deepEqual(await list(child, 'peer', 'all'), [childItem, parentItem, parentInChild, parentHome].sort(), 'explicit all is unchanged');
  } finally {
    daemon.close();
  }
});
