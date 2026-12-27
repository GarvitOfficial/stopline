import { Simulation } from '../sim/engine.js';
import { SCENARIOS, configFor, scenarioById } from '../sim/scenarios.js';
import { PHASES, DIRS, MOVES } from '../sim/network.js';
import {
  Renderer,
  camera,
  resetCamera,
  setPlanView,
  orbitCamera,
  zoomCamera,
} from './render.js';
import { initResults } from './results.js';

const APPROACH_LABEL = { N: 'North', E: 'East', S: 'South', W: 'West' };

const state = {
  scenarioId: 'balanced',
  seed: 7,
  speed: 8,
  running: true,
  demand: 640,
  ped: 50,
  pedSpeed: 1.2,
  profile: null,
  // Paused by the viewer, offscreen, a hidden tab or a reduced-motion request.
  paused: false,
  onscreen: true,
  tabVisible: !document.hidden,
  plan: false,
  hover: null, // { panel, dir, x, y, pinned }
  dirty: true,
};

const sims = {};
const renderers = {};
let accumulator = 0;
let measureToken = 0;
let measureRan = false;
let measureKey = '';

const flat = (v) => ({ N: v, E: v, S: v, W: v });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function buildConfig() {
  const scenario = scenarioById(state.scenarioId);
  const overrides = { pedFlow: flat(state.ped), pedSpeed: state.pedSpeed };
  if (!state.profile) overrides.demand = flat(state.demand);
  const cfg = configFor(scenario, overrides);
  if (!state.profile) delete cfg.profile;
  return cfg;
}

function warm(sim) {
  const steps = Math.round(420 / sim.dt);
  for (let i = 0; i < steps; i += 1) sim.step();
}

function rebuild() {
  const cfg = buildConfig();
  for (const key of ['fixed', 'adaptive']) {
    sims[key] = new Simulation({ ...cfg, controller: key, seed: state.seed });
    warm(sims[key]);
  }
  accumulator = 0;
  paintControls();
  state.dirty = true;
  noteSettingsChanged();
}

function totalQueue(sim) {
  let queue = 0;
  for (const key in sim.lanes) queue += sim.queued(key);
  return queue;
}

// Mean queue over the same four minutes the delay window uses. An instant of
// queue is too noisy to set beside a four-minute delay figure.
function sampleQueue(sim) {
  if (!sim.queueHistory) sim.queueHistory = [];
  const history = sim.queueHistory;
  const last = history.length ? history[history.length - 1].t : -1;
  if (sim.t - last < 0.5) return;
  history.push({ t: sim.t, queue: totalQueue(sim) });
  while (history.length && history[0].t < sim.t - 240) history.shift();
}

function advance(seconds) {
  accumulator += seconds;
  const dt = sims.fixed.dt;
  const steps = Math.floor(accumulator / dt);
  accumulator -= steps * dt;
  if (steps <= 0) return;
  for (const key of Object.keys(sims)) {
    const sim = sims[key];
    for (let i = 0; i < steps; i += 1) sim.step();
    sampleQueue(sim);
  }
}

// Delay over the last four minutes of simulated time, so the readout tracks
// what is on screen rather than the whole run.
function live(sim) {
  const from = sim.t - 240;
  let sum = 0;
  let n = 0;
  for (let i = sim.completed.length - 1; i >= 0; i -= 1) {
    const c = sim.completed[i];
    if (c.t < from) break;
    sum += c.delay;
    n += 1;
  }
  const history = sim.queueHistory || [];
  let queueSum = 0;
  for (let i = 0; i < history.length; i += 1) queueSum += history[i].queue;
  const meanQueue = history.length ? queueSum / history.length : totalQueue(sim);
  return { delay: n ? sum / n : 0, queue: totalQueue(sim), meanQueue };
}

// One approach on one panel: what the pointer is asking about.
function approachStats(sim, dir) {
  let queue = 0;
  for (const move of MOVES) queue += sim.queued(`${dir}.${move}`);
  const from = sim.t - 240;
  let sum = 0;
  let n = 0;
  for (let i = sim.completed.length - 1; i >= 0; i -= 1) {
    const c = sim.completed[i];
    if (c.t < from) break;
    if (c.dir === dir) {
      sum += c.delay;
      n += 1;
    }
  }
  return { queue, delay: n ? sum / n : null };
}

