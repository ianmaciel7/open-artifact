import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromOklab, mixRgb, parseHex, parseRgbFunction, rgbaText, shadeRgb, toHex, toHexAlpha, toOklab } from '../src/runtime/fx/color.ts';
import { curve } from '../src/runtime/fx/curve.ts';
import { FILM_SIZE_UNIFORM, fragmentSource, noiseKey, shapeOf, thashAt, tnoiseAt, tnoiseSource, uniformNumbers } from '../src/runtime/fx/glsl.ts';
import { namesFx, ownsFx } from '../src/runtime/fx/index.ts';
import { stepKey } from '../src/runtime/fx/key.ts';
import { hash, kick, mix32, noise, rng, spring } from '../src/runtime/fx/numbers.ts';
import { fxTouches } from '../src/runtime/fx-touches.ts';
import { PACE_STEPS, WEIGHED, liveScale, newPace, notePaint } from '../src/runtime/fx/pace.ts';

class Picture {}
const near = (a: number, b: number, within = 1e-6): void => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);

test('hex colors are read in every length and written back', () => {
  assert.deepEqual(parseHex('#fff'), [1, 1, 1, 1]);
  assert.deepEqual(parseHex('#00000080')?.slice(0, 3), [0, 0, 0]);
  near(parseHex('#00000080')?.[3] ?? 0, 128 / 255);
  assert.equal(parseHex('#12345'), null);
  assert.equal(parseHex('red'), null);
  assert.equal(toHex([1, 0.5, 0]), '#ff8000');
  assert.equal(toHexAlpha([0, 0, 0, 0.5]), '#00000080');
  assert.equal(toHexAlpha([0, 0, 0, 1]), '#000000');
  assert.deepEqual(parseRgbFunction('rgb(255, 0, 51)'), [1, 0, 0.2, 1]);
  assert.deepEqual(parseRgbFunction('rgba(0 0 0 / 0.25)'), [0, 0, 0, 0.25]);
  assert.equal(parseRgbFunction('color(srgb 1 0 0)'), null);
  assert.equal(rgbaText([1, 0, 0], 0.5), 'rgba(255,0,0,0.5)');
});

test('OKLab round-trips sRGB, and mixing ends on each color', () => {
  for (const c of [[0.2, 0.4, 0.6], [1, 1, 1], [0, 0, 0], [0.9, 0.1, 0.3]] as const) {
    const back = fromOklab(toOklab(c));
    c.forEach((v, i) => near(back[i] ?? -1, v, 1e-4));
  }
  near(toOklab([1, 1, 1])[0], 1, 1e-4);
  assert.equal(toHex(mixRgb([1, 0, 0], [0, 0, 1], 0)), '#ff0000');
  assert.equal(toHex(mixRgb([1, 0, 0], [0, 0, 1], 1)), '#0000ff');
  // Halfway between black and white in OKLab is lighter than the sRGB average.
  assert.ok(mixRgb([0, 0, 0], [1, 1, 1], 0.5)[0] > 0.38);
});

test('shade runs from black through the color to white', () => {
  const c = [0.4, 0.5, 0.6] as const;
  assert.equal(toHex(shadeRgb(c, -1)), '#000000');
  assert.equal(toHex(shadeRgb(c, 1)), '#ffffff');
  assert.equal(toHex(shadeRgb(c, 0)), toHex(c));
  const darker = shadeRgb(c, -0.3);
  const lighter = shadeRgb(c, 0.3);
  assert.ok(toOklab(darker)[0] < toOklab(c)[0] && toOklab(lighter)[0] > toOklab(c)[0]);
});

test('rng is the same stream for the same seed, numbers and strings alike', () => {
  const a = rng(7);
  const b = rng(7);
  const drawn = Array.from({ length: 2000 }, () => a());
  assert.deepEqual(drawn, Array.from({ length: 2000 }, () => b()));
  assert.ok(drawn.every((x) => x >= 0 && x < 1));
  const mean = drawn.reduce((s, x) => s + x, 0) / drawn.length;
  near(mean, 0.5, 0.03);
  assert.notEqual(rng(8)(), rng(7)());
  assert.equal(rng('bay')(), rng('bay')());
  assert.notEqual(rng('bay')(), rng('sea')());
  assert.notEqual(rng(1.5)(), rng(1)());
});

