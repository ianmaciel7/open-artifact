// The no-build lab: every demo uses one native browser API, and its result is what this browser did when it ran.
// PASS: the API did what the demo checks. FAIL: it is there but did something else (or threw). BLOCKED: this browser,
// or its settings, does not offer it; the demo's fallback is used instead.
// No library, no build, nothing loaded from another site, and no code made from text (works without unsafe-eval).

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const runners = new Map();

/** Registers the runner of the `<section data-demo="id">`; it returns `{ status, detail }` or throws (FAIL). */
function demo(id, run) {
  runners.set(id, run);
}

const pass = (detail) => ({ status: 'PASS', detail });
const fail = (detail) => ({ status: 'FAIL', detail });
const blocked = (detail) => ({ status: 'BLOCKED', detail });
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
/**
 * Asks for a frame after every frame until `promise` settles. The closed panel paints nothing, and Chromium does not
 * always finish an animation on such an element by itself: `finished` stayed pending about one run in five.
 */
async function whileDrawing(promise) {
  let waiting = true;
  const next = () => waiting && requestAnimationFrame(next);
  next();
  try {
    return await promise;
  } finally {
    waiting = false;
  }
}
const timeout = (ms, what) => new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms));

demo('dialog', async (section) => {
  const dialog = section.querySelector('[data-dialog]');
  const opener = section.querySelector('[data-open-dialog]');
  if (typeof HTMLDialogElement !== 'function' || typeof dialog.showModal !== 'function') return blocked('no HTMLDialogElement.showModal');
  opener.focus();
  dialog.showModal();
  const opened = dialog.open && dialog.matches(':modal') && dialog.contains(document.activeElement);
  dialog.close('close');
  await frame();
  if (!opened) return fail('showModal did not open a modal with focus inside it');
  if (dialog.open) return fail('close() left it open');
  if (document.activeElement !== opener) return fail('focus did not come back to the button');
  return pass('opened as a modal with focus inside, closed, focus back on the button');
});

demo('popover', async (section) => {
  const popover = section.querySelector('[data-popover]');
  if (typeof popover.showPopover !== 'function' || !('popover' in HTMLElement.prototype)) return blocked('no Popover API');
  popover.showPopover();
  const shown = popover.matches(':popover-open');
  popover.hidePopover();
  if (!shown) return fail('showPopover() did not match :popover-open');
  if (popover.matches(':popover-open')) return fail('hidePopover() left it open');
  return pass('shown in the top layer and hidden again');
});

demo('container-queries', async (section) => {
  if (!CSS.supports('container-type: inline-size')) return blocked('container-type is not supported');
  const box = section.querySelector('[data-cq-box]');
  const card = section.querySelector('[data-cq-card]');
  const columns = () => getComputedStyle(card).gridTemplateColumns.split(' ').filter(Boolean).length;
  const before = box.style.width;
  try {
    box.style.width = '160px';
    await frame();
    const narrow = columns();
    box.style.width = '420px';
    await frame();
    const wide = columns();
    if (narrow === 1 && wide === 2) return pass('one column in a 160 px box, two in a 420 px box');
    return fail(`columns: ${narrow} at 160 px, ${wide} at 420 px (expected 1 and 2)`);
  } finally {
    box.style.width = before;
  }
});

/** The lightness of each swatch in lab.css, in order. */
const OKLCH_STEPS = [0.35, 0.47, 0.59, 0.71, 0.83];

demo('oklch', async (section) => {
  if (!CSS.supports('color', 'oklch(0.5 0.15 295)')) return blocked('oklch() is not supported; the hex fallback shows');
  const swatches = [...section.querySelectorAll('[data-swatches] span')];
  if (swatches.length !== OKLCH_STEPS.length) return fail(`${swatches.length} swatches for ${OKLCH_STEPS.length} steps`);
  // The computed colour must be the oklch() the stylesheet asks for, opaque: the hex fallback (an rgb() value) is not it.
  for (const [index, lightness] of OKLCH_STEPS.entries()) {
    const color = getComputedStyle(swatches[index]).backgroundColor;
    const parts = color.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)?.slice(1).map(Number);
    if (!parts) return fail(`swatch ${index + 1} computed as ${color || 'empty'}, not an opaque oklch()`);
    const [l, c, h] = parts;
    if (Math.abs(l - lightness) > 0.005 || Math.abs(c - 0.15) > 0.005 || Math.abs(h - 295) > 0.5) {
      return fail(`swatch ${index + 1} computed as ${color} (expected oklch(${lightness} 0.15 295))`);
    }
  }
  return pass(`five swatches computed as oklch(L 0.15 295), L from ${OKLCH_STEPS[0]} to ${OKLCH_STEPS.at(-1)}`);
});