function render() {
  for (const key of Object.keys(sims)) {
    const hover = state.hover && state.hover.panel === key ? state.hover.dir : null;
    renderers[key].draw(sims[key], hover);
  }
  state.dirty = false;
}

let lastPaint = 0;
function paintLive(now) {
  if (now - lastPaint < 120) return;
  lastPaint = now;
  for (const key of Object.keys(sims)) {
    const panel = document.querySelector(`.panel[data-controller="${key}"]`);
    const sim = sims[key];
    const m = live(sim);
    panel.querySelector('[data-live="delay"]').textContent = m.delay.toFixed(1);
    panel.querySelector('[data-live="queue"]').textContent = String(m.queue);
    const cycleEl = panel.querySelector('[data-live="cycle"]');
    if (cycleEl) cycleEl.textContent = sim.controller.cycle ? sim.controller.cycle.toFixed(0) : '-';
    const phaseEl = panel.querySelector('[data-live="phase"]');
    if (phaseEl) phaseEl.textContent = PHASES[sim.controller.phase].label.toLowerCase();
  }
  paintVerdict();
  if (state.hover) paintReadout();
}

// The comparison the visitor would otherwise do in their head.
function paintVerdict() {
  const host = document.getElementById('verdict');
  if (!host) return;
  const fixed = live(sims.fixed);
  const adaptive = live(sims.adaptive);
  const change = fixed.delay > 0 ? ((adaptive.delay - fixed.delay) / fixed.delay) * 100 : 0;
  const less = change <= 0;
  host.innerHTML =
    `This seed: adaptive <b>${adaptive.delay.toFixed(1)}</b> vs fixed <b>${fixed.delay.toFixed(1)}</b> s/veh, ` +
    `<b>${Math.abs(change).toFixed(0)}% ${less ? 'less' : 'more'}</b> delay, ` +
    `mean queue <b>${adaptive.meanQueue.toFixed(0)}</b> vs <b>${fixed.meanQueue.toFixed(0)}</b>. Lower is better.`;
}

function paintReadout() {
  const { panel, dir, x, y, pinned } = state.hover;
  const host = document.querySelector(`[data-readout="${panel}"]`);
  if (!host) return;
  if (!dir) {
    host.hidden = true;
    return;
  }
  const sim = sims[panel];
  const stats = approachStats(sim, dir);
  const delay = stats.delay === null ? 'no vehicle yet' : `${stats.delay.toFixed(1)} s/veh`;
  host.hidden = false;
  host.innerHTML =
    `<b>${APPROACH_LABEL[dir]} approach</b>` +
    `<span>${stats.queue} queued</span>` +
    `<span>${delay}</span>` +
    `<em>${pinned ? 'pinned · tap again to release' : 'mean delay, last 4 min'}</em>`;
  const wrap = host.parentElement;
  const gap = 16;
  const width = host.offsetWidth;
  const height = host.offsetHeight;
  const left = x + gap + width > wrap.clientWidth - 8 ? x - gap - width : x + gap;
  const top = y + gap + height > wrap.clientHeight - 8 ? y - gap - height : y + gap;
  host.style.left = `${Math.max(8, Math.min(wrap.clientWidth - width - 8, left))}px`;
  host.style.top = `${Math.max(8, Math.min(wrap.clientHeight - height - 8, top))}px`;
}

