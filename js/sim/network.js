// Metres on a map grid: x grows east, y grows south, the intersection centre is
// (0, 0). An approach is named by the leg the traffic comes from.

export const DIRS = ['N', 'E', 'S', 'W'];
export const MOVES = ['L', 'T', 'R'];

// Leg the vehicle ends up on after the turn.
export const TURN_EXIT = {
  N: { L: 'E', T: 'S', R: 'W' },
  E: { L: 'S', T: 'W', R: 'N' },
  S: { L: 'W', T: 'N', R: 'E' },
  W: { L: 'N', T: 'E', R: 'S' },
};

// Approach frame: forward points at the intersection, right is the driver's
// right hand. Right-hand traffic keeps approach lanes to the right of the
// centre line, which is why every lane offset is positive.
export const APPROACH = {
  N: { forward: [0, 1], right: [-1, 0], origin: [0, -240] },
  E: { forward: [-1, 0], right: [0, -1], origin: [240, 0] },
  S: { forward: [0, -1], right: [1, 0], origin: [0, 240] },
  W: { forward: [1, 0], right: [0, 1], origin: [-240, 0] },
};

// Lateral offset of each lane from the road centre line, metres.
export const LANE_OFFSET = { L: 0, T: 3.5, R: 7 };
// Where each movement's vehicles land on the receiving leg, measured out from
// the centre line. Left turns land in the inside lane.
export const DEPART_OFFSET = { L: 3.5, T: 7, R: 10.5 };

// Four protected phases. Right turns run at all times (permitted on red) and
// are therefore not part of any phase.
// Crosswalks are named by the leg they cross, so crosswalk E is walked
// north-south and is safe while north-south through traffic is stopped.
export const PHASES = [
  { id: 'NS_T', label: 'N-S through', moves: ['N.T', 'S.T'], peds: ['E', 'W'], type: 'T' },
  { id: 'NS_L', label: 'N-S left', moves: ['N.L', 'S.L'], peds: [], type: 'L' },
  { id: 'EW_T', label: 'E-W through', moves: ['E.T', 'W.T'], peds: ['N', 'S'], type: 'T' },
  { id: 'EW_L', label: 'E-W left', moves: ['E.L', 'W.L'], peds: [], type: 'L' },
];

export function pointAt(dir, x, offset = 0) {
  const a = APPROACH[dir];
  return [
    a.origin[0] + a.forward[0] * x + a.right[0] * offset,
    a.origin[1] + a.forward[1] * x + a.right[1] * offset,
  ];
}

// Departure frame on a leg: traffic leaving the intersection heads away from
// the centre, keeping to the right of the centre line.
export function departFrame(leg) {
  const a = APPROACH[leg];
  return { forward: [-a.forward[0], -a.forward[1]], right: [-a.right[0], -a.right[1]] };
}

export function exitGate(leg, move, gateDistance = 70) {
  const f = departFrame(leg);
  const off = DEPART_OFFSET[move];
  return [f.forward[0] * gateDistance + f.right[0] * off, f.forward[1] * gateDistance + f.right[1] * off];
}

// Polyline from the stop line, around the corner, to the exit gate. Used by
// the renderer only; the simulation itself is one-dimensional per lane.
export function turnPath(dir, move, stopLine, exitPoint, samples = 24) {
  const start = pointAt(dir, stopLine, LANE_OFFSET[move]);
  const gate = exitGate(TURN_EXIT[dir][move], move);
  const vertical = dir === 'N' || dir === 'S';
  const control = vertical ? [gate[0], start[1]] : [start[0], gate[1]];
  const pts = [];
  let length = 0;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const mt = 1 - t;
    const x = mt * mt * start[0] + 2 * mt * t * control[0] + t * t * gate[0];
    const y = mt * mt * start[1] + 2 * mt * t * control[1] + t * t * gate[1];
    if (i > 0) {
      const p = pts[i - 1];
      length += Math.hypot(x - p[0], y - p[1]);
    }
    pts.push([x, y, length]);
  }
  return { points: pts, length, start, gate };
}

// Position along a movement, given the distance travelled from the lane origin.
export function movementPoint(path, cfg, x) {
  if (x <= cfg.stopLine) return pointAt(path.dir, x, LANE_OFFSET[path.move]);
  const f = Math.min(1, (x - cfg.stopLine) / (cfg.exitPoint - cfg.stopLine));
  const target = f * path.length;
  const pts = path.points;
  for (let i = 1; i < pts.length; i += 1) {
    if (pts[i][2] >= target) {
      const a = pts[i - 1];
      const b = pts[i];
      const seg = b[2] - a[2] || 1e-6;
      const k = (target - a[2]) / seg;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
  }
  const last = pts[pts.length - 1];
  return [last[0], last[1]];
}
