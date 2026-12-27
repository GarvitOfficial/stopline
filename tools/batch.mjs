// Every scenario, every controller, ten seeds. Writes the data file the page imports.

import fs from 'node:fs';
import { Simulation } from '../js/sim/engine.js';
import { SCENARIOS, configFor } from '../js/sim/scenarios.js';
import { websterPlan } from '../js/sim/controllers.js';
import { DEFAULT_PARAMS } from '../js/sim/params.js';

const CONTROLLERS = ['fixed', 'actuated', 'adaptive'];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const OUT = new URL('../data/results.js', import.meta.url);

const flatDemand = (v) => ({ N: v, E: v, S: v, W: v });
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
};

const results = { generated: new Date().toISOString(), seeds: SEEDS, scenarios: [] };

for (const scenario of SCENARIOS) {
  const entry = { id: scenario.id, name: scenario.name, tag: scenario.tag, blurb: scenario.blurb, controllers: {} };
  for (const controller of CONTROLLERS) {
    const rows = [];
    for (const seed of SEEDS) {
      const sim = new Simulation({ ...configFor(scenario), controller, seed });
      rows.push(sim.run());
    }
    const keys = ['delay', 'delayP95', 'throughput', 'queueMean', 'queuePeak', 'pedWaitMean', 'pedWaitMax', 'co2kg', 'stoppedShare', 'servedRatio'];
    const stats = {};
    for (const k of keys) {
      const vals = rows.map((r) => r[k]);
      stats[k] = { mean: mean(vals), sd: sd(vals) };
    }
    stats.cycle = rows[0].cycle;
    entry.controllers[controller] = stats;
  }
  const plan = websterPlan({ ...DEFAULT_PARAMS, ...configFor(scenario) });
  entry.webster = { cycle: plan.cycle, greens: plan.greens, delay: plan.delay };
  results.scenarios.push(entry);
  const f = entry.controllers.fixed.delay.mean;
  const a = entry.controllers.adaptive.delay.mean;
  console.log(
    scenario.id.padEnd(12),
    'fixed', f.toFixed(1),
    'act', entry.controllers.actuated.delay.mean.toFixed(1),
    'adp', a.toFixed(1),
    `(${(((a - f) / f) * 100).toFixed(0)}%)`,
    '| webster', plan.delay.toFixed(1),
  );
}

/* ---- demand sweep: mean delay against total approach demand ---- */
const sweep = [];
for (let perApproach = 300; perApproach <= 1000; perApproach += 50) {
  const row = { perApproach };
  for (const controller of CONTROLLERS) {
    const vals = [];
    for (const seed of [1, 2, 3]) {
      const sim = new Simulation({
        demand: flatDemand(perApproach),
        turnShare: { L: 0.15, T: 0.7, R: 0.15 },
        pedFlow: flatDemand(50),
        controller,
        seed,
      });
      vals.push(sim.run().delay);
    }
    row[controller] = mean(vals);
  }
  sweep.push(row);
}
results.sweep = sweep;
console.log('sweep done', sweep.map((r) => `${r.perApproach}:${r.fixed.toFixed(0)}/${r.adaptive.toFixed(0)}`).join(' '));

/* ---- model validation: does the lane discharge what the plan assumes? ---- */
class AlwaysGreen {
  constructor(sim) { this.sim = sim; this.name = 'always'; this.phase = 0; this.state = 'green'; this.cycle = 0; }
  tick() {}
  apply() { for (const d of ['N', 'E', 'S', 'W']) for (const m of ['L', 'T', 'R']) this.sim.signals[`${d}.${m}`] = 'green'; }
}
const satSim = new Simulation({
  demand: { N: 2400, E: 0, S: 0, W: 0 },
  turnShare: { L: 0, T: 1, R: 0 },
  pedFlow: { N: 0, E: 0, S: 0, W: 0 },
  exitCapacity: 400,
  horizon: 1200,
  warmup: 300,
});
satSim.controller = new AlwaysGreen(satSim);
satSim.controller.apply();
const satRes = satSim.run();
results.validation = {
  measuredSaturation: satRes.throughput,
  assumedSaturation: 1800,
};

fs.mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
fs.writeFileSync(
  new URL('../data/results.js', import.meta.url),
  `// Written by tools/batch.mjs.\nexport const RESULTS = ${JSON.stringify(results, null, 1)};\n`,
);
console.log('wrote', OUT.pathname);