function frame(now) {
  const previous = frame.last || now;
  const dt = Math.min(0.12, (now - previous) / 1000);
  frame.last = now;
  const animating = state.running && !state.paused && state.onscreen && state.tabVisible;
  if (animating) {
    advance(dt * state.speed);
    render();
  } else if (state.dirty) {
    render();
  }
  paintLive(now);
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ */
/* controls                                                           */
/* ------------------------------------------------------------------ */

function paintControls() {
  for (const chip of document.querySelectorAll('#scenario-chips .chip')) {
    chip.setAttribute('aria-pressed', String(chip.dataset.scenario === state.scenarioId));
  }
  const demand = document.getElementById('demand');
  demand.value = String(state.demand);
  demand.disabled = Boolean(state.profile);
  document.getElementById('demand-out').textContent = String(state.demand);
  const ped = document.getElementById('ped');
  ped.value = String(state.ped);
  document.getElementById('ped-out').textContent = String(state.ped);
  document.getElementById('walk').setAttribute('aria-pressed', String(state.pedSpeed < 1));
  document.getElementById('speed').textContent = `${state.speed}x`;

  const pause = document.getElementById('pause');
  const stopped = state.paused || !state.running;
  pause.textContent = stopped ? 'Resume' : 'Pause';
  pause.setAttribute('aria-pressed', String(stopped));

  const plan = document.getElementById('plan');
  plan.setAttribute('aria-pressed', String(state.plan));

  const scenario = scenarioById(state.scenarioId);
  document.getElementById('lab-note').textContent = state.profile
    ? `${scenario.name}: demand follows the profile, ${scenario.profile[0].demand.N} to ${Math.max(...scenario.profile.map((p) => p.demand.N))} veh/h per approach. The demand slider is off while a profile runs. Seed ${state.seed}.`
    : `${scenario.name}: ${state.demand} veh/h on every approach, ${state.ped} pedestrians/h on every crosswalk${state.pedSpeed < 1 ? ', crossing at 0.8 m/s' : ''}. Seed ${state.seed}.`;
}

function buildChips() {
  const host = document.getElementById('scenario-chips');
  host.innerHTML = '';
  for (const scenario of SCENARIOS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.textContent = scenario.name;
    button.dataset.scenario = scenario.id;
    button.addEventListener('click', () => {
      state.scenarioId = scenario.id;
      state.profile = scenario.profile ? scenario.profile.map((p) => ({ t: p.t, demand: { ...p.demand } })) : null;
      if (scenario.profile) {
        state.demand = Math.max(...scenario.profile.map((p) => p.demand.N));
        state.ped = scenario.pedFlow.N;
      } else {
        state.demand = scenario.demand.N;
        state.ped = scenario.pedFlow.N;
      }
      rebuild();
      render();
    });
    host.appendChild(button);
  }
}

function wireControls() {
  document.getElementById('run').addEventListener('click', () => {
    state.paused = false;
    rebuild();
    render();
  });
  document.getElementById('pause').addEventListener('click', () => {
    state.paused = !state.paused;
    paintControls();
  });
  document.getElementById('demand').addEventListener('input', (event) => {
    state.demand = Number(event.target.value);
    state.profile = null;
    rebuild();
    render();
  });
  document.getElementById('ped').addEventListener('input', (event) => {
    state.ped = Number(event.target.value);
    rebuild();
    render();
  });
  document.getElementById('speed').addEventListener('click', () => {
    const steps = [1, 4, 8, 16, 32];
    const i = steps.indexOf(state.speed);
    state.speed = steps[(i + 1) % steps.length];
    paintControls();
  });
  document.getElementById('seed').addEventListener('click', () => {
    state.seed = 1 + Math.floor(Math.random() * 9999);
    rebuild();
    render();
  });
  document.getElementById('walk').addEventListener('click', () => {
    state.pedSpeed = state.pedSpeed < 1 ? 1.2 : 0.8;
    rebuild();
    render();
  });
  document.getElementById('plan').addEventListener('click', () => {
    state.plan = !state.plan;
    setPlanView(state.plan);
    syncCamera();
    paintControls();
  });
  document.getElementById('measure-run').addEventListener('click', () => measure());
}

/* ------------------------------------------------------------------ */
/* camera and pointer                                                 */
/* ------------------------------------------------------------------ */

function syncCamera() {
  for (const key of Object.keys(renderers)) renderers[key].syncCamera();
  state.hover = null;
  for (const host of document.querySelectorAll('.readout')) host.hidden = true;
  state.dirty = true;
  render();
}

function wireCanvas(key) {
  const canvas = document.querySelector(`canvas[data-canvas="${key}"]`);
  const wrap = canvas.parentElement;
  let dragging = false;
  let moved = 0;
  let lastX = 0;
  let lastY = 0;

  const local = (event) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const setHover = (dir, point, pinned = false) => {
    if (!dir) {
      state.hover = null;
      canvas.style.cursor = '';
      for (const host of document.querySelectorAll('.readout')) host.hidden = true;
    } else {
      state.hover = { panel: key, dir, x: point.x, y: point.y, pinned };
      canvas.style.cursor = 'pointer';
      paintReadout();
    }
    state.dirty = true;
  };

  canvas.addEventListener('pointermove', (event) => {
    if (dragging) {
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      moved += Math.abs(dx) + Math.abs(dy);
      lastX = event.clientX;
      lastY = event.clientY;
      if (moved > 5) {
        canvas.style.cursor = 'grabbing';
        orbitCamera(dx, dy);
        state.plan = false;
        document.getElementById('plan').setAttribute('aria-pressed', 'false');
        syncCamera();
      }
      return;
    }
    if (state.hover && state.hover.pinned) return;
    const point = local(event);
    setHover(renderers[key].hitApproach(point.x, point.y, sims[key].cfg), point);
  });

  canvas.addEventListener('pointerdown', (event) => {
    dragging = true;
    moved = 0;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
    if (event.pointerType !== 'mouse') {
      // Touch has no hover: the tap itself is the query.
      const point = local(event);
      const dir = renderers[key].hitApproach(point.x, point.y, sims[key].cfg);
      const same = state.hover && state.hover.pinned && state.hover.dir === dir;
      setHover(same ? null : dir, point, true);
    }
  });

  canvas.addEventListener('pointerup', (event) => {
    const wasDragging = dragging;
    dragging = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (!wasDragging) return;
    canvas.style.cursor = state.hover && state.hover.dir ? 'pointer' : '';
  });

  canvas.addEventListener('pointerleave', () => {
    if (dragging) return;
    if (state.hover && state.hover.pinned) return;
    state.hover = null;
    for (const host of document.querySelectorAll('.readout')) host.hidden = true;
    state.dirty = true;
  });

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      zoomCamera(Math.exp(event.deltaY * 0.0012));
      syncCamera();
    },
    { passive: false },
  );

  canvas.addEventListener('dblclick', () => {
    state.plan = false;
    resetCamera();
    syncCamera();
    paintControls();
  });

  wrap.addEventListener('pointerleave', () => {
    if (state.hover && state.hover.pinned) return;
    state.hover = null;
    for (const host of document.querySelectorAll('.readout')) host.hidden = true;
    state.dirty = true;
  });
}

