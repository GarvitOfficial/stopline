// Drawn from the model's own state, so the picture cannot show something the
// simulation is not doing.

import {
  DIRS,
  MOVES,
  TURN_EXIT,
  LANE_OFFSET,
  pointAt,
  turnPath,
  movementPoint,
} from '../sim/network.js';

const VIEW = 78; // metres from the centre to the nearer edge of the frame
const ROAD_HALF = 10.5; // metres, half the width of each leg
const CROSSWALK_NEAR = 11;
const CROSSWALK_FAR = 13;

const COLORS = {
  bg: '#08090a',
  asphalt: '#15181a',
  edge: 'rgba(255,255,255,0.16)',
  lane: 'rgba(255,255,255,0.1)',
  centre: 'rgba(255,255,255,0.26)',
  crosswalk: 'rgba(255,255,255,0.3)',
  walk: 'rgba(74,217,145,0.5)',
  stopped: '#ff5a36',
  moving: '#b7bdba',
  block: 'rgba(255,255,255,0.032)',
  blockEdge: 'rgba(255,255,255,0.07)',
  signalRed: '#ff4a3d',
  signalAmber: '#ffb02e',
  signalGreen: '#4ad991',
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.paths = {};
    this.resize();
  }

  resize() {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(320, Math.round(rect.width || 700));
    this.h = Math.max(200, Math.round(rect.height || this.w * 0.66));
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.scale = Math.min(this.w, this.h) / (2 * VIEW);
    this.cx = this.w / 2;
    this.cy = this.h / 2;
  }

  // metres -> pixels
  x(mx) {
    return this.cx + mx * this.scale;
  }
  y(my) {
    return this.cy + my * this.scale;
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

  draw(sim) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.w, this.h);

    this.drawBlocks(ctx);
    this.drawRoads(ctx);
    this.drawCrosswalks(ctx, sim);
    this.drawStopLines(ctx, sim);
    this.drawVehicles(ctx, sim);
    this.drawSignalHeads(ctx, sim);
    this.drawHiddenQueues(ctx, sim);
    this.drawScaleBar(ctx);
  }

  // Faint blocks so the junction reads as a place rather than a diagram.
  drawBlocks(ctx) {
    const near = ROAD_HALF + 2;
    const far = 200;
    const quads = [
      [-far, -far, -near, -near],
      [near, -far, far, -near],
      [-far, near, -near, far],
      [near, near, far, far],
    ];
    for (const [x0, y0, x1, y1] of quads) {
      ctx.fillStyle = COLORS.block;
      ctx.strokeStyle = COLORS.blockEdge;
      ctx.lineWidth = 1;
      const px = this.x(x0);
      const py = this.y(y0);
      const pw = (x1 - x0) * this.scale;
      const ph = (y1 - y0) * this.scale;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  drawRoads(ctx) {
    const s = this.w;
    const half = ROAD_HALF;
    ctx.fillStyle = COLORS.asphalt;
    ctx.fillRect(0, this.y(-half), s, half * 2 * this.scale);
    ctx.fillRect(this.x(-half), 0, half * 2 * this.scale, this.h);

    // junction box reads a shade lighter than the legs
    ctx.fillStyle = '#191d1f';
    ctx.fillRect(this.x(-half), this.y(-half), half * 2 * this.scale, half * 2 * this.scale);

    // leg edges
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, this.y(-half));
    ctx.lineTo(this.x(-half), this.y(-half));
    ctx.moveTo(0, this.y(half));
    ctx.lineTo(this.x(-half), this.y(half));
    ctx.moveTo(this.x(half), this.y(-half));
    ctx.lineTo(s, this.y(-half));
    ctx.moveTo(this.x(half), this.y(half));
    ctx.lineTo(s, this.y(half));
    ctx.moveTo(this.x(-half), 0);
    ctx.lineTo(this.x(-half), this.y(-half));
    ctx.moveTo(this.x(half), 0);
    ctx.lineTo(this.x(half), this.y(-half));
    ctx.moveTo(this.x(-half), this.y(half));
    ctx.lineTo(this.x(-half), this.h);
    ctx.moveTo(this.x(half), this.y(half));
    ctx.lineTo(this.x(half), this.h);
    ctx.stroke();

    // lane boundaries: three lanes each side at 0, 3.5, 7 m from the centre line
    ctx.save();
    ctx.setLineDash([6, 7]);
    ctx.strokeStyle = COLORS.lane;
    ctx.beginPath();
    for (const off of [3.5, 7]) {
      // horizontal legs
      ctx.moveTo(0, this.y(-off));
      ctx.lineTo(this.x(-ROAD_HALF), this.y(-off));
      ctx.moveTo(0, this.y(off));
      ctx.lineTo(this.x(-ROAD_HALF), this.y(off));
      ctx.moveTo(this.x(ROAD_HALF), this.y(-off));
      ctx.lineTo(this.size, this.y(-off));
      ctx.moveTo(this.x(ROAD_HALF), this.y(off));
      ctx.lineTo(this.size, this.y(off));
      // vertical legs
      ctx.moveTo(this.x(-off), 0);
      ctx.lineTo(this.x(-off), this.y(-ROAD_HALF));
      ctx.moveTo(this.x(off), 0);
      ctx.lineTo(this.x(off), this.y(-ROAD_HALF));
      ctx.moveTo(this.x(-off), this.y(ROAD_HALF));
      ctx.lineTo(this.x(-off), this.h);
      ctx.moveTo(this.x(off), this.y(ROAD_HALF));
      ctx.lineTo(this.x(off), this.h);
    }
    ctx.stroke();
    ctx.restore();

    // centre lines
    ctx.strokeStyle = COLORS.centre;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, this.y(0));
    ctx.lineTo(this.x(-ROAD_HALF), this.y(0));
    ctx.moveTo(this.x(ROAD_HALF), this.y(0));
    ctx.lineTo(this.w, this.y(0));
    ctx.moveTo(this.x(0), 0);
    ctx.lineTo(this.x(0), this.y(-ROAD_HALF));
    ctx.moveTo(this.x(0), this.y(ROAD_HALF));
    ctx.lineTo(this.x(0), this.h);
    ctx.stroke();
  }

  drawCrosswalks(ctx, sim) {
    const stripes = 7;
    for (const leg of DIRS) {
      const walking = sim.peds[leg] && sim.t < sim.peds[leg].walkUntil;
      ctx.fillStyle = walking ? COLORS.walk : COLORS.crosswalk;
      for (let i = 0; i < stripes; i += 1) {
        const t = -ROAD_HALF + 0.9 + (i * (ROAD_HALF * 2 - 1.8)) / (stripes - 1);
        const w = 0.85; // metres wide
        if (leg === 'N' || leg === 'S') {
          const cy = leg === 'N' ? -CROSSWALK_NEAR : CROSSWALK_NEAR;
          ctx.fillRect(this.x(t) - (w * this.scale) / 2, this.y(cy), w * this.scale, 2 * this.scale);
        } else {
          const cx = leg === 'E' ? CROSSWALK_NEAR : -CROSSWALK_NEAR;
          ctx.fillRect(this.x(cx), this.y(t) - (w * this.scale) / 2, 2 * this.scale, w * this.scale);
        }
      }
    }
    void CROSSWALK_FAR;
  }

  drawStopLines(ctx, sim) {
    for (const dir of DIRS) {
      for (const move of ['L', 'T', 'R']) {
        const state = sim.signals[`${dir}.${move}`];
        const colour =
          state === 'green' ? COLORS.signalGreen : state === 'yellow' ? COLORS.signalAmber : COLORS.signalRed;
        const a = pointAt(dir, sim.cfg.stopLine, LANE_OFFSET[move] - 0.9);
        const b = pointAt(dir, sim.cfg.stopLine, LANE_OFFSET[move] + 0.9);
        ctx.strokeStyle = colour;
        ctx.globalAlpha = move === 'R' ? 0.45 : 0.95;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(this.x(a[0]), this.y(a[1]));
        ctx.lineTo(this.x(b[0]), this.y(b[1]));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  }

  drawVehicles(ctx, sim) {
    const cfg = sim.cfg;
    const L = cfg.vehicleLength;
    const W = 1.85;
    for (const dir of DIRS) {
      for (const move of MOVES) {
        const lane = sim.lanes[`${dir}.${move}`];
        const path = this.pathFor(sim, dir, move);
        const vehicles = lane.vehicles;
        for (let i = 0; i < vehicles.length; i += 1) {
          const v = vehicles[i];
          const p = movementPoint(path, cfg, v.x);
          const q = movementPoint(path, cfg, Math.min(cfg.exitPoint, v.x + 1.4));
          const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
          const stopped = v.v < 0.6;
          ctx.save();
          ctx.translate(this.x(p[0]), this.y(p[1]));
          ctx.rotate(angle);
          ctx.fillStyle = stopped ? COLORS.stopped : COLORS.moving;
          const w = W * this.scale;
          const l = L * this.scale;
          const r = Math.min(2.2, w * 0.32);
          ctx.beginPath();
          ctx.roundRect(-l / 2, -w / 2, l, w, r);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  // Queues run past the edge of the frame; say how many are out of sight.
  drawHiddenQueues(ctx, sim) {
    const edge = sim.cfg.laneLength - VIEW;
    const spots = {
      N: [-3.5, -VIEW + 8, 'center'],
      S: [3.5, VIEW - 8, 'center'],
      E: [VIEW - 8, -3.5, 'right'],
      W: [-VIEW + 8, 3.5, 'left'],
    };
    for (const dir of DIRS) {
      let hidden = 0;
      for (const move of MOVES) {
        const lane = sim.lanes[`${dir}.${move}`];
        for (let i = 0; i < lane.vehicles.length; i += 1) {
          const v = lane.vehicles[i];
          if (v.x < edge && v.v < 1.5) hidden += 1;
        }
      }
      if (!hidden) continue;
      const [wx, wy, align] = spots[dir];
      const px = this.x(wx);
      const py = this.y(wy);
      const label = `${hidden} more`;
      ctx.font = '9px "Plex Mono", monospace';
      const textWidth = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(8,9,10,0.75)';
      ctx.beginPath();
      ctx.roundRect(
        align === 'center' ? px - textWidth / 2 - 4 : align === 'left' ? px - 3 : px - textWidth - 5,
        py - 7,
        textWidth + 8,
        13,
        2,
      );
      ctx.fill();
      ctx.fillStyle = COLORS.stopped;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, align === 'center' ? px : align === 'left' ? px + textWidth / 2 : px - textWidth / 2 - 1, py);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }

  drawSignalHeads(ctx, sim) {
    const headW = 7;
    const headH = 17;
    for (const dir of DIRS) {
      const state = sim.signals[`${dir}.T`];
      const left = sim.signals[`${dir}.L`];
      const p = pointAt(dir, sim.cfg.stopLine + 4, LANE_OFFSET.R + 3.2);
      const px = this.x(p[0]) - headW / 2;
      const py = this.y(p[1]) - headH / 2;
      ctx.fillStyle = 'rgba(8,9,10,0.85)';
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(px, py, headW, headH, 2);
      ctx.fill();
      ctx.stroke();
      const lamps = [
        ['red', state === 'red'],
        ['yellow', state === 'yellow'],
        ['green', state === 'green'],
      ];
      lamps.forEach(([name, on], i) => {
        const cy = py + 3.5 + i * 5;
        ctx.beginPath();
        ctx.arc(px + headW / 2, cy, 1.9, 0, Math.PI * 2);
        if (on) {
          ctx.fillStyle =
            name === 'red' ? COLORS.signalRed : name === 'yellow' ? COLORS.signalAmber : COLORS.signalGreen;
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.12)';
        }
        ctx.fill();
      });
      // left-turn lamp as a small marker beside the head
      ctx.beginPath();
      ctx.arc(px + headW + 3, py + headH / 2, 1.7, 0, Math.PI * 2);
      ctx.fillStyle =
        left === 'green' ? COLORS.signalGreen : left === 'yellow' ? COLORS.signalAmber : COLORS.signalRed;
      ctx.fill();
      void TURN_EXIT;
    }
  }

  drawScaleBar(ctx) {
    const metres = 20;
    const px = metres * this.scale;
    const x0 = 16;
    const y0 = this.h - 18;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + px, y0);
    ctx.moveTo(x0, y0 - 3);
    ctx.lineTo(x0, y0 + 3);
    ctx.moveTo(x0 + px, y0 - 3);
    ctx.lineTo(x0 + px, y0 + 3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '9px "Plex Mono", monospace';
    ctx.fillText('20 m', x0 + px + 6, y0 + 3);
  }
}
