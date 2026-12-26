/**
 * Narrow, host-free CLI argument regression. The full process tests in cli-tool-json.test.ts remain the
 * integration checks. Load only the two function declarations that parse and dispatch tool JSON, not
 * the module's entrypoint (which can start a daemon). TypeScript's parser avoids matching braces in strings.
 * The real parser/dispatcher executes against fixture I/O and effect spies: no host, process or file is opened.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, it } from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('open-artifacts.ts', readFileSync(new URL('../src/bin/open-artifacts.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const declarations = source.statements.filter((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && (node.name?.text === 'toolJson' || node.name?.text === 'tool'));
assert.equal(declarations.length, 2, 'the CLI declares its argument reader and tool dispatcher');
const code = stripTypeScriptTypes(declarations.map(node => node.getText(source)).join('\n'), { mode: 'strip' });

interface Functions {
  toolJson(command: string, sub: string | undefined): string | undefined;
  tool(name: string, json: string | undefined): Promise<void>;
}
const LIST = '{"action":"list","scope":"types"}';

/** The CLI's host-facing effects are recorded, never performed. */
function fixture(rest: string[] = [], contents = LIST) {
  const calls: string[] = [];
  const argv = [...rest];
  const requests: unknown[] = [];
  const output: unknown[] = [];
  const bind = new Function('argv', 'readFileSync', 'resolvePath', 'die', 'caller', 'ensureDaemon', 'api', 'out', code + '\nreturn {toolJson, tool};');
  const functions = bind(
    argv,
    () => { calls.push('read'); return contents; },
    (file: string) => file,
    (message: string) => { throw new Error(message); },
    () => { calls.push('caller'); return { fixture: true }; },
    async () => { calls.push('host'); return { fixture: true }; },
    async (state: unknown, method: string, request: unknown) => { calls.push('dispatch'); requests.push({ state, method, request }); return { ok: true }; },
    (result: unknown) => output.push(result),
  ) as Functions;
  const run = (sub: string | undefined) => functions.tool('Artifact', functions.toolJson('artifact', sub));
  return { calls, argv, requests, output, run };
}

describe('CLI tool arguments before dispatch (host-free)', () => {
  for (const [name, sub, args] of [
    ['unexpected positional word', LIST, ['extra']],
    ['misspelled option', LIST, ['--workspce', 'fixture']],
    ['incomplete option before stdin', '-', ['--workspace']],
    ['duplicate option before file', '--file', ['fixture.json', '--harness', 'cli', '--harness', 'cli']],
    ['missing file argument', '--file', []],
    ['malformed environment-variable name', LIST, ['--session-env', 'lower']],
  ] as const) {
    it(name + ' is rejected before any I/O or dispatch', async () => {
      const f = fixture([...args]);
      await assert.rejects(async () => f.run(sub), /unexpected, duplicate or incomplete caller arguments|--file <path of a JSON file>/);
      assert.deepEqual(f.calls, []);
      assert.deepEqual(f.requests, []);
      assert.deepEqual(f.output, []);
    });
  }

  for (const [name, sub, args, reads] of [
    ['inline JSON', LIST, ['--workspace', 'fixture'], 0],
    ['stdin', '-', ['--harness', 'cli'], 1],
    ['file with BOM', '--file', ['fixture.json', '--workspace', 'fixture'], 1],
  ] as const) {
    it(name + ' reaches the synthetic dispatcher once', async () => {
      const f = fixture([...args], name === 'file with BOM' ? '\ufeff' + LIST : LIST);
      await f.run(sub);
      assert.deepEqual(f.calls, [...Array(reads).fill('read'), 'caller', 'host', 'dispatch']);
      assert.deepEqual(f.requests, [{ state: { fixture: true }, method: 'tools.call', request: { name: 'Artifact', arguments: JSON.parse(LIST), caller: { fixture: true } } }]);
      assert.deepEqual(f.output, [{ ok: true }]);
      assert.deepEqual(f.argv, sub === '--file' ? args.slice(1) : args);
    });
  }

  it('keeps the omitted JSON compatibility path', async () => {
    const f = fixture();
    await f.run(undefined);
    assert.deepEqual(f.calls, ['caller', 'host', 'dispatch']);
    assert.deepEqual(f.requests, [{ state: { fixture: true }, method: 'tools.call', request: { name: 'Artifact', arguments: {}, caller: { fixture: true } } }]);
  });
});
