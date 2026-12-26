// The no-build library lab: every demo uses one third-party library, loaded from its copy in ./vendor/ (listed with
// its version, licence and sha256 in vendor/manifest.json), and its result is what this browser did when it ran.
// PASS: the library did what the demo checks. FAIL: it is there but did something else (or threw). BLOCKED: the
// library is not here (its file did not load) or this browser does not offer what it needs.
// Nothing is loaded from another site and no code is made from text here (works without unsafe-eval).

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
const timeout = (ms, what) => new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms));

// D3 ---------------------------------------------------------------------------------------------------------------

const VISITS = [
  { day: 'Mon', value: 42 }, { day: 'Tue', value: 58 }, { day: 'Wed', value: 35 }, { day: 'Thu', value: 71 },
  { day: 'Fri', value: 64 }, { day: 'Sat', value: 23 }, { day: 'Sun', value: 30 },
];

/** Draws the chart once and returns its controls: `sort(sorted, animate)` resolves when the bars are in place. */
function barChart(section) {
  const d3 = globalThis.d3;
  const svg = d3.select(section.querySelector('[data-chart]'));
  svg.selectAll('g, rect').remove();
  const selected = section.querySelector('[data-selected]');
  const days = VISITS.map((d) => d.day);
  const byValue = [...VISITS].sort((a, b) => d3.descending(a.value, b.value)).map((d) => d.day);
  const x = d3.scaleBand().domain(days).range([30, 350]).padding(0.15);
  const y = d3.scaleLinear().domain([0, d3.max(VISITS, (d) => d.value)]).nice().range([160, 10]);
  const choose = (event, d) => {
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    svg.selectAll('rect').attr('aria-pressed', (other) => String(other === d));
    selected.textContent = `${d.day}: ${d.value} visits selected.`;
  };
  const bars = svg.selectAll('rect').data(VISITS, (d) => d.day).join('rect')
    .attr('x', (d) => x(d.day)).attr('width', x.bandwidth())
    .attr('y', (d) => y(d.value)).attr('height', (d) => 160 - y(d.value))
    .attr('tabindex', 0).attr('role', 'button').attr('aria-pressed', 'false')
    .attr('aria-label', (d) => `${d.day}: ${d.value} visits`)
    .on('click', choose).on('keydown', choose);
  const axis = svg.append('g').attr('transform', 'translate(0,160)').call(d3.axisBottom(x));
  svg.append('g').attr('transform', 'translate(30,0)').call(d3.axisLeft(y).ticks(4));
  const sort = (sorted, animate) => {
    x.domain(sorted ? byValue : days);
    if (!animate) {
      bars.attr('x', (d) => x(d.day));
      axis.call(d3.axisBottom(x));
      return Promise.resolve();
    }
    const t = svg.transition().duration(reducedMotion.matches ? 0 : 400);
    const moving = bars.transition(t).attr('x', (d) => x(d.day));
    const ticks = axis.transition(t).call(d3.axisBottom(x));
    return Promise.all([t.end(), moving.end(), ticks.end()]);
  };
  return { svg, bars, sort, selected };
}

let chart = null;

function setUpChart(section) {
  if (!globalThis.d3) return;
  chart = barChart(section);
  const button = section.querySelector('[data-sort]');
  button.setAttribute('aria-pressed', 'false');
  button.onclick = async () => {
    const sorted = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(sorted));
    await chart.sort(sorted, true);
  };
}