/* ------------------------------------------------------------------ */
/* measure                                                            */
/* ------------------------------------------------------------------ */

function settingsKey() {
  return `${state.scenarioId}|${state.profile ? 'profile' : state.demand}|${state.ped}|${state.pedSpeed}`;
}

function settingsLabel() {
  const scenario = scenarioById(state.scenarioId);
  if (state.profile) return `${scenario.name} (demand follows the profile, ${state.ped} ped/h)`;
  return `${state.demand} veh/h per approach, ${state.ped} ped/h${state.pedSpeed < 1 ? ', slow walkers' : ''}`;
}

function noteSettingsChanged() {
  if (!measureRan) return;
  const out = document.getElementById('measure-out');
  if (!out || measureKey === settingsKey()) return;
  out.dataset.stale = 'true';
  const note = document.getElementById('measure-stale');
  if (note) note.hidden = false;
}

// Runs the settings currently in the lab, in the browser, and reports the
// fixed-against-adaptive difference for them.
async function measure({ initial = false } = {}) {
  const button = document.getElementById('measure-run');
  const out = document.getElementById('measure-out');
  const progress = document.getElementById('measure-progress');
  const bar = document.getElementById('measure-bar');
  const note = document.getElementById('measure-stale');
  const seeds = [1, 2, 3, 4, 5];
  const token = ++measureToken;
  const key = settingsKey();
  const label = settingsLabel();

  if (!initial) {
    button.disabled = true;
    button.textContent = 'Measuring…';
  }
  progress.hidden = false;
  bar.style.width = '0%';
  out.classList.remove('error');
  out.textContent = `Running ${seeds.length * 2} simulations in this tab for ${label}.`;

  const cfg = buildConfig();
  const delays = { fixed: [], adaptive: [] };
  const runs = seeds.length * 2;
  let done = 0;
  try {
    for (const seed of seeds) {
      for (const controller of ['fixed', 'adaptive']) {
        if (token !== measureToken) return;
        const sim = new Simulation({ ...cfg, controller, seed });
        delays[controller].push(sim.run().delay);
        done += 1;
        const share = Math.round((done / runs) * 100);
        bar.style.width = `${share}%`;
        progress.setAttribute('aria-valuenow', String(share));
        await nextFrame();
      }
    }
    if (token !== measureToken) return;
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const fixed = mean(delays.fixed);
    const adaptive = mean(delays.adaptive);
    const change = ((adaptive - fixed) / fixed) * 100;
    const sign = change > 0 ? '+' : '−';
    out.innerHTML =
      `Fixed <b>${fixed.toFixed(1)}</b> s/veh, adaptive <b>${adaptive.toFixed(1)}</b> s/veh over ${seeds.length} seeds: ` +
      `<strong>${sign}${Math.abs(change).toFixed(0)}%</strong> for adaptive.` +
      `<em class="measure-what">Measured just now at ${label}.</em>`;
    measureRan = true;
    measureKey = key;
    if (note) note.hidden = true;
    delete out.dataset.stale;
  } catch (error) {
    if (token !== measureToken) return;
    out.classList.add('error');
    out.textContent = `The run failed: ${error.message}`;
  } finally {
    if (token === measureToken) {
      button.disabled = false;
      button.textContent = 'Measure these settings';
      progress.hidden = true;
      bar.style.width = '0%';
    }
  }
}

