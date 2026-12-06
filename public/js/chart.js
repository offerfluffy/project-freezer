// Temperature chart: one SVG line with the alarm thresholds, door-open bands and a hover crosshair.
// Built with createElementNS + textContent only. Colors come from CSS classes (style.css).
import { DOOR_LABELS, formatTemp, formatTime } from './labels.js';

const SVG = 'http://www.w3.org/2000/svg';
const HEIGHT = 260; // includes the x-axis band, so the card never scrolls
const PAD = { top: 14, right: 12, bottom: 28, left: 46 };
// Labels sit inside the plot at the right edge: the alarm label above its line, the recovery label below.
const THRESHOLDS = [
  { value: -15, cls: 'threshold-alarm', label: 'próg alarmu', dy: -6 },
  { value: -18, cls: 'threshold-recovery', label: 'próg powrotu', dy: 14 },
];

function el(name, attrs, parent) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}

/** 1, 2 or 5 × 10ⁿ: about five clean ticks across the range. */
function niceStep(range) {
  const raw = range / 5;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * pow).find((step) => step >= raw);
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

export class TemperatureChart {
  /** @param {HTMLElement} container — an empty, position: relative element */
  constructor(container) {
    this.container = container;
    this.readings = []; // oldest first
    this.focus = null; // index of the reading under the crosshair
    this.svg = el('svg', { tabindex: 0, role: 'img', 'aria-label': 'Wykres temperatury; strzałki wybierają odczyt' }, container);
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'chart-tooltip';
    this.tooltip.hidden = true;
    container.append(this.tooltip);

    this.svg.addEventListener('pointermove', (e) => this.setFocus(this.nearestIndex(e.offsetX)));
    this.svg.addEventListener('pointerleave', () => this.setFocus(null));
    this.svg.addEventListener('blur', () => this.setFocus(null));
    this.svg.addEventListener('keydown', (e) => this.onKey(e));
    new ResizeObserver(() => this.render()).observe(container);
  }

  setReadings(readings) {
    this.readings = readings;
    if (this.focus !== null && this.focus >= readings.length) this.focus = null;
    this.render();
  }

