// Drawn from the model's own state, so the picture cannot show something the
// simulation is not doing. One oblique camera shared by both panels,
// perspective projection, boxes with shaded faces and cast shadows: depth
// comes from the projection, not from a stack of 2D tricks.

import {
  DIRS,
  MOVES,
  LANE_OFFSET,
  pointAt,
  turnPath,
  movementPoint,
} from '../sim/network.js';

const ROAD_HALF = 10.5; // metres, half the width of each leg
const ROAD_EXTENT = 130;
const CROSSWALK_NEAR = 11;
const CROSSWALK_FAR = 13;
const LANE_EDGE = [1.75, 5.25, 8.75]; // lane boundaries, metres from the centre line

// The camera object is shared and mutable: both panels read it, so orbiting
// one keeps the pair aligned. Elevation is clamped short of vertical because
// the camera basis degenerates when the view direction meets the up vector.
// A raised three-quarter view: high enough that no building hides an approach,
// close enough that a car still has a readable side and roof.
export const DEFAULT_CAMERA = { azimuth: 0.78, elevation: 0.95, distance: 152 };
export const CAMERA_LIMITS = {
  minElevation: 0.1,
  maxElevation: 1.44,
  minDistance: 96,
  maxDistance: 430,
  planElevation: 1.44,
};
export const camera = { ...DEFAULT_CAMERA };
const FOV = 0.48;

export function resetCamera() {
  Object.assign(camera, DEFAULT_CAMERA);
}

export function setPlanView(on) {
  if (on) {
    camera.elevation = CAMERA_LIMITS.planElevation;
    camera.azimuth = 0;
  } else {
    Object.assign(camera, DEFAULT_CAMERA);
  }
}

export function orbitCamera(dx, dy) {
  camera.azimuth += dx * 0.004;
  camera.elevation = Math.min(
    CAMERA_LIMITS.maxElevation,
    Math.max(CAMERA_LIMITS.minElevation, camera.elevation + dy * 0.004),
  );
}

export function zoomCamera(factor) {
  camera.distance = Math.min(
    CAMERA_LIMITS.maxDistance,
    Math.max(CAMERA_LIMITS.minDistance, camera.distance * factor),
  );
}

const BODY = { length: 4.6, width: 1.85, height: 1.34 };
const LIGHT = unit([0.42, -0.52, 0.74]);