demo('d3-bars', async (section) => {
  const d3 = globalThis.d3;
  if (!d3) return blocked('d3 is not defined: ./vendor/d3@7.9.2/d3.min.js did not load');
  if (d3.version !== '7.9.2') return fail(`d3.version is ${d3.version}, the manifest says 7.9.2`);
  setUpChart(section);
  const { bars, sort, selected } = chart;
  if (bars.size() !== VISITS.length) return fail(`${bars.size()} bars for ${VISITS.length} values`);
  const order = () => bars.nodes().sort((a, b) => a.x.baseVal.value - b.x.baseVal.value).map((node) => d3.select(node).datum().value);
  const tallest = bars.nodes().reduce((a, b) => (a.height.baseVal.value > b.height.baseVal.value ? a : b));
  if (d3.select(tallest).datum().value !== d3.max(VISITS, (d) => d.value)) return fail('the tallest bar is not the largest value');
  await sort(true, false);
  const sorted = order();
  if (sorted.some((value, i) => i > 0 && value > sorted[i - 1])) return fail(`after sorting: ${sorted.join(', ')}`);
  await Promise.race([sort(false, true), timeout(3000, 'the transition')]);
  if (order().join() !== VISITS.map((d) => d.value).join()) return fail(`after the transition back: ${order().join(', ')}`);
  const first = bars.node();
  first.focus();
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  if (document.activeElement !== first || first.getAttribute('aria-pressed') !== 'true') return fail('Enter on a focused bar did not select it');
  if (!selected.textContent.startsWith('Mon: 42')) return fail(`the announcement reads "${selected.textContent}"`);
  first.blur();
  return pass(`d3 ${d3.version}: ${bars.size()} bars drawn, sorted, transitioned back${reducedMotion.matches ? ' (0 ms, reduced motion)' : ''}, selected with Enter`);
});

// Motion -----------------------------------------------------------------------------------------------------------

const offsetX = (element) => Math.round(new DOMMatrix(getComputedStyle(element).transform).m41);

/**
 * Slides the panel to `x` px with Motion's `animate()`; resolves when it is there (0 ms under reduced motion).
 * Motion writes the last value to the element on a frame of its own, which a 0 ms animation finishes before: two
 * frames later the style is the one to read.
 */
async function slide(panel, x) {
  const controls = globalThis.Motion.animate(panel, { x }, { duration: reducedMotion.matches ? 0 : 0.3, ease: 'easeOut' });
  await (controls.finished ?? controls);
  await frame();
  await frame();
}

function setUpPanel(section) {
  const panel = section.querySelector('[data-panel]');
  const button = section.querySelector('[data-toggle]');
  /** Opens or closes the panel; resolves when it has arrived. */
  const toggle = (open = button.getAttribute('aria-pressed') !== 'true') => {
    button.setAttribute('aria-pressed', String(open));
    button.textContent = open ? 'Close panel' : 'Open panel';
    return slide(panel, open ? 80 : 0);
  };
  button.onclick = () => toggle();
  return { panel, button, toggle };
}

demo('motion-panel', async (section) => {
  const Motion = globalThis.Motion;
  if (!Motion) return blocked('Motion is not defined: ./vendor/motion@15.0.3/motion.js did not load');
  if (typeof Motion.animate !== 'function') return fail('Motion.animate is not a function');
  const { panel, button, toggle } = setUpPanel(section);
  await Promise.race([toggle(false), timeout(3000, 'closing the panel first')]);
  await Promise.race([toggle(), timeout(3000, 'the opening animation')]);
  const moved = offsetX(panel);
  const opened = button.getAttribute('aria-pressed');
  await Promise.race([toggle(), timeout(3000, 'the closing animation')]);
  const back = offsetX(panel);
  if (moved !== 80 || back !== 0) return fail(`moved to ${moved} px, back to ${back} px (expected 80 and 0)`);
  if (opened !== 'true' || button.getAttribute('aria-pressed') !== 'false') return fail('the toggle did not report open, then closed');
  return pass(`motion animate(): moved 80 px and back to 0${reducedMotion.matches ? ' (0 ms, reduced motion)' : ''}`);
});

// Runner -----------------------------------------------------------------------------------------------------------

const results = new Map();
const resultEnvironments = new Map();
const colorScheme = matchMedia('(prefers-color-scheme: dark)');
const matrix = document.querySelector('[data-matrix]');

