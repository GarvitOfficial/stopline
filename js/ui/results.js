// Fills the evidence sections from the batch output.

import { RESULTS } from '../../data/results.js';

const pct = (from, to) => ((to - from) / from) * 100;
const fmt = (v, digits = 1) => v.toFixed(digits);
const signed = (v) => `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%`;

function scenarioDelta(scenario) {
  const fixed = scenario.controllers.fixed.delay.mean;
  const adaptive = scenario.controllers.adaptive.delay.mean;
  return pct(fixed, adaptive);
}

function crossingPoint() {
  const data = RESULTS.sweep || [];
  for (let i = 1; i < data.length; i += 1) {
    const a = data[i - 1];
    const b = data[i];
    if (a.adaptive <= a.fixed && b.adaptive > b.fixed) {
      const t = (a.fixed - a.adaptive) / (b.adaptive - b.fixed - (a.adaptive - a.fixed));
      return Math.round(a.perApproach + t * (b.perApproach - a.perApproach));
    }
  }
  return null;
}

function initHero() {
  const deltas = RESULTS.scenarios.map(scenarioDelta);
  const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const queue = RESULTS.scenarios.map((s) => pct(s.controllers.fixed.queuePeak.mean, s.controllers.adaptive.queuePeak.mean));
  const queueMean = queue.reduce((a, b) => a + b, 0) / queue.length;
  const cross = crossingPoint();

  document.getElementById('stat-delay').textContent = signed(mean);
  document.getElementById('stat-queue').textContent = signed(queueMean);
  document.getElementById('stat-capacity').textContent = cross ? String(cross) : '-';
}

function initTable() {
  const body = document.querySelector('#results-table tbody');
  body.innerHTML = '';
  for (const scenario of RESULTS.scenarios) {
    const row = document.createElement('tr');
    const fixed = scenario.controllers.fixed;
    const actuated = scenario.controllers.actuated;
    const adaptive = scenario.controllers.adaptive;
    const delta = scenarioDelta(scenario);
    const best = adaptive.delay.mean < fixed.delay.mean && adaptive.delay.mean < actuated.delay.mean;
    row.innerHTML = `
      <td class="name">${scenario.name}<span>${scenario.tag}</span></td>
      <td>${fmt(fixed.delay.mean)} <span class="sd">±${fmt(fixed.delay.sd)}</span></td>
      <td>${fmt(actuated.delay.mean)} <span class="sd">±${fmt(actuated.delay.sd)}</span></td>
      <td class="${best ? 'best' : ''}">${fmt(adaptive.delay.mean)} <span class="sd">±${fmt(adaptive.delay.sd)}</span></td>
      <td><span class="delta ${delta < 0 ? 'neg' : 'pos'}">${signed(delta)}</span></td>
      <td>${fmt(fixed.queuePeak.mean, 0)} → ${fmt(adaptive.queuePeak.mean, 0)}</td>
      <td>${fmt(fixed.pedWaitMax.mean, 0)} → ${fmt(adaptive.pedWaitMax.mean, 0)} s</td>
    `;
    body.appendChild(row);
  }
}

function initChecks() {
  const measured = RESULTS.validation ? RESULTS.validation.measuredSaturation : 0;
  document.getElementById('check-sat').textContent = `${measured.toFixed(0)} veh/h`;
  const ratios = [];
  for (const scenario of RESULTS.scenarios) {
    for (const key of Object.keys(scenario.controllers)) {
      ratios.push(scenario.controllers[key].servedRatio.mean);
    }
  }
  const low = Math.min(...ratios) * 100;
  const high = Math.max(...ratios) * 100;
  document.getElementById('check-conservation').textContent = `${low.toFixed(1)}–${high.toFixed(1)}%`;
}

function sweepChart() {
  const data = RESULTS.sweep;
  if (!data || !data.length) return '';
  const w = 720;
  const h = 300;
  const m = { l: 54, r: 26, t: 22, b: 40 };
  const xMin = data[0].perApproach;
  const xMax = data[data.length - 1].perApproach;
  const yMax = 110;
  const X = (v) => m.l + ((v - xMin) / (xMax - xMin)) * (w - m.l - m.r);
  const Y = (v) => h - m.b - (Math.min(v, yMax) / yMax) * (h - m.t - m.b);
  const path = (key) =>
    data
      .map((d, i) => `${i ? 'L' : 'M'}${X(d.perApproach).toFixed(1)},${Y(d[key]).toFixed(1)}`)
      .join(' ');

  const gridY = [0, 25, 50, 75, 100];
  const gridX = [300, 500, 700, 900, 1000];

  const cross = crossingPoint();

  return `
  <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Mean delay against demand for three controllers">
    ${gridY
      .map(
        (v) => `<line x1="${m.l}" y1="${Y(v)}" x2="${w - m.r}" y2="${Y(v)}" stroke="rgba(255,255,255,0.08)" />
      <text x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end" fill="#8b9195" font-size="10" font-family="Plex Mono, monospace">${v}</text>`,
      )
      .join('')}
    ${gridX
      .map(
        (v) => `<text x="${X(v)}" y="${h - 12}" text-anchor="middle" fill="#8b9195" font-size="10" font-family="Plex Mono, monospace">${v}</text>`,
      )
      .join('')}
    <text x="${m.l - 40}" y="${m.t - 8}" fill="#5f6669" font-size="10" font-family="Plex Mono, monospace">delay, s</text>
    ${cross ? `<line x1="${X(cross)}" y1="${m.t}" x2="${X(cross)}" y2="${h - m.b}" stroke="rgba(255,255,255,0.22)" stroke-dasharray="3 4" />
      <text x="${X(cross) + 8}" y="${m.t + 4}" fill="#8b9195" font-size="10" font-family="Plex Mono, monospace">capacity ~${Math.round(cross)}</text>` : ''}
    <path d="${path('fixed')}" fill="none" stroke="#8b9195" stroke-width="2" />
    <path d="${path('actuated')}" fill="none" stroke="#5a6165" stroke-width="1.6" stroke-dasharray="5 4" />
    <path d="${path('adaptive')}" fill="none" stroke="#ffb02e" stroke-width="2.4" />
    ${data
      .map((d) => `<circle cx="${X(d.perApproach)}" cy="${Y(d.adaptive)}" r="2.6" fill="#ffb02e" />`)
      .join('')}
  </svg>
  <div class="chart-legend">
    <span><i style="background:#8b9195"></i>fixed</span>
    <span><i style="background:#5a6165"></i>actuated</span>
    <span><i style="background:#ffb02e"></i>adaptive</span>
    <span style="margin-left:auto">veh/h per approach</span>
  </div>`;
}

export function initResults() {
  initHero();
  initTable();
  initChecks();
  const host = document.getElementById('sweep-chart');
  if (host) host.innerHTML = sweepChart();
}
