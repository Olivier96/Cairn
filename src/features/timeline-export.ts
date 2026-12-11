import { app } from '../app';
import { h } from '../ui/dom';
import { Modal, notice } from '../ui/modal';
import { printElement } from './export';
import type { Lane, TimelineData, TimelineItem } from './timeline-data';
import { DELIVERABLE_LABEL, PROJECT_STATUS_LABEL, slipOf } from './timeline-data';
import { Span, dayNum, formatSpan, parts, todayNum } from './timeline-dates';
import { PHASE_STATE_LABEL, ViewWindow, isOverdue, itemRel, milestoneRel, nextUp, phaseRel, phaseState, projectHealth, projectRange, rangeText, slipWords, wasLabel } from './timeline-render';

/*
 * A picture of the timeline for status meetings: the lanes view drawn as a plain SVG in
 * light colours, whatever the app theme. It becomes a PNG (drawn onto a canvas) or a PDF
 * (printed, with a short status table per project). Nothing here leaves the machine.
 */

export interface ExportSpec {
  win: ViewWindow;
  /** Projects to leave out (lane keys), as in the view. */
  hidden: Set<string>;
  title: string;
}

export interface Picture {
  svg: string;
  width: number;
  height: number;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WIDTH = 1400;
const MARGIN = 36;
const HEAD = 32;
const PHASE_ROW = 38;
const MS_ROW = 30;
const OUT_ROW = 26;
const AXIS = 46;

// ------------------------------------------------------------------ colours and text

interface Palette {
  text: string; muted: string; faint: string; border: string; borderStrong: string; bg: string; fill: string;
  accent: string; accentStrong: string; onAccent: string; danger: string; warning: string; success: string;
}

let ctx2d: CanvasRenderingContext2D | null = null;
function canvasCtx(): CanvasRenderingContext2D | null {
  ctx2d ??= document.createElement('canvas').getContext('2d');
  return ctx2d;
}

/** Any CSS colour as [r, g, b]. */
function rgb(css: string): [number, number, number] {
  const c = canvasCtx();
  if (!c) return [63, 184, 168];
  c.fillStyle = '#000';
  c.fillStyle = css;
  const v = String(c.fillStyle);
  if (v.startsWith('#')) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
  const m = v.match(/[\d.]+/g) ?? ['0', '0', '0'];
  return [Number(m[0]), Number(m[1]), Number(m[2])];
}

/** `t` parts of colour a to 1 - t of colour b, like CSS color-mix. */
function mix(a: string, t: number, b: string): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, '0')).join('')}`;
}

function palette(): Palette {
  const accent = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#3fb8a8';
  const a = mix(accent, 1, '#000');
  return {
    text: '#1d1e21', muted: '#55595f', faint: '#8a8e95', border: '#dfe1e4', borderStrong: '#cfd2d7', bg: '#ffffff', fill: '#eceef0',
    accent: a, accentStrong: mix(a, 0.8, '#000'), onAccent: '#ffffff', danger: '#d64545', warning: '#c98314', success: '#2f9a56',
  };
}

let FONT = 'sans-serif';
function textWidth(text: string, size = 12.5, weight = 400): number {
  const c = canvasCtx();
  if (!c) return text.length * size * 0.55;
  c.font = `${weight} ${size}px ${FONT}`;
  return c.measureText(text).width;
}

/** Shorten text with "…" until it fits. */
function fit(text: string, max: number, size = 12.5, weight = 400): string {
  if (textWidth(text, size, weight) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(`${text.slice(0, mid).trimEnd()}…`, size, weight) <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo ? `${text.slice(0, lo).trimEnd()}…` : '';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => String(Math.round(v * 10) / 10);

interface Run {
  text: string;
  size?: number;
  weight?: number;
  fill?: string;
  strike?: boolean;
  /** Space before this run. */
  gap?: number;
}

/** A line of text made of runs, starting at x (or ending there, for anchor "end"). */
function text(x: number, y: number, runs: Run[], fill: string, anchor: 'start' | 'end' | 'middle' = 'start'): string {
  const spans = runs.filter((r) => r.text).map((r) => {
    const a = [`font-size="${r.size ?? 12.5}"`];
    if (r.weight && r.weight !== 400) a.push(`font-weight="${r.weight}"`);
    if (r.fill) a.push(`fill="${r.fill}"`);
    if (r.strike) a.push('text-decoration="line-through"');
    if (r.gap) a.push(`dx="${n(r.gap)}"`);
    return `<tspan ${a.join(' ')}>${esc(r.text)}</tspan>`;
  });
  return spans.length ? `<text x="${n(x)}" y="${n(y)}" fill="${fill}" text-anchor="${anchor}">${spans.join('')}</text>` : '';
}

const runsWidth = (runs: Run[]) => runs.reduce((w, r) => w + (r.text ? (r.gap ?? 0) + textWidth(r.text, r.size ?? 12.5, r.weight ?? 400) : 0), 0);

/** A rectangle with its own corner radius on each side (for bars whose ends are rough). */
function box(x: number, y: number, w: number, hgt: number, rl: number, rr: number): string {
  rl = Math.min(rl, w / 2, hgt / 2);
  rr = Math.min(rr, w / 2, hgt / 2);
  return `M${n(x + rl)},${n(y)} H${n(x + w - rr)} Q${n(x + w)},${n(y)} ${n(x + w)},${n(y + rr)} V${n(y + hgt - rr)} Q${n(x + w)},${n(y + hgt)} ${n(x + w - rr)},${n(y + hgt)} H${n(x + rl)} Q${n(x)},${n(y + hgt)} ${n(x)},${n(y + hgt - rl)} V${n(y + rl)} Q${n(x)},${n(y)} ${n(x + rl)},${n(y)} Z`;
}

// ------------------------------------------------------------------ drawing

interface Ctx {
  p: Palette;
  win: ViewWindow;
  x: (d: number) => number;
  x0: number;
  x1: number;
  today: number;
  /** Gradients for the soft ends of rough bars, by colour. */
  fades: Map<string, string>;
}

interface Placed {
  x1: number;
  x2: number;
  y: number;
}

interface LaneDrawing {
  height: number;
  body: string;
  placed: Map<string, Placed>;
}

function fade(c: Ctx, color: string, dir: 'in' | 'out'): string {
  const key = `${color}-${dir}`;
  let id = c.fades.get(key);
  if (!id) {
    id = `tlx-fade${c.fades.size}`;
    c.fades.set(key, id);
  }
  return id;
}

function fadeDefs(c: Ctx): string {
  return [...c.fades].map(([key, id]) => {
    const [color, dir] = key.split('-');
    const [a, b] = dir === 'in' ? [0, 1] : [1, 0];
    return `<linearGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${a}"/><stop offset="1" stop-color="${color}" stop-opacity="${b}"/></linearGradient>`;
  }).join('');
}

