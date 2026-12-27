import { Simulation } from '../sim/engine.js';
import { SCENARIOS, configFor, scenarioById } from '../sim/scenarios.js';
import { PHASES } from '../sim/network.js';
import { Renderer } from './render.js';
import { initResults } from './results.js';

const state = {
  scenarioId: 'balanced',
  seed: 7,
  speed: 8,
  running: true,
  demand: 640,
  ped: 50,
  pedSpeed: 1.2,
  profile: null,
};

const sims = {};
const renderers = {};
let accumulator = 0;

const flat = (v) => ({ N: v, E: v, S: v, W: v });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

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
  let queue = 0;
  for (const key in sim.lanes) queue += sim.queued(key);
  return { delay: n ? sum / n : 0, queue };
}

function render() {
  for (const key of Object.keys(sims)) renderers[key].draw(sims[key]);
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
}

function frame(now) {
  const previous = frame.last || now;
  const dt = Math.min(0.12, (now - previous) / 1000);
  frame.last = now;
  if (state.running) {
    advance(dt * state.speed);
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

  const scenario = scenarioById(state.scenarioId);
  document.getElementById('lab-note').textContent = state.profile
    ? `${scenario.name}: demand follows the profile, ${scenario.profile[0].demand.N} to ${Math.max(...scenario.profile.map((p) => p.demand.N))} veh/h per approach. The demand slider is off while a profile runs.`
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
  document.getElementById('measure-run').addEventListener('click', measure);
}

// Runs the settings currently in the lab, in the browser, and reports the
// fixed-against-adaptive difference for them.
async function measure() {
  const button = document.getElementById('measure-run');
  const out = document.getElementById('measure-out');
  const progress = document.getElementById('measure-progress');
  const bar = document.getElementById('measure-bar');
  const seeds = [1, 2, 3, 4, 5];

  button.disabled = true;
  progress.hidden = false;
  bar.style.width = '0%';
  out.classList.remove('error');
  out.textContent = 'Running ten simulations in this tab.';

  const cfg = buildConfig();
  const delays = { fixed: [], adaptive: [] };
  try {
    for (let i = 0; i < seeds.length; i += 1) {
      for (const controller of ['fixed', 'adaptive']) {
        const sim = new Simulation({ ...cfg, controller, seed: seeds[i] });
        delays[controller].push(sim.run().delay);
      }
      const share = Math.round(((i + 1) / seeds.length) * 100);
      bar.style.width = `${share}%`;
      progress.setAttribute('aria-valuenow', String(share));
      await nextFrame();
    }
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const fixed = mean(delays.fixed);
    const adaptive = mean(delays.adaptive);
    const change = ((adaptive - fixed) / fixed) * 100;
    const sign = change > 0 ? '+' : '';
    out.innerHTML = `Fixed ${fixed.toFixed(1)} s/veh, adaptive ${adaptive.toFixed(1)} s/veh over ${seeds.length} seeds: <strong>${sign}${change.toFixed(0)}%</strong> for adaptive.`;
  } catch (error) {
    out.classList.add('error');
    out.textContent = `The run failed: ${error.message}`;
  } finally {
    button.disabled = false;
    progress.hidden = true;
    bar.style.width = '0%';
  }
}

/* ------------------------------------------------------------------ */

function boot() {
  buildChips();
  wireControls();
  for (const key of ['fixed', 'adaptive']) {
    const canvas = document.querySelector(`canvas[data-canvas="${key}"]`);
    renderers[key] = new Renderer(canvas);
  }
  rebuild();
  render();
  initResults();
  requestAnimationFrame(frame);

  window.addEventListener('resize', () => {
    for (const key of Object.keys(renderers)) renderers[key].resize();
    render();
  });

  // Frame-by-frame hook, used to capture the demo video deterministically.
  window.__stopline = {
    pause() {
      state.running = false;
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
      return { fixed: live(sims.fixed), adaptive: live(sims.adaptive), t: sims.fixed.t };
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
