// All three controllers share the phase ring, the yellow and all-red intervals
// and the pedestrian rules, so a comparison isolates the control policy.

import { DIRS, PHASES, TURN_EXIT } from './network.js';

export function makeController(kind, sim) {
  if (kind === 'fixed') return new FixedController(sim);
  if (kind === 'actuated') return new ActuatedController(sim);
  return new AdaptiveController(sim);
}

class Controller {
  constructor(sim, opts = {}) {
    this.sim = sim;
    this.phases = PHASES;
    this.yellow = sim.cfg.yellow;
    this.allRed = sim.cfg.allRed;
    this.minGreen = opts.minGreen ?? sim.cfg.minGreen;
    this.maxGreen = opts.maxGreen ?? sim.cfg.maxGreen;
    this.state = 'green';
    this.phase = 0;
    this.timer = 0;
    this.cycle = 0;
    this._pedNeed = 0;
    this._sinceGreen = 0;
  }

  // Seconds of green a phase must hold to get waiting pedestrians across:
  // walk interval plus the time to clear the crossing at the design speed.
  pedClearance() {
    return this.sim.cfg.crossWidth / this.sim.cfg.pedSpeed;
  }

  minGreenFor(phase) {
    const ph = this.phases[phase];
    let need = this.minGreen;
    const pedsWaiting = ph.peds.some((cw) => this.sim.peds[cw].waiting.length > 0);
    if (pedsWaiting) need = Math.max(need, this.sim.cfg.pedWalk + this.pedClearance());
    if (this.queueGreen) {
      // Serve a useful slice of the queue before handing over: at a 2 s
      // saturation headway, clearing n vehicles takes 2n seconds.
      let q = 0;
      for (const key of ph.moves) q = Math.max(q, this.sim.queued(key));
      need = Math.max(need, Math.min(this.queueGreenMax, 2 * q));
    }
    return need;
  }

  tick(dt) {
    this.timer += dt;
    if (this.state === 'green') {
      this._sinceGreen += dt;
      const floor = this.minGreenFor(this.phase);
      if (this.timer >= floor) {
        const forced = this.forcedPhase();
        if (forced !== null && forced !== this.phase) {
          this.endGreen();
        } else if (this.timer >= this.maxGreen || this.shouldEnd(this.phase)) {
          this.endGreen();
        }
      }
    } else if (this.state === 'yellow') {
      if (this.timer >= this.yellow) {
        this.state = 'allRed';
        this.timer = 0;
      }
    } else if (this.timer >= this.allRed) {
      const next = this.nextPhase();
      if (next === this.phase) {
        // No competing demand anywhere: rest in green.
        this.state = 'green';
        this.timer = 0;
        this.openWalks();
      } else {
        this.phase = next;
        this.state = 'green';
        this.timer = 0;
        this._sinceGreen = 0;
        this.openWalks();
      }
    }
    this.apply();
  }

  endGreen() {
    this.state = 'yellow';
    this.timer = 0;
  }

  openWalks() {
    for (const cw of this.phases[this.phase].peds) this.sim.startWalk(cw);
  }

  // A pedestrian who has waited longer than the guarantee forces service.
  forcedPhase() {
    const limit = this.sim.cfg.maxPedWait;
    for (let i = 0; i < this.phases.length; i += 1) {
      for (const cw of this.phases[i].peds) {
        if (this.sim.pedWait(cw) >= limit) return i;
      }
    }
    return null;
  }

  shouldEnd() {
    return false;
  }

  nextPhase() {
    return (this.phase + 1) % this.phases.length;
  }

  apply() {
    const green = this.state === 'green' ? this.phases[this.phase].moves : [];
    const yellow = this.state === 'yellow' ? this.phases[this.phase].moves : [];
    for (const d of DIRS) {
      for (const m of ['L', 'T']) {
        const key = `${d}.${m}`;
        if (green.includes(key)) this.sim.signals[key] = 'green';
        else if (yellow.includes(key)) this.sim.signals[key] = 'yellow';
        else this.sim.signals[key] = 'red';
      }
    }
  }
}

/* ------------------------------------------------------------------ */

export class FixedController extends Controller {
  constructor(sim) {
    super(sim, { minGreen: 0, maxGreen: 999 });
    this.name = 'fixed';
    this.plan = websterPlan(sim.cfg);
    this.greens = this.plan.greens;
    this.cycle = this.plan.cycle;
  }

  minGreenFor() {
    return 0;
  }

  // A fixed plan is open loop: it cannot react to a pedestrian arriving
  // between splits, so the wait guarantee is a property of the closed-loop
  // controllers only.
  forcedPhase() {
    return null;
  }

  shouldEnd(phase) {
    return this.timer >= this.greens[phase];
  }

  nextPhase() {
    return (this.phase + 1) % this.phases.length;
  }
}

export class ActuatedController extends Controller {
  constructor(sim) {
    super(sim, { minGreen: sim.cfg.minGreen, maxGreen: sim.cfg.maxGreen });
    this.name = 'actuated';
    this.gap = 3;
  }

  // Passage detection: the phase holds green while a loop detector at the
  // stop line is occupied, and drops it after a 3 s gap in occupancy.
  lastOccupancy(phase) {
    let last = -1e9;
    for (const key of this.phases[phase].moves) {
      last = Math.max(last, this.sim.lanes[key].lastPresence);
    }
    return last;
  }

  shouldEnd(phase) {
    return this.sim.t - this.lastOccupancy(phase) >= this.gap;
  }