/** How many pixels at each end of a bar are "sometime in…". Same rules as the app. */
function fuzz(span: Span, c: Ctx, x1: number, x2: number): { fs: number; fe: number; all: boolean } {
  if (span.kind !== 'period' || !span.start || !span.end) return { fs: 0, fe: 0, all: !span.exact };
  const width = x2 - x1;
  const firm = Math.min(10, width / 3);
  let fs = span.start.precision === 'day' ? 0 : Math.max(0, Math.min(x2, c.x(span.start.to + 1)) - x1);
  let fe = span.end.precision === 'day' ? 0 : Math.max(0, x2 - Math.max(x1, c.x(span.end.from)));
  if (fs + fe > width - firm) {
    if (fe === 0) fs = width - firm;
    else if (fs === 0) fe = width - firm;
    else return { fs: 0, fe: 0, all: true };
  }
  return { fs, fe, all: false };
}

/** A bar (phase) or pill (milestone): solid where the date is exact, dashed and fading where it's rough. */
function shape(c: Ctx, span: Span, x1: number, x2: number, y: number, hgt: number, r: number, fill: string, line: string, width = 1): string {
  const f = fuzz(span, c, x1, x2);
  const w = x2 - x1;
  if (f.all) return `<path d="${box(x1, y, w, hgt, r, r)}" fill="${fill}" fill-opacity="0.5" stroke="${line}" stroke-width="${width}" stroke-dasharray="4 3"/>`;
  let out = '';
  if (f.fs > 0) out += `<path d="${box(x1, y, f.fs + r, hgt, r, 0)}" fill="url(#${fade(c, fill, 'in')})" stroke="${line}" stroke-width="1" stroke-dasharray="4 3"/>`;
  if (f.fe > 0) out += `<path d="${box(x2 - f.fe - r, y, f.fe + r, hgt, 0, r)}" fill="url(#${fade(c, fill, 'out')})" stroke="${line}" stroke-width="1" stroke-dasharray="4 3"/>`;
  // The firm middle: filled, with no edge where it runs on into a rough end.
  const cx = x1 + f.fs;
  const cw = w - f.fs - f.fe;
  if (!f.fs && !f.fe) return `${out}<path d="${box(cx, y, cw, hgt, r, r)}" fill="${fill}" stroke="${line}" stroke-width="${width}"/>`;
  out += `<path d="${box(cx, y, cw, hgt, f.fs ? 0 : r, f.fe ? 0 : r)}" fill="${fill}"/>`;
  const rr = Math.min(r, cw / 2, hgt / 2);
  const edge = f.fs && f.fe
    ? `M${n(cx)},${n(y)} H${n(cx + cw)} M${n(cx)},${n(y + hgt)} H${n(cx + cw)}`
    : f.fs
      ? `M${n(cx)},${n(y)} H${n(cx + cw - rr)} Q${n(cx + cw)},${n(y)} ${n(cx + cw)},${n(y + rr)} V${n(y + hgt - rr)} Q${n(cx + cw)},${n(y + hgt)} ${n(cx + cw - rr)},${n(y + hgt)} H${n(cx)}`
      : `M${n(cx + cw)},${n(y)} H${n(cx + rr)} Q${n(cx)},${n(y)} ${n(cx)},${n(y + rr)} V${n(y + hgt - rr)} Q${n(cx)},${n(y + hgt)} ${n(cx + rr)},${n(y + hgt)} H${n(cx + cw)}`;
  return `${out}<path d="${edge}" fill="none" stroke="${line}" stroke-width="${width}"/>`;
}

function diamond(cx: number, cy: number, fill: string, line: string, dashed = false): string {
  const s = 7.5;
  return `<path d="M${n(cx)},${n(cy - s)} L${n(cx + s)},${n(cy)} L${n(cx)},${n(cy + s)} L${n(cx - s)},${n(cy)} Z" fill="${fill}" stroke="${line}" stroke-width="2" stroke-linejoin="round"${dashed ? ' stroke-dasharray="3 2"' : ''}/>`;
}

