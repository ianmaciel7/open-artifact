/**
 * The action matrix (docs/references/mcp-action-matrix.md) is rendered from the tool definitions in code: it fails here
 * when the committed file is stale, when a tool gains an action the host neither handles nor refuses, and when a
 * refusal it lists is not what the host answers.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { frameActions } from '@openartifactsai/server-sdk/frame/core';
import { localFrameActions } from '@openartifactsai/server-sdk/frame/snapshot-action';
import { ARTIFACT_ACTIONS, COMMENTS_ACTIONS, DATA_ACTIONS, LOCAL_REFUSALS, TOOL_DEFINITIONS, TOOL_SCHEMAS, localRefusalOf, type LocalRefusal } from '@openartifactsai/protocol';
import { HOSTED_ARGS, HOSTED_REFUSALS, HOSTED_URL_ARGS, type HostedRefusal } from '../src/core/mcp/tools.ts';
import { ACTION_MATRIX_FILE, actionRefusal, HOSTED_NOTES, hostedArgsOf, localActionRefusal, renderActionMatrix, stubHostTools } from '../src/node/action-matrix.ts';
import { readMcpTypes } from '../src/node/mcp.ts';
import { makeMcpHost } from './mcp-fixture.ts';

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

  it('every hosted-only Artifact action is refused locally as unsupported, and what the daemon refuses the host takes (#121)', () => {
    const hosted = hostedActions();
    for (const tool of TOOL_DEFINITIONS) {
      const local = LOCAL[tool.name] as readonly string[];
      for (const action of hosted.get(tool.name) ?? []) {
        if (local.includes(action)) continue;
        assert.ok(localActionRefusal(tool.name, action), `${tool.name} ${action} is hosted only: add its refusal to LOCAL_REFUSALS`);
        assert.equal(localRefusalOf(tool.name, { action })?.code, 'unsupported', `${tool.name} ${action}`);
      }
    }
    for (const refusal of Object.values(LOCAL_REFUSALS) as LocalRefusal[]) {
      for (const action of refusal.action.split(', ')) {
        assert.ok(hosted.get(refusal.tool)?.includes(action), `LOCAL_REFUSALS: the host lists ${refusal.tool} ${action}`);
        if (refusal.arg === undefined) {
          assert.ok(!(LOCAL[refusal.tool] as readonly string[]).includes(action), `LOCAL_REFUSALS: ${refusal.tool} ${action} is a local action`);
          continue;
        }
        const args = hostedArgsOf(refusal.tool, action);
        const localSchema = Object.keys(TOOL_SCHEMAS[refusal.tool].properties);
        for (const arg of refusal.arg.split(', ')) {
          assert.ok([...(args?.plain ?? []), ...(args?.withUrl ?? [])].includes(arg), `LOCAL_REFUSALS: the host takes ${refusal.tool} ${action} ${arg}`);
          assert.ok(!localSchema.includes(arg), `LOCAL_REFUSALS: ${arg} is in the local schema of ${refusal.tool}`);
        }
      }
    }
    // The matrix says so in its Local column.
    const text = renderActionMatrix();
    assert.match(text, /^\| `Artifact` \| `empty_trash` \| no \(`unsupported`\) \|/m);
    assert.match(text, /^## Refused locally$/m);
  });

  it("lists the page type's actions, local and hosted (#121)", () => {
    const text = renderActionMatrix();
    const start = text.indexOf('## Page actions');
    assert.ok(start >= 0, 'the matrix has a page actions section');
    const rows = text.slice(start, text.indexOf('\n## ', start + 1)).split('\n').filter((line) => line.startsWith('| `'));
    const visible = (actions: typeof frameActions): string[] => Object.keys(actions).filter((name) => !actions[name]!.hidden);
    for (const name of visible(localFrameActions)) assert.ok(rows.some((line) => line.startsWith(`| \`${name}\` |`)), `page ${name} has a row`);
    assert.ok(!rows.some((line) => line.includes('open-artifacts.')), 'no reserved action has a row');
    // The hosted page type writes its list by hand (node/mcp.ts): it has to name what the frame core serves.
    const page = readMcpTypes(join(repo, 'artifact-types'), { pages: true }).get('page');
    assert.deepEqual(page?.actions.map((a) => a.name).sort(), visible(frameActions).sort());
    assert.ok(rows.some((line) => line.startsWith('| `snapshot` | yes | yes, differs |')), 'snapshot differs on hosted');
  });

  it('the arguments it lists as refused are refused by the host, with its message', async (t) => {
    const host = await makeMcpHost();
    t.after(() => host.close());
    const ada = await host.person('Ada');
    const token = (await host.connect(ada.cookie)).access_token;
    const artifact = await host.artifact(ada.user, {}, { type: 'data' });
    const url = `open-artifacts://artifact/${artifact.id}`;
    // A call that would reach each refusal; batch takes its argument inside writes[].
    const callOf = (action: string, arg: string): Record<string, unknown> => {
      const value = { [arg]: 'x' };
      if (action === 'batch') return { action, url, writes: [{ op: 'set', path: 'c/d', data: {}, ...value }] };
      if (arg === 'folder' || arg === 'location') return { action, type_url: 'open-artifacts://type/data', ...value };
      return { action, url, ...(action === 'query' ? { collection: 'c' } : action === 'share' || action === 'publish' ? {} : { path: 'c/d' }), ...(action === 'set' || action === 'update' ? { data: {} } : {}), ...value };
    };
    for (const refusal of Object.values(HOSTED_REFUSALS) as HostedRefusal[]) {
      if (refusal.arg === undefined) continue;
      for (const action of refusal.action.split(', ')) {
        for (const arg of refusal.arg.split(', ')) {
          const result = await host.tool(token, refusal.tool, callOf(action, arg));
          assert.deepEqual(result.error, { code: refusal.code, message: refusal.message, ...(refusal.fix ? { fix: refusal.fix } : {}) }, `${refusal.tool} ${action} ${arg}`);
        }
      }
    }
    // Outside where the matrix says those refusals apply, the argument is just one the action does not take.
    for (const [tool, args] of [['ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: 'c/d', data: {} }], file_path: 'x' }], ['Artifact', { action: 'publish', type_url: 'open-artifacts://type/data', file_path: 'x' }]] as const) {
      const result = await host.tool(token, tool, args);
      assert.deepEqual(result.error, { code: 'invalid_argument', message: 'file_path is not supported for this hosted action.' }, `${tool} ${args.action}`);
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
