// Scenario presets. Each one is a plain description of demand that the
// simulation turns into Poisson arrivals. Profile scenarios vary demand over
// the hour, which is where a fixed plan tuned to one design hour starts to
// cost time.

const flat = (v) => ({ N: v, E: v, S: v, W: v });

export const SCENARIOS = [
  {
    id: 'balanced',
    name: 'Steady peak',
    tag: 'steady',
    blurb: 'Four equal approaches at 640 veh/h. This is the hour a fixed plan is designed for, so it is the fair fight.',
    demand: flat(640),
    turnShare: { L: 0.15, T: 0.7, R: 0.15 },
    pedFlow: flat(50),
  },
  {
    id: 'rush',
    name: 'Peak build-up',
    tag: 'profile',
    blurb: 'Demand climbs from 380 to 700 veh/h and falls away again. The fixed plan is timed for the 700 peak and runs that cycle all hour.',
    demand: flat(700),
    turnShare: { L: 0.15, T: 0.7, R: 0.15 },
    pedFlow: flat(50),
    profile: [
      { t: 0, demand: flat(380) },
      { t: 480, demand: flat(520) },
      { t: 900, demand: flat(700) },
      { t: 1260, demand: flat(560) },
      { t: 1800, demand: flat(380) },
    ],
  },
  {
    id: 'directional',
    name: 'Directional rush',
    tag: 'steady',
    blurb: 'Arterial peak: 980 veh/h on the north-south street, 260 on the cross street, held all hour.',
    demand: { N: 980, E: 260, S: 980, W: 260 },
    turnShare: { L: 0.12, T: 0.76, R: 0.12 },
    pedFlow: { N: 30, E: 70, S: 30, W: 70 },
  },
  {
    id: 'incident',
    name: 'Road closed',
    tag: 'profile',
    blurb: 'The east approach is shut for twelve minutes and its traffic diverts to the north-south street. The fixed plan keeps serving an empty approach.',
    demand: flat(560),
    turnShare: { L: 0.15, T: 0.7, R: 0.15 },
    pedFlow: flat(40),
    profile: [
      { t: 0, demand: flat(560) },
      { t: 600, demand: { N: 760, E: 0, S: 760, W: 300 } },
      { t: 1320, demand: { N: 760, E: 0, S: 760, W: 300 } },
      { t: 1500, demand: flat(560) },
    ],
  },
  {
    id: 'saturated',
    name: 'Saturated',
    tag: 'steady',
    blurb: 'Every approach at 900 veh/h. Four phases cannot carry this; the question is who fails more gracefully.',
    demand: flat(900),
    turnShare: { L: 0.15, T: 0.7, R: 0.15 },
    pedFlow: flat(60),
  },
  {
    id: 'school',
    name: 'School gate',
    tag: 'steady',
    blurb: 'Moderate traffic and 220 pedestrians an hour on two crosswalks. Pedestrian service is the binding constraint.',
    demand: flat(480),
    turnShare: { L: 0.2, T: 0.6, R: 0.2 },
    pedFlow: { N: 220, E: 40, S: 220, W: 40 },
  },
  {
    id: 'rain',
    name: 'Rain',
    tag: 'steady',
    blurb: 'Saturation flow down 15 percent and slower traffic, same demand as the steady peak.',
    demand: flat(640),
    turnShare: { L: 0.15, T: 0.7, R: 0.15 },
    pedFlow: flat(40),
    capacityScale: 0.85,
  },
];

export function scenarioById(id) {
  return SCENARIOS.find((s) => s.id === id) || SCENARIOS[0];
}

// A scenario becomes a simulation config. capacityScale models weather by
// scaling saturation flow and free-flow speed. demand is the design demand a
// fixed plan would be built from, which for a profile scenario is its peak.
export function configFor(scenario, overrides = {}) {
  const cfg = {
    demand: { ...scenario.demand },
    turnShare: { ...scenario.turnShare },
    pedFlow: { ...scenario.pedFlow },
    ...overrides,
  };
  if (scenario.profile) cfg.profile = scenario.profile.map((p) => ({ t: p.t, demand: { ...p.demand } }));
  if (scenario.capacityScale) {
    const k = scenario.capacityScale;
    cfg.saturation = { T: 1800 * k, L: 1700 * k, R: 1600 * k };
    cfg.v0 = 13.9 * k;
  }
  return cfg;
}