/** A project's status as a small pill. Dashed when Cairn worked it out rather than the note saying so. */
function statusBadge(c: Ctx, lane: Lane, x: number, y: number): { svg: string; width: number } {
  const health = projectHealth(lane, c.today);
  const st = lane.status ?? health.status;
  if (!st) return { svg: '', width: 0 };
  const color = st === 'on-track' ? c.p.success : st === 'at-risk' ? c.p.warning : st === 'off-track' ? c.p.danger : c.p.accentStrong;
  const label = PROJECT_STATUS_LABEL[st];
  const w = 8 + 6 + 5 + textWidth(label, 11.5, 600) + 8;
  const auto = !lane.status;
  return {
    width: w,
    svg: `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="19" rx="9.5" fill="${auto ? c.p.bg : mix(color, 0.12, c.p.bg)}" stroke="${mix(color, 0.6, c.p.bg)}"${auto ? ' stroke-dasharray="3 2"' : ''}/>` +
      `<circle cx="${n(x + 11)}" cy="${n(y + 9.5)}" r="3" fill="${color}"/>` +
      text(x + 19, y + 13.5, [{ text: label, size: 11.5, weight: 600 }], color),
  };
}

function drawLane(c: Ctx, lane: Lane): LaneDrawing {
  const { p, x } = c;
  const W = c.x1;
  const inWin = (s: Span) => s.kind !== 'none' && s.to >= c.win.start && s.from <= c.win.end;
  const phases = lane.phases.filter((ph) => inWin(ph.span));
  const ms = lane.milestones.filter((m) => inWin(m.span));
  const outs = lane.deliverables.filter((d) => inWin(d.span));
  const undated: TimelineItem[] = [...lane.phases, ...lane.milestones, ...lane.deliverables].filter((i) => i.span.kind === 'none');
  const placed = new Map<string, Placed>();
  const out: string[] = [];

  // Head: name, status, dates, counts.
  let hx = c.x0;
  out.push(text(hx, 19, [{ text: lane.name, size: 15, weight: 700 }], p.text));
  hx += textWidth(lane.name, 15, 700) + 12;
  if (lane.key) {
    const badge = statusBadge(c, lane, hx, 5);
    out.push(badge.svg);
    if (badge.width) hx += badge.width + 10;
  }
  const range = lane.key ? projectRange(lane) : null;
  if (range) {
    out.push(text(hx, 19, [{ text: rangeText(range), size: 12 }], range.own ? p.muted : p.faint));
    hx += textWidth(rangeText(range), 12) + 10;
  }
  const reached = lane.milestones.filter((m) => m.reached).length;
  out.push(text(hx, 19, [{ text: `${lane.milestones.length} milestone${lane.milestones.length === 1 ? '' : 's'}${reached ? ` · ${reached} passed` : ''}${lane.deliverables.length ? ` · ${lane.deliverables.length} deliverable${lane.deliverables.length === 1 ? '' : 's'}` : ''}`, size: 12 }], p.faint));

  // Phases: bars, stacked when they overlap.
  const next = nextUp(lane.milestones, c.today);
  const rows: number[] = [];
  const bars = new Map<string, number>();
  for (const ph of phases) {
    const x1 = Math.max(c.x0, x(ph.span.from));
    const x2 = Math.min(W, Math.max(x(ph.span.to + 1), x1 + 10));
    let r = rows.findIndex((end) => end <= x1 + 0.5);
    if (r < 0) r = rows.push(0) - 1;
    rows[r] = x2 + 2;
    const top = HEAD + r * PHASE_ROW;
    const st = phaseState(ph, c.today);
    const late = isOverdue(ph);
    const fill = st === 'done' ? mix(p.accent, 0.24, p.fill) : p.fill;
    const line = late ? p.danger : st === 'current' ? p.accent : st === 'done' ? mix(p.accent, 0.5, p.borderStrong) : p.borderStrong;
    out.push(shape(c, ph.span, x1, x2, top, 26, 6, fill, line, st === 'current' ? 1.5 : 1));
    if (ph.conflict) out.push(`<line x1="${n(x1 + 1)}" y1="${n(top + 2)}" x2="${n(x1 + 1)}" y2="${n(top + 24)}" stroke="${p.danger}" stroke-width="2"/>`);
    // The label: title, steps done, and where it was first planned to end, as much as fits.
    const own = ph.steps.filter((s) => !s.milestonePath);
    const slip = slipOf(ph);
    const titleRun: Run = { text: ph.title, weight: st === 'current' ? 600 : 400 };
    const count: Run = { text: ph.steps.length ? `${ph.stepsDone}/${ph.steps.length}` : '', fill: p.muted, gap: 8 };
    const was: Run = { text: wasLabel(ph), size: 11.5, fill: slip && slip.days > 0 ? p.warning : p.faint, strike: true, gap: 8 };
    const room = x2 - x1 - 20;
    let label = [titleRun, count, was];
    if (runsWidth(label) > room) label = [titleRun, count];
    if (runsWidth(label) > room) label = [titleRun];
    if (runsWidth(label) > room) label = [{ ...titleRun, text: fit(ph.title, room, 12.5, titleRun.weight) }];
    if (room > 16) out.push(text(x1 + 10, top + 17.5, label, st === 'done' ? p.muted : p.text));
    // Steps: dots along the bar.
    const fx1 = x(ph.span.from);
    const fx2 = x(ph.span.to + 1);
    const len = Math.max(1, ph.span.to - ph.span.from);
    const fr: (number | null)[] = own.map((s) => (s.span.kind === 'none' ? null : Math.min(1, Math.max(0, ((s.span.from + s.span.to) / 2 - ph.span.from) / len))));
    for (let i = 0; i < fr.length; i++) {
      if (fr[i] != null) continue;
      let j = i;
      while (j < fr.length && fr[j] == null) j++;
      const a = i > 0 ? fr[i - 1]! : 0;
      const b = j < fr.length ? fr[j]! : 1;
      for (let k = i; k < j; k++) fr[k] = a + ((b - a) * (k - i + 1)) / (j - i + 1);
      i = j;
    }
    fr.forEach((f, i) => {
      const sx = fx1 + (f ?? 0) * (fx2 - fx1);
      if (sx < c.x0 + 4 || sx > W - 4) return;
      const done = own[i].checked;
      out.push(`<circle cx="${n(sx)}" cy="${n(top + 26)}" r="3.5" fill="${done ? p.accent : p.bg}" stroke="${done ? p.accent : p.muted}" stroke-width="2"/>`);
    });
    bars.set(ph.path, top);
    placed.set(ph.path, { x1, x2, y: top + 13 });
  }
  const phaseH = rows.length * PHASE_ROW;

  // Milestones: a diamond for an exact day, a pill for "sometime in…", packed into rows so labels never collide.
  const msRows: number[] = [];
  const anchors = new Map<string, { x: number; top: number }>();
  for (const m of ms) {
    const overdue = isOverdue(m);
    const rel = m === next || overdue ? milestoneRel(m, c.today) : '';
    const slip = slipOf(m);
    const color = m.reached ? p.accent : overdue ? p.danger : m === next ? p.accent : p.muted;
    const runs: Run[] = [
      { text: m.title, weight: 600 },
      { text: formatSpan(m.span, true), fill: overdue ? p.danger : p.muted, gap: 8 },
      { text: rel, weight: 600, fill: overdue ? p.danger : p.accentStrong, gap: 6 },
      { text: wasLabel(m), size: 11.5, fill: slip && slip.days > 0 ? p.warning : p.faint, strike: true, gap: 6 },
    ];
    const tw = runsWidth(runs);
    const isDay = m.span.kind === 'point' && m.span.exact;
    let x1: number;
    let shapeW: number;
    if (isDay) {
      shapeW = 14;
      x1 = x(m.span.from + 0.5) - 7;
    } else {
      x1 = Math.max(c.x0, x(m.span.from));
      shapeW = Math.min(W, Math.max(x(m.span.to + 1), x1 + 14)) - x1;
    }
    const inside = !isDay && tw + 18 <= shapeW;
    let occStart = x1;
    let occEnd = inside ? x1 + shapeW : x1 + shapeW + 6 + tw;
    const flipped = !inside && occEnd > W && x1 - 6 - tw >= c.x0;
    if (flipped) {
      occStart = x1 - 6 - tw;
      occEnd = x1 + shapeW;
    }
    let r = msRows.findIndex((end) => end <= occStart - 4);
    if (r < 0) r = msRows.push(0) - 1;
    msRows[r] = occEnd;
    const top = HEAD + phaseH + r * MS_ROW;
    if (isDay) out.push(diamond(x1 + 7, top + 12, m.reached ? p.accent : p.bg, m.reached ? p.accent : overdue ? p.danger : m === next ? p.accent : p.text));
    else out.push(shape(c, m.span, x1, x1 + shapeW, top + 2, 20, 10, mix(color, m.reached ? 0.32 : 0.16, p.bg), color));
    const lx = inside ? x1 + 9 : flipped ? occStart : x1 + shapeW + 6;
    let label = runs;
    // Squeezed against the right edge with no room to flip: keep the name, drop the rest.
    if (!inside && !flipped && lx + tw > W) label = [{ ...runs[0], text: fit(m.title, Math.max(0, W - lx), 12.5, 600) }];
    out.push(text(lx, top + 16.5, label, m.reached ? p.muted : p.text));
    placed.set(m.path, { x1, x2: x1 + shapeW, y: top + 12 });
    anchors.set(m.path, { x: isDay ? x(m.span.from + 0.5) : Math.min(W, x(m.span.to + 1)), top });
  }

  // Deliverables: a sheet of paper on the day it's due, dashed while it waits for a milestone.
  const msH = phaseH + msRows.length * MS_ROW;
  const outRows: number[] = [];
  for (const d of outs) {
    const due = d.span.kind === 'period' && d.span.end ? d.span.end : d.span.start!;
    const cx = x(due.precision === 'day' ? due.from + 0.5 : (due.from + due.to + 1) / 2);
    const runs: Run[] = [
      { text: d.title, weight: 600 },
      { text: formatSpan({ ...d.span, kind: 'point', start: due, end: null }, true), fill: p.muted, gap: 8 },
      { text: DELIVERABLE_LABEL[d.status], size: 11.5, fill: d.status === 'accepted' ? p.accentStrong : p.faint, gap: 8 },
    ];
    const tw = runsWidth(runs);
    let occStart = cx - 6;
    let occEnd = cx + 12 + tw;
    const flipped = occEnd > W && cx - 12 - tw >= c.x0;
    if (flipped) {
      occStart = cx - 12 - tw;
      occEnd = cx + 6;
    }
    let r = outRows.findIndex((end) => end <= occStart - 4);
    if (r < 0) r = outRows.push(0) - 1;
    outRows[r] = occEnd;
    const top = HEAD + msH + r * OUT_ROW;
    const done = d.status === 'accepted';
    const stroke = d.waiting ? p.muted : done ? p.accent : p.text;
    out.push(`<path d="M${n(cx - 5)} ${n(top + 4)}h7l3 3v11h-10z" fill="${done ? mix(p.accent, 0.3, p.bg) : p.bg}" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round"${d.waiting ? ' stroke-dasharray="2 2"' : ''}/>`);
    out.push(text(flipped ? occStart : cx + 10, top + 15.5, runs, d.status === 'accepted' ? p.muted : p.text));
    placed.set(d.path, { x1: cx - 5, x2: cx + 5, y: top + 11 });
  }

  // A phase that ends at a milestone: a dotted line down from the end of its bar.
  for (const ph of phases) {
    const top = bars.get(ph.path);
    const a = ph.endsAt ? anchors.get(ph.endsAt) : null;
    if (top == null || !a) continue;
    out.unshift(`<line x1="${n(a.x)}" y1="${n(top + 26)}" x2="${n(a.x)}" y2="${n(a.top + 6)}" stroke="${p.accent}" stroke-width="1.5" stroke-dasharray="1.5 3" stroke-linecap="round"/>`);
  }

  let height = HEAD + Math.max(msH + outRows.length * OUT_ROW, phases.length || ms.length || outs.length ? 0 : 26);
  if (!phases.length && !ms.length && !outs.length) out.push(text(c.x0, HEAD + 16, [{ text: undated.length ? 'Nothing dated in this period yet.' : 'Nothing planned in this period.', size: 12 }], p.faint));
  if (undated.length) {
    const lead = 'No date yet: ';
    const names = fit(undated.map((i) => i.title).join(', '), c.x1 - c.x0 - textWidth(lead, 12, 600), 12);
    out.push(text(c.x0, height + 18, [{ text: lead, size: 12, weight: 600 }, { text: names, size: 12 }], p.faint));
    height += 26;
  }
  return { height, body: out.join(''), placed };
}