demo('subgrid', async (section) => {
  if (!CSS.supports('grid-template-columns', 'subgrid')) return blocked('subgrid is not supported; each row keeps its own columns');
  const values = [...section.querySelectorAll('[data-subgrid] dd')].map((dd) => Math.round(dd.getBoundingClientRect().left));
  if (values.length === 2 && values[0] === values[1]) return pass(`both values start at the same x (${values[0]} px)`);
  return fail(`values start at ${values.join(' and ')} px`);
});

demo('waapi', async (section) => {
  const panel = section.querySelector('[data-waapi-panel]');
  const toggle = section.querySelector('[data-waapi-toggle]');
  if (typeof panel.animate !== 'function') return blocked('no Element.animate');
  wireWaapi(panel, toggle);
  const duration = reducedMotion.matches ? 0 : 200;
  const animation = panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.max(duration, 1), fill: 'none' });
  // pause() and reverse() are applied when the animation is ready, not at once: playbackRate read before that is the old one.
  animation.pause();
  await Promise.race([animation.ready, timeout(2000, 'pausing the animation')]);
  animation.currentTime = Math.max(duration, 1) / 2;
  animation.reverse();
  await Promise.race([animation.ready, timeout(2000, 'reversing the animation')]);
  if (animation.playbackRate !== -1) return fail(`reverse() set playbackRate to ${animation.playbackRate}`);
  await whileDrawing(Promise.race([animation.finished, timeout(2000, 'the reversed animation')]));
  if (animation.playState !== 'finished') return fail(`play state ${animation.playState} after finishing`);
  return pass(reducedMotion.matches ? 'reversed mid-way and finished; reduced motion: panel opens at once' : 'reversed mid-way and finished');
});

let waapiWired = false;
function wireWaapi(panel, toggle) {
  if (waapiWired) return;
  waapiWired = true;
  let current = null;
  toggle.addEventListener('click', () => {
    const opening = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(opening));
    toggle.textContent = opening ? 'Close the panel' : 'Open the panel';
    if (current && current.playState === 'running') {
      current.reverse();
      return;
    }
    const height = panel.scrollHeight;
    panel.classList.add('open');
    const frames = [{ height: '0px' }, { height: `${height}px` }];
    current = panel.animate(opening ? frames : frames.reverse(), { duration: reducedMotion.matches ? 0 : 240, easing: 'ease-out' });
    current.finished.then(() => panel.classList.toggle('open', toggle.getAttribute('aria-expanded') === 'true')).catch(() => {});
  });
}

demo('view-transition', async (section) => {
  const list = section.querySelector('[data-vt-list]');
  wireViewTransition(section.querySelector('[data-vt-toggle]'), list);
  if (typeof document.startViewTransition !== 'function') return blocked('no document.startViewTransition; the list changes at once');
  const first = list.firstElementChild.textContent;
  const transition = document.startViewTransition(() => reverseList(list));
  await Promise.race([transition.updateCallbackDone, timeout(2000, 'the view transition update')]);
  await transition.finished.catch(() => {});
  if (list.firstElementChild.textContent === first) return fail('the update callback did not change the list');
  reverseList(list);
  return pass('the update ran inside a view transition and the transition finished');
});

function reverseList(list) {
  for (const item of [...list.children].reverse()) list.append(item);
}

let vtWired = false;
function wireViewTransition(button, list) {
  if (vtWired) return;
  vtWired = true;
  button.addEventListener('click', () => {
    if (typeof document.startViewTransition === 'function' && !reducedMotion.matches) document.startViewTransition(() => reverseList(list));
    else reverseList(list);
  });
}

