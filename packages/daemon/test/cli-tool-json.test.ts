/**
 * `open-artifacts artifact | data | comments` take their JSON as one argument, or, where the shell drops the double
 * quotes inside an argument (Windows PowerShell 5.1 and cmd pass `'{"a":"b"}'` on as `{a:b}`), from a file
 * (`--file <path>`, a UTF-8 byte order mark left out) or from stdin (`-`). JSON whose quotes were dropped is said to be
 * so, before any daemon starts.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { LOCAL_REFUSALS } from '@openartifactsai/protocol';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const LIST = '{"action":"list","scope":"types","note":"我的 \\"文档\\""}';

/** Runs the command line in a home of its own (and a HOME of its own), `input` on its stdin. */
function run(args: string[], home: string, input?: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, HOME: join(home, 'user'), USERPROFILE: join(home, 'user'), OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => done({ code, out, err }));
    child.stdin.end(input ?? '');
  });
}

function stopDaemonOf(home: string): void {
  try {
    const { pid } = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as { pid: number };
    process.kill(pid, 'SIGKILL');
  } catch {
    /* none */
  }
}

test('JSON whose quotes the shell dropped, a file not there, --file with no path: said, and no daemon starts', async () => {
  const home = tempDir('open-artifacts-tool-json-');
  const dropped = await run(['artifact', '{action:list,scope:types}'], home);
  assert.equal(dropped.code, 1);
  assert.match(dropped.err, /the shell dropped the double quotes of the JSON .*--file <path>/);
  const missing = await run(['data', '--file', join(home, 'nothing.json')], home);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /data: cannot read .*nothing\.json/);
  const bare = await run(['comments', '--file'], home);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /comments --file <path of a JSON file>/);
  const broken = await run(['artifact', '-'], home, '{"action":');
  assert.equal(broken.code, 1);
  assert.match(broken.err, /the argument is JSON.*--file <path>, or - for stdin/);
  assert.equal(existsSync(join(home, 'daemon.json')), false, 'no daemon was started');
});

test('the JSON from a file (UTF-8 with a byte order mark, as Windows PowerShell writes it) and from stdin', { timeout: 60_000 }, async () => {
  const home = tempDir('open-artifacts-tool-json-');
  try {
    const file = join(home, 'request.json');
    writeFileSync(file, `${String.fromCharCode(0xfeff)}${LIST}\r\n`, 'utf8');
    const byFile = await run(['artifact', '--file', file], home);
    assert.equal(byFile.code, 0, byFile.err);
    const listed = JSON.parse(byFile.out) as { error?: unknown; content?: unknown };
    assert.equal(listed.error, undefined, byFile.out);
    const byStdin = await run(['artifact', '-'], home, LIST);
    assert.equal(byStdin.code, 0, byStdin.err);
    assert.deepEqual(JSON.parse(byStdin.out), listed);
    const byArgument = await run(['artifact', LIST], home);
    assert.equal(byArgument.code, 0, byArgument.err);
    assert.deepEqual(JSON.parse(byArgument.out), listed);
    // No argument at all is still `{}`: it reaches the daemon.
    const omitted = await run(['artifact'], home);
    assert.doesNotMatch(omitted.err, /the argument is/);
    const asEmptyObject = await run(['artifact', '{}'], home);
    assert.deepEqual([omitted.code, omitted.out], [asEmptyObject.code, asEmptyObject.out], omitted.err);
    // An action only a hosted server has: the same unsupported answer as the daemon's MCP, and exit 1 (#121).
    const hosted = await run(['artifact', '{"action":"empty_trash"}'], home);
    assert.equal(hosted.code, 1, hosted.err);
    const { code, message, fix } = LOCAL_REFUSALS.empty_trash;
    assert.deepEqual((JSON.parse(hosted.out) as { error?: unknown }).error, { code, message, fix });
  } finally {
    stopDaemonOf(home);
  }
});