/** Lines from the end of each thing to the start of the phase that waits for it; red and dashed when it starts too early. */
function drawAfter(c: Ctx, data: TimelineData, placed: Map<string, Placed>): string {
  let out = '';
  for (const ph of data.phases) {
    const to = placed.get(ph.path);
    if (!to || ph.afterCycle) continue;
    for (const a of ph.after) {
      const from = placed.get(a);
      if (!from) continue;
      const bad = ph.conflict && ph.earliestBy === a;
      const dx = Math.max(18, Math.abs(to.x1 - from.x2) / 2);
      out += `<path d="M${n(from.x2)},${n(from.y)} C${n(from.x2 + dx)},${n(from.y)} ${n(to.x1 - dx)},${n(to.y)} ${n(to.x1)},${n(to.y)}" fill="none" stroke="${bad ? c.p.danger : c.p.muted}" stroke-width="1.5" stroke-opacity="${bad ? 1 : 0.75}"${bad ? ' stroke-dasharray="4 3"' : ''} marker-end="url(#${bad ? 'tlx-arrow-bad' : 'tlx-arrow'})"/>`;
    }
  }
  return out;
}

function header(c: Ctx, spec: ExportSpec, lanes: Lane[]): { svg: string; height: number } {
  const { p } = c;
  const t = parts(c.today);
  const asOf = `As of ${t.d} ${MONTH_LONG[t.m]} ${t.y}`;
  const sub = `${rangeText({ from: c.win.start, to: c.win.end })} · ${lanes.length} project${lanes.length === 1 ? '' : 's'}`;
  const title = fit(spec.title || 'Timeline', c.x1 - c.x0 - textWidth(asOf, 12.5) - 24, 22, 700);
  return {
    height: 62,
    svg: text(c.x0, MARGIN + 18, [{ text: title, size: 22, weight: 700 }], p.text) +
      text(c.x0, MARGIN + 40, [{ text: sub, size: 13 }], p.muted) +
      text(c.x1, MARGIN + 18, [{ text: asOf, size: 12.5 }], p.muted, 'end'),
  };
}

