// The controller writes signal states and never touches vehicles, so every
// controller faces the same traffic from the same seed.

import { mulberry32, poisson } from './rng.js';
import { DIRS, MOVES, TURN_EXIT } from './network.js';
import { DEFAULT_PARAMS } from './params.js';
import { makeController } from './controllers.js';

export class Simulation {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_PARAMS, ...config };
    const cfg = this.cfg;
    this.dt = cfg.dt;
    this.rng = mulberry32(cfg.seed >>> 0);
    this.t = 0;
    this.nextId = 1;

    this.signals = {};
    this.lanes = {};
    for (const d of DIRS) {
      for (const m of MOVES) {
        const key = `${d}.${m}`;
        // Right turns are permitted at all times.
        this.signals[key] = m === 'R' ? 'green' : 'red';
        this.lanes[key] = {
          key,
          dir: d,
          move: m,
          flow: (cfg.demand[d] || 0) * (cfg.turnShare[m] || 0),
          vehicles: [],
          entry: [],
          lastArrival: -1e9,
          lastPresence: -1e9,
        };
      }
    }

    this.exitQueue = { N: 0, E: 0, S: 0, W: 0 };
    this.exitClock = { N: 0, E: 0, S: 0, W: 0 };

    this.peds = {};
    for (const d of DIRS) this.peds[d] = { waiting: [], waits: [], crossed: 0, walkUntil: 0 };

    // Optional time-varying demand: [{t, demand:{N,E,S,W}}, ...] interpolated.
    this.profile = Array.isArray(cfg.profile) && cfg.profile.length ? cfg.profile : null;
    this.demandGenerated = 0;

    this.completed = [];
    this.idleSeconds = 0; // vehicle-seconds stationary after warm-up
    this.movingSeconds = 0;
    this.distance = 0; // vehicle-metres after warm-up
    this.queuePeak = {};
    for (const k in this.lanes) this.queuePeak[k] = 0;
    this.queueSum = 0;
    this.queueSamples = 0;
    this._sampleClock = 0;
    this.totalQueue = 0;

    this.controller = makeController(cfg.controller, this);
    this.controller.apply();
  }

  upstream(key) {
    const vs = this.lanes[key].vehicles;
    let n = 0;
    for (let i = 0; i < vs.length; i += 1) if (vs[i].x < this.cfg.stopLine) n += 1;
    return n + this.lanes[key].entry.length;
  }

  queued(key) {
    const vs = this.lanes[key].vehicles;
    let n = 0;
    for (let i = 0; i < vs.length; i += 1) if (vs[i].x < this.cfg.stopLine && vs[i].v < 1.5) n += 1;
    return n;
  }

  arrivalsSince(key, t) {
    return this.t - this.lanes[key].lastArrival <= t;
  }

  // Time the vehicle at the head of the lane has been in the modelled link.
  oldestWait(key) {
    const vs = this.lanes[key].vehicles;
    if (!vs.length) return 0;
    if (vs[0].x >= this.cfg.stopLine) return 0;
    return this.t - vs[0].enter;
  }

  pedWait(crosswalk) {
    const w = this.peds[crosswalk].waiting;
    return w.length ? this.t - w[0] : 0;
  }

  maxPedWait() {
    let m = 0;
    for (const d of DIRS) m = Math.max(m, this.pedWait(d));
    return m;
  }

  // Called by a controller when it opens a walk interval.
  startWalk(crosswalk) {
    const p = this.peds[crosswalk];
    if (!p.waiting.length) return;
    for (let i = 0; i < p.waiting.length; i += 1) p.waits.push(this.t - p.waiting[i]);
    p.crossed += p.waiting.length;
    p.waiting.length = 0;
    p.walkUntil = this.t + this.cfg.pedWalk + this.cfg.crossWidth / this.cfg.pedSpeed;
  }

  step() {
    const cfg = this.cfg;
    const dt = this.dt;

    if (this.profile) this.applyProfile();

    // Demand: Poisson arrivals at each movement's flow rate.
    for (const key in this.lanes) {
      const lane = this.lanes[key];
      const n = poisson(this.rng, (lane.flow / 3600) * dt);
      if (this.t >= cfg.warmup) this.demandGenerated += n;
      for (let i = 0; i < n; i += 1) {
        lane.entry.push(this.t);
        lane.lastArrival = this.t;
      }
    }

    // Pedestrian arrivals at each crosswalk.
    for (const d of DIRS) {
      const n = poisson(this.rng, ((cfg.pedFlow[d] || 0) / 3600) * dt);
      for (let i = 0; i < n; i += 1) this.peds[d].waiting.push(this.t);
    }

    this.controller.tick(dt);

    for (const key in this.lanes) this.stepLane(this.lanes[key]);
    this.stepExits(dt);

    this._sampleClock += dt;
    if (this._sampleClock >= 1) {
      this._sampleClock = 0;
    this.totalQueue = 0;
      this.sampleQueues();
    }

    this.t += dt;
  }

  run(seconds = this.cfg.horizon) {
    const steps = Math.round(seconds / this.dt);
    for (let i = 0; i < steps; i += 1) this.step();
    return this.results();
  }

  mustStop(sig, veh) {
    if (sig === 'red') return true;
    if (sig === 'yellow') {
      const dist = this.cfg.stopLine - veh.x;
      const braking = (veh.v * veh.v) / (2 * this.cfg.bComf);
      return dist > braking + 1.5; // already committed if it cannot stop
    }
    return false;
  }

  stepLane(lane) {
    const cfg = this.cfg;
    const dt = this.dt;
    const vs = lane.vehicles;

    // Admit queued arrivals when there is room at the upstream end.
    if (lane.entry.length) {
      const back = vs.length ? vs[vs.length - 1] : null;
      if (!back || back.x > cfg.vehicleLength + cfg.s0 + 1) {
        vs.push({
          id: this.nextId++,
          x: 0,
          v: cfg.entrySpeed,
          len: cfg.vehicleLength,
          enter: lane.entry.shift(),
        });
      }
    }

    const exitDir = TURN_EXIT[lane.dir][lane.move];
    const blocked = this.exitQueue[exitDir] >= cfg.exitCapacity;

    for (let i = 0; i < vs.length; i += 1) {
      const veh = vs[i];
      let gap = Infinity;
      let leaderV = 0;

      if (i > 0) {
        const lead = vs[i - 1];
        gap = lead.x - veh.x - veh.len;
        leaderV = lead.v;
      }

      // Signal head: a stopped obstacle on the stop line.
      if (veh.x < cfg.stopLine && this.mustStop(this.signals[lane.key], veh)) {
        const g = cfg.stopLine - veh.x;
        if (g < gap) {
          gap = g;
          leaderV = 0;
        }
      }

      // Spillback from the receiving link.
      if (blocked && veh.x < cfg.exitPoint) {
        const g = cfg.exitPoint - veh.x;
        if (g < gap) {
          gap = g;
          leaderV = 0;
        }
      }

      // Intelligent Driver Model.
      const v = veh.v;
      const dv = v - leaderV;
      const sStar = cfg.s0 + Math.max(0, v * cfg.T + (v * dv) / (2 * Math.sqrt(cfg.aMax * cfg.bComf)));
      const s = Math.max(0.1, gap);
      let a = cfg.aMax * (1 - Math.pow(v / cfg.v0, 4) - Math.pow(sStar / s, 2));
      a = Math.max(-cfg.bMax, Math.min(cfg.aMax, a));

      let nv = Math.max(0, v + a * dt);
      let nx = veh.x + nv * dt;

      if (gap < 0.25) {
        nx = veh.x;
        nv = 0;
      }
      if (i > 0 && nx > vs[i - 1].x - veh.len - 0.2) {
        nx = vs[i - 1].x - veh.len - 0.2;
        nv = Math.min(nv, vs[i - 1].v);
      }
      if (
        veh.x < cfg.stopLine &&
        nx > cfg.stopLine &&
        this.mustStop(this.signals[lane.key], veh)
      ) {
        nx = cfg.stopLine - 0.05;
        nv = 0;
      }

      if (this.t >= cfg.warmup) {
        if (nv < 0.3) this.idleSeconds += dt;
        else this.movingSeconds += dt;
        this.distance += Math.max(0, nx - veh.x);
      }

      veh.x = nx;
      veh.v = nv;
    }

    // Loop detector at the stop line: presence over the last detectLength metres.
    const detectFrom = cfg.stopLine - cfg.detectLength;
    for (let i = 0; i < vs.length; i += 1) {
      const v = vs[i];
      if (v.x < detectFrom) break;
      if (v.x <= cfg.stopLine) { lane.lastPresence = this.t; break; }
    }

    // Vehicles that have cleared the junction hand over to the receiving link.
    if (vs.length && vs[0].x >= cfg.exitPoint) {
      const head = vs[0];
      if (this.exitQueue[exitDir] < cfg.exitCapacity) {
        this.exitQueue[exitDir] += 1;
        const travel = this.t - head.enter;
        const free = cfg.exitPoint / cfg.v0;
        this.completed.push({
          t: this.t,
          dir: lane.dir,
          move: lane.move,
          delay: Math.max(0, travel - free),
          travel,
        });
        vs.shift();
      } else {
        head.x = cfg.exitPoint;
        head.v = 0;
      }
    }
  }

  applyProfile() {
    const p = this.profile;
    let a = p[0];
    let b = p[p.length - 1];
    for (let i = 0; i < p.length - 1; i += 1) {
      if (this.t >= p[i].t && this.t <= p[i + 1].t) {
        a = p[i];
        b = p[i + 1];
        break;
      }
    }
    const span = b.t - a.t;
    const k = span > 0 ? Math.min(1, Math.max(0, (this.t - a.t) / span)) : 0;
    for (const d of DIRS) {
      const v = a.demand[d] + (b.demand[d] - a.demand[d]) * k;
      for (const m of MOVES) this.lanes[`${d}.${m}`].flow = v * (this.cfg.turnShare[m] || 0);
    }
  }

  stepExits(dt) {
    for (const d of DIRS) {
      if (this.exitQueue[d] > 0) {
        this.exitClock[d] += dt;
        if (this.exitClock[d] >= this.cfg.exitHeadway) {
          this.exitClock[d] -= this.cfg.exitHeadway;
          this.exitQueue[d] -= 1;
        }
      } else {
        this.exitClock[d] = 0;
      }
    }
  }

  sampleQueues() {
    this.totalQueue = 0;
    for (const key in this.lanes) {
      const q = this.queued(key);
      if (q > this.queuePeak[key]) this.queuePeak[key] = q;
      if (key.endsWith('.L') || key.endsWith('.T')) this.totalQueue += q;
      this.queueSum += q;
      this.queueSamples += 1;
    }
  }

  results() {
    const cfg = this.cfg;
    const duration = Math.max(1, cfg.horizon - cfg.warmup);
    const done = this.completed.filter((c) => c.t >= cfg.warmup);
    const delays = done.map((c) => c.delay).sort((a, b) => a - b);
    const n = delays.length;
    const mean = n ? delays.reduce((a, b) => a + b, 0) / n : 0;
    const p95 = n ? delays[Math.min(n - 1, Math.floor(0.95 * n))] : 0;
    const max = n ? delays[n - 1] : 0;

    const waits = [];
    for (const d of DIRS) {
      for (const w of this.peds[d].waits) waits.push(w);
      for (const at of this.peds[d].waiting) waits.push(this.t - at);
    }
    waits.sort((a, b) => a - b);

    const idleHours = this.idleSeconds / 3600;
    const idleLitres = idleHours * cfg.idleLitresPerHour;
    const moveLitres = (this.distance / 1000) * cfg.litresPerKm;
    const litres = idleLitres + moveLitres;

    return {
      controller: this.controller.name,
      seed: cfg.seed,
      vehicles: n,
      delay: mean,
      delayP95: p95,
      delayMax: max,
      stoppedShare: this.idleSeconds / Math.max(1, this.idleSeconds + this.movingSeconds),
      throughput: (n / duration) * 3600,
      demandGenerated: this.demandGenerated,
      servedRatio: this.demandGenerated ? n / this.demandGenerated : 1,
      queueMean: this.queueSamples ? this.queueSum / this.queueSamples : 0,
      queuePeak: Math.max(...Object.values(this.queuePeak)),
      pedCrossings: waits.length,
      pedWaitMean: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0,
      pedWaitMax: waits.length ? waits[waits.length - 1] : 0,
      idleSeconds: this.idleSeconds,
      litres,
      co2kg: litres * cfg.co2PerLitre,
      cycle: this.controller.cycle || 0,
    };
  }
}