test('hash and noise depend on their input alone, within their ranges', () => {
  assert.equal(hash(3.25), hash(3.25));
  assert.notEqual(hash(3), hash(3 + 1 / 4096));
  assert.ok([0, 1, 2.5, -7, 1e6].every((n) => hash(n) >= 0 && hash(n) < 1));
  let low = 1;
  let high = -1;
  for (let i = 0; i < 4000; i++) {
    const v = noise(i * 0.173, i * 0.071);
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  assert.ok(low >= -1 && high <= 1 && high - low > 1.2, `${low}..${high}`);
  assert.equal(noise(2.3, 4.1), noise(2.3, 4.1));
  // Smooth: a tiny step moves it a tiny way.
  assert.ok(Math.abs(noise(5.5, 1.5) - noise(5.5001, 1.5)) < 0.01);
  assert.equal(noise(Number.NaN), 0);
  assert.equal(mix32(1), mix32(1));
});

test('spring settles on 1 and kick rings out round 0', () => {
  assert.equal(spring(0), 0);
  assert.equal(spring(-1), 0);
  near(spring(5), 1, 1e-6);
  const peak = Math.max(...Array.from({ length: 200 }, (_, i) => spring(i / 200)));
  assert.ok(peak > 1, 'it overshoots');
  assert.equal(kick(0), 0);
  near(kick(5), 0, 1e-6);
  assert.ok(Math.abs(kick(0.06)) > 0.2);
  assert.ok(spring(0.3, 3, 20) - 1 < spring(0.3, 3, 2) - 1 || Math.abs(spring(0.3, 3, 20) - 1) < Math.abs(spring(0.3, 3, 2) - 1));
});

test('curve passes through every point, open or closed', () => {
  const calls: string[] = [];
  const ends: Array<[number, number]> = [];
  const target = {
    moveTo: (x: number, y: number) => {
      calls.push('M');
      ends.push([x, y]);
    },
    bezierCurveTo: (_ax: number, _ay: number, _bx: number, _by: number, x: number, y: number) => {
      calls.push('C');
      ends.push([x, y]);
    },
    closePath: () => calls.push('Z'),
  };
  const points = [[0, 0], [10, 5], [20, 0], [30, 10]];
  curve(target, points);
  assert.deepEqual(calls, ['M', 'C', 'C', 'C']);
  assert.deepEqual(ends, points);
  calls.length = 0;
  ends.length = 0;
  curve(target, points, true);
  assert.deepEqual(calls, ['M', 'C', 'C', 'C', 'C', 'Z']);
  assert.deepEqual(ends.at(-1), [0, 0]);
  calls.length = 0;
  curve(target, []);
  assert.deepEqual(calls, []);
});

test('tnoise text is keyed by its seed and numbers the film’s first line 1', () => {
  const text = tnoiseSource(80431);
  assert.equal(text, tnoiseSource(80431));
  assert.notEqual(text, tnoiseSource(80432));
  assert.ok(text.endsWith('\n#line 1\n'));
  assert.match(text, /float tnoise\(vec2 p\)/);
  assert.match(text, /float tnoise\(vec3 p\)/);
  assert.match(text, /float thash\(vec2 p\)/);
  assert.doesNotMatch(text, /\bsin\s*\(/);
  for (const bad of [1.5, 1e9, -1e9, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => noiseKey(bad), /nine digits/);
  assert.equal(noiseKey(999_999_999), noiseKey(999_999_999));
});

test('the noise the GPU draws is smooth, keyed and in 0..1 (as computed here)', () => {
  let low = 1;
  let high = 0;
  for (let i = 0; i < 3000; i++) {
    const v = tnoiseAt(5, i * 0.37, i * 0.11, i * 0.02);
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  assert.ok(low >= 0 && high <= 1 && high - low > 0.6);
  assert.equal(tnoiseAt(5, 3, 4), thashAt(5, 3, 4), 'at a whole cell the noise is that cell’s hash');
  assert.notEqual(thashAt(5, 3, 4), thashAt(6, 3, 4));
  assert.equal(thashAt(5, 3.2, 4.9), thashAt(5, 3, 4));
  assert.ok(Math.abs(tnoiseAt(5, 3.5, 4.5) - tnoiseAt(5, 3.5001, 4.5)) < 0.01);
});

test('a film’s shader body is wrapped in one whole ES 3.0 shader', () => {
  const body = 'uniform float t;\nvoid main(){ o = vec4(uv, px.x / R.x, 1.); }';
  const whole = fragmentSource(body);
  assert.ok(whole.startsWith('#version 300 es\n'));
  assert.equal(whole.match(/#version/g)?.length, 1);
  assert.match(whole, /uniform vec2 R;/);
  assert.match(whole, new RegExp('uniform vec2 ' + FILM_SIZE_UNIFORM));
  assert.match(whole, /out vec4 o;/);
  assert.match(whole, /#define main fxStep_\n#line 1\nuniform float t;/);
  assert.match(whole, /#undef main\nvoid main\(\)\{uv=gl_FragCoord\.xy\/R;px=vec2\(uv\.x,1\.-uv\.y\)\*fxFilmSize_;fxStep_\(\);\}/);
});

test('uniform values take the shape of what they feed', () => {
  const float = shapeOf(0x1406);
  const vec3 = shapeOf(0x8b51);
  const vec4 = shapeOf(0x8b52);
  assert.deepEqual(uniformNumbers('t', 2.5, float), [2.5]);
  assert.deepEqual(uniformNumbers('on', true, shapeOf(0x8b56)), [1]);
  assert.deepEqual(uniformNumbers('sun', [1, 0.5, 0], vec3), [1, 0.5, 0]);
  assert.deepEqual(uniformNumbers('sun', [1, 0.5, 0], vec4), [1, 0.5, 0, 1]);
  assert.throws(() => uniformNumbers('sun', [1, 0.5], vec3), /uniform "sun" takes 3 numbers, not 2/);
  assert.throws(() => uniformNumbers('t', Number.NaN, float), /uniform "t" is not a number/);
  assert.deepEqual(uniformNumbers('w', [1, 2], float, 4), [1, 2, 0, 0]);
  assert.equal(shapeOf(0x8b5e).send, 'none');
});

test('a step’s key is its plain data; functions drop out, other things go by identity', () => {
  const ids = new Map<object, number>();
  const context = {
    frame: 3,
    idOf: (thing: object) => ids.get(thing) ?? (ids.set(thing, ids.size + 1), ids.size),
    stable: (thing: object) => thing instanceof Picture,
  };
  assert.equal(stepKey({ t: 1, cam: { x: 2 } }, context), stepKey({ t: 1, cam: { x: 2 } }, context));
  assert.notEqual(stepKey({ t: 1 }, context), stepKey({ t: 2 }, context));
  assert.equal(stepKey({ t: 1, draw: () => 1 }, context), stepKey({ t: 1 }, context));
  assert.equal(stepKey(new Float32Array([1, 2]), context), '[1,2]');
  const box = new Map();
  assert.equal(stepKey({ box }, context), '{"box":"@1:3"}');
  assert.equal(stepKey({ picture: new Picture() }, context), '{"picture":"@2"}');
  assert.equal(stepKey({ n: Number.NaN }, context), '{"n":"NaN"}');
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(stepKey(loop, context), '@loop:3');
  assert.equal(stepKey(undefined, context), '');
});

test('live paints follow the shown size and grow smaller when slow, then shaders hold', () => {
  const pace = newPace(false);
  assert.equal(liveScale(0.5, 2, pace), 1);
  assert.equal(liveScale(0.3, 1, pace), 0.375);
  assert.equal(liveScale(2, 2, pace), 1);
  for (let i = 0; i < WEIGHED; i++) notePaint(pace, 10);
  assert.equal(pace.step, 0);
  for (let round = 1; round < PACE_STEPS.length; round++) {
    for (let i = 0; i < WEIGHED; i++) notePaint(pace, 80);
    assert.equal(pace.step, round);
  }
  assert.equal(pace.hold, false);
  for (let i = 0; i < WEIGHED; i++) notePaint(pace, 80);
  assert.equal(pace.hold, true);
  assert.equal(liveScale(1, 1, pace), PACE_STEPS.at(-1));
  assert.equal(newPace(true).hold, true, 'a software renderer holds from the start');
});

test('FX is given to a film that names it and does not make its own', () => {
  assert.ok(namesFx(['', 'this.bg = FX.backdrop(kit, {})']));
  assert.ok(!namesFx(['const fx = kit.fx;', 'FXAA']));
  assert.ok(ownsFx(['const FX = {};']));
  assert.ok(ownsFx(['function FX() {}']));
  assert.ok(!ownsFx(['FX.hex("var(--sea)")']));
});

test('#fx is known blank only while nothing has drawn since a wipe that reached every pixel', () => {
  const known = fxTouches();
  assert.equal(known.blank(), false, 'nothing is known before the first wipe');
  known.cleared(true);
  assert.equal(known.blank(), true);
  known.cleared(true);
  assert.equal(known.blank(), true);
  known.touch();
  assert.equal(known.blank(), false, 'a draw');
  known.cleared(true);
  assert.equal(known.blank(), true, 'the next frame’s wipe');
  known.touch();
  known.cleared(false);
  assert.equal(known.blank(), false, 'a canvas larger than the wipe');
  known.reset();
  assert.equal(known.blank(), true, 'a reset blanks it whatever its size');
});

test('a clip the film set keeps #fx from being known blank until the stage resets it', () => {
  const known = fxTouches();
  known.cleared(true);
  known.touch();
  known.clip();
  known.cleared(true);
  assert.equal(known.blank(), false);
  // A restore is a touch, and is not taken to drop the clip.
  known.touch();
  known.cleared(true);
  assert.equal(known.blank(), false);
  known.reset();
  assert.equal(known.blank(), true);
  known.cleared(true);
  assert.equal(known.blank(), true);
});

test('the count a kept picture of #fx goes by moves as before: once per wipe after a touch, never for an idle one', () => {
  const known = fxTouches();
  known.cleared(true);
  const first = known.at();
  known.cleared(true);
  known.cleared(false);
  assert.equal(known.at(), first);
  known.touch();
  known.cleared(true);
  assert.equal(known.at(), first + 2);
  known.reset();
  assert.equal(known.at(), first + 3);
  known.reset();
  known.cleared(true);
  assert.equal(known.at(), first + 3, 'a reset or wipe of a canvas nothing touched since moves nothing');
});