/** What the marks mean, for whoever sees only the picture. */
function legend(c: Ctx, y: number): { svg: string; height: number } {
  const { p } = c;
  const items: [string, (x: number, cy: number) => string, number][] = [
    ['Milestone on a set day', (x, cy) => diamond(x + 7, cy, p.bg, p.text), 14],
    ['Sometime in…', (x, cy) => `<rect x="${n(x)}" y="${n(cy - 7)}" width="28" height="14" rx="7" fill="${mix(p.muted, 0.16, p.bg)}" fill-opacity="0.5" stroke="${p.muted}" stroke-dasharray="4 3"/>`, 28],
    ['Passed', (x, cy) => diamond(x + 7, cy, p.accent, p.accent), 14],
    ['Late', (x, cy) => diamond(x + 7, cy, p.bg, p.danger), 14],
    ['Phase', (x, cy) => `<rect x="${n(x)}" y="${n(cy - 7)}" width="30" height="14" rx="4" fill="${p.fill}" stroke="${p.borderStrong}"/>`, 30],
    ['In progress', (x, cy) => `<rect x="${n(x)}" y="${n(cy - 7)}" width="30" height="14" rx="4" fill="${p.fill}" stroke="${p.accent}" stroke-width="1.5"/>`, 30],
    ['Steps', (x, cy) => `<circle cx="${n(x + 5)}" cy="${n(cy)}" r="3.5" fill="${p.accent}" stroke="${p.accent}" stroke-width="2"/><circle cx="${n(x + 17)}" cy="${n(cy)}" r="3.5" fill="${p.bg}" stroke="${p.muted}" stroke-width="2"/>`, 22],
    ['Deliverable', (x, cy) => `<path d="M${n(x)} ${n(cy - 7)}h7l3 3v11h-10z" fill="${p.bg}" stroke="${p.text}" stroke-width="1.4" stroke-linejoin="round"/>`, 10],
    ['Waits for', (x, cy) => `<path d="M${n(x)},${n(cy)} H${n(x + 22)}" stroke="${p.muted}" stroke-width="1.5" marker-end="url(#tlx-arrow)"/>`, 24],
    ['First planned date', (x, cy) => text(x, cy + 4, [{ text: 'was Mar', size: 11.5, strike: true }], p.warning), textWidth('was Mar', 11.5)],
    ['Status worked out by Cairn', (x, cy) => `<rect x="${n(x)}" y="${n(cy - 8)}" width="26" height="16" rx="8" fill="${p.bg}" stroke="${p.muted}" stroke-dasharray="3 2"/>`, 26],
  ];
  let x = c.x0;
  let row = 0;
  let out = '';
  for (const [label, glyph, gw] of items) {
    const w = gw + 6 + textWidth(label, 11.5) + 20;
    if (x + w > c.x1 && x > c.x0) {
      x = c.x0;
      row++;
    }
    const cy = y + 10 + row * 22;
    out += glyph(x, cy) + text(x + gw + 6, cy + 4, [{ text: label, size: 11.5 }], p.muted);
    x += w;
  }
  return { svg: out, height: (row + 1) * 22 };
}