test('JSON that is not an object is refused, from an argument, stdin or a file, and no daemon starts', { timeout: 60_000 }, async () => {
  const home = tempDir('open-artifacts-tool-json-');
  const file = join(home, 'request.json');
  writeFileSync(file, '[]', 'utf8');
  const refused: [string, string[], string?][] = [
    ...['null', '[]', '[1]', '42', '"x"', 'true'].map((json): [string, string[]] => ['Artifact', ['artifact', json]]),
    ['ArtifactData', ['data', '-'], 'null'],
    ['ArtifactComments', ['comments', '--file', file]],
  ];
  try {
    for (const [name, args, input] of refused) {
      const result = await run(args, home, input);
      assert.equal(result.code, 1, `${args.join(' ')}: ${result.out}${result.err}`);
      assert.ok(result.err.includes(`${name}: the argument is a JSON object, like '{"action": "list", "scope": "types"}'`), result.err);
      assert.equal(existsSync(join(home, 'daemon.json')), false, `no daemon was started by ${args.join(' ')}`);
    }
  } finally {
    stopDaemonOf(home);
  }
});

test('JSON given and empty (argument, stdin, a file with nothing or a byte order mark only) is refused, and no daemon starts', { timeout: 60_000 }, async () => {
  const home = tempDir('open-artifacts-tool-json-');
  const empty = join(home, 'empty.json');
  const bomOnly = join(home, 'bom.json');
  writeFileSync(empty, '', 'utf8');
  writeFileSync(bomOnly, String.fromCharCode(0xfeff), 'utf8');
  const refused: [string, string[], string?][] = [
    ['Artifact', ['artifact', '']],
    ['ArtifactData', ['data', '-'], ''],
    ['ArtifactComments', ['comments', '--file', empty]],
    ['Artifact', ['artifact', '--file', bomOnly]],
  ];
  try {
    for (const [name, args, input] of refused) {
      const result = await run(args, home, input);
      assert.equal(result.code, 1, `${args.join(' ')}: ${result.out}${result.err}`);
      assert.ok(result.err.includes(`${name}: the argument is JSON, like '{"action": "list", "scope": "types"}'`), result.err);
      assert.equal(existsSync(join(home, 'daemon.json')), false, `no daemon was started by ${args.join(' ')}`);
    }
  } finally {
    stopDaemonOf(home);
  }
});

test('unexpected, duplicate or incomplete caller flags are refused before the daemon starts', { timeout: 60_000 }, async () => {
  const home = tempDir('open-artifacts-tool-json-');
  const file = join(home, 'request.json');
  writeFileSync(file, LIST, 'utf8');
  const refused: [string[], string?][] = [
    [['artifact', LIST, 'extra']],
    [['artifact', LIST, '--workspce', home]],
    [['artifact', LIST, '--workspace']],
    [['artifact', LIST, '--workspace', '--session', 'agent']],
    [['data', '-', '--session'], LIST],
    [['comments', '--file', file, '--harness', 'cli', '--harness', 'other']],
    [['comments', '--file', file, '--session-env', '']],
    [['comments', '--file', file, '--session-env', 'bad-name']],
    [['artifact', LIST, '--session-env', 'lower']],
    [['artifact', LIST, '--session-env', 'bad-name', '--session', 'manual']],
    [['data', '--file', join(home, 'missing.json'), '--unknown', 'fixture']],
  ];
  try {
    for (const [args, input] of refused) {
      const result = await run(args, home, input);
      assert.equal(result.code, 1, result.out + result.err);
      assert.match(result.err, /unexpected, duplicate or incomplete caller arguments/);
      assert.equal(existsSync(join(home, 'daemon.json')), false, 'no daemon was started');
    }
  } finally {
    stopDaemonOf(home);
  }
});

test('documented caller flags still work after inline JSON, stdin and a file', { timeout: 60_000 }, async () => {
  const home = tempDir('open-artifacts-tool-json-');
  const file = join(home, 'request.json');
  writeFileSync(file, LIST, 'utf8');
  const scope = ['--workspace', home, '--harness', 'cli'];
  try {
    for (const [args, input] of [
      [['artifact', LIST, ...scope], undefined],
      [['artifact', '-', ...scope], LIST],
      [['artifact', '--file', file, ...scope], undefined],
    ] as [string[], string?][]) {
      const result = await run(args, home, input);
      assert.equal(result.code, 0, result.err);
      assert.equal((JSON.parse(result.out) as { error?: unknown }).error, undefined);
    }
  } finally {
    stopDaemonOf(home);
  }
});
