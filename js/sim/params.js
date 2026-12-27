// Every value the README quotes lives here.

export const DEFAULT_PARAMS = {
  dt: 0.1, // s, integration step

  // Geometry
  laneLength: 240, // m of approach modelled upstream of the intersection
  stopLine: 200, // m, distance from the lane origin to the stop line
  exitPoint: 240, // m, distance at which a vehicle has cleared the junction
  vehicleLength: 4.6,

  // Intelligent Driver Model, the standard car-following model
  v0: 13.9, // m/s free-flow speed (50 km/h)
  aMax: 2.5, // m/s^2, calibrated so the lane discharges at about 1800 veh/h
  bComf: 2.2, // m/s^2 comfortable deceleration
  bMax: 6, // m/s^2 emergency deceleration
  T: 1.1, // s desired time headway
  s0: 2.2, // m standstill gap
  entrySpeed: 9, // m/s speed of a vehicle joining the modelled link

  // Capacity
  saturation: { T: 1800, L: 1700 }, // veh/h per lane
  exitCapacity: 25, // veh, storage on the receiving link
  exitHeadway: 1.9, // s per vehicle leaving the receiving link

  // Pedestrians
  pedWalk: 7, // s walk interval
  crossWidth: 11, // m crossing distance
  pedSpeed: 1.2, // m/s design walking speed (0.8 for a mobility-impaired user)
  maxPedWait: 90, // s hard guarantee the closed-loop controllers must honour
  detectLength: 45, // m of lane upstream of the stop line covered by a loop detector

  // Signal timing defaults
  yellow: 3,
  allRed: 2,
  minGreen: 7,
  maxGreen: 45,

  // Demand
  demand: { N: 640, E: 640, S: 640, W: 640 }, // veh/h per approach
  turnShare: { L: 0.15, T: 0.7, R: 0.15 },
  pedFlow: { N: 50, E: 50, S: 50, W: 50 }, // pedestrians/h per crosswalk

  // Run control
  horizon: 1800, // s simulated
  warmup: 420, // s discarded before statistics start
  seed: 1,
  controller: 'adaptive',

  // Emissions model: 0.6 L/h at idle, 0.075 L/km while moving,
  // 2.31 kg CO2 per litre of petrol.
  idleLitresPerHour: 0.6,
  litresPerKm: 0.075,
  co2PerLitre: 2.31,
};