/**
 * Draw the timeline as one or more pictures. With `pageHeight`, lanes are split over
 * several pictures no taller than that (each with its own months along the top), for printing.
 */
export function timelinePictures(data: TimelineData, spec: ExportSpec, pageHeight = Infinity): Picture[] {
  FONT = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const p = palette();
  const x0 = MARGIN;
  const x1 = WIDTH - MARGIN;
  const total = spec.win.end - spec.win.start + 1;
  const c: Ctx = { p, win: spec.win, x: (d) => x0 + ((d - spec.win.start) / total) * (x1 - x0), x0, x1, today: todayNum(), fades: new Map() };
  const lanes = data.lanes.filter((l) => !spec.hidden.has(l.key));
  const drawn = lanes.map((l) => drawLane(c, l));
  const head = header(c, spec, lanes);
  const GAP = 22;

  // Split into pages: the first has the title, the last the legend.
  const legendH = legend(c, 0).height + 18;
  const pages: number[][] = [[]];
  let used = MARGIN + head.height + AXIS + 12;
  drawn.forEach((d, i) => {
    const cur = pages[pages.length - 1];
    if (cur.length && used + d.height + GAP > pageHeight) {
      pages.push([]);
      used = MARGIN + AXIS + 12;
    }
    pages[pages.length - 1].push(i);
    used += d.height + GAP;
  });
  if (used + legendH + MARGIN > pageHeight && pages[pages.length - 1].length > 1) {
    // The legend doesn't fit under the last lane: move that lane to a page of its own.
    const last = pages[pages.length - 1].pop()!;
    pages.push([last]);
  }

  return pages.map((idx, pi) => {
    const out: string[] = [];
    let y = MARGIN;
    if (pi === 0) {
      out.push(head.svg);
      y += head.height;
    }
    const axisTop = y;
    const bodyTop = axisTop + AXIS;
    let ly = bodyTop + 12;
    const placed = new Map<string, Placed>();
    const lanesSvg: string[] = [];
    idx.forEach((i, k) => {
      const d = drawn[i];
      if (k > 0) lanesSvg.push(`<line x1="${n(x0)}" y1="${n(ly - GAP / 2 - 1)}" x2="${n(x1)}" y2="${n(ly - GAP / 2 - 1)}" stroke="${p.border}"/>`);
      lanesSvg.push(`<g transform="translate(0 ${n(ly)})">${d.body}</g>`);
      for (const [path, pl] of d.placed) placed.set(path, { ...pl, y: pl.y + ly });
      ly += d.height + GAP;
    });
    if (!idx.length) {
      lanesSvg.push(text(x0, ly + 16, [{ text: 'No projects to show.', size: 13 }], p.faint));
      ly += 40;
    }
    const bodyBottom = ly - GAP + 8;

    // Months along the top, with grid lines down through the lanes.
    const first = parts(spec.win.start);
    const grid: string[] = [];
    for (let i = 0; i < spec.win.months; i++) {
      const d = dayNum(first.y, first.m + i, 1);
      const { y: yr, m } = parts(d);
      const gx = c.x(d);
      if (m % 3 === 0 || i === 0) grid.push(text(gx + 6, axisTop + 17, [{ text: `Q${Math.floor(m / 3) + 1}${m < 3 || i === 0 ? ` ${yr}` : ''}`, size: 12, weight: 600 }], p.text));
      grid.push(text(gx + 6, axisTop + 37, [{ text: spec.win.months <= 6 ? MONTH_LONG[m] : MONTH_SHORT[m], size: 12 }], p.muted));
      if (i > 0) grid.push(`<line x1="${n(gx)}" y1="${n(axisTop)}" x2="${n(gx)}" y2="${n(bodyBottom)}" stroke="${m % 3 === 0 ? p.borderStrong : p.border}"${m % 3 === 0 ? '' : ' stroke-opacity="0.7"'}/>`);
    }
    grid.push(`<line x1="${n(x0)}" y1="${n(bodyTop)}" x2="${n(x1)}" y2="${n(bodyTop)}" stroke="${p.border}"/>`);
    let today = '';
    if (c.today >= spec.win.start && c.today <= spec.win.end) {
      const tx = c.x(c.today + 0.5);
      const tw = textWidth('Today', 11, 600) + 14;
      today = `<line x1="${n(tx)}" y1="${n(bodyTop)}" x2="${n(tx)}" y2="${n(bodyBottom)}" stroke="${p.accent}" stroke-width="2" stroke-opacity="0.6"/>` +
        `<rect x="${n(tx - tw / 2)}" y="${n(axisTop + 26)}" width="${n(tw)}" height="16" rx="8" fill="${p.accent}"/>` +
        text(tx, axisTop + 38, [{ text: 'Today', size: 11, weight: 600 }], p.onAccent, 'middle');
    }
    out.push(...grid, ...lanesSvg, drawAfter(c, data, placed), today);
    let height = bodyBottom;
    if (pi === pages.length - 1) {
      const lg = legend(c, bodyBottom + 18);
      out.push(lg.svg);
      height = bodyBottom + 18 + lg.height;
    }
    height += MARGIN - 8;
    const defs = `<defs>${fadeDefs(c)}` +
      `<marker id="tlx-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="${p.muted}"/></marker>` +
      `<marker id="tlx-arrow-bad" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="${p.danger}"/></marker></defs>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${Math.ceil(height)}" viewBox="0 0 ${WIDTH} ${Math.ceil(height)}" font-family="${esc(FONT)}">` +
      `<title>${esc(spec.title || 'Timeline')}</title>${defs}<rect width="100%" height="100%" fill="${p.bg}"/>${out.join('')}</svg>`;
    return { svg, width: WIDTH, height: Math.ceil(height) };
  });
}