const COLORS = {
  bg: '#08090a',
  asphalt: '#15181a',
  box: '#191d1f',
  edge: 'rgba(255,255,255,0.14)',
  lane: 'rgba(255,255,255,0.13)',
  centre: 'rgba(255,255,255,0.3)',
  crosswalk: 'rgba(255,255,255,0.3)',
  walk: 'rgba(74,217,145,0.42)',
  building: '#101417',
  buildingTop: '#171d20',
  pavement: '#191e21',
  stopped: [255, 90, 54],
  moving: [183, 189, 186],
  glass: [44, 54, 62],
  wheel: [12, 14, 15],
  signalRed: '#ff4a3d',
  signalAmber: '#ffb02e',
  signalGreen: '#4ad991',
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.paths = {};
    this.shades = new Map();
    this.groundCanvas = null;
    this.groundKey = '';
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(320, Math.round(rect.width || 700));
    this.h = Math.max(200, Math.round(rect.height || this.w * 0.66));
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cx = this.w / 2;
    this.cy = this.h * 0.52;
    this.focal = this.h / 2 / Math.tan(FOV / 2);
    this.cam = cameraBasis();
    this.groundKey = '';
  }

  // The camera object is shared, so a renderer picks up an orbit by calling
  // this before it draws.
  syncCamera() {
    this.cam = cameraBasis();
    this.focal = this.h / 2 / Math.tan(FOV / 2);
    this.groundKey = '';
  }

  project(x, y, z) {
    const { eye, f, r, u } = this.cam;
    const dx = x - eye[0];
    const dy = y - eye[1];
    const dz = z - eye[2];
    const depth = dx * f[0] + dy * f[1] + dz * f[2];
    if (depth < 2) return null;
    const sx = this.cx + (this.focal * (dx * r[0] + dy * r[1] + dz * r[2])) / depth;
    const sy = this.cy - (this.focal * (dx * u[0] + dy * u[1] + dz * u[2])) / depth;
    return [sx, sy, depth];
  }

  pathFor(sim, dir, move) {
    const key = `${dir}.${move}`;
    if (!this.paths[key]) {
      const p = turnPath(dir, move, sim.cfg.stopLine, sim.cfg.exitPoint);
      p.dir = dir;
      p.move = move;
      this.paths[key] = p;
    }
    return this.paths[key];
  }

  draw(sim, highlight = null) {
    const ctx = this.ctx;
    const key = `${this.w}x${this.h}x${camera.azimuth.toFixed(3)}x${camera.elevation.toFixed(3)}x${camera.distance.toFixed(1)}`;
    if (!this.groundCanvas || this.groundKey !== key) this.buildGround(key);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.drawImage(this.groundCanvas, 0, 0, this.w, this.h);

    this.drawWalkTint(ctx, sim);
    if (highlight) this.drawApproachHighlight(ctx, sim, highlight);
    this.drawShadows(ctx, sim);
    this.drawStopLines(ctx, sim);
    this.drawScene(ctx, sim);
    this.drawHiddenQueues(ctx, sim);
    this.drawScaleBar(ctx);
    if (highlight) this.strokeApproach(ctx, sim, highlight);
  }

  /* ---------------------------------------------------------------- */
  /* pointer hit-testing and the approach highlight                    */
  /* ---------------------------------------------------------------- */

  // The visible part of one leg's carriageway, in world metres. Hovering
  // anywhere on the leg picks that approach.
  approachQuad(dir, cfg) {
    const near = cfg.stopLine + 3;
    const far = cfg.stopLine - 105;
    return [
      pointAt(dir, far, -ROAD_HALF),
      pointAt(dir, far, ROAD_HALF),
      pointAt(dir, near, ROAD_HALF),
      pointAt(dir, near, -ROAD_HALF),
    ];
  }

  // Canvas-local pointer position to an approach, or null. Screen-space point
  // in polygon, because that is the region the viewer is actually pointing at.
  hitApproach(px, py, cfg) {
    for (const dir of DIRS) {
      const quad = this.approachQuad(dir, cfg);
      const pts = [];
      let ok = true;
      for (const p of quad) {
        const q = this.project(p[0], p[1], 0);
        if (!q) {
          ok = false;
          break;
        }
        pts.push(q);
      }
      if (!ok) continue;
      if (pointInPolygon(px, py, pts)) return dir;
    }
    return null;
  }

  drawApproachHighlight(ctx, sim, dir) {
    const quad = this.approachQuad(dir, sim.cfg);
    this.poly(
      ctx,
      quad.map((p) => [p[0], p[1], 0]),
      'rgba(255,176,46,0.10)',
    );
    // The junction half of the leg, so the eye follows the queue into the box.
    const a = pointAt(dir, sim.cfg.stopLine + 3, -ROAD_HALF);
    const b = pointAt(dir, sim.cfg.stopLine + 3, ROAD_HALF);
    const c = pointAt(dir, 0, ROAD_HALF);
    const d = pointAt(dir, 0, -ROAD_HALF);
    this.poly(ctx, [[a[0], a[1], 0], [b[0], b[1], 0], [c[0], c[1], 0], [d[0], d[1], 0]], 'rgba(255,176,46,0.06)');
  }

  strokeApproach(ctx, sim, dir) {
    const quad = this.approachQuad(dir, sim.cfg).map((p) => [p[0], p[1], 0]);
    const pts = this.projectAll(quad);
    if (!pts) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,176,46,0.95)';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.stroke();

    // Stop line across the approach, the thing the queue is waiting for.
    const a = this.project(...pointAt(dir, sim.cfg.stopLine, -ROAD_HALF), 0);
    const b = this.project(...pointAt(dir, sim.cfg.stopLine, ROAD_HALF), 0);
    if (a && b) {
      ctx.strokeStyle = 'rgba(255,176,46,0.95)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ---------------------------------------------------------------- */
  /* static ground                                                     */
  /* ---------------------------------------------------------------- */

  buildGround(key) {
    if (!this.groundCanvas) this.groundCanvas = document.createElement('canvas');
    const canvas = this.groundCanvas;
    canvas.width = Math.round(this.w * this.dpr);
    canvas.height = Math.round(this.h * this.dpr);
    const g = canvas.getContext('2d');
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = COLORS.bg;
    g.fillRect(0, 0, this.w, this.h);

    // Road surface, then the junction box a shade lighter on top of it.
    this.poly(g, [
      [-ROAD_EXTENT, -ROAD_HALF, 0],
      [ROAD_EXTENT, -ROAD_HALF, 0],
      [ROAD_EXTENT, ROAD_HALF, 0],
      [-ROAD_EXTENT, ROAD_HALF, 0],
    ], COLORS.asphalt);
    this.poly(g, [
      [-ROAD_HALF, -ROAD_EXTENT, 0],
      [ROAD_HALF, -ROAD_EXTENT, 0],
      [ROAD_HALF, ROAD_EXTENT, 0],
      [-ROAD_HALF, ROAD_EXTENT, 0],
    ], COLORS.asphalt);
    this.poly(g, [
      [-ROAD_HALF, -ROAD_HALF, 0],
      [ROAD_HALF, -ROAD_HALF, 0],
      [ROAD_HALF, ROAD_HALF, 0],
      [-ROAD_HALF, ROAD_HALF, 0],
    ], COLORS.box);

    this.groundMarkings(g);
    this.groundBuildings(g);

    this.groundKey = key || '';
  }

  groundMarkings(g) {
    // Dashed lane boundaries and a solid edge line on each leg.
    for (const dir of DIRS) {
      for (const off of LANE_EDGE) {
        for (let x = 15; x < ROAD_EXTENT; x += 13) {
          this.strip(g, dir, x, x + 6, off, 0.16, COLORS.lane);
        }
      }
      this.strip(g, dir, 13, ROAD_EXTENT, ROAD_HALF - 0.4, 0.18, COLORS.edge);
      this.strip(g, dir, 13, ROAD_EXTENT, -0.08, 0.16, COLORS.centre);
    }

    this.crosswalk(g, COLORS.crosswalk);
  }

  // A flat bar running along a leg: x0..x1 metres from the leg origin, at a
  // lateral offset, half-width w.
  strip(g, dir, x0, x1, offset, w, fill) {
    const a = pointAt(dir, x0, offset - w);
    const b = pointAt(dir, x0, offset + w);
    const c = pointAt(dir, x1, offset + w);
    const d = pointAt(dir, x1, offset - w);
    this.poly(g, [
      [a[0], a[1], 0],
      [b[0], b[1], 0],
      [c[0], c[1], 0],
      [d[0], d[1], 0],
    ], fill);
  }

  groundBuildings(g) {
    // Pavement band around the carriageway, then low blocks set back from it.
    for (const dir of DIRS) {
      this.strip(g, dir, 0, ROAD_EXTENT, ROAD_HALF + 2.6, 2.6, COLORS.pavement);
      this.strip(g, dir, 0, ROAD_EXTENT, -ROAD_HALF - 2.6, 2.6, COLORS.pavement);
    }

    const blocks = [
      [-92, -92, -16, -16, 5],
      [16, -88, 74, -16, 4],
      [-84, 16, -16, 70, 6],
      [16, 16, 66, 76, 3.5],
      [-118, -120, -96, -60, 7],
      [88, -116, 122, -62, 3],
      [-120, 60, -96, 108, 4.5],
    ];
    const drawn = blocks
      .map(([x0, y0, x1, y1, h]) => ({ x0, y0, x1, y1, h, depth: this.depthAt((x0 + x1) / 2, (y0 + y1) / 2, 0) }))
      .sort((a, b) => b.depth - a.depth);
    for (const b of drawn) {
      this.box(g, b.x0, b.y0, b.x1, b.y1, b.h, COLORS.building, COLORS.buildingTop);
    }
  }

  /* ---------------------------------------------------------------- */
  /* frame                                                             */
  /* ---------------------------------------------------------------- */

  drawWalkTint(ctx, sim) {
    for (const leg of DIRS) {
      const walk = sim.peds[leg];
      if (!walk || sim.t >= walk.walkUntil) continue;
      this.crosswalk(ctx, COLORS.walk, leg);
    }
  }

  crosswalk(ctx, fill, only) {
    for (const leg of DIRS) {
      if (only && leg !== only) continue;
      for (let i = 0; i < 7; i += 1) {
        const t = -ROAD_HALF + 0.9 + (i * (ROAD_HALF * 2 - 1.8)) / 6;
        const near = CROSSWALK_NEAR;
        const far = CROSSWALK_FAR;
        const quad =
          leg === 'N'
            ? [[t - 0.42, -far, 0], [t + 0.42, -far, 0], [t + 0.42, -near, 0], [t - 0.42, -near, 0]]
            : leg === 'S'
              ? [[t - 0.42, near, 0], [t + 0.42, near, 0], [t + 0.42, far, 0], [t - 0.42, far, 0]]
              : leg === 'E'
                ? [[near, t - 0.42, 0], [far, t - 0.42, 0], [far, t + 0.42, 0], [near, t + 0.42, 0]]
                : [[-far, t - 0.42, 0], [-near, t - 0.42, 0], [-near, t + 0.42, 0], [-far, t + 0.42, 0]];
        this.poly(ctx, quad, fill);
      }
    }
  }

  // Soft shadow: the footprint pushed along the light direction, twice, so the
  // edge is not a hard line.
  drawShadows(ctx, sim) {
    for (const dir of DIRS) {
      for (const move of MOVES) {
        const path = this.pathFor(sim, dir, move);
        const vehicles = sim.lanes[`${dir}.${move}`].vehicles;
        for (let i = 0; i < vehicles.length; i += 1) {
          const v = vehicles[i];
          const p = movementPoint(path, sim.cfg, v.x);
          const q = movementPoint(path, sim.cfg, Math.min(sim.cfg.exitPoint, v.x + 1.4));
          const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
          const f = [Math.cos(angle), Math.sin(angle)];
          const r = [-f[1], f[0]];
          const hl = BODY.length / 2;
          const hw = BODY.width / 2;
          for (const [grow, alpha] of [[0.55, 0.16], [0.1, 0.3]]) {
            const ox = 0.5;
            const oy = 0.62;
            const pts = [
              [p[0] + f[0] * (hl + grow) + r[0] * (hw + grow) + ox, p[1] + f[1] * (hl + grow) + r[1] * (hw + grow) + oy, 0],
              [p[0] - f[0] * (hl + grow) + r[0] * (hw + grow) + ox, p[1] - f[1] * (hl + grow) + r[1] * (hw + grow) + oy, 0],
              [p[0] - f[0] * (hl + grow) - r[0] * (hw + grow) + ox, p[1] - f[1] * (hl + grow) - r[1] * (hw + grow) + oy, 0],
              [p[0] + f[0] * (hl + grow) - r[0] * (hw + grow) + ox, p[1] + f[1] * (hl + grow) - r[1] * (hw + grow) + oy, 0],
            ];
            this.poly(ctx, pts, `rgba(0,0,0,${alpha})`);
          }
        }
      }
    }
  }

  drawStopLines(ctx, sim) {
    for (const dir of DIRS) {
      for (const move of MOVES) {
        const state = sim.signals[`${dir}.${move}`];
        const colour =
          state === 'green' ? COLORS.signalGreen : state === 'yellow' ? COLORS.signalAmber : COLORS.signalRed;
        ctx.globalAlpha = move === 'R' ? 0.45 : 0.95;
        this.strip(ctx, dir, sim.cfg.stopLine - 0.25, sim.cfg.stopLine + 0.15, LANE_OFFSET[move], 0.85, colour);
        ctx.globalAlpha = 1;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* vehicles and signals, depth sorted                                */
  /* ---------------------------------------------------------------- */

  drawScene(ctx, sim) {
    const faces = [];
    for (const dir of DIRS) {
      for (const move of MOVES) {
        const path = this.pathFor(sim, dir, move);
        const vehicles = sim.lanes[`${dir}.${move}`].vehicles;
        for (let i = 0; i < vehicles.length; i += 1) {
          this.collectVehicle(faces, sim, path, vehicles[i]);
        }
      }
    }
    for (const dir of DIRS) this.collectSignalHead(faces, sim, dir);

    faces.sort((a, b) => b.depth - a.depth);
    for (const face of faces) {
      if (face.lamps) {
        for (const lamp of face.lamps) {
          const p = this.project(lamp.at[0], lamp.at[1], lamp.at[2]);
          if (!p) continue;
          ctx.beginPath();
          ctx.arc(p[0], p[1], Math.max(1.2, (this.focal * 0.19) / p[2]), 0, Math.PI * 2);
          ctx.fillStyle = lamp.on ? lamp.colour : 'rgba(255,255,255,0.1)';
          ctx.fill();
        }
        continue;
      }
      this.fill(ctx, face.pts, face.fill);
    }
  }

  collectVehicle(out, sim, path, v) {
    const p = movementPoint(path, sim.cfg, v.x);
    const q = movementPoint(path, sim.cfg, Math.min(sim.cfg.exitPoint, v.x + 1.4));
    const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const f = [Math.cos(angle), Math.sin(angle)];
    const r = [-f[1], f[0]];
    const hl = BODY.length / 2;
    const hw = BODY.width / 2;
    const stopped = v.v < 0.6;
    const base = stopped ? COLORS.stopped : COLORS.moving;

    const corner = (a, b, z) => [p[0] + f[0] * a + r[0] * b, p[1] + f[1] * a + r[1] * b, z];
    const body = 0.86;
    const roof = BODY.height;

    const quads = [
      { pts: [corner(hl, hw, 0), corner(hl, -hw, 0), corner(hl, -hw, body), corner(hl, hw, body)], n: f, c: base },
      { pts: [corner(-hl, -hw, 0), corner(-hl, hw, 0), corner(-hl, hw, body), corner(-hl, -hw, body)], n: [-f[0], -f[1], 0], c: base },
      { pts: [corner(hl, -hw, 0), corner(-hl, -hw, 0), corner(-hl, -hw, body), corner(hl, -hw, body)], n: [-r[0], -r[1], 0], c: base },
      { pts: [corner(-hl, hw, 0), corner(hl, hw, 0), corner(hl, hw, body), corner(-hl, hw, body)], n: r, c: base },
      { pts: [corner(hl, hw, body), corner(hl, -hw, body), corner(-hl, -hw, body), corner(-hl, hw, body)], n: [0, 0, 1], c: base },
    ];

    // Greenhouse: a tapered cabin, so the windscreen and the side glass each
    // catch the light differently from the roof.
    const baseL = hl * 0.66;
    const baseW = hw * 0.92;
    const topL = hl * 0.44;
    const topW = hw * 0.76;
    const cAt = (a, b, z) => [p[0] + f[0] * a + r[0] * b, p[1] + f[1] * a + r[1] * b, z];
    quads.push(
      { pts: [cAt(baseL, baseW, body), cAt(baseL, -baseW, body), cAt(topL, -topW, roof), cAt(topL, topW, roof)], n: f, c: COLORS.glass },
      { pts: [cAt(-baseL, -baseW, body), cAt(-baseL, baseW, body), cAt(-topL, topW, roof), cAt(-topL, -topW, roof)], n: [-f[0], -f[1], 0], c: COLORS.glass },
      { pts: [cAt(baseL, -baseW, body), cAt(-baseL, -baseW, body), cAt(-topL, -topW, roof), cAt(topL, -topW, roof)], n: [-r[0], -r[1], 0], c: COLORS.glass },
      { pts: [cAt(-baseL, baseW, body), cAt(baseL, baseW, body), cAt(topL, topW, roof), cAt(-topL, topW, roof)], n: r, c: COLORS.glass },
      { pts: [cAt(topL, topW, roof), cAt(topL, -topW, roof), cAt(-topL, -topW, roof), cAt(-topL, topW, roof)], n: [0, 0, 1], c: roofShade(base) },
    );

    const depth = this.depthAt(p[0], p[1], 0);
    const pixels = (this.focal * BODY.length) / depth;
    if (pixels > 15) {
      const wx = hl * 0.62;
      for (const side of [-1, 1]) {
        for (const front of [-1, 1]) {
          const a = front * wx;
          quads.push({
            pts: [
              cAt(a + 0.5, side * (hw + 0.06), 0.02),
              cAt(a - 0.5, side * (hw + 0.06), 0.02),
              cAt(a - 0.5, side * (hw + 0.06), 0.44),
              cAt(a + 0.5, side * (hw + 0.06), 0.44),
            ],
            n: [side * r[0], side * r[1], 0],
            c: COLORS.wheel,
          });
        }
      }
      const lampZ = [0.62, 0.86];
      for (const side of [-1, 1]) {
        const b = side * (hw - 0.34);
        quads.push({
          pts: [cAt(-hl - 0.01, b + 0.24, lampZ[0]), cAt(-hl - 0.01, b - 0.24, lampZ[0]), cAt(-hl - 0.01, b - 0.24, lampZ[1]), cAt(-hl - 0.01, b + 0.24, lampZ[1])],
          n: [-f[0], -f[1], 0],
          c: stopped ? [255, 60, 48] : [150, 52, 44],
        });
        quads.push({
          pts: [cAt(hl + 0.01, b + 0.24, lampZ[0]), cAt(hl + 0.01, b - 0.24, lampZ[0]), cAt(hl + 0.01, b - 0.24, lampZ[1]), cAt(hl + 0.01, b + 0.24, lampZ[1])],
          n: f,
          c: stopped ? [110, 108, 96] : [236, 232, 206],
        });
      }
    }

    for (const face of quads) {
      const projected = this.projectAll(face.pts);
      if (!projected) continue;
      out.push({
        pts: projected,
        fill: this.shade(face.c, face.n),
        depth: this.depthAt(
          (face.pts[0][0] + face.pts[2][0]) / 2,
          (face.pts[0][1] + face.pts[2][1]) / 2,
          (face.pts[0][2] + face.pts[2][2]) / 2,
        ),
      });
    }
  }

  collectSignalHead(out, sim, dir) {
    const state = sim.signals[`${dir}.T`];
    const left = sim.signals[`${dir}.L`];
    const p = pointAt(dir, sim.cfg.stopLine + 4, LANE_OFFSET.R + 3.4);
    const a = sim.cfg.stopLine;
    const pole = [p[0], p[1]];
    const depth = this.depthAt(pole[0], pole[1], 3);
    const boxPts = (x0, y0, x1, y1, z0, z1) => [
      { pts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], n: [0, -1, 0] },
      { pts: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], n: [0, 1, 0] },
      { pts: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], n: [1, 0, 0] },
      { pts: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], n: [-1, 0, 0] },
    ];
    for (const face of boxPts(pole[0] - 0.12, pole[1] - 0.12, pole[0] + 0.12, pole[1] + 0.12, 0, 4.1)) {
      const projected = this.projectAll(face.pts);
      if (projected) out.push({ pts: projected, fill: this.shade([70, 76, 80], face.n), depth });
    }
    for (const face of boxPts(p[0] - 0.32, p[1] - 0.32, p[0] + 0.32, p[1] + 0.32, 2.9, 4.5)) {
      const projected = this.projectAll(face.pts);
      if (projected) out.push({ pts: projected, fill: this.shade([26, 30, 33], face.n), depth });
    }

    const lamps = [
      { at: [p[0], p[1] - 0.34, 4.22], on: state === 'red', colour: COLORS.signalRed },
      { at: [p[0], p[1] - 0.34, 3.86], on: state === 'yellow', colour: COLORS.signalAmber },
      { at: [p[0], p[1] - 0.34, 3.5], on: state === 'green', colour: COLORS.signalGreen },
      {
        at: [p[0], p[1] - 0.34, 4.58],
        on: left === 'green',
        colour: left === 'green' ? COLORS.signalGreen : left === 'yellow' ? COLORS.signalAmber : COLORS.signalRed,
      },
    ];
    out.push({ lamps, depth: depth - 0.4 });
  }

  /* ---------------------------------------------------------------- */
  /* overlays                                                          */
  /* ---------------------------------------------------------------- */

  // Queues run past the edge of the frame; say how many are out of sight.
  drawHiddenQueues(ctx, sim) {
    const counts = { N: 0, E: 0, S: 0, W: 0 };
    for (const dir of DIRS) {
      for (const move of MOVES) {
        const path = this.pathFor(sim, dir, move);
        const vehicles = sim.lanes[`${dir}.${move}`].vehicles;
        for (let i = 0; i < vehicles.length; i += 1) {
          const v = vehicles[i];
          if (v.v >= 1.5) continue;
          const p = movementPoint(path, sim.cfg, v.x);
          const q = this.project(p[0], p[1], 0.6);
          if (!q || q[0] < 8 || q[0] > this.w - 8 || q[1] < 8 || q[1] > this.h - 8) counts[dir] += 1;
        }
      }
    }
    const spots = { N: [3.5, -70], E: [70, 3.5], S: [3.5, 70], W: [-70, 3.5] };
    for (const dir of DIRS) {
      const hidden = counts[dir];
      if (!hidden) continue;
      const [wx, wy] = spots[dir];
      const p = this.project(wx, wy, 0);
      if (!p) continue;
      const label = `${hidden} more`;
      const x = Math.min(this.w - 44, Math.max(44, p[0]));
      const y = Math.min(this.h - 16, Math.max(16, p[1]));
      ctx.font = '12px "Plex Mono", monospace';
      const textWidth = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(8,9,10,0.86)';
      ctx.beginPath();
      ctx.roundRect(x - textWidth / 2 - 5, y - 9, textWidth + 10, 18, 3);
      ctx.fill();
      ctx.fillStyle = '#ff5a36';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }

  drawScaleBar(ctx) {
    const a = this.project(0, 0, 0);
    const b = this.project(20, 0, 0);
    if (!a || !b) return;
    const px = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const x0 = 16;
    const y0 = this.h - 20;
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + px, y0);
    ctx.moveTo(x0, y0 - 3);
    ctx.lineTo(x0, y0 + 3);
    ctx.moveTo(x0 + px, y0 - 3);
    ctx.lineTo(x0 + px, y0 + 3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(236,235,232,0.72)';
    ctx.font = '12px "Plex Mono", monospace';
    ctx.fillText('20 m', x0 + px + 8, y0 + 4);
  }

  /* ---------------------------------------------------------------- */
  /* primitives                                                        */
  /* ---------------------------------------------------------------- */

  depthAt(x, y, z) {
    const { eye, f } = this.cam;
    return (x - eye[0]) * f[0] + (y - eye[1]) * f[1] + (z - eye[2]) * f[2];
  }

  projectAll(points) {
    const out = [];
    for (const p of points) {
      const q = this.project(p[0], p[1], p[2]);
      if (!q) return null;
      out.push(q);
    }
    return out;
  }

  fill(ctx, pts, fill) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  poly(ctx, points, fill) {
    const projected = this.projectAll(points);
    if (!projected) return;
    this.fill(ctx, projected, fill);
  }

  box(ctx, x0, y0, x1, y1, h, side, top) {
    const faces = [
      { pts: [[x0, y0, 0], [x1, y0, 0], [x1, y0, h], [x0, y0, h]], n: [0, -1, 0] },
      { pts: [[x1, y1, 0], [x0, y1, 0], [x0, y1, h], [x1, y1, h]], n: [0, 1, 0] },
      { pts: [[x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h]], n: [1, 0, 0] },
      { pts: [[x0, y1, 0], [x0, y0, 0], [x0, y0, h], [x0, y1, h]], n: [-1, 0, 0] },
      { pts: [[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]], n: [0, 0, 1] },
    ];
    for (const face of faces) {
      const projected = this.projectAll(face.pts);
      if (!projected) continue;
      this.fill(ctx, projected, this.shade(rgb(side), face.n, rgb(top)));
    }
  }

  // Lambert shading with a floor, cached by colour and brightness step so a
  // frame does not build thousands of strings.
  shade(base, normal, topBase) {
    const n = unit(normal);
    const diffuse = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
    const step = Math.round((0.5 + 0.58 * diffuse) * 12);
    const key = `${base[0]},${base[1]},${base[2]},${step},${topBase ? 1 : 0}`;
    const hit = this.shades.get(key);
    if (hit) return hit;
    const k = step / 12;
    const mix = topBase && n[2] > 0.5 ? 0.35 : 0;
    const r = Math.min(255, Math.round(base[0] * k * (1 - mix) + (topBase ? topBase[0] : 0) * mix));
    const g = Math.min(255, Math.round(base[1] * k * (1 - mix) + (topBase ? topBase[1] : 0) * mix));
    const b = Math.min(255, Math.round(base[2] * k * (1 - mix) + (topBase ? topBase[2] : 0) * mix));
    const out = `rgb(${r},${g},${b})`;
    if (this.shades.size < 4000) this.shades.set(key, out);
    return out;
  }
}

/* ------------------------------------------------------------------ */

function cameraBasis() {
  const { azimuth, elevation, distance } = camera;
  const ch = Math.cos(elevation);
  const eye = [
    -distance * ch * Math.sin(azimuth),
    distance * ch * Math.cos(azimuth),
    distance * Math.sin(elevation),
  ];
  const len = Math.hypot(eye[0], eye[1], eye[2]);
  const f = [-eye[0] / len, -eye[1] / len, -eye[2] / len];
  const up = [0, 0, 1];
  const r = unit(cross(up, f));
  const u = cross(f, r);
  return { eye, f, r, u };
}

// Screen-space point in polygon, used by the pointer hit-test.
function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function roofShade(base) {
  return [Math.round(base[0] * 0.9), Math.round(base[1] * 0.9), Math.round(base[2] * 0.9)];
}

function rgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