function renderMatrix() {
  matrix.replaceChildren(...[...document.querySelectorAll('[data-demo]')].map((section) => {
    const row = document.createElement('tr');
    const result = results.get(section.dataset.demo) ?? { status: 'NOT RUN', detail: '' };
    for (const text of [section.querySelector('h2').textContent, section.dataset.library, result.status, result.detail]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.append(cell);
    }
    return row;
  }));
}

/** The observation conditions shown alongside the matrix, not a claim about other environments. */
function environment() {
  const scheme = colorScheme.matches ? 'dark' : 'light';
  return `${innerWidth}×${innerHeight}, ${scheme}, reduced motion ${reducedMotion.matches ? 'on' : 'off'}, ${navigator.userAgent}`;
}

/** Results are comparable only with other observations made under these conditions. */
function discardStaleResults(observed) {
  for (const section of document.querySelectorAll('[data-demo]')) {
    const id = section.dataset.demo;
    if (!results.has(id) || resultEnvironments.get(id) === observed) continue;
    results.delete(id);
    resultEnvironments.delete(id);
    show(section, 'NOT RUN', 'Environment changed; run this demo again.');
  }
}

const buttons = [...document.querySelectorAll('[data-run], [data-run-all]')];
let running = false;

/** A run starts: what the last one published is no longer this page's result. */
function begin() {
  running = true;
  document.body.removeAttribute('data-lab-done');
  delete globalThis.noBuildLibs;
  discardStaleResults(environment());
  renderMatrix();
  for (const button of buttons) button.setAttribute('aria-disabled', 'true');
}

/** A run ends: publishes the results as they are now. Done only when every demo has one. */
function publish() {
  const observed = environment();
  discardStaleResults(observed);
  renderMatrix();
  document.querySelector('[data-environment]').textContent = observed;
  globalThis.noBuildLibs = Object.fromEntries(results);
  if (document.querySelectorAll('[data-demo]').length === results.size) document.body.dataset.labDone = 'true';
  else document.body.removeAttribute('data-lab-done');
  for (const button of buttons) button.removeAttribute('aria-disabled');
  running = false;
}

/** Keep the published matrix current even when no demo is being rerun. A running demo publishes only at its end. */
function environmentChanged() {
  if (!running) publish();
}

window.addEventListener('resize', environmentChanged);
for (const media of [colorScheme, reducedMotion]) {
  if (media.addEventListener) media.addEventListener('change', environmentChanged);
  else media.addListener?.(environmentChanged);
}

function show(section, status, detail = '') {
  const output = section.querySelector('[data-status]');
  output.value = status;
  output.dataset.status = status;
  section.querySelector('[data-detail]').textContent = detail;
}

async function run(section) {
  const id = section.dataset.demo;
  results.delete(id);
  resultEnvironments.delete(id);
  const observed = environment();
  show(section, 'RUNNING');
  renderMatrix();
  let result;
  try {
    const runner = runners.get(id);
    result = runner ? await runner(section) : fail('no runner for this demo');
  } catch (error) {
    result = fail(error instanceof Error ? error.message : String(error));
  }
  if (environment() !== observed) {
    show(section, 'NOT RUN', 'Environment changed during this demo; run it again.');
  } else {
    results.set(id, result);
    resultEnvironments.set(id, observed);
    show(section, result.status, result.detail);
  }
  renderMatrix();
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
  if (running) return;
  begin();
  try {
    const sections = [...document.querySelectorAll('[data-demo]')];
    results.clear();
    resultEnvironments.clear();
    for (const section of sections) show(section, 'NOT RUN');
    renderMatrix();
    for (const section of sections) await run(section);
  } finally {
    publish();
  }
}

for (const section of document.querySelectorAll('[data-demo]')) {
  const button = section.querySelector('[data-run]');
  button.addEventListener('click', async () => {
    if ((await runOne(section)) && button.isConnected) button.focus();
  });
}
document.querySelector('[data-run-all]').addEventListener('click', runAll);
runAll();
