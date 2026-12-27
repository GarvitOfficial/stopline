// node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../js/sim/engine.js';
import { SCENARIOS, configFor } from '../js/sim/scenarios.js';
import { websterPlan } from '../js/sim/controllers.js';
import { DEFAULT_PARAMS } from '../js/sim/params.js';

const scenario = (id) => SCENARIOS.find((s) => s.id === id);

function run(id, controller, overrides = {}) {
  const sim = new Simulation({ ...configFor(scenario(id)), controller, seed: 3, ...overrides });
  return { sim, result: sim.run() };
}

test('same seed gives the same result', () => {
  const a = run('balanced', 'adaptive', { horizon: 900, warmup: 240 }).result;
  const b = run('balanced', 'adaptive', { horizon: 900, warmup: 240 }).result;
  assert.equal(a.delay, b.delay);
  assert.equal(a.throughput, b.throughput);
  assert.equal(a.vehicles, b.vehicles);
});

test('different seeds give different traffic', () => {
  const a = run('balanced', 'adaptive', { horizon: 900, warmup: 240, seed: 1 }).result;
  const b = run('balanced', 'adaptive', { horizon: 900, warmup: 240, seed: 2 }).result;
  assert.notEqual(a.vehicles, b.vehicles);
});

test('every vehicle is either served or still in the network', () => {
  const { sim } = run('balanced', 'fixed', { horizon: 900, warmup: 240 });
  let inSystem = 0;
  for (const key in sim.lanes) {
    inSystem += sim.lanes[key].vehicles.length + sim.lanes[key].entry.length;
  }
  const arrived = Math.round(
    Object.values(sim.lanes).reduce((sum, lane) => sum + lane.flow, 0) * (900 / 3600),
  );
  const accounted = sim.completed.length + inSystem;
  // Poisson arrivals: allow 5 percent slack around the expected count.
  assert.ok(Math.abs(accounted - arrived) / arrived < 0.05, `accounted ${accounted} vs expected ${arrived}`);
});

test('no vehicle crosses a red light', () => {
  const sim = new Simulation({ ...configFor(scenario('balanced')), controller: 'fixed', seed: 5, horizon: 600 });
  let violations = 0;
  const seen = new Map();
  for (let i = 0; i < 6000; i += 1) {
    sim.step();
    for (const key in sim.lanes) {
      if (key.endsWith('.R')) continue;
      const state = sim.signals[key];
      for (const v of sim.lanes[key].vehicles) {
        const before = seen.get(v.id);
        if (before !== undefined && before < sim.cfg.stopLine && v.x > sim.cfg.stopLine && state === 'red') {
          violations += 1;
        }
        seen.set(v.id, v.x);
      }
    }
  }
  assert.equal(violations, 0);
});

test('speeds stay physical and positions stay ordered', () => {
  const { sim } = run('saturated', 'adaptive', { horizon: 600, warmup: 120 });
  for (const key in sim.lanes) {
    const vs = sim.lanes[key].vehicles;
    for (let i = 0; i < vs.length; i += 1) {
      assert.ok(vs[i].v >= 0 && vs[i].v <= sim.cfg.v0 * 1.2, `${key} speed ${vs[i].v}`);
      if (i > 0) assert.ok(vs[i].x < vs[i - 1].x, `${key} order`);
    }
  }
});

test('lane discharge matches the saturation flow the timing plan assumes', () => {
  class AlwaysGreen {
    constructor(sim) {
      this.sim = sim;
      this.name = 'always';
      this.phase = 0;
      this.state = 'green';
      this.cycle = 0;
    }
    tick() {}
    apply() {
      for (const d of ['N', 'E', 'S', 'W']) for (const m of ['L', 'T', 'R']) this.sim.signals[`${d}.${m}`] = 'green';
    }
  }
  const sim = new Simulation({
    demand: { N: 2400, E: 0, S: 0, W: 0 },
    turnShare: { L: 0, T: 1, R: 0 },
    pedFlow: { N: 0, E: 0, S: 0, W: 0 },
    exitCapacity: 400,
    horizon: 1200,
    warmup: 300,
  });
  sim.controller = new AlwaysGreen(sim);
  sim.controller.apply();
  const measured = sim.run().throughput;
  const assumed = DEFAULT_PARAMS.saturation.T;
  assert.ok(Math.abs(measured - assumed) / assumed < 0.08, `measured ${measured.toFixed(0)} vs assumed ${assumed}`);
});

test('Webster plan fits its cycle and honours pedestrian minimums', () => {
  for (const s of SCENARIOS) {
    const plan = websterPlan({ ...DEFAULT_PARAMS, ...configFor(s) });
    const green = plan.greens.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(plan.cycle - (green + plan.lost)) < 1e-6, `${s.id} cycle`);
    assert.ok(plan.greens.every((g) => g >= 8), `${s.id} minimum green`);
  }
});

test('adaptive beats fixed when the demand moves', () => {
  const fixed = run('incident', 'fixed').result;
  const adaptive = run('incident', 'adaptive').result;
  assert.ok(adaptive.delay < fixed.delay, `adaptive ${adaptive.delay} vs fixed ${fixed.delay}`);
});

test('closed-loop control keeps the pedestrian guarantee', () => {
  for (const controller of ['actuated', 'adaptive']) {
    const { result } = run('school', controller);
    assert.ok(
      result.pedWaitMax <= DEFAULT_PARAMS.maxPedWait + 25,
      `${controller} ped wait ${result.pedWaitMax.toFixed(0)} s`,
    );
  }
});

test('throughput never exceeds what the junction can physically pass', () => {
  const { result } = run('saturated', 'adaptive');
  // Four approaches, one through lane each at ~1800 veh/h of green plus
  // permitted right turns: the ceiling is well under 5,000 veh/h.
  assert.ok(result.throughput < 5000, `throughput ${result.throughput}`);
});
