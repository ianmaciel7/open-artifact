/**
 * Reaching and ending a headless Chrome (src/chrome.ts): the DevTools address read from stderr or from the profile's
 * `DevToolsActivePort`, a start that exits 0 waited past for the browser it started again, an exit with an error
 * reported at once, and `Browser.close` sent to whichever process serves the address. With Chrome on this computer, a
 * snapshot taken through a Chrome that starts itself again, as Windows does under an elevated parent.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { stopChild } from '../src/child.ts';
import { activePortEndpoint, closeBrowserAt, DEVTOOLS_ACTIVE_PORT, removeProfile, running, waitForDevTools } from '../src/chrome.ts';
import { findChrome, snapshotPage } from '../src/snapshot.ts';
import { acceptWebSocket } from '../src/ws.ts';
import { readPng } from './png.ts';

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Starts `node -e script`, keeping what it writes to stderr. */
function node(script: string): { child: ChildProcess; stderr: () => string } {
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  child.stderr!.on('data', (chunk) => {
    said += chunk;
  });
  return { child, stderr: () => said };
}

function profileDir(): string {
  return mkdtempSync(join(tmpdir(), 'chrome-test-'));
}

describe('activePortEndpoint', () => {
  it('reads the port and the browser path, with either line ending, and nothing from half a file', () => {
    const profile = profileDir();
    try {
      assert.equal(activePortEndpoint(profile), null);
      writeFileSync(join(profile, DEVTOOLS_ACTIVE_PORT), '51234\n');
      assert.equal(activePortEndpoint(profile), null);
      writeFileSync(join(profile, DEVTOOLS_ACTIVE_PORT), '51234\n/devtools/browser/abc');
      assert.equal(activePortEndpoint(profile), 'ws://127.0.0.1:51234/devtools/browser/abc');
      writeFileSync(join(profile, DEVTOOLS_ACTIVE_PORT), '51234\r\n/devtools/browser/abc\r\n');
      assert.equal(activePortEndpoint(profile), 'ws://127.0.0.1:51234/devtools/browser/abc');
      writeFileSync(join(profile, DEVTOOLS_ACTIVE_PORT), 'port\n/devtools/browser/abc');
      assert.equal(activePortEndpoint(profile), null);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

describe('waitForDevTools', () => {
  it('reads the address from stderr', async () => {
    const profile = profileDir();
    const { child, stderr } = node("console.error('DevTools listening on ws://127.0.0.1:9/devtools/browser/x'); setInterval(() => {}, 1000);");
    try {
      assert.equal(await waitForDevTools({ child, profile, stderr, timeoutMs: 10000 }), 'ws://127.0.0.1:9/devtools/browser/x');
    } finally {
      await stopChild(child, { graceMs: 0 });
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('waits past a start that exits 0 for the browser it started again, which names its profile', async () => {
    const profile = profileDir();
    const { child, stderr } = node('process.exit(0)');
    try {
      const address = waitForDevTools({ child, profile, stderr, timeoutMs: 10000 });
      await once(child, 'exit');
      await sleep(300);
      writeFileSync(join(profile, DEVTOOLS_ACTIVE_PORT), '40001\n/devtools/browser/again');
      assert.equal(await address, 'ws://127.0.0.1:40001/devtools/browser/again');
      assert.equal(child.exitCode, 0);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('reports an exit with an error at once, with the last of stderr', async () => {
    const profile = profileDir();
    const { child, stderr } = node("console.error('no display'); process.exit(3)");
    const started = Date.now();
    try {
      await assert.rejects(waitForDevTools({ child, profile, stderr, timeoutMs: 30000, name: 'Chromium' }), /^Error: Chromium exited \(3\): no display$/);
      assert.ok(Date.now() - started < 5000);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  // 2026-12-04: on Linux CI a Chrome that started itself again sometimes took 10 to 15 s to say where it was, and stills
  // failed with "exited (0)" after the 15 s a relaunch had, half of what a browser started directly has.
  it('waits past a start that exits 0 as long as a start that does not, and says it exited 0', async () => {
    const profile = profileDir();
    const { child, stderr } = node('process.exit(0)');
    try {
      const started = Date.now();
      await assert.rejects(waitForDevTools({ child, profile, stderr, timeoutMs: 600 }), /Chrome exited \(0\), and no browser it started serves its profile/);
      assert.ok(Date.now() - started >= 600);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('gives up on a start that exits 0 when no browser serves its profile within relaunchMs', async () => {
    const profile = profileDir();
    const { child, stderr } = node('process.exit(0)');
    const started = Date.now();
    try {
      await assert.rejects(waitForDevTools({ child, profile, stderr, timeoutMs: 30000, relaunchMs: 300 }), /Chrome exited \(0\), and no browser it started serves its profile/);
      assert.ok(Date.now() - started < 5000);
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('gives up after timeoutMs on a browser that never says where it is', async () => {
    const profile = profileDir();
    const { child, stderr } = node('setInterval(() => {}, 1000);');
    try {
      await assert.rejects(waitForDevTools({ child, profile, stderr, timeoutMs: 300 }), /Chrome did not start in 0 s/);
    } finally {
      await stopChild(child, { graceMs: 0 });
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('rejects when the program cannot be started', async () => {
    const profile = profileDir();
    const child = spawn(join(profile, 'no-such-browser'), [], { stdio: 'ignore' });
    try {
      await assert.rejects(waitForDevTools({ child, profile, stderr: () => '', timeoutMs: 10000 }), { code: 'ENOENT' });
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

describe('closeBrowserAt', () => {
  /**
   * A DevTools server standing in for a browser: it answers `SystemInfo.getProcessInfo` with `pid` as the browser (an
   * error when `pid` is null, nothing when it is undefined), and hangs up on `Browser.close`.
   */
  async function devtools(pid: number | null | undefined): Promise<{ endpoint: string; asked: string[]; close: () => void }> {
    const asked: string[] = [];
    const server = createServer();
    server.on('upgrade', (request, socket, head) => {
      const ws = acceptWebSocket(request, socket, head);
      if (!ws) return;
      ws.handlers.message = (text) => {
        const { id, method } = JSON.parse(text) as { id: number; method: string };
        asked.push(method);
        if (method === 'Browser.close') return ws.close(1000);
        if (pid === null) ws.sendText(JSON.stringify({ id, error: { code: -32601, message: `'${method}' wasn't found` } }));
        else if (pid !== undefined) ws.sendText(JSON.stringify({ id, result: { processInfo: [{ type: 'renderer', id: 1 }, { type: 'browser', id: pid }] } }));
      };
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    return { endpoint: `ws://127.0.0.1:${port}/devtools/browser/x`, asked, close: () => server.close() };
  }

  it('sends Browser.close and resolves once the browser hangs up, when DevTools names no process', async () => {
    const browser = await devtools(null);
    try {
      const started = Date.now();
      await closeBrowserAt(browser.endpoint, 10000);
      assert.ok(Date.now() - started < 5000);
      assert.deepEqual(browser.asked, ['SystemInfo.getProcessInfo', 'Browser.close']);
    } finally {
      browser.close();
    }
  });

  it('asks a browser that does not say what its process is to end all the same', async () => {
    const browser = await devtools(undefined);
    try {
      await closeBrowserAt(browser.endpoint, 10000);
      assert.deepEqual(browser.asked, ['SystemInfo.getProcessInfo', 'Browser.close']);
    } finally {
      browser.close();
    }
  });

  it('waits for the process DevTools names to end, and kills one still running after exitMs', async () => {
    const { child } = node('setInterval(() => {}, 1000)');
    await once(child, 'spawn');
    const browser = await devtools(child.pid!);
    try {
      const started = Date.now();
      await closeBrowserAt(browser.endpoint, 10000, 300);
      assert.ok(Date.now() - started >= 300);
      // Killed by its pid, it ends with SIGKILL here and with code 1 on Windows; either way it has ended.
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      assert.deepEqual(browser.asked, ['SystemInfo.getProcessInfo', 'Browser.close']);
    } finally {
      browser.close();
      child.kill('SIGKILL');
    }
  });

  it('resolves when nothing serves the address, and on an address that is not one', async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, 'close');
    await closeBrowserAt(`ws://127.0.0.1:${port}/devtools/browser/x`);
    await closeBrowserAt('not an address');
  });
});

describe('removeProfile', () => {
  it('removes a profile, and never throws on one that is gone', () => {
    const profile = profileDir();
    writeFileSync(join(profile, 'Local State'), '{}');
    removeProfile(profile);
    assert.equal(existsSync(profile), false);
    removeProfile(profile);
  });
});

// 2026-12-04: on Windows, Chrome started by an elevated process (an app or a terminal run as administrator) starts
// itself again without the elevation and the process started exits 0 at once, having printed nothing. Snapshots, doc
// PDFs and Motion stills all failed with "Chrome did not start" / "exited (0)", and the browser stayed running. The
// stand-in below does the same with the real Chrome: it starts it apart from itself and exits 0.
const CHROME = findChrome();
const RELAUNCH = process.platform === 'win32' ? 'the stand-in is a shell script' : CHROME ? false : 'no Chrome, Chromium or Edge on this computer';

/** A program that starts `chrome` apart from itself, writing down the switches it got, and exits 0 at once. */
function relaunching(dir: string, chrome: string): string {
  const program = join(dir, 'chrome-starts-again');
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.switches"\n"${chrome}" "$@" </dev/null >/dev/null 2>&1 &\nexit 0\n`);
  chmodSync(program, 0o755);
  return program;
}

/** Browsers (not their helpers) still running on `profile`. */
function browsersOn(profile: string): string[] {
  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${profile}`) && !line.includes('--type='));
}

describe('running', () => {
  it('a process that has ended is not running, collected by its parent or not', { skip: process.platform === 'win32' && 'the parent is a shell script' }, async () => {
    assert.equal(running(process.pid), true);
    // `sleep` takes the shell's place and never collects the child the shell started.
    const parent = spawn('sh', ['-c', 'sh -c "exit 0" & echo $!; exec sleep 30'], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const [said] = (await once(parent.stdout!, 'data')) as [Buffer];
      const child = Number(String(said).trim());
      assert.ok(child > 0);
      for (let i = 0; i < 100 && running(child); i++) await sleep(20);
      // macOS does not say so there: the child stays listed, and is waited for as before.
      if (process.platform === 'linux') assert.equal(running(child), false);
    } finally {
      parent.kill('SIGKILL');
      await once(parent, 'exit');
    }
    assert.equal(running(parent.pid!), false);
  });
});

describe('a Chrome that starts itself again', () => {
  // 2026-12-04: on Linux CI the doc PDF's profile was still there 10 s after its browser had ended. The browser hangs up
  // on Browser.close a moment before its process ends, and the profile was removed in between: the browser, still
  // ending, wrote there again. Ending the browser waits for its process now.
  it('ends the browser before closeBrowserAt resolves, not only its connection', { skip: RELAUNCH }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chrome-relaunch-'));
    const profile = profileDir();
    const program = relaunching(dir, CHROME!);
    const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), 'about:blank'];
    const child = spawn(program, args, { stdio: 'ignore' });
    try {
      const endpoint = await waitForDevTools({ child, profile, stderr: () => '', timeoutMs: 30000 });
      const [browser] = browsersOn(profile).map((line) => Number(line.trim().split(/\s+/)[0]));
      assert.ok(browser);
      await closeBrowserAt(endpoint);
      // Right after, not after `ps` has had time to run. Whoever the browser belongs to now may not have collected it yet.
      assert.equal(running(browser!), false, `browser ${browser} still running`);
    } finally {
      for (const line of browsersOn(profile)) process.kill(Number(line.trim().split(/\s+/)[0]), 'SIGKILL');
      rmSync(profile, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('takes the snapshot, then ends the browser and removes its profile', { skip: RELAUNCH }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chrome-relaunch-'));
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><body style="margin:0;background:rgb(0,128,255);color:rgb(0,128,255)">drawn</body>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const program = relaunching(dir, CHROME!);
    const profileOf = (): string => (existsSync(program + '.switches') ? /^--user-data-dir=(.+)$/m.exec(readFileSync(program + '.switches', 'utf8'))?.[1] ?? '' : '');
    try {
      const png = await snapshotPage(program, { url: `http://127.0.0.1:${port}/`, width: 200, height: 100, settleMs: 100 });
      const image = readPng(png);
      assert.equal(image.width, 200);
      const [red, , blue] = image.pixel(100, 50);
      assert.ok(red < 40 && blue > 200, `the page's blue, not ${image.pixel(100, 50)}`);
      const profile = profileOf();
      assert.ok(profile);
      for (let i = 0; i < 100 && (browsersOn(profile).length > 0 || existsSync(profile)); i++) await sleep(100);
      assert.deepEqual(browsersOn(profile), []);
      assert.equal(existsSync(profile), false);
    } finally {
      server.close();
      // A failed run must not leave its browser behind either.
      const profile = profileOf();
      for (const line of profile ? browsersOn(profile) : []) process.kill(Number(line.trim().split(/\s+/)[0]), 'SIGKILL');
      if (profile) rmSync(profile, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