// ------------------------------------------------------------------ PNG

/** Draw the picture onto a canvas, `scale` times as sharp, and encode it as PNG. */
export async function pictureToPng(pic: Picture, scale = 2): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([pic.svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(pic.width * scale);
    canvas.height = Math.round(pic.height * scale);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('No canvas');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Couldn\'t make the image');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Hand a file to the user: a save dialog in the desktop app, a download in a browser. */
async function saveFile(data: Uint8Array, name: string, ext: 'png' | 'svg', type: string): Promise<string | null> {
  const native = window.cairnNative;
  if (native?.saveAs) return native.saveAs({ name, ext, title: 'Export timeline' }, data);
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type }));
  const a = h('a', { href: url, download: `${name}.${ext}`, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return `${name}.${ext}`;
}

// ------------------------------------------------------------------ PDF

const PAGE_MM: Record<'A4' | 'Letter' | 'Legal', [number, number]> = { A4: [210, 297], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
const PRINT_MARGIN_MM = 12;

/** A short status table: one row per project, for the meeting. */
function summaryTable(lanes: Lane[], today: number): HTMLElement {
  const rows = lanes.map((lane) => {
    const health = projectHealth(lane, today);
    const st = lane.status ?? health.status;
    const range = lane.key ? projectRange(lane) : null;
    const reached = lane.milestones.filter((m) => m.reached).length;
    const current = lane.phases.filter((p) => phaseState(p, today) === 'current');
    const next = nextUp(lane.milestones, today);
    const attention: string[] = [
      ...health.late.map((i) => `${i.title}: ${itemRel(i, today)}`),
      ...health.slipped.filter((i) => !health.late.includes(i)).map((i) => {
        const s = slipOf(i)!;
        return `${i.title}: ${slipWords(s)} than first planned (${wasLabel(i)})`;
      }),
      ...health.reasons.filter((r) => / is .* with \d+ of \d+ tasks done$/.test(r)),
    ];
    return h('tr', null,
      h('td', { class: 'tl-sum-name' }, lane.name),
      h('td', null, st && lane.key ? h('span', { class: `tl-sum-status is-${st}${lane.status ? '' : ' is-auto'}` }, PROJECT_STATUS_LABEL[st]) : '–'),
      h('td', null, range ? rangeText(range) : '–'),
      h('td', null,
        h('div', null, `${reached} of ${lane.milestones.length} milestone${lane.milestones.length === 1 ? '' : 's'} passed`),
        current.length ? h('div', { class: 'tl-sum-sub' }, `${PHASE_STATE_LABEL.current}: ${current.map((p) => p.title).join(', ')}`) : null),
      h('td', null, next ? h('div', null, h('b', null, next.title), h('div', { class: 'tl-sum-sub' }, `${formatSpan(next.span, true)} · ${milestoneRel(next, today)}${next.tasksTotal ? ` · ${next.tasksDone} of ${next.tasksTotal} tasks done` : ''}`)) : '–'),
      h('td', null, attention.length ? h('ul', null, ...attention.map((a) => h('li', null, a))) : h('span', { class: 'tl-sum-ok' }, 'Nothing late or slipped')));
  });
  return h('table', { class: 'tl-sum' },
    h('thead', null, h('tr', null, ...['Project', 'Status', 'When', 'Progress', 'Next up', 'Needs attention'].map((t) => h('th', null, t)))),
    h('tbody', null, ...rows));
}

export interface PdfSpec extends ExportSpec {
  pageSize: 'A4' | 'Letter' | 'Legal';
  landscape: boolean;
  summary: boolean;
}

export async function exportTimelinePdf(data: TimelineData, spec: PdfSpec): Promise<void> {
  const [pw, ph] = PAGE_MM[spec.pageSize];
  const [w, hgt] = spec.landscape ? [ph, pw] : [pw, ph];
  // How tall a picture can be (in its own pixels) and still fit on a page at full width.
  const pageHeight = Math.floor((WIDTH * (hgt - PRINT_MARGIN_MM * 2 - 4)) / (w - PRINT_MARGIN_MM * 2));
  const pics = timelinePictures(data, spec, pageHeight);
  const root = h('div', { class: 'tl-print' });
  for (const pic of pics) {
    const page = h('div', { class: 'tl-print-page' });
    page.innerHTML = pic.svg;
    root.append(page);
  }
  if (spec.summary) {
    const lanes = data.lanes.filter((l) => !spec.hidden.has(l.key) && (l.key || l.milestones.length || l.phases.length || l.deliverables.length));
    root.append(h('section', { class: 'tl-print-summary' }, h('h2', null, 'Where each project stands'), summaryTable(lanes, todayNum())));
  }
  await printElement(root, { name: fileName(spec.title), pageSize: spec.pageSize, landscape: spec.landscape, margin: `${PRINT_MARGIN_MM}mm` });
}

function fileName(title: string): string {
  const t = parts(todayNum());
  const date = `${t.y}-${String(t.m + 1).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`;
  return `${(title || 'Timeline').replace(/[\\/:*?"<>|#^[\]]/g, '').trim() || 'Timeline'} ${date}`;
}

export async function exportTimelinePng(data: TimelineData, spec: ExportSpec & { toVault: boolean }): Promise<string | null> {
  const [pic] = timelinePictures(data, spec);
  const png = await pictureToPng(pic);
  const name = fileName(spec.title);
  if (spec.toVault) {
    // Into the vault, where the attachments go, so it can be embedded in a meeting note.
    const file = await app.notes.saveAttachment(png, `${name}.png`, '');
    notice(`Saved ${file.path}. Embed it in a note with ${app.notes.linkTo(file, '', true)}`, 6000);
    return file.path;
  }
  const saved = await saveFile(png, name, 'png', 'image/png');
  if (saved) notice(window.cairnNative?.saveAs ? `Saved ${saved}` : `Downloaded ${saved}`);
  return saved;
}

// ------------------------------------------------------------------ the dialog

interface Remembered {
  format: 'pdf' | 'png';
  pageSize: PdfSpec['pageSize'];
  landscape: boolean;
  summary: boolean;
  toVault: boolean;
}

let last: Remembered = { format: 'pdf', pageSize: 'A4', landscape: true, summary: true, toVault: false };
/** A title typed over a suggested one, so the PDF and then the PNG for the same meeting get the same name. */
const titles = new Map<string, string>();

export class TimelineExportModal extends Modal {
  constructor(private data: TimelineData, private spec: ExportSpec, format?: 'pdf' | 'png') {
    super('Export timeline', 'export-modal tl-export-modal');
    const o: Remembered = { ...last, format: format ?? last.format };
    const lanes = data.lanes.filter((l) => !spec.hidden.has(l.key));
    const row = (label: string, control: HTMLElement) => h('label', { class: 'export-row' }, h('span', null, label), control);
    const title = h('input', { type: 'text', class: 'text-input', value: titles.get(spec.title) ?? spec.title, 'aria-label': 'Title' }) as HTMLInputElement;
    const fmt = h('select', { class: 'dropdown tl-export-format', 'aria-label': 'Format' },
      h('option', { value: 'pdf', selected: o.format === 'pdf' }, 'PDF (for printing or sending)'),
      h('option', { value: 'png', selected: o.format === 'png' }, 'PNG image (for slides and notes)')) as HTMLSelectElement;
    const size = h('select', { class: 'dropdown' }, ...(['A4', 'Letter', 'Legal'] as const).map((s) => h('option', { value: s, selected: o.pageSize === s }, s))) as HTMLSelectElement;
    const orient = h('select', { class: 'dropdown' }, h('option', { value: 'landscape', selected: o.landscape }, 'Landscape'), h('option', { value: 'portrait', selected: !o.landscape }, 'Portrait')) as HTMLSelectElement;
    const summary = h('input', { type: 'checkbox', checked: o.summary }) as HTMLInputElement;
    const where = h('select', { class: 'dropdown tl-export-where', 'aria-label': 'Save to' },
      h('option', { value: 'file', selected: !o.toVault }, window.cairnNative?.saveAs ? 'Choose where to save' : 'Downloads folder'),
      h('option', { value: 'vault', selected: o.toVault }, 'Into this vault')) as HTMLSelectElement;
    const pdfRows = h('div', null, row('Page size', size), row('Orientation', orient), row('Add a status table per project', summary));
    const pngRows = h('div', null, row('Save to', where));
    const hint = h('p', { class: 'setting-desc' });
    const sync = () => {
      const pdf = fmt.value === 'pdf';
      pdfRows.hidden = !pdf;
      pngRows.hidden = pdf;
      hint.textContent = pdf
        ? window.cairnNative ? 'You\'ll choose where to save the PDF next.' : 'Your browser\'s print dialog opens next. Choose "Save as PDF" as the destination.'
        : where.value === 'vault' ? 'Saved where attachments go, ready to embed in a meeting note.' : 'A sharp image at twice screen size.';
    };
    fmt.addEventListener('change', sync);
    where.addEventListener('change', sync);
    sync();
    this.content.append(
      h('p', { class: 'tl-export-what' }, `${rangeText({ from: spec.win.start, to: spec.win.end })} · ${lanes.length} project${lanes.length === 1 ? '' : 's'}. What the timeline shows now: move it or filter projects first to change this.`),
      row('Title', title),
      row('Format', fmt),
      pdfRows,
      pngRows,
      hint,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'),
        h('button', { class: 'btn mod-cta', type: 'button', onclick: () => {
          last = { format: fmt.value as Remembered['format'], pageSize: size.value as PdfSpec['pageSize'], landscape: orient.value === 'landscape', summary: summary.checked, toVault: where.value === 'vault' };
          const s = { ...this.spec, title: title.value.trim() || 'Timeline' };
          if (s.title !== this.spec.title) titles.set(this.spec.title, s.title);
          else titles.delete(this.spec.title);
          this.close();
          const run = last.format === 'pdf'
            ? exportTimelinePdf(this.data, { ...s, pageSize: last.pageSize, landscape: last.landscape, summary: last.summary })
            : exportTimelinePng(this.data, { ...s, toVault: last.toVault });
          void run.catch((e) => notice(`Couldn't export: ${e instanceof Error ? e.message : e}`, 6000));
        } }, 'Export')),
    );
  }

  onOpen(): void {
    (this.content.querySelector('input[type=text]') as HTMLInputElement | null)?.select();
  }
}