  render() {
    const width = this.container.clientWidth;
    this.svg.replaceChildren();
    if (!width) return;
    this.svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    this.svg.setAttribute('height', HEIGHT);
    if (this.readings.length === 0) {
      el('text', { x: width / 2, y: HEIGHT / 2, class: 'chart-empty', 'text-anchor': 'middle' }, this.svg).textContent = 'Brak odczytów';
      return;
    }

    const times = this.readings.map((r) => Date.parse(r.source_time));
    const temps = this.readings.map((r) => r.temperature_c);
    const gap = median(times.slice(1).map((t, i) => t - times[i])) || 60_000;
    const [t0, t1] = times.length > 1 ? [times[0], times.at(-1)] : [times[0] - gap, times[0] + gap];

    // y range always shows both thresholds, padded and snapped to clean ticks
    const lo = Math.min(...temps, -18) - 1;
    const hi = Math.max(...temps, -15) + 1;
    const step = niceStep(hi - lo);
    const [y0, y1] = [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];

    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    this.x = (t) => PAD.left + ((t - t0) / (t1 - t0)) * plotW;
    const y = (v) => PAD.top + ((y1 - v) / (y1 - y0)) * plotH;

    // alarm zone (above -15 °C) and door-open periods: light washes behind everything
    el('rect', { x: PAD.left, y: PAD.top, width: plotW, height: y(-15) - PAD.top, class: 'alarm-zone' }, this.svg);
    this.readings.forEach((r, i) => {
      if (r.door_state !== 'OPEN') return;
      const start = this.x(times[i]);
      const end = this.x(Math.min(times[i + 1] ?? times[i] + gap, t1));
      el('rect', { x: start, y: PAD.top, width: Math.max(end - start, 2), height: plotH, class: 'door-band' }, this.svg);
    });

    // grid + y ticks (solid hairlines), x ticks, baseline
    for (let v = y0; v <= y1 + 1e-9; v += step) {
      el('line', { x1: PAD.left, x2: PAD.left + plotW, y1: y(v), y2: y(v), class: 'grid' }, this.svg);
      el('text', { x: PAD.left - 8, y: y(v), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, this.svg)
        .textContent = formatTemp(v).replace(',0', '');
    }
    const ticks = Math.max(1, Math.min(6, Math.floor(plotW / 90))); // a time label needs ~90 px
    for (let i = 0; i <= ticks; i++) {
      const t = t0 + ((t1 - t0) * i) / ticks;
      el('text', { x: this.x(t), y: HEIGHT - 8, class: 'tick', 'text-anchor': i === 0 ? 'start' : i === ticks ? 'end' : 'middle' }, this.svg)
        .textContent = formatTime(new Date(t).toISOString());
    }
    el('line', { x1: PAD.left, x2: PAD.left + plotW, y1: PAD.top + plotH, y2: PAD.top + plotH, class: 'baseline' }, this.svg);

    // thresholds: dashed (they are limits, not grid), labelled directly; drawn after the line below
    const thresholdLabels = () => {
      for (const th of THRESHOLDS) {
        el('text', { x: PAD.left + plotW - 4, y: y(th.value) + th.dy, class: 'threshold-label', 'text-anchor': 'end' }, this.svg)
          .textContent = `${th.label} ${formatTemp(th.value).replace(',0', '')}`;
      }
    };
    for (const th of THRESHOLDS) {
      el('line', { x1: PAD.left, x2: PAD.left + plotW, y1: y(th.value), y2: y(th.value), class: th.cls }, this.svg);
    }

    // the line, broken where readings are missing (gap > 2.5 × the usual interval)
    let d = '';
    times.forEach((t, i) => {
      const jump = i === 0 || t - times[i - 1] > gap * 2.5;
      d += `${jump ? 'M' : 'L'}${this.x(t).toFixed(1)},${y(temps[i]).toFixed(1)}`;
    });
    el('path', { d, class: 'temp-line' }, this.svg);

    // backfill readings get hollow markers; the latest reading an end dot
    this.readings.forEach((r, i) => {
      if (r.is_backfill) el('circle', { cx: this.x(times[i]), cy: y(temps[i]), r: 4, class: 'backfill-dot' }, this.svg);
    });
    el('circle', { cx: this.x(times.at(-1)), cy: y(temps.at(-1)), r: 4, class: 'end-dot' }, this.svg);
    thresholdLabels(); // on top of the line, with a surface-colored halo (style.css)

    if (this.focus !== null) this.drawFocus(times, temps, y, plotH);
  }

  drawFocus(times, temps, y, plotH) {
    const i = this.focus;
    const r = this.readings[i];
    const cx = this.x(times[i]);
    el('line', { x1: cx, x2: cx, y1: PAD.top, y2: PAD.top + plotH, class: 'crosshair' }, this.svg);
    el('circle', { cx, cy: y(temps[i]), r: 5, class: 'focus-dot' }, this.svg);

    const value = document.createElement('strong');
    value.textContent = formatTemp(r.temperature_c);
    const details = document.createElement('span');
    details.textContent = `${formatTime(r.source_time)} · drzwi: ${DOOR_LABELS[r.door_state].toLowerCase()}${r.is_backfill ? ' · z bufora' : ''}`;
    this.tooltip.replaceChildren(value, details);
    this.tooltip.hidden = false;
    // Right of the crosshair, or left of it when it would overflow the card (CSSOM: allowed by the CSP)
    const w = this.tooltip.offsetWidth;
    const fitsRight = cx + 12 + w <= this.container.clientWidth;
    this.tooltip.style.left = `${fitsRight ? cx + 12 : Math.max(0, cx - w - 12)}px`;
    this.tooltip.style.top = `${PAD.top}px`;
  }

  nearestIndex(px) {
    if (!this.x || this.readings.length === 0) return null;
    let best = 0;
    this.readings.forEach((r, i) => {
      if (Math.abs(this.x(Date.parse(r.source_time)) - px) < Math.abs(this.x(Date.parse(this.readings[best].source_time)) - px)) best = i;
    });
    return best;
  }

  setFocus(index) {
    if (index === this.focus) return;
    this.focus = index;
    if (index === null) this.tooltip.hidden = true;
    this.render();
  }

  onKey(e) {
    const last = this.readings.length - 1;
    if (last < 0) return;
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (e.key === 'Escape') return this.setFocus(null);
    if (!(e.key in moves)) return;
    e.preventDefault();
    const from = this.focus ?? last;
    this.setFocus(Math.min(last, Math.max(0, from + moves[e.key])));
  }
}