  nextPhase() {
    for (let i = 1; i <= this.phases.length; i += 1) {
      const p = (this.phase + i) % this.phases.length;
      if (this.hasDemand(p)) return p;
    }
    return this.phase;
  }

  hasDemand(p) {
    const ph = this.phases[p];
    if (ph.moves.some((k) => this.sim.upstream(k) > 0)) return true;
    return ph.peds.some((cw) => this.sim.peds[cw].waiting.length > 0);
  }
}

export class AdaptiveController extends Controller {
  constructor(sim) {
    super(sim, { minGreen: 8, maxGreen: 60 });
    this.name = 'adaptive';
    this.switchMargin = 1.6; // hysteresis: the challenger must win clearly
    this.downWeight = 0.1; // how much a full receiving link discourages a phase
    this.decisionInterval = 5; // s between re-evaluations of the phase choice
    this.starvationWait = 120; // s, a lane waiting longer than this forces its phase
    this.minPressure = 3; // veh, a challenger this small is not worth 5 s of lost time
    this.queueGreen = true; // scale the minimum green with the queue it has to clear
    this.queueGreenMax = 20; // s
    this._lastDecision = 0;
  }

  // Max-pressure weight: what is queued upstream, minus what the receiving
  // link can still absorb. A phase that would discharge into a full block
  // does not get green just because its queue is long.
  pressure(i) {
    const ph = this.phases[i];
    let sum = 0;
    for (const key of ph.moves) {
      const [dir, move] = key.split('.');
      const up = this.sim.upstream(key);
      const down = this.sim.exitQueue[TURN_EXIT[dir][move]] || 0;
      sum += up - this.downWeight * down;
    }
    for (const cw of ph.peds) if (this.sim.peds[cw].waiting.length) sum += 0.6;
    return sum;
  }

  bestPhase() {
    let best = -Infinity;
    let idx = this.phase;
    for (let i = 0; i < this.phases.length; i += 1) {
      const p = this.pressure(i);
      if (p > best + 1e-9) {
        best = p;
        idx = i;
      }
    }
    return { idx, pressure: best };
  }

  // Oldest vehicle still waiting on the phase's lanes.
  phaseWait(i) {
    let m = 0;
    for (const key of this.phases[i].moves) m = Math.max(m, this.sim.oldestWait(key));
    return m;
  }

  // The worst-served phase, if it has been waiting materially longer than
  // the phase currently holding green. Without this, a phase whose exit is
  // blocked can lose every argument on pressure and never be served.
  starvedPhase() {
    const current = this.phaseWait(this.phase);
    let best = null;
    let worst = this.starvationWait;
    for (let i = 0; i < this.phases.length; i += 1) {
      if (i === this.phase) continue;
      const w = this.phaseWait(i);
      if (w > worst && w > current + 15) {
        worst = w;
        best = i;
      }
    }
    return best;
  }

  shouldEnd(phase) {
    if (this.sim.t - this._lastDecision < this.decisionInterval) return false;
    this._lastDecision = this.sim.t;

    const starved = this.starvedPhase();
    if (starved !== null) return true;

    const cur = this.pressure(phase);
    const best = this.bestPhase();
    if (best.idx === phase) return false;
    if (best.pressure < this.minPressure) return false;
    return best.pressure > cur * this.switchMargin + 0.5;
  }

  nextPhase() {
    const forced = this.forcedPhase();
    if (forced !== null) return forced;
    const starved = this.starvedPhase();
    if (starved !== null) return starved;
    const best = this.bestPhase();
    if (best.pressure <= 0) return this.phase;
    return best.idx;
  }
}

export function websterPlan(cfg) {
  const sat = cfg.saturation;
  const lost = PHASES.length * (cfg.yellow + cfg.allRed);
  const flows = {};
  for (const d of DIRS) {
    for (const m of ['L', 'T']) flows[`${d}.${m}`] = (cfg.demand[d] || 0) * (cfg.turnShare[m] || 0);
  }

  const y = PHASES.map((ph) => Math.max(...ph.moves.map((k) => flows[k] / sat[ph.type])));
  const Y = y.reduce((a, b) => a + b, 0);

  let cycle = Y >= 0.95 ? 150 : (1.5 * lost + 5) / (1 - Y);
  cycle = Math.max(45, Math.min(150, cycle));

  const pedMin = cfg.pedWalk + cfg.crossWidth / cfg.pedSpeed;
  const floors = PHASES.map((ph) => (ph.peds.length ? pedMin : Math.max(8, cfg.minGreen)));

  const usable = cycle - lost;
  let greens = y.map((yi, i) => Math.max(floors[i], (yi / Math.max(Y, 1e-6)) * usable));

  const total = greens.reduce((a, b) => a + b, 0);
  if (total > usable) {
    // Pedestrian minimums do not fit: lengthen the cycle instead of cutting them.
    cycle = total + lost;
  }

  const plan = {
    cycle,
    lost,
    Y,
    greens,
    floors,
    delayByPhase: PHASES.map((ph, i) => {
      const lambda = greens[i] / cycle;
      const q = Math.max(...ph.moves.map((k) => flows[k])); // veh/h on the critical movement
      const x = Math.min(0.98, q / (sat[ph.type] * lambda));
      const d1 = (cycle * Math.pow(1 - lambda, 2)) / (2 * (1 - Math.min(0.98, lambda * x)));
      const d2 = (x * x) / (2 * (q / 3600) * (1 - x));
      return d1 + d2;
    }),
  };
  plan.delay = plan.delayByPhase.reduce((a, b) => a + b, 0) / PHASES.length;
  return plan;
}
