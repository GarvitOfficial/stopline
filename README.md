# Stopline

**[Live demo](https://garvitbhardwaj.dev/stopline/)** · [Source](https://github.com/GarvitOfficial/stopline)

[![live demo](https://img.shields.io/badge/demo-live-brightgreen)](https://garvitbhardwaj.dev/stopline/)
![dependencies](https://img.shields.io/badge/dependencies-none-brightgreen)
![build](https://img.shields.io/badge/build-none-brightgreen)
![tests](https://img.shields.io/badge/tests-node%20--test-blue)
![licence](https://img.shields.io/badge/licence-MIT-blue)

**Adaptive signal control for a saturated four-leg junction.**

Most signalised junctions run a timing plan: one cycle length and four green splits, computed
once from a traffic count, then run open loop for years. Stopline is a control lab that asks what
that plan leaves on the table. It simulates one four-leg intersection vehicle by vehicle, runs
three controllers against identical traffic, and measures the difference in delay, queueing,
pedestrian service and idling emissions.

The short version: **mean vehicle delay falls 21% against a Webster-timed fixed plan across seven
demand scenarios, and peak queues fall 30%**, with the largest gains when demand moves, which is
most of the day. The 21% is the mean of the seven per-scenario changes; pooled across the whole
batch it is 19.6%. Past about 900 veh/h per approach the fixed plan wins again, and the repo says
so.

The page is not a write-up of the model, it is the model: two simulations run in the browser, and
you can drag either one to orbit the camera, scroll to zoom, hover an approach to read its queue
and delay, tap an approach on a phone to pin that readout, and change the traffic from the control
deck on the first screen.

![The lab: two simulations, identical traffic, one fixed plan and one adaptive controller](assets/screenshot.png)

## The problem

A four-phase junction with protected left turns loses 20 seconds of every cycle to yellow and
all-red intervals. A fixed plan decides those splits from one design hour, so it is roughly right
for that hour and wrong for the rest of the day: too long a cycle when the junction is quiet, the
wrong direction favoured when demand swings, and no answer at all when a road closes and traffic
diverts.

Adaptive control is not new. SCOOT and SCATS have run in cities for decades, but those systems
need a central computer, per-junction licences and a network of detectors. Max-pressure control
needs only what an actuated controller already has: vehicle detection at the stop line.

## What it does

- **One junction, twelve movements.** Four approaches, each with a left-turn, through and
  right-turn lane. Four protected phases, permitted right turns, pedestrian crossings on all four
  legs, and limited storage on the receiving links so a blocked exit backs traffic into the
  junction.
- **Three controllers, identical arrivals.** Fixed (Webster), actuated (loop detector, gap-out),
  and adaptive (max-pressure). Same phase ring, same yellow and all-red, same pedestrian rules,
  same seed, so a difference between columns is the control policy and nothing else.
- **A live split-screen.** Two simulations run side by side, drawn from their own model state.
  Stopped vehicles are drawn red, so the queue is the picture.
- **Batch experiments.** Seven scenarios × three controllers × ten seeds, with the sweep that
  finds where adaptive stops paying.

## Results

Ten seeds per cell, 1,800 s per run with the first 420 s discarded. Delay is mean control delay
per served vehicle, in seconds. Queue is the peak number of stopped vehicles on the approaches.
Pedestrian wait is the longest wait anyone endured.

| Scenario | Fixed | Actuated | Adaptive | Δ delay | p95 delay | Peak queue | Ped max wait |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Steady peak | 29.2 | 32.6 | 23.0 | −21% | 67.3 → 84.7 s | 17 → 12 | 92 → 82 s |
| Peak build-up | 30.1 | 29.7 | 21.6 | −28% | 74.0 → 81.5 s | 16 → 11 | 105 → 85 s |
| Directional rush | 27.9 | 29.7 | 23.2 | −17% | 75.2 → 96.7 s | 18 → 13 | 99 → 99 s |
| Road closed | 37.0 | 24.5 | 19.9 | −46% | 94.3 → 89.2 s | 22 → 9 | 80 → 96 s |
| Saturated | 51.8 | 57.8 | 55.5 | +7% | 122.6 → 120.4 s | 30 → 27 | 149 → 91 s |
| School gate | 21.6 | 25.0 | 20.3 | −6% | 52.9 → 81.6 s | 9 → 8 | 68 → 87 s |
| Rain | 35.3 | 34.7 | 23.5 | −33% | 85.7 → 83.8 s | 20 → 12 | 122 → 81 s |

Mean of the seven per-scenario changes: **−21% delay, −30% peak queue, −4.5% CO₂** (the emissions
figure comes from the idling model described below, so treat it as a direction rather than a
measurement). Pooled across all seven scenarios, mean delay falls 19.6%. The p95 column is the
95th percentile of the same per-vehicle delays: adaptive control trades a shorter average for a
longer tail on some scenarios, and that is in the table rather than left out of it.

![Mean delay against demand](assets/sweep.png)

The sweep is the honest part. Adaptive pays from 300 to about 900 veh/h per approach. Past that the
junction is over capacity, and a long fixed cycle loses less green to transitions than a controller
that keeps re-deciding. Two results in the table are worse for adaptive: saturated demand, and the
school-gate scenario where pedestrian minimums dominate and there is little to reallocate.

## How it works

```mermaid
flowchart LR
  UI[Browser UI] -->|demand, seed, scenario| SIM[Simulation]
  SIM -->|lane queues, detector occupancy| CTRL[Controller]
  CTRL -->|signal states| SIM
  SIM -->|completed trips, waits| MET[Metrics]
  MET --> UI
  BATCH[tools/batch.mjs] --> SIM
  BATCH --> DATA[(data/results.js)]
  DATA --> UI
```

### The traffic model

Each lane is one-dimensional. Vehicles follow the Intelligent Driver Model (Treiber, Hennecke and
Helbing, 2000): acceleration falls with speed and with the gap to the vehicle ahead, which produces
realistic queue discharge and stop-and-go waves without any scripted behaviour.

A red light is modelled the way traffic engineers model it: as a stationary obstacle sitting on the
stop line:

```js
if (veh.x < cfg.stopLine && this.mustStop(this.signals[lane.key], veh)) {
  gap = cfg.stopLine - veh.x; // treat the signal as a stopped leader
  leaderV = 0;
}
```

Demand is a Poisson process per movement, seeded, so every controller sees the same arrivals.
Vehicles that cannot enter the modelled link wait in an entry queue and their wait is counted.
Receiving links hold a limited number of vehicles and drain at a fixed rate, so spillback is real
rather than decorative.

### The controllers

```mermaid
stateDiagram-v2
  [*] --> Green
  Green --> Yellow: minimum green met, and a challenger wins
  Yellow --> AllRed: 3 s
  AllRed --> Green: 2 s, next phase chosen
```

**Fixed** computes one cycle and four splits with Webster's method from the design demand and runs
them open loop:

```
C = (1.5L + 5) / (1 − Y),  gᵢ = (yᵢ / Y)(C − L)
```

**Actuated** holds green while a loop detector over the last 45 m of the approach is occupied, and
drops it after a three-second gap in occupancy, skipping phases with nothing waiting.

**Adaptive** scores each phase by max-pressure and serves the highest:

```
pressure(p) = Σ over movements m in p of ( queue_upstream(m) − 0.1 × queue_receiving(m) )
```

with a minimum green that scales with the queue it has to clear (up to 20 s), a decision interval
of 5 s, a hysteresis margin so a challenger must win clearly, and a 120-second starvation limit that
forces any phase whose lanes have waited too long. The downstream term matters: a phase whose
receiving link is full is not worth serving just because its own queue is long.

### Pedestrians

Pedestrian crossings are not a decoration in this model. A walk interval opens with the parallel
through phase and runs for 7 s plus the clearance time at the design walking speed (1.2 m/s, or
0.8 m/s with the *slow walkers* switch on). The controllers must give a phase enough green to clear
the people waiting on it, and the adaptive controller honours a hard 120-second maximum wait, the
one place where a queue-based policy would otherwise starve a crosswalk.

## Model checks

| Check | Result |
| --- | --- |
| Lane discharge with a permanently green signal | 1,856 veh/h measured against 1,800 assumed by the timing plan |
| Vehicles accounted for | 98.2–100.6% of arrivals, the residual being boundary effects at warm-up |
| Repeatability | identical output for the same seed, byte for byte |
| Red-light violations | zero across 6,000 steps of fixed-time control |
| `node --test` | 10 tests, all passing |

The discharge check is the important one: the Webster plan assumes a saturation flow, so if the
model's own capacity did not match that figure, every comparison in the table would be measuring
the wrong thing.

## Running it

```bash
git clone https://github.com/GarvitOfficial/stopline
cd stopline
python3 -m http.server 8000
# open http://localhost:8000
```

The page is plain ES modules, so it needs to be served rather than opened from the filesystem.

```bash
node --test           # model checks
node tools/batch.mjs  # regenerate data/results.js
```

`tools/batch.mjs` runs 210 simulations and the demand sweep in about twenty seconds. There are no
dependencies: no framework, no build step, no API keys, no network calls.

## Tech stack

Vanilla JavaScript modules and a hand-drawn canvas: no framework, no build step, no dependencies. The junction model, the three controllers and the batch runner are plain ES modules under `js/`; the tests run on Node's built-in runner (`node --test`), and `tools/batch.mjs` produces the sweep table. The repository root is the site.

## Repository layout

```
index.html            the lab
css/style.css
js/sim/engine.js      simulation: lanes, IDM, signals, spillback, pedestrians, metrics
js/sim/controllers.js fixed, actuated and adaptive controllers; Webster plan
js/sim/network.js     geometry, turning movements, phasing
js/sim/scenarios.js   the seven demand scenarios
js/ui/                canvas renderer, controls, results table, chart, live measurement
tools/batch.mjs       batch experiments and the demand sweep
tools/calibrate.mjs   IDM parameter sweep used to calibrate lane discharge
test/sim.test.mjs     model checks
data/results.js       generated results the page reads
```

## Limitations

- **One junction, not a network.** No coordination between neighbouring signals, so no green waves
  and no question of what an adaptive junction does to the one upstream of it.
- **Poisson arrivals.** Real arrivals come in platoons released by the previous signal. Smoother
  arrivals flatter a queue-based controller slightly; a platoon-based arrival process would be the
  first thing to add.
- **Cars only.** No buses, no cyclists, no heavy vehicles with their slower acceleration.
- **Right turns are permitted at all times**, which understates their conflict with pedestrians and
  with the receiving lane.
- **Emissions are modelled, not measured.** 0.6 L/h at idle, 0.075 L/km moving, 2.31 kg CO₂ per
  litre. Useful for ranking, not for reporting a saving.
- **Past capacity, adaptive loses.** Reported above rather than hidden. A controller that can switch
  between max-pressure and a long fixed cycle under oversaturation would close that gap.

## Next

A corridor of five junctions with offsets, platoon arrivals from the upstream signal, and a
calibration against a real junction with loop-detector data. The control decision itself is a few
microseconds of arithmetic, so the deployment question is detection, not compute.

## References

- Webster, F. V. (1958). *Traffic Signal Settings.* Road Research Technical Paper 39, HMSO.
- Varaiya, P. (2013). *Max pressure control of a network of signalized intersections.*
  Transportation Research Part C, 36, 177–195.
- Treiber, M., Hennecke, A., Helbing, D. (2000). *Congested traffic states in empirical observations
  and microscopic simulations.* Physical Review E, 62(2), 1805.
- Transportation Research Board (2016). *Highway Capacity Manual*, Chapter 19: Signalized
  Intersections.

## Licence

MIT. Built by Garvit Bhardwaj for UrbanForge 2026.
