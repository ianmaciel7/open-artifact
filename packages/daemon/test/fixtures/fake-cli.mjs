// A stand-in for an agent's command line, for models-cli.test.ts. What it does is set by variables the test's profile
// passes in `generate.env`:
//
//   FAKE_REPORT  a file it writes first: its argv, working folder and what is in it, the variable names it got, its pid
//   FAKE_LINES   a JSON list of lines to print, one every FAKE_DELAY ms (default 20)
//   FAKE_STDIN   "echo": print what came on standard input as text; "ignore": never read it
//   FAKE_EXIT    the exit code (default 0); FAKE_STDERR what to print on standard error first
//   FAKE_HANG    "1": start a child that also hangs, add its pid to the report, and never end
//   FAKE_FLOOD   "1": print without end
//   FAKE_WORKER  "1": start a helper in its process group that does not hold its output (as Cursor's worker-server),
//                add its pid to the report as `worker`, and end normally while it runs on
//   FAKE_MODELS  a JSON list of lines printed, and nothing else done, when its first argument is `list-models` (what a
//                profile's `listModels` runs)
import { spawn } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';

const env = process.env;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const readStdin = () =>
  new Promise((done) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => done(text));
    process.stdin.on('error', () => done(text));
  });

if (process.argv[2] === 'list-models' && env.FAKE_MODELS !== undefined) {
  for (const line of JSON.parse(env.FAKE_MODELS)) process.stdout.write(`${line}\n`);
  process.exit(0);
}

const report = { argv: process.argv.slice(2), cwd: process.cwd(), files: readdirSync(process.cwd()), env: Object.keys(env).sort(), pid: process.pid, parent: process.ppid };
let stdin = '';
if (env.FAKE_STDIN !== 'ignore') stdin = await readStdin();
report.stdin = stdin;
if (env.FAKE_HANG === '1') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  report.child = child.pid;
}
if (env.FAKE_WORKER === '1') {
  const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: env.FAKE_DETACHED === '1' });
  worker.unref();
  report.worker = worker.pid;
}
if (env.FAKE_REPORT) writeFileSync(env.FAKE_REPORT, JSON.stringify(report));

if (env.FAKE_STDERR) process.stderr.write(env.FAKE_STDERR);
if (env.FAKE_STDIN === 'echo') process.stdout.write(stdin);
const delay = Number(env.FAKE_DELAY ?? 20);
for (const line of JSON.parse(env.FAKE_LINES ?? '[]')) {
  process.stdout.write(`${line}\n`);
  await sleep(delay);
}
if (env.FAKE_FLOOD === '1') {
  const block = 'x'.repeat(64 * 1024);
  for (;;) {
    if (!process.stdout.write(block)) await new Promise((done) => process.stdout.once('drain', done));
  }
}
if (env.FAKE_HANG === '1') setInterval(() => {}, 1000);
else process.exitCode = Number(env.FAKE_EXIT ?? 0);
