// End-to-end test of the installed Motion type's `stills` under a HOME with no login keychain, as a suite's temporary
// HOME is: on macOS, a Chrome started there without `--use-mock-keychain` stops to ask the person for a keychain
// ("Keychain Not Found"). The browser is run through a stand-in that writes down its switches and, on macOS, refuses to
// start Chrome without that one, so that a regression fails here and never puts the dialog on the screen.
// Then stills of scenes that draw on `kit.fx` only part of the time, one of them through a clip: a frame takes the
// canvas's drawing where there is one, and the canvas left blank (not read then) leaves nothing behind.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readPng } from '../packages/server-sdk/test/png.ts';
import { findChrome } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const TYPE = 'motion';

function skip() {
  if (browserOff) return 'E2E_BROWSER=0';
  if (process.platform === 'win32') return 'the stand-in browser is a shell script';
  if (!findChrome()) return 'no Chrome found (set E2E_CHROME)';
  const dir = typePath(TYPE);
  return fs.existsSync(path.join(dir, 'scripts', 'cli.mjs')) ? false : `${TYPE} is not built (npm run build)`;
}

const STAND_IN = `#!/bin/sh
printf '%s\\n' "$@" > "$STAND_IN_SWITCHES"
if [ "$(uname)" = Darwin ]; then
  case " $* " in
    *" --use-mock-keychain "*) ;;
    *) echo 'stand-in: not starting Chrome without --use-mock-keychain' >&2; exit 64 ;;
  esac
fi
exec "$STAND_IN_CHROME" "$@"
`;

const SCENES = {
  v: 1,
  stage: 'final',
  width: 640,
  height: 360,
  fps: 30,
  background: '#2b5f8c',
  fonts: {},
  palettes: [],
  scenes: [
    { id: 'card', name: 'Card', dur: 2, desc: 'One headline.' },
    { id: 'flash', name: 'Flash', dur: 3, desc: 'A red box on the fx canvas from 1 s to 2 s.' },
    { id: 'clipped', name: 'Clipped', dur: 2, desc: 'The fx canvas filled red through a clip on its left half, from 0.5 s to 1 s.' },
  ],
};

const CARD = `kit.scene('card', {
  init(kit) {
    kit.stage.append(kit.h('<h1 style="margin:0;font:48px sans-serif;color:#fff">Stills</h1>'));
  },
  render() {},
});`;

const FLASH = `kit.scene('flash', {
  init() {},
  render(t) {
    if (t < 1 || t >= 2) return;
    kit.fx.fillStyle = '#ff0000';
    kit.fx.fillRect(160, 90, 320, 180);
  },
});`;

const CLIPPED = `kit.scene('clipped', {
  init() {},
  render(t) {
    if (t < 0.5 || t >= 1) return;
    kit.fx.save();
    kit.fx.beginPath();
    kit.fx.rect(0, 0, 320, 360);
    kit.fx.clip();
    kit.fx.fillStyle = '#ff0000';
    kit.fx.fillRect(0, 0, 640, 360);
    kit.fx.restore();
  },
});`;

describe(`${TYPE} stills without a login keychain`, { skip: skip() }, () => {
  let run, root, switches;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const tools = tmpDir('motion-stills-browser');
    const standIn = path.join(tools, 'chrome');
    fs.writeFileSync(standIn, STAND_IN, { mode: 0o755 });
    switches = path.join(tools, 'switches.txt');
    run = cli(dir, {
      HOME: tmpDir('motion-stills-home'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-stills-state'),
      OPEN_ARTIFACTS_USER: 'E2E',
      CHROME_PATH: standIn,
      STAND_IN_CHROME: findChrome(),
      STAND_IN_SWITCHES: switches,
    });
    root = path.join(tmpDir('motion-stills-film'), 'film');
    await run.json(['open', root, '--type', TYPE, '--title', 'Stills film', '--json']);
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Stills film', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(SCENES) } },
      { op: 'set', path: 'modules/scene-card.js', data: { kind: 'js', text: CARD } },
      { op: 'set', path: 'modules/scene-flash.js', data: { kind: 'js', text: FLASH } },
      { op: 'set', path: 'modules/scene-clipped.js', data: { kind: 'js', text: CLIPPED } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
  });

  after(async () => {
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('draws a still, its Chrome kept away from the keychain on macOS', { timeout: 180_000 }, async () => {
    const out = tmpDir('motion-stills-out');
    const made = await run.run(['stills', root, '--at', '1', '--scale', '0.5', '--out', out], { timeout: 150_000 });
    assert.equal(made.code, 0, made.stdout + made.stderr);
    const png = fs.readFileSync(path.join(out, 't_1.000.png'));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const given = fs.readFileSync(switches, 'utf8').split('\n');
    assert.equal(given.includes('--use-mock-keychain'), process.platform === 'darwin', given.join(' '));
  });

  it('takes what a scene draws on kit.fx into the frames it draws it in, and nothing into the others', { timeout: 180_000 }, async () => {
    const out = tmpDir('motion-stills-fx');
    // Flash runs from 2 s to 5 s, its box from 3 s to 4 s; Clipped from 5 s to 7 s, its fill from 5.5 s to 6 s. In this order, each still after one with a drawing.
    const at = ['2.500', '3.500', '4.500', '5.750', '6.500'];
    const made = await run.run(['stills', root, '--at', at.join(','), '--out', out], { timeout: 150_000 });
    assert.equal(made.code, 0, made.stdout + made.stderr);
    const red = (rgb) => rgb[0] > 220 && rgb[1] < 40 && rgb[2] < 40;
    const ground = (rgb) => [0x2b, 0x5f, 0x8c].every((value, i) => Math.abs(rgb[i] - value) <= 6);
    const look = (seconds) => {
      const png = readPng(fs.readFileSync(path.join(out, `t_${seconds}.png`)));
      return (x, y) => png.pixel(Math.floor(x * png.width), Math.floor(y * png.height));
    };
    for (const seconds of ['2.500', '4.500', '6.500']) {
      const pixel = look(seconds);
      for (const [x, y] of [[0.25, 0.6], [0.6, 0.6], [0.75, 0.6]]) assert.ok(ground(pixel(x, y)), `${seconds} s at ${x},${y}: ${pixel(x, y)}`);
    }
    const box = look('3.500');
    assert.ok(red(box(0.6, 0.6)), `the box at 3.5 s: ${box(0.6, 0.6)}`);
    assert.ok(ground(box(0.1, 0.9)), `outside the box at 3.5 s: ${box(0.1, 0.9)}`);
    const clipped = look('5.750');
    assert.ok(red(clipped(0.25, 0.6)), `inside the clip at 5.75 s: ${clipped(0.25, 0.6)}`);
    assert.ok(ground(clipped(0.75, 0.6)), `outside the clip at 5.75 s: ${clipped(0.75, 0.6)}`);
  });
});