demo('reorder', async (section) => {
  const list = section.querySelector('[data-reorder]');
  wireReorder(list, section.querySelector('[data-reorder-live]'));
  const names = () => [...list.children].map((item) => item.textContent);
  const start = names();
  const second = list.children[1];
  second.focus();
  second.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
  const moved = names();
  const focusKept = document.activeElement === second;
  list.children[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  const back = names();
  if (moved[0] !== start[1]) return fail(`Alt+ArrowUp did not move ${start[1]} up`);
  if (!focusKept) return fail('the moved item lost focus');
  if (back.join() !== start.join()) return fail('Alt+ArrowDown did not move it back');
  const dnd = typeof DataTransfer === 'function' && 'draggable' in second;
  return pass(dnd ? 'keyboard moves work; items are draggable' : 'keyboard moves work; drag and drop is not offered here');
});

let reorderWired = false;
function wireReorder(list, live) {
  if (reorderWired) return;
  reorderWired = true;
  const announce = (item) => {
    live.textContent = `${item.textContent}, position ${[...list.children].indexOf(item) + 1} of ${list.children.length}`;
  };
  list.addEventListener('keydown', (event) => {
    const item = event.target.closest('li');
    if (!item || !event.altKey) return;
    if (event.key === 'ArrowUp' && item.previousElementSibling) item.previousElementSibling.before(item);
    else if (event.key === 'ArrowDown' && item.nextElementSibling) item.nextElementSibling.after(item);
    else return;
    event.preventDefault();
    item.focus();
    announce(item);
  });
  let dragged = null;
  list.addEventListener('dragstart', (event) => {
    dragged = event.target.closest('li');
    event.dataTransfer?.setData('text/plain', dragged?.textContent ?? '');
  });
  list.addEventListener('dragover', (event) => event.preventDefault());
  list.addEventListener('drop', (event) => {
    event.preventDefault();
    const target = event.target.closest('li');
    if (!dragged || !target || target === dragged) return;
    const after = event.clientY > target.getBoundingClientRect().top + target.offsetHeight / 2;
    if (after) target.after(dragged);
    else target.before(dragged);
    announce(dragged);
    dragged = null;
  });
}

demo('svg', async (section) => {
  const host = section.querySelector('[data-svg-chart]');
  const data = [['Mon', 4], ['Tue', 7], ['Wed', 5], ['Thu', 9], ['Fri', 6]];
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 200 80');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Bar chart, five days');
  data.forEach(([day, value], index) => {
    const bar = document.createElementNS(ns, 'rect');
    bar.setAttribute('x', String(10 + index * 38));
    bar.setAttribute('y', String(76 - value * 8));
    bar.setAttribute('width', '28');
    bar.setAttribute('height', String(value * 8));
    bar.setAttribute('fill', 'currentColor');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${day}: ${value}`;
    bar.append(title);
    svg.append(bar);
  });
  host.replaceChildren(svg);
  const box = svg.querySelector('rect:last-child').getBBox();
  if (box.width === 28 && box.height === 48) return pass('five bars drawn; the last one measures 28 by 48');
  return fail(`the last bar measures ${box.width} by ${box.height}`);
});

demo('canvas', async (section) => {
  const canvas = section.querySelector('[data-canvas]');
  const context = canvas.getContext('2d');
  if (!context) return blocked('no 2D context');
  const gradient = context.createLinearGradient(0, 0, canvas.width, 0);
  gradient.addColorStop(0, 'rgb(255, 0, 0)');
  gradient.addColorStop(1, 'rgb(0, 0, 255)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const [lr, , lb] = context.getImageData(1, 1, 1, 1).data;
  const [rr, , rb] = context.getImageData(canvas.width - 2, 1, 1, 1).data;
  if (lr > 200 && lb < 60 && rb > 200 && rr < 60) return pass('read back red on the left and blue on the right');
  return fail(`left rgb(${lr},·,${lb}), right rgb(${rr},·,${rb})`);
});

demo('webgl', async (section) => {
  const canvas = section.querySelector('[data-webgl]');
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true }) ?? canvas.getContext('webgl', { preserveDrawingBuffer: true });
  if (!gl) return blocked('no WebGL context (off, or no GPU); the flat colour shows');
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader did not compile');
    return shader;
  };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 p; varying vec2 uv; void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }'));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec2 uv; void main() { gl_FragColor = vec4(uv.x, 0.2, 1.0 - uv.x, 1.0); }'));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail(gl.getProgramInfoLog(program) || 'the program did not link');
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const location = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const pixel = new Uint8Array(4);
  gl.readPixels(canvas.width - 2, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  if (pixel[0] > 200 && pixel[2] < 60 && pixel[3] === 255) {
    const version = typeof WebGL2RenderingContext === 'function' && gl instanceof WebGL2RenderingContext ? 'WebGL 2' : 'WebGL 1';
    return pass(`${version}: the shader painted the canvas`);
  }
  return fail(`read back rgba(${[...pixel].join(', ')}) on the right edge`);
});

demo('webgpu', async (section) => {
  const info = section.querySelector('[data-webgpu-info]');
  if (!('gpu' in navigator) || !navigator.gpu) {
    info.textContent = 'This browser has no navigator.gpu.';
    return blocked('no navigator.gpu; the fallback is WebGL');
  }
  const adapter = await Promise.race([navigator.gpu.requestAdapter(), timeout(3000, 'requestAdapter')]);
  if (!adapter) {
    info.textContent = 'navigator.gpu is there, but no adapter was given.';
    return blocked('requestAdapter() gave no adapter (no GPU, or turned off)');
  }
  const device = await adapter.requestDevice();
  info.textContent = 'An adapter and a device were given.';
  device.destroy?.();
  return pass('an adapter and a device were given');
});

// ---- running and reporting ----

const results = new Map();
const matrix = document.querySelector('[data-matrix]');

function render() {
  const rows = [...document.querySelectorAll('[data-demo]')].map((section) => {
    const id = section.dataset.demo;
    const result = results.get(id);
    const row = document.createElement('tr');
    const cells = [section.querySelector('h2').textContent, section.dataset.api, result?.status ?? 'NOT RUN', result?.detail ?? ''];
    for (const text of cells) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.append(cell);
    }
    if (result) row.children[2].dataset.result = result.status;
    return row;
  });
  matrix.replaceChildren(...rows);
}

const root = document.documentElement;
const buttons = [...document.querySelectorAll('[data-run], [data-run-all]')];
let running = false;

function environment() {
  return [
    `${innerWidth}×${innerHeight}`,
    matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    reducedMotion.matches ? 'reduced motion' : 'motion on',
    isSecureContext ? 'secure context' : 'not a secure context',
    navigator.userAgent,
  ];
}

/** A run starts: what the last one published is no longer this page's result. */
function begin() {
  running = true;
  root.dataset.labDone = 'false';
  delete globalThis.noBuildLab;
  for (const button of buttons) button.setAttribute('aria-disabled', 'true');
}

/** A run ends: publishes the results as they are now. Done only when every demo has one. */
function publish() {
  const env = environment();
  const summary = Object.fromEntries(results);
  document.querySelector('[data-environment]').textContent = `Run ${new Date().toISOString()} · ${env.join(' · ')}`;
  globalThis.noBuildLab = { results: summary, environment: env };
  root.dataset.labDone = String(document.querySelectorAll('[data-demo]').length === results.size);
  for (const button of buttons) button.removeAttribute('aria-disabled');
  running = false;
  console.info('no-build lab', JSON.stringify(summary));
  return summary;
}

function show(section, result) {
  const status = section.querySelector('[data-status]');
  status.textContent = result?.status ?? 'NOT RUN';
  if (result) status.dataset.result = result.status;
  else delete status.dataset.result;
  section.querySelector('[data-detail]').textContent = result?.detail ?? '';
}

async function run(section) {
  const id = section.dataset.demo;
  results.delete(id);
  show(section, null);
  section.querySelector('[data-status]').textContent = 'RUNNING';
  render();
  let result;
  try {
    const runner = runners.get(id);
    result = runner ? await runner(section) : fail('no runner for this demo');
  } catch (error) {
    result = fail(error instanceof Error ? error.message : String(error));
  }
  results.set(id, result);
  show(section, result);
  render();
  return result;
}

/** Runs one demo again. One run at a time: a click during a run does nothing. */
async function runOne(section) {
  if (running) return null;
  begin();
  try {
    return await run(section);
  } finally {
    publish();
  }
}

/** Runs every demo, from no result at all. */
async function runAll() {
  if (running) return null;
  begin();
  try {
    const sections = [...document.querySelectorAll('[data-demo]')];
    results.clear();
    for (const section of sections) show(section, null);
    render();
    for (const section of sections) await run(section);
  } finally {
    return publish();
  }
}

for (const section of document.querySelectorAll('[data-demo]')) {
  const button = section.querySelector('[data-run]');
  button.addEventListener('click', async () => {
    if ((await runOne(section)) && button.isConnected) button.focus();
  });
}
const opener = document.querySelector('[data-open-dialog]');
opener.addEventListener('click', () => document.querySelector('[data-dialog]').showModal?.());
document.querySelector('[data-run-all]').addEventListener('click', () => runAll());

render();
runAll();
