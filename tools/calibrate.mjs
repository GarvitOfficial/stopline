import { Simulation } from '../js/sim/engine.js';

class AlwaysGreen {
  constructor(sim) { this.sim = sim; this.name = 'always'; this.phase = 0; this.state = 'green'; this.cycle = 0; }
  tick() {}
  apply() { for (const d of ['N', 'E', 'S', 'W']) for (const m of ['L', 'T', 'R']) this.sim.signals[`${d}.${m}`] = 'green'; }
}

// Calibration: with a permanently green lane and unlimited downstream
// storage, the achieved throughput is the model's saturation flow.
const grid = [];
for (const aMax of [1.6, 2.0, 2.5]) {
  for (const T of [1.0, 1.2, 1.4]) {
    for (const s0 of [1.8, 2.2, 3.0]) grid.push({ aMax, T, s0 });
  }
}

for (const g of grid) {
  const sim = new Simulation({
    demand: { N: 2400, E: 0, S: 0, W: 0 },
    turnShare: { L: 0, T: 1, R: 0 },
    pedFlow: { N: 0, E: 0, S: 0, W: 0 },
    exitCapacity: 400,
    horizon: 900,
    warmup: 300,
    ...g,
  });
  sim.controller = new AlwaysGreen(sim);
  sim.controller.apply();
  const r = sim.run();
  console.log(`aMax ${g.aMax} T ${g.T} s0 ${g.s0} -> sat ${r.throughput.toFixed(0)} veh/h, delay ${r.delay.toFixed(1)} s`);
}
