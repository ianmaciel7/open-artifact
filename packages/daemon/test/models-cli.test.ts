/**
 * Command-line sources (`models/cli/`) against a fake command line (`fixtures/fake-cli.mjs`, never a real agent's):
 * text streams as it is printed; the final text, model and usage come from the output (estimated when it has none);
 * a cancel and the time limit end the process and what it started; a failure tells the page fixed words and keeps the
 * end of standard error as its detail; only a known effort is passed on; an
 * empty answer is the gateway's `empty_completion`; it runs in an empty folder that is removed afterwards, with a small
 * environment. Also: `generate` in profiles (kept from shipped and the person's own, never from an adapter's),
 * `cliAvailable` and `cliSources`.
 */

import { tempDir } from './helpers.ts';
import { processIsAlive } from '@openartifactsai/harness-kit';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRounds, SampleFailure, type RoundRequest } from '@openartifactsai/model-gateway';
import type { HarnessGenerate, HarnessProfile } from '@openartifactsai/protocol';
import { addUserProfile, generateOf, harnessProfile, saveAdapterProfile, sanitizeAdapterProfile, shippedProfilesDir, validGenerate } from '../src/harness-profiles.ts';
import { CLI_FAILURE_MESSAGES, childEnv, cliAvailable, cliNote, cliNoteCode, cliSources, createCliProvider, runCli, type CliRunOptions } from '../src/models/cli/index.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-cli.mjs');

/** A `generate` that runs the fake command line with `env` (and a report file it writes). */
function fake(env: Record<string, string>, extra: Partial<HarnessGenerate> = {}): { generate: HarnessGenerate; report: () => Record<string, unknown> } {
  const file = join(tempDir('open-artifacts-cli-report-'), 'report.json');
  return {
    generate: {
      command: [[process.execPath, FAKE]],
      args: ['--system', '${system}', ['--model', '${model}']],
      input: 'stdin',
      output: 'claude-stream-json',
      isolation: 'no-tools',
      env: { FAKE_REPORT: file, ...env },
      ...extra,
    },
    report: () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>,
  };
}

const delta = (text: string): string => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }, parent_tool_use_id: null });
const resultLine = (text: string, usage?: object): string => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, ...(usage ? { usage } : {}) });

const request = (content = 'Hello', extra: Partial<RoundRequest> = {}): RoundRequest => ({ system: 'Be brief.', turns: [{ role: 'user', content }], model: 'sonnet', maxOutputTokens: 1000, ...extra });



async function gone(pid: number, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!processIsAlive(pid)) return true;
    await new Promise((done) => setTimeout(done, 25));
  }
  return !processIsAlive(pid);
}

test('a round streams deltas as they are printed, reports the model and exact usage, and passes arguments and stdin', async () => {
  const tmpRoot = tempDir('open-artifacts-cli-tmp-');
  const { generate, report } = fake({
    FAKE_DELAY: '60',
    FAKE_LINES: JSON.stringify([
      JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-sonnet-x' }),
      delta('Hel'),
      delta('lo'),
      resultLine('Hello', { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 2 }),
    ]),
  });
  const provider = createCliProvider('fake', generate, { label: 'Fake CLI', tmpRoot });
  const seen: Array<{ text: string; at: number }> = [];
  const start = Date.now();
  const result = await provider.round(request('Say ${model} hi'), (text) => text && seen.push({ text, at: Date.now() - start }), new AbortController().signal);
  assert.deepEqual(seen.map((s) => s.text), ['Hel', 'lo']);
  // One printed at a time, not all at the end.
  assert.ok(seen[1]!.at - seen[0]!.at >= 40, `deltas ${seen[0]!.at}ms and ${seen[1]!.at}ms apart`);
  assert.equal(result.text, 'Hello');
  assert.equal(result.stop, 'end');
  assert.equal(result.model, 'claude-sonnet-x');
  assert.deepEqual(result.usage, { input: 15, output: 2 });
  const got = report();
  assert.deepEqual(got.argv, ['--system', 'Be brief.', '--model', 'sonnet']);
  // `${system}` is an argument, so the prompt is the turn alone, as written (never filled in again).
  assert.equal(got.stdin, 'Say ${model} hi');
  // An empty folder, removed afterwards.
  assert.deepEqual(got.files, []);
  assert.ok(String(got.cwd).includes('open-artifacts-cli-'));
  assert.equal(existsSync(String(got.cwd)), false);
  assert.deepEqual(readdirSync(tmpRoot), []);
});

