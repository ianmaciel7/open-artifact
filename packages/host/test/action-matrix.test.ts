/**
 * The action matrix (docs/references/mcp-action-matrix.md) is rendered from the tool definitions in code: it fails here
 * when the committed file is stale, when a tool gains an action the host neither handles nor refuses, and when a
 * refusal it lists is not what the host answers.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ARTIFACT_ACTIONS, COMMENTS_ACTIONS, DATA_ACTIONS, TOOL_DEFINITIONS } from '@openartifactsai/protocol';
import { HOSTED_ARGS, HOSTED_REFUSALS, HOSTED_URL_ARGS, type HostedRefusal } from '../src/core/mcp/tools.ts';
import { ACTION_MATRIX_FILE, actionRefusal, HOSTED_NOTES, hostedArgsOf, renderActionMatrix, stubHostTools } from '../src/node/action-matrix.ts';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const LOCAL = { Artifact: ARTIFACT_ACTIONS, ArtifactData: DATA_ACTIONS, ArtifactComments: COMMENTS_ACTIONS } as const;

const hostedActions = (): Map<string, string[]> => {
  const tools = stubHostTools({ copyPage: async () => ({ files: 0, bytes: 0 }), removeArtifact: async () => undefined }).definitions();
  return new Map(tools.map((tool) => {
    const schema = tool.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
    return [String(tool.name), [...(schema?.properties?.action?.enum ?? [])]];
  }));
};

describe('action matrix', () => {
  it('is the committed file, as rendered from the code (run node scripts/build-action-matrix.mjs)', () => {
    const committed = readFileSync(join(repo, ACTION_MATRIX_FILE), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(renderActionMatrix(), committed, `${ACTION_MATRIX_FILE} is stale: run node scripts/build-action-matrix.mjs`);
  });

  it('is deterministic and has one row per local and hosted action', () => {
    const text = renderActionMatrix();
    assert.equal(renderActionMatrix(), text);
    assert.ok(!text.includes('\r'));
    const hosted = hostedActions();
    for (const [tool, actions] of Object.entries(LOCAL)) {
      for (const action of new Set([...actions, ...(hosted.get(tool) ?? [])])) {
        assert.match(text, new RegExp(`^\\| \`${tool}\` \\| \`${action}\` \\|`, 'm'), `${tool} ${action} has a row`);
      }
    }
  });

  it('every action of the three tools, local or hosted, is handled by the host or refused', () => {
    const hosted = hostedActions();
    for (const tool of TOOL_DEFINITIONS) {
      const local = LOCAL[tool.name];
      const actions = new Set([...local, ...(hosted.get(tool.name) ?? [])]);
      assert.ok(hosted.has(tool.name), `the host lists ${tool.name}`);
      for (const action of local) assert.ok(hosted.get(tool.name)!.includes(action), `the host lists ${tool.name} ${action} (or refuses it once listed)`);
      for (const action of actions) {
        assert.ok(hostedArgsOf(tool.name, action) || actionRefusal(tool.name, action), `${tool.name} ${action}: add its arguments to HOSTED_ARGS or a refusal to HOSTED_REFUSALS`);
      }
      for (const action of Object.keys(HOSTED_ARGS[tool.name])) assert.ok(actions.has(action), `HOSTED_ARGS.${tool.name}.${action} is an action`);
    }
    for (const action of Object.keys(HOSTED_URL_ARGS)) assert.ok(action in HOSTED_ARGS.Artifact, `HOSTED_URL_ARGS.${action}`);
    for (const key of Object.keys(HOSTED_NOTES)) {
      const [tool, action] = key.split(' ') as [string, string];
      assert.ok(hosted.get(tool)?.includes(action), `HOSTED_NOTES "${key}" names an action`);
    }
    for (const refusal of Object.values(HOSTED_REFUSALS) as HostedRefusal[]) {
      for (const action of refusal.action.split(', ')) assert.ok(hosted.get(refusal.tool)?.includes(action), `refusal of ${refusal.tool} ${action}`);
    }
  });

  it('the actions it lists as refused are refused by the host, with its message', async () => {
    const tools = stubHostTools();
    for (const refusal of Object.values(HOSTED_REFUSALS) as HostedRefusal[]) {
      if (refusal.arg !== undefined) continue;
      const result = await tools.call(refusal.tool, { action: refusal.action });
      assert.deepEqual((result as { error?: unknown }).error, { code: refusal.code, message: refusal.message, fix: refusal.fix }, `${refusal.tool} ${refusal.action}`);
    }
    const share = await tools.call('Artifact', { action: 'share', links: 'on' });
    assert.equal((share as { error?: { code?: string } }).error?.code, HOSTED_REFUSALS.shareChange.code);
  });
});