// The panel should never read "not measured yet" to a visitor who has just
// landed: run the default settings once, after the page is interactive.
function measureOnLoad() {
  const start = () => {
    if (measureRan) return;
    measure({ initial: true }).catch(() => {});
  };
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(start, { timeout: 2500 });
  } else {
    window.setTimeout(start, 1400);
  }
}

/* ------------------------------------------------------------------ */

function boot() {
  buildChips();
  wireControls();
  for (const key of ['fixed', 'adaptive']) {
    const canvas = document.querySelector(`canvas[data-canvas="${key}"]`);
    renderers[key] = new Renderer(canvas);
    wireCanvas(key);
  }
  rebuild();
  render();
  initResults();
  requestAnimationFrame(frame);

  if (reduceMotion.matches) {
    state.paused = true;
    paintControls();
  }
  reduceMotion.addEventListener('change', (event) => {
    state.paused = event.matches;
    paintControls();
  });

  // Stop simulating and drawing when the lab is off screen or the tab is
  // hidden: a page nobody is looking at should not burn a core.
  const lab = document.getElementById('lab');
  if ('IntersectionObserver' in window && lab) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) state.onscreen = entry.isIntersecting;
        paintControls();
        if (state.onscreen) state.dirty = true;
      },
      { threshold: 0.01 },
    );
    observer.observe(lab);
  }
  document.addEventListener('visibilitychange', () => {
    state.tabVisible = !document.hidden;
    paintControls();
    if (state.tabVisible) state.dirty = true;
  });

  window.addEventListener('resize', () => {
    for (const key of Object.keys(renderers)) renderers[key].resize();
    state.dirty = true;
    render();
  });

  measureOnLoad();

  // Frame-by-frame hook, used to capture the demo video deterministically and
  // to exercise the pointer behaviour in tests.
  window.__stopline = {
    pause() {
      state.paused = true;
      paintControls();
    },
    resume() {
      state.paused = false;
      paintControls();
    },
    step(seconds) {
      advance(seconds);
      render();
      paintLive(performance.now());
    },
    configure(next) {
      Object.assign(state, next);
      rebuild();
      render();
    },
    metrics() {
      return {
        fixed: live(sims.fixed),
        adaptive: live(sims.adaptive),
        t: sims.fixed.t,
        hover: state.hover ? { ...state.hover } : null,
        camera: { ...camera },
        paused: state.paused,
      };
    },
    setCamera(azimuth, elevation, distance) {
      if (azimuth !== undefined) camera.azimuth = azimuth;
      if (elevation !== undefined) camera.elevation = elevation;
      if (distance !== undefined) camera.distance = distance;
      syncCamera();
    },
    hit(panel, x, y) {
      return renderers[panel].hitApproach(x, y, sims[panel].cfg);
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