test('the environment is the small list plus the profile’s own: no keys, no session markers', async () => {
  const saved = { ...process.env };
  try {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.CLAUDECODE = '1';
    process.env.OPEN_ARTIFACTS_TEST_VALUE = 'from-daemon';
    const env = childEnv({ command: 'x', args: [], input: 'stdin', output: 'text', isolation: 'no-tools', env: { EXTRA: '${env:OPEN_ARTIFACTS_TEST_VALUE}', MISSING: '${env:OPEN_ARTIFACTS_NOT_SET}' } });
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.NO_COLOR, '1');
    assert.equal(env.EXTRA, 'from-daemon');
    assert.equal(env.MISSING, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.CLAUDECODE, undefined);
    assert.equal(env.OPEN_ARTIFACTS_HOME, undefined);
  } finally {
    process.env = saved;
  }
  const { generate, report } = fake({ FAKE_LINES: JSON.stringify([resultLine('ok')]) });
  await createCliProvider('fake', generate, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal);
  const names = report().env as string[];
  assert.ok(!names.includes('OPEN_ARTIFACTS_HOME'));
  assert.ok(names.includes('FAKE_REPORT'));
});

test('no ${system} argument: the instructions go first in the prompt; no model: no --model; usage estimated', async () => {
  const { generate, report } = fake({ FAKE_STDIN: 'echo' }, { args: [['--model', '${model}']], output: 'text' });
  const provider = createCliProvider('fake', generate, { label: 'Fake' });
  assert.equal(provider.describe().stream, false);
  const result = await provider.round(request('Hello', { model: '' }), () => undefined, new AbortController().signal);
  assert.equal(result.text, '<instructions>\nBe brief.\n</instructions>\n\nHello');
  assert.deepEqual(report().argv, []);
  assert.equal(result.usage?.estimated, true);
  assert.equal(result.usage?.output, Math.ceil(result.text.length / 4));
  // No model reported nor asked for: the harness's name.
  assert.equal(result.model, 'fake');
});

test('input "arg": the prompt is the ${prompt} argument and standard input is closed', async () => {
  const { generate, report } = fake({ FAKE_STDIN: 'ignore', FAKE_LINES: JSON.stringify([resultLine('done')]) }, { input: 'arg', args: ['-p', '${prompt}'] });
  const result = await createCliProvider('fake', generate, { label: 'Fake' }).round(request('-x what'), () => undefined, new AbortController().signal);
  assert.equal(result.text, 'done');
  const argv = report().argv as string[];
  assert.equal(argv[0], '-p');
  assert.match(argv[1]!, /^<instructions>\nBe brief\.\n<\/instructions>\n\n-x what$/);
});

test('a command that never reads its standard input still answers', async () => {
  const { generate } = fake({ FAKE_STDIN: 'ignore', FAKE_LINES: JSON.stringify([resultLine('fine')]) });
  const result = await createCliProvider('fake', generate, { label: 'Fake' }).round(request('x'.repeat(512 * 1024)), () => undefined, new AbortController().signal);
  assert.equal(result.text, 'fine');
});

test('a cancel ends the command and the process it started, promptly, and removes the folder', async () => {
  const { generate, report } = fake({ FAKE_HANG: '1', FAKE_STDIN: 'ignore', FAKE_LINES: JSON.stringify([delta('part')]) });
  const controller = new AbortController();
  const provider = createCliProvider('fake', generate, { label: 'Fake', killGraceMs: 300 });
  const round = provider.round(request(), (text) => text && setTimeout(() => controller.abort(), 50), controller.signal);
  const started = Date.now();
  await assert.rejects(round, (error: SampleFailure) => error.code === 'cancelled' && error.text === 'part');
  assert.ok(Date.now() - started < 3000);
  const got = report();
  assert.ok(await gone(got.pid as number), 'the command ended');
  assert.ok(await gone(got.child as number), 'what it started ended');
  assert.equal(existsSync(String(got.cwd)), false);
});

test('a command that ends by itself takes along what it started in its group and left running', async () => {
  const { generate, report } = fake({ FAKE_WORKER: '1', FAKE_LINES: JSON.stringify([delta('done'), resultLine('done')]) });
  const result = await createCliProvider('fake', generate, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal);
  assert.equal(result.text, 'done');
  const got = report();
  assert.ok(await gone(got.pid as number), 'the command ended');
  assert.ok(await gone(got.worker as number), 'the helper it left running ended with it');
});

const runOptions = (extra: Partial<CliRunOptions>): CliRunOptions => ({
  command: process.execPath,
  args: [],
  cwd: tempDir('open-artifacts-cli-run-'),
  env: process.env,
  signal: new AbortController().signal,
  timeoutMs: 10_000,
  maxStdoutBytes: 1024 * 1024,
  maxStderrBytes: 4096,
  killGraceMs: 200,
  onStdout: () => undefined,
  ...extra,
});

test('Windows Job preserves Unicode, quotes, trailing backslashes and shell metacharacters as arguments', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows command-line quoting');
  const args = ['', 'ação 漢字', 'a"b', 'C:\\space here\\', '& | > $(ignored)'];
  let output = '';
  const result = await runCli(runOptions({
    args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args],
    onStdout: chunk => { output += Buffer.from(chunk).toString('utf8'); },
  }));
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(output), args);
});

test('Windows Job ends detached descendants after abrupt daemon death without ending unrelated processes', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows Job lifetime');
  const dir = tempDir('open-artifacts-cli-crash-');
  const report = join(dir, 'report.json');
  const module = new URL('../src/models/cli/process.ts', import.meta.url).href;
  const code = `import {runCli} from ${JSON.stringify(module)};
    await runCli({command:process.execPath,args:[${JSON.stringify(FAKE)}],cwd:${JSON.stringify(dir)},
      env:{...process.env,FAKE_REPORT:${JSON.stringify(report)},FAKE_STDIN:'ignore',FAKE_HANG:'1',FAKE_WORKER:'1',FAKE_DETACHED:'1'},
      signal:new AbortController().signal,timeoutMs:30000,maxStdoutBytes:1024,maxStderrBytes:4096,killGraceMs:100,onStdout(){}});`;
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const daemon = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
  try {
    const until = Date.now() + 15_000;
    while (!existsSync(report) && Date.now() < until) await new Promise(done => setTimeout(done, 50));
    assert.ok(existsSync(report), 'contained command started');
    const got = JSON.parse(readFileSync(report, 'utf8'));
    daemon.kill('SIGKILL');
    for (const name of ['pid', 'child', 'worker', 'parent']) assert.ok(await gone(got[name]), `${name} ended`);
    assert.ok(processIsAlive(unrelated.pid!), 'unrelated command is untouched');
  } finally {
    daemon.kill('SIGKILL');
    unrelated.kill('SIGKILL');
  }
});

test('runCli: a signal cancelled before the start starts nothing', async () => {
  const marker = join(tempDir('open-artifacts-cli-aborted-'), 'started.txt');
  const controller = new AbortController();
  controller.abort();
  const outcome = await runCli(runOptions({ args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`], signal: controller.signal }));
  assert.deepEqual(outcome, { reason: 'aborted', code: null, signal: null, stderr: '' });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(existsSync(marker), false);
});

/**
 * Runs a command that starts a helper in a group of its own, holding the output open, and exits: its own group is
 * then empty. Answers every process id signalled meanwhile (negative: a group) and ends the helper.
 */
async function exitedLeader(abortAfterMs?: number): Promise<{ reason: string; signalled: number[] }> {
  const helper = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }); process.stdout.write(String(c.pid)); c.unref();`;
  const signalled: number[] = [];
  const real = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    signalled.push(pid);
    return real.call(process, pid, signal);
  }) as typeof process.kill;
  const controller = new AbortController();
  let printed = '';
  try {
    const outcome = await runCli(
      runOptions({
        args: ['-e', helper],
        signal: controller.signal,
        onStdout: (chunk) => {
          printed += Buffer.from(chunk).toString();
          if (abortAfterMs !== undefined) setTimeout(() => controller.abort(), abortAfterMs);
        },
      }),
    );
    return { reason: outcome.reason, signalled };
  } finally {
    process.kill = real;
    const pid = Number(printed);
    if (pid > 0) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
}

// 2026-12-01: after the command exited, the end of its wait (and a cancel meanwhile) signalled its own process id,
// which another program may already have.
test('runCli: once the command has exited, only its group is signalled, at the end of the wait or on a cancel', async (t) => {
  if (process.platform === 'win32') return t.skip('process groups are POSIX');
  const waited = await exitedLeader();
  assert.equal(waited.reason, 'exit');
  assert.ok(waited.signalled.length > 0, 'its group was ended');
  assert.deepEqual(waited.signalled.filter((pid) => pid > 0), [], 'no process id was signalled');
  const cancelled = await exitedLeader(100);
  assert.equal(cancelled.reason, 'aborted');
  assert.ok(cancelled.signalled.length > 0, 'its group was ended');
  assert.deepEqual(cancelled.signalled.filter((pid) => pid > 0), [], 'no process id was signalled');
});

test('the time limit ends a silent command (upstream_error) and keeps text written before it (cut short)', async () => {
  const silent = fake({ FAKE_HANG: '1', FAKE_STDIN: 'ignore' });
  await assert.rejects(
    createCliProvider('fake', silent.generate, { label: 'Fake', timeoutMs: 300, killGraceMs: 200 }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'upstream_error' && /did not answer in time/.test(error.message),
  );
  assert.ok(await gone(silent.report().pid as number));
  const partial = fake({ FAKE_HANG: '1', FAKE_STDIN: 'ignore', FAKE_LINES: JSON.stringify([delta('so far')]) });
  const result = await createCliProvider('fake', partial.generate, { label: 'Fake', timeoutMs: 400, killGraceMs: 200 }).round(request(), () => undefined, new AbortController().signal);
  assert.equal(result.text, 'so far');
  assert.equal(result.stop, 'length');
});

test('a failing command line tells the page its code and fixed words; what it said (paths, standard error) is the detail only', async () => {
  const failing = fake({ FAKE_EXIT: '2', FAKE_STDERR: 'starting /Users/someone/.secret/config.toml\n\x1b[31mError: Not logged in. Run login first.\x1b[0m\n' });
  await assert.rejects(
    createCliProvider('fake', failing.generate, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => {
      assert.equal(error.code, 'session_expired');
      assert.equal(error.message, `Fake ${CLI_FAILURE_MESSAGES.session_expired}`);
      assert.equal(error.detail, 'its command line exited with code 2: starting /Users/someone/.secret/config.toml Error: Not logged in. Run login first.');
      assert.ok(!JSON.stringify(error.toJSON()).includes('/Users/someone'), 'the wire form never carries the detail');
      return true;
    },
  );
  const long = fake({ FAKE_EXIT: '1', FAKE_STDERR: `${'noise '.repeat(500)}\nboom` });
  await assert.rejects(
    createCliProvider('fake', long.generate, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'upstream_error' && error.message === `Fake ${CLI_FAILURE_MESSAGES.upstream_error}` && error.detail!.length < 700 && error.detail!.endsWith('boom'),
  );
  // An in-band error comes before standard error.
  const inBand = fake({ FAKE_EXIT: '1', FAKE_STDERR: 'whatever', FAKE_LINES: JSON.stringify([JSON.stringify({ type: 'result', is_error: true, result: "You've hit your limit · resets 5pm" })]) });
  await assert.rejects(
    createCliProvider('fake', inBand.generate, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'rate_limited' && error.message === `Fake ${CLI_FAILURE_MESSAGES.rate_limited}` && error.detail === "You've hit your limit · resets 5pm",
  );
  // A command that cannot start: its path is the detail, not the message.
  const missing: HarnessGenerate = { ...failing.generate, command: [[join(tempDir('open-artifacts-cli-gone-'), 'not-executable')]] };
  writeFileSync(missing.command[0]![0]!, 'not a program');
  chmodSync(missing.command[0]![0]!, 0o755);
  await assert.rejects(
    createCliProvider('fake', missing, { label: 'Fake' }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'upstream_error' && !error.message.includes('not-executable'),
  );
});

test('effort: only low, medium or high reaches the command line', async () => {
  for (const [effort, expected] of [['high', ['--effort', 'high']], ['--dangerously-skip-permissions', []], ['max', []]] as const) {
    const { generate, report } = fake({ FAKE_LINES: JSON.stringify([resultLine('ok')]) }, { args: [['--effort', '${effort}']] });
    await createCliProvider('fake', generate, { label: 'Fake' }).round(request('Hi', { effort: effort as never }), () => undefined, new AbortController().signal);
    assert.deepEqual(report().argv, expected, effort);
  }
});

test('exit zero with no text is the gateway’s empty_completion; a runaway output is cut off', async () => {
  const empty = fake({});
  await assert.rejects(
    runRounds({ provider: createCliProvider('fake', empty.generate, { label: 'Fake' }), system: 'S', turns: [{ role: 'user', content: 'x' }], model: '', maxOutputTokens: 100, onDelta: () => undefined, signal: new AbortController().signal }),
    (error: SampleFailure) => error.code === 'empty_completion',
  );
  const flood = fake({ FAKE_FLOOD: '1', FAKE_STDIN: 'ignore' }, { output: 'text' });
  await assert.rejects(
    createCliProvider('fake', flood.generate, { label: 'Fake', maxStdoutBytes: 1024 * 1024, killGraceMs: 200 }).round(request(), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'upstream_error' && /more than 1 MiB/.test(error.message),
  );
  assert.ok(await gone(flood.report().pid as number));
});

test('through runRounds: the usage of a CLI without counts is estimated, the record’s tokens say so', async () => {
  const { generate } = fake({ FAKE_STDIN: 'ignore', FAKE_LINES: JSON.stringify([delta('Answer')]) });
  const deltas: string[] = [];
  const result = await runRounds({ provider: createCliProvider('fake', generate, { label: 'Fake' }), system: 'S', turns: [{ role: 'user', content: 'x' }], model: 'm', maxOutputTokens: 100, onDelta: (t) => deltas.push(t), signal: new AbortController().signal });
  assert.equal(result.text, 'Answer');
  assert.deepEqual(deltas, ['Answer']);
  assert.equal(result.estimated, true);
  assert.ok(result.usage && result.usage.output === 2);
});

test('describe: tiers with a model, images, no tools, streaming by format', () => {
  const provider = createCliProvider('x', { command: 'x', args: [], input: 'stdin', output: 'copilot-jsonl', isolation: 'no-tools', models: { quick: 'q', default: 'd' }, images: true }, { label: 'X CLI' });
  assert.deepEqual(provider.describe(), { label: 'X CLI', host: '', tiers: ['quick', 'default'], images: true, tools: false, stream: true });
});

test('images: refused by a command without them; passed as files through the ${image} group', async () => {
  const image = { mediaType: 'image/png' as const, data: Buffer.from('png-bytes').toString('base64') };
  const plain = fake({});
  await assert.rejects(
    createCliProvider('fake', plain.generate, { label: 'Fake' }).round(request('x', { turns: [{ role: 'user', content: 'x', images: [image] }] }), () => undefined, new AbortController().signal),
    (error: SampleFailure) => error.code === 'images_unavailable',
  );
  const withImages = fake({ FAKE_LINES: JSON.stringify([resultLine('seen')]) }, { args: [['--image', '${image}']], images: true });
  await createCliProvider('fake', withImages.generate, { label: 'Fake' }).round(request('x', { turns: [{ role: 'user', content: 'x', images: [image, image] }] }), () => undefined, new AbortController().signal);
  const got = withImages.report();
  assert.deepEqual(got.files, ['image-1.png', 'image-2.png']);
  assert.deepEqual(got.argv, ['--image', join(String(got.cwd), 'image-1.png'), '--image', join(String(got.cwd), 'image-2.png')]);
});

// ---- profiles ------------------------------------------------------------------------------------------------------

const GOOD = { command: ['${env:X_BIN}', 'claude'], args: ['-p', '--system-prompt', '${system}', ['--model', '${model}']], input: 'stdin', output: 'claude-stream-json', models: { quick: 'haiku' }, isolation: 'no-tools' };

test('validGenerate: the expected shape, optional placeholders only in groups, ${prompt} exactly with input arg', () => {
  assert.deepEqual(validGenerate(GOOD), GOOD);
  assert.equal(validGenerate({ ...GOOD, args: ['--model', '${model}'] }), null);
  assert.equal(validGenerate({ ...GOOD, args: ['${prompt}'] }), null);
  assert.deepEqual(validGenerate({ ...GOOD, input: 'arg', args: ['-p', '${prompt}'] })?.input, 'arg');
  assert.equal(validGenerate({ ...GOOD, input: 'arg' }), null);
  assert.equal(validGenerate({ ...GOOD, output: 'xml' }), null);
  assert.equal(validGenerate({ ...GOOD, isolation: 'none' }), null);
  assert.equal(validGenerate({ ...GOOD, args: ['${home}'] }), null);
  assert.equal(validGenerate({ ...GOOD, args: [['--image', '${image}']] }), null);
  assert.ok(validGenerate({ ...GOOD, args: [['--image', '${image}']], images: true }));
  assert.equal(validGenerate({ ...GOOD, models: { quick: '--evil' } }), null);
  assert.equal(validGenerate({ ...GOOD, command: '' }), null);
  assert.equal(validGenerate({ ...GOOD, env: { 'bad name': 'x' } }), null);
});

test('generate is kept from shipped and the person’s profiles and never taken from an adapter’s', () => {
  const name = 'cli-trust-test';
  const reported = sanitizeAdapterProfile({ title: 'Adapter', generate: GOOD });
  assert.ok(reported.dropped.includes('generate'));
  assert.equal('generate' in reported.profile, false);
  // An adapter file edited by hand to carry one: ignored, and said.
  saveAdapterProfile(name, { title: 'Adapter' });
  const file = join(process.env.OPEN_ARTIFACTS_HOME!, 'harnesses', `${name}.json`);
  writeFileSync(file, JSON.stringify({ name, source: 'adapter', title: 'Adapter', generate: GOOD }));
  const logs: string[] = [];
  assert.equal(generateOf(name, (line) => logs.push(line)), null);
  assert.match(logs[0]!, /never run/);
  assert.equal(harnessProfile(name).generate, undefined);
  // The person's own.
  addUserProfile({ name, title: 'Mine', generate: GOOD });
  assert.deepEqual(generateOf(name), GOOD);
  assert.throws(() => addUserProfile({ name, generate: { ...GOOD, isolation: 'all' } }), /"generate"/);
  // The shipped ones.
  for (const shipped of ['claude-code', 'cursor', 'copilot', 'codex']) {
    const generate = generateOf(shipped);
    assert.ok(generate, `${shipped} ships a generate`);
    const raw = JSON.parse(readFileSync(join(shippedProfilesDir(), `${shipped}.json`), 'utf8')) as HarnessProfile;
    assert.deepEqual(generate, raw.generate);
  }
  assert.equal(generateOf('claude-code')?.isolation, 'no-tools');
  assert.equal(generateOf('cursor')?.isolation, 'read-only');
  assert.ok(!(generateOf('claude-code')!.args as unknown[]).includes('--bare'));
});

// ---- availability and sources --------------------------------------------------------------------------------------

test('cliAvailable: an executable found on PATH or by path, cached briefly; a missing one says why', async () => {
  const dir = tempDir('open-artifacts-cli-bin-');
  // On Windows a name on PATH is found as its .exe.
  const tool = join(dir, process.platform === 'win32' ? 'mycli.exe' : 'mycli');
  writeFileSync(tool, '#!/bin/sh\n');
  chmodSync(tool, 0o755);
  const generate: HarnessGenerate = { command: ['nothere', 'mycli'], args: [], input: 'stdin', output: 'text', isolation: 'no-tools' };
  let now = 1000;
  assert.deepEqual(await cliAvailable(generate, { path: dir, now: () => now }), { available: true, path: tool });
  const missing = await cliAvailable({ ...generate, command: 'nothere' }, { path: dir, now: () => now });
  assert.equal(missing.available, false);
  assert.match(missing.reason!, /nothere/);
  if (process.platform !== 'win32') {
    chmodSync(tool, 0o644);
    // Still the answer kept a moment ago, then the new one.
    assert.equal((await cliAvailable(generate, { path: dir, now: () => now })).available, true);
    now += 60_000;
    assert.equal((await cliAvailable(generate, { path: dir, now: () => now })).available, false);
  }
});

test('cliSources: one per profile with a valid generate, with the note, isolation, models and a working provider', async () => {
  const { generate } = fake({ FAKE_LINES: JSON.stringify([resultLine('from source')]) }, { isolation: 'read-only', models: { default: 'm1', complex: 'm2' } });
  const profiles: HarnessProfile[] = [
    { name: 'fakecli', title: 'Fake App', agentName: 'A', level: 'L1', entry: 'mcp', wake: ['inbox'], generate },
    { name: 'broken', title: 'Broken', agentName: 'A', level: 'L1', entry: 'mcp', wake: ['inbox'], generate: { ...generate, output: 'nope' as 'text' } },
    { name: 'none', title: 'None', agentName: 'A', level: 'L1', entry: 'mcp', wake: ['inbox'] },
  ];
  const sources = await cliSources(profiles);
  assert.equal(sources.length, 1);
  const source = sources[0]!;
  assert.equal(source.harness, 'fakecli');
  assert.equal(source.available, true);
  assert.equal(source.isolation, 'read-only');
  assert.deepEqual(source.models, { default: 'm1', complex: 'm2' });
  assert.equal(source.note, "Uses your Fake App plan. Warning: while it writes, Fake App's command line can read files on this computer. Text in the page can steer it, and what it reads can come back to this page.");
  assert.equal(source.noteCode, 'cli-read-only', 'the Shell words the warning by its code');
  assert.equal(cliNote('Claude Code', 'no-tools'), 'Uses your Claude Code plan.');
  assert.equal(cliNoteCode('no-tools'), 'plan');
  const result = await source.provider().round(request(), () => undefined, new AbortController().signal);
  assert.equal(result.text, 'from source');
  assert.equal(source.provider().describe().label, 'Fake App');
  // The shipped profiles are found by default; whether their command lines are here depends on the computer.
  const shipped = await cliSources();
  for (const name of ['claude-code', 'codex', 'copilot', 'cursor']) assert.ok(shipped.some((s) => s.harness === name), name);
  for (const name of ['antigravity', 'chatgpt', 'dsh']) assert.ok(!shipped.some((s) => s.harness === name), name);
  assert.deepEqual(shipped.find((s) => s.harness === 'claude-code')?.models, { default: 'sonnet', quick: 'haiku', complex: 'opus' });
});
