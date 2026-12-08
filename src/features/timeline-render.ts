import { h, icon, clear } from '../ui/dom';
import type { Lane, Milestone, Phase, Step, TimelineData, TimelineItem } from './timeline-data';
import { Span, dayNum, formatSpan, parts, pointSpan, sharpness, shiftSpan, todayNum, windowOf } from './timeline-dates';

export interface ViewWindow {
  start: number;
  end: number;
  months: number;
}

export function makeWindow(year: number, month: number, months: number): ViewWindow {
  return { start: dayNum(year, month, 1), end: dayNum(year, month + months, 0), months };
}

export interface LaneOptions {
  win: ViewWindow;
  selected: string | null;
  /** Embedded in a note: read-only, no add buttons. */
  compact?: boolean;
  hidden?: Set<string>;
  onSelect?: (item: TimelineItem) => void;
  onOpen: (path: string, newTab: boolean) => void;
  onMove?: (item: TimelineItem, span: Span) => void;
  onAdd?: (lane: Lane, day: number | null) => void;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PHASE_ROW = 38;
const MS_ROW = 30;
const px = (n: number) => `${Math.round(n * 10) / 10}px`;

let measure: CanvasRenderingContext2D | null = null;
let measureFont = '';
function textWidth(text: string, bold = false): number {
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return text.length * 6.6;
  measure.font = `${bold ? 600 : 400} 12.5px ${measureFont || 'sans-serif'}`;
  return measure.measureText(text).width;
}

export function stage(item: TimelineItem): 'reached' | 'planned' | 'hopeful' {
  if (item.type === 'milestone' && item.reached) return 'reached';
  return item.span.exact ? 'planned' : 'hopeful';
}

export function isOverdue(item: TimelineItem): boolean {
  return item.type === 'milestone' && !item.reached && item.span.kind !== 'none' && item.span.to < todayNum();
}

/** How exact the plan is overall, 0 to 100. */
export function planSharpness(data: TimelineData, hidden?: Set<string>): { pct: number; exact: number; rough: number; undated: number } {
  const items = data.lanes.filter((l) => !hidden?.has(l.key)).flatMap((l) => [...l.milestones, ...l.phases]);
  const exact = items.filter((i) => i.span.exact).length;
  const undated = items.filter((i) => i.span.kind === 'none').length;
  const sum = items.reduce((n, i) => n + sharpness(i.span), 0);
  return { pct: items.length ? Math.round((sum / items.length) * 100) : 0, exact, rough: items.length - exact - undated, undated };
}

interface Fuzz {
  fs: number;
  fe: number;
  all: boolean;
}

/** How much of a bar is "sometime in…" at each end, in pixels. */
function fuzzOf(span: Span, x: (d: number) => number, x1: number, x2: number): Fuzz {
  if (span.kind !== 'period' || !span.start || !span.end) return { fs: 0, fe: 0, all: !span.exact };
  const width = x2 - x1;
  const firm = Math.min(10, width / 3);
  let fs = span.start.precision === 'day' ? 0 : Math.max(0, Math.min(x2, x(span.start.to + 1)) - x1);
  let fe = span.end.precision === 'day' ? 0 : Math.max(0, x2 - Math.max(x1, x(span.end.from)));
  if (fs + fe > width - firm) {
    // "Starts sometime in August, ends on the 31st": the whole bar is rough, but the exact end keeps a firm edge.
    if (fe === 0) fs = width - firm;
    else if (fs === 0) fe = width - firm;
    else return { fs: 0, fe: 0, all: true };
  }
  return { fs, fe, all: false };
}

function segments(f: Fuzz): HTMLElement[] {
  if (f.all) return [h('span', { class: 'tl-part tl-part-rough' })];
  const out: HTMLElement[] = [];
  if (f.fs > 0) out.push(h('span', { class: 'tl-part tl-part-start', style: { width: px(f.fs) } }));
  out.push(h('span', { class: `tl-part tl-part-core${f.fs > 0 ? ' open-start' : ''}${f.fe > 0 ? ' open-end' : ''}`, style: { left: px(f.fs), right: px(f.fe) } }));
  if (f.fe > 0) out.push(h('span', { class: 'tl-part tl-part-end', style: { width: px(f.fe) } }));
  return out;
}

/** Where each step sits along its phase, 0 to 1. Undated steps are spread between their dated neighbours. */
function stepFractions(p: Phase, steps: Step[]): number[] {
  const len = Math.max(1, p.span.to - p.span.from);
  const f: (number | null)[] = steps.map((s) => (s.span.kind === 'none' ? null : Math.min(1, Math.max(0, ((s.span.from + s.span.to) / 2 - p.span.from) / len))));
  let i = 0;
  while (i < f.length) {
    if (f[i] != null) {
      i++;
      continue;
    }
    let j = i;
    while (j < f.length && f[j] == null) j++;
    const a = i > 0 ? f[i - 1]! : 0;
    const b = j < f.length ? f[j]! : 1;
    for (let k = 0; k < j - i; k++) f[i + k] = a + ((b - a) * (k + 1)) / (j - i + 1);
    i = j;
  }
  return f as number[];
}

function itemClasses(item: TimelineItem, selected: string | null): string {
  return `${item.path === selected ? ' is-selected' : ''}${item.type === 'milestone' && item.reached ? ' is-reached' : ''}${isOverdue(item) ? ' is-overdue' : ''}`;
}

/** Draw one row of months with a lane per project. Returns false when there's no room yet (not visible). */
export function renderLanes(root: HTMLElement, data: TimelineData, o: LaneOptions): boolean {
  clear(root);
  root.classList.add('tl-lanes');
  root.classList.toggle('is-compact', !!o.compact);
  const axis = h('div', { class: 'tl-axis' });
  const body = h('div', { class: 'tl-body' });
  root.append(axis, body);
  const W = body.clientWidth;
  if (W < 60) return false;
  measureFont = getComputedStyle(document.body).fontFamily;
  const total = o.win.end - o.win.start + 1;
  const x = (d: number) => ((d - o.win.start) / total) * W;
  const dayAt = (xpx: number) => o.win.start + Math.min(total - 1, Math.max(0, Math.floor((xpx / W) * total)));
  const today = todayNum();

  // Axis: quarters above months, with grid lines running down through the lanes.
  const first = parts(o.win.start);
  for (let i = 0; i < o.win.months; i++) {
    const d = dayNum(first.y, first.m + i, 1);
    const { y, m } = parts(d);
    const left = px(x(d));
    if (m % 3 === 0 || i === 0) axis.appendChild(h('div', { class: 'tl-axis-quarter', style: { left } }, `Q${Math.floor(m / 3) + 1}${m < 3 || i === 0 ? ` ${y}` : ''}`));
    axis.appendChild(h('div', { class: 'tl-axis-month', style: { left } }, o.win.months <= 6 ? MONTH_LONG[m] : MONTH_SHORT[m]));
    if (i > 0) body.appendChild(h('div', { class: `tl-grid-line${m % 3 === 0 ? ' is-quarter' : ''}`, style: { left } }));
  }
  if (today >= o.win.start && today <= o.win.end) {
    const left = px(x(today + 0.5));
    body.appendChild(h('div', { class: 'tl-today-line', style: { left } }));
    axis.appendChild(h('div', { class: 'tl-today-chip', style: { left } }, 'Today'));
  }

  const inWin = (s: Span) => s.kind !== 'none' && s.to >= o.win.start && s.from <= o.win.end;
  let shown = 0;
  for (const lane of data.lanes) {
    if (o.hidden?.has(lane.key)) continue;
    const phases = lane.phases.filter((p) => inWin(p.span));
    const ms = lane.milestones.filter((m) => inWin(m.span));
    const undated: TimelineItem[] = [...lane.phases, ...lane.milestones].filter((i) => i.span.kind === 'none');
    if (o.compact && !phases.length && !ms.length && !undated.length) continue;
    shown++;

    const laneEl = h('div', { class: 'tl-lane', dataset: { lane: lane.key } });
    const name = lane.path
      ? h('button', { class: 'tl-lane-name', type: 'button', title: 'Open project note', onclick: (e: MouseEvent) => o.onOpen(lane.path!, e.ctrlKey || e.metaKey) }, lane.name)
      : h('span', { class: 'tl-lane-name' }, lane.name);
    const exact = lane.milestones.filter((m) => m.span.exact).length;
    const reached = lane.milestones.filter((m) => m.reached).length;
    const head = h('div', { class: 'tl-lane-head' }, name,
      h('span', { class: 'tl-lane-meta' }, `${lane.milestones.length} milestone${lane.milestones.length === 1 ? '' : 's'} · ${exact} exact${reached ? ` · ${reached} reached` : ''}`));
    if (!o.compact && o.onAdd) head.appendChild(h('button', { class: 'clickable-icon tl-lane-add', type: 'button', title: `Add a milestone to ${lane.name}`, 'aria-label': `Add a milestone to ${lane.name}`, onclick: () => o.onAdd!(lane, null) }, icon('Plus', 14)));
    laneEl.appendChild(head);

    const track = h('div', { class: 'tl-track' });
    laneEl.appendChild(track);

    // Phases: bars, stacked when they overlap.
    const phaseRows: number[] = [];
    for (const p of phases) {
      const x1 = Math.max(0, x(p.span.from));
      const x2 = Math.min(W, Math.max(x(p.span.to + 1), x1 + 10));
      let r = phaseRows.findIndex((end) => end <= x1 + 0.5);
      if (r < 0) r = phaseRows.push(0) - 1;
      phaseRows[r] = x2 + 2;
      const own = p.steps.filter((s) => !s.milestonePath);
      const bar = h('button', {
        class: `tl-phase${itemClasses(p, o.selected)}`, type: 'button', dataset: { path: p.path },
        title: `${p.title} · ${formatSpan(p.span)}${p.steps.length ? ` · ${p.stepsDone} of ${p.steps.length} steps done` : ''}`,
        style: { left: px(x1), width: px(x2 - x1), top: px(r * PHASE_ROW) },
      }, ...segments(fuzzOf(p.span, x, x1, x2)),
        h('span', { class: 'tl-phase-label' }, p.title, p.steps.length ? h('span', { class: 'tl-phase-count' }, `${p.stepsDone}/${p.steps.length}`) : null));
      wireItem(bar, p, o, W, total);
      track.appendChild(bar);
      const fx1 = x(p.span.from);
      const fx2 = x(p.span.to + 1);
      stepFractions(p, own).forEach((f, i) => {
        const sx = fx1 + f * (fx2 - fx1);
        if (sx < 4 || sx > W - 4) return;
        const s = own[i];
        track.appendChild(h('span', { class: `tl-step${s.checked ? ' is-done' : ''}`, title: `${s.text}${s.span.kind === 'none' ? '' : ` · ${formatSpan(s.span)}`}`, style: { left: px(sx), top: px(r * PHASE_ROW + 26) } }));
      });
    }
    const phaseH = phaseRows.length * PHASE_ROW;

    // Milestones: a diamond for an exact day, a dashed bar for "sometime in…", packed into rows so labels never collide.
    const msRows: number[] = [];
    for (const m of ms) {
      const whenText = formatSpan(m.span, true);
      const tw = textWidth(m.title, true) + 8 + textWidth(whenText);
      const isDay = m.span.kind === 'point' && m.span.exact;
      let x1: number;
      let shapeW: number;
      if (isDay) {
        shapeW = 14;
        x1 = x(m.span.from + 0.5) - 7;
      } else {
        x1 = Math.max(0, x(m.span.from));
        shapeW = Math.min(W, Math.max(x(m.span.to + 1), x1 + 14)) - x1;
      }
      const inside = !isDay && tw + 18 <= shapeW;
      let occStart = x1;
      let occEnd = inside ? x1 + shapeW : x1 + shapeW + 6 + tw;
      const flipped = !inside && occEnd > W && x1 - 6 - tw >= 0;
      if (flipped) {
        occStart = x1 - 6 - tw;
        occEnd = x1 + shapeW;
      }
      let r = msRows.findIndex((end) => end <= occStart - 4);
      if (r < 0) r = msRows.push(0) - 1;
      msRows[r] = occEnd;

      const label = h('span', { class: 'tl-ms-label' }, h('b', null, m.title), h('span', { class: 'tl-ms-when' }, whenText));
      const shape = isDay
        ? h('span', { class: 'tl-diamond' })
        : h('span', { class: 'tl-pill', style: { width: px(shapeW) } }, ...segments(fuzzOf(m.span, x, x1, x1 + shapeW)), inside ? label : null);
      const el = h('button', {
        class: `tl-ms ${isDay ? 'is-day' : m.span.kind === 'period' ? 'is-period' : 'is-rough'}${flipped ? ' is-flipped' : ''}${itemClasses(m, o.selected)}`,
        type: 'button', dataset: { path: m.path, precision: m.span.start?.precision ?? '' },
        title: `${m.title} · ${formatSpan(m.span)}${m.tasksTotal ? ` · ${m.tasksDone} of ${m.tasksTotal} tasks done` : ''}`,
        style: { left: px(occStart), top: px(phaseH + r * MS_ROW) },
      }, shape, inside ? null : label);
      wireItem(el, m, o, W, total);
      track.appendChild(el);
    }
    track.style.height = px(Math.max(phaseH + msRows.length * MS_ROW, phases.length || ms.length ? 0 : 26));
    if (!phases.length && !ms.length) track.appendChild(h('div', { class: 'tl-track-empty' }, undated.length ? 'Nothing dated in this period yet.' : 'Nothing planned in this period.'));

    if (!o.compact) {
      // Drop a "no date yet" chip on the lane to give it a month; double-click to add a milestone there.
      track.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('text/cairn-timeline')) return;
        e.preventDefault();
        track.classList.add('is-drop-target');
      });
      track.addEventListener('dragleave', () => track.classList.remove('is-drop-target'));
      track.addEventListener('drop', (e) => {
        track.classList.remove('is-drop-target');
        const item = data.byPath.get(e.dataTransfer?.getData('text/cairn-timeline') ?? '');
        if (!item || !o.onMove) return;
        e.preventDefault();
        o.onMove(item, pointSpan(windowOf('month', dayAt(e.clientX - track.getBoundingClientRect().left))));
      });
      track.addEventListener('dblclick', (e) => {
        if ((e.target as HTMLElement).closest('.tl-ms, .tl-phase')) return;
        o.onAdd?.(lane, dayAt(e.clientX - track.getBoundingClientRect().left));
      });
    }

    if (undated.length) {
      const tray = h('div', { class: 'tl-tray' }, h('span', { class: 'tl-tray-label' }, 'No date yet'));
      for (const item of undated) {
        const chip = h('button', {
          class: `tl-chip is-${item.type}${itemClasses(item, o.selected)}`, type: 'button', draggable: !o.compact, dataset: { path: item.path },
          title: item.span.invalid ? `Couldn't read the date "${item.span.invalid}"` : o.compact ? item.title : 'Drag onto the timeline to give it a month',
        }, item.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : h('span', { class: 'tl-chip-dot' }), item.title, item.span.invalid ? icon('TriangleAlert', 12) : null);
        chip.addEventListener('click', (e) => (o.onSelect ? o.onSelect(item) : o.onOpen(item.path, e.ctrlKey || e.metaKey)));
        chip.addEventListener('dblclick', (e) => o.onOpen(item.path, e.ctrlKey || e.metaKey));
        chip.addEventListener('dragstart', (e) => e.dataTransfer?.setData('text/cairn-timeline', item.path));
        tray.appendChild(chip);
      }
      laneEl.appendChild(tray);
    }
    body.appendChild(laneEl);
  }
  if (!shown) body.appendChild(h('div', { class: 'pane-empty' }, 'No milestones or phases to show here yet.'));
  return true;
}

/** Click selects, double-click opens the note, dragging moves the date. */
function wireItem(el: HTMLElement, item: TimelineItem, o: LaneOptions, W: number, totalDays: number): void {
  let startX = 0;
  let dragging = false;
  let moved = 0;
  const when = el.querySelector<HTMLElement>('.tl-ms-when');
  const original = when?.textContent ?? '';
  el.addEventListener('dblclick', (e) => o.onOpen(item.path, e.ctrlKey || e.metaKey));
  if (o.compact || !o.onMove) {
    el.addEventListener('click', (e) => (o.onSelect ? o.onSelect(item) : o.onOpen(item.path, e.ctrlKey || e.metaKey)));
    return;
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    startX = e.clientX;
    dragging = false;
    moved = 0;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    moved = e.clientX - startX;
    if (!dragging && Math.abs(moved) > 4) {
      dragging = true;
      el.classList.add('is-dragging');
    }
    if (!dragging) return;
    el.style.transform = `translateX(${moved}px)`;
    if (when) when.textContent = formatSpan(shiftSpan(item.span, (moved / W) * totalDays), true);
  });
  const finish = (e: PointerEvent, commit: boolean) => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    el.releasePointerCapture(e.pointerId);
    el.classList.remove('is-dragging');
    el.style.transform = '';
    if (when) when.textContent = original;
    if (!dragging) {
      if (commit) o.onSelect?.(item);
      return;
    }
    dragging = false;
    const next = shiftSpan(item.span, (moved / W) * totalDays);
    if (commit && (next.from !== item.span.from || next.to !== item.span.to)) o.onMove!(item, next);
  };
  el.addEventListener('pointerup', (e) => finish(e, true));
  el.addEventListener('pointercancel', (e) => finish(e, false));
}

// ------------------------------------------------------------------ agenda

export interface AgendaOptions {
  win: ViewWindow;
  selected: string | null;
  hidden?: Set<string>;
  showSteps: boolean;
  onSelect: (item: TimelineItem) => void;
  onOpen: (path: string, newTab: boolean) => void;
}

/** Short wording for a row that already sits under its quarter and month headings. */
function agendaWhen(span: Span): string {
  if (span.kind === 'none' || !span.start) return '';
  if (span.kind === 'period') return formatSpan(span, true);
  switch (span.start.precision) {
    case 'month':
      return 'Sometime this month';
    case 'quarter':
      return 'Sometime this quarter';
    case 'day':
    case 'week':
      return formatSpan(span, true);
    default:
      return `Sometime in ${formatSpan(span, true)}`;
  }
}

interface Entry {
  day: number;
  span: Span;
  item: TimelineItem;
  step?: Step;
  lane: string;
}

/** The same plan as a list you read top to bottom: quarter by quarter, month by month. */
export function renderAgenda(root: HTMLElement, data: TimelineData, o: AgendaOptions): void {
  clear(root);
  root.classList.add('tl-agenda');
  const entries: Entry[] = [];
  const undated: Entry[] = [];
  const inWin = (s: Span) => s.to >= o.win.start && s.from <= o.win.end;
  for (const lane of data.lanes) {
    if (o.hidden?.has(lane.key)) continue;
    for (const m of lane.milestones) {
      if (m.span.kind === 'none') undated.push({ day: 0, span: m.span, item: m, lane: lane.name });
      else if (inWin(m.span)) entries.push({ day: m.span.from, span: m.span, item: m, lane: lane.name });
    }
    for (const p of lane.phases) {
      if (p.span.kind === 'none') undated.push({ day: 0, span: p.span, item: p, lane: lane.name });
      else if (inWin(p.span)) entries.push({ day: p.span.from, span: p.span, item: p, lane: lane.name });
      if (!o.showSteps) continue;
      for (const s of p.steps) {
        if (s.milestonePath || s.span.kind === 'none' || !inWin(s.span)) continue;
        entries.push({ day: s.span.from, span: s.span, item: p, step: s, lane: lane.name });
      }
    }
  }
  const rank = (s: Span) => (s.kind === 'period' ? 3 : { year: 0, half: 1, quarter: 2, month: 3, week: 4, day: 4 }[s.start!.precision]);
  entries.sort((a, b) => a.day - b.day || rank(a.span) - rank(b.span) || a.item.title.localeCompare(b.item.title));

  const today = todayNum();
  let quarter = '';
  let month = '';
  let todayShown = today < o.win.start || today > o.win.end;
  const row = (e: Entry): HTMLElement => {
    const it = e.item;
    const rough = !e.span.exact;
    const done = e.step ? e.step.checked === true : it.type === 'milestone' && it.reached;
    const glyph = e.step ? h('span', { class: `tl-step is-inline${done ? ' is-done' : ''}` }) : it.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : h('span', { class: `tl-glyph${rough ? ' is-rough' : ''}${done ? ' is-reached' : ''}` });
    const progress = e.step ? '' : it.type === 'milestone' ? (it.tasksTotal ? `${it.tasksDone}/${it.tasksTotal} tasks` : '') : it.steps.length ? `${it.stepsDone}/${it.steps.length} steps` : '';
    const el = h('button', { class: `tl-agenda-row${e.step ? ' is-step' : ''}${e.step ? '' : itemClasses(it, o.selected)}`, type: 'button', dataset: { path: it.path } },
      h('span', { class: 'tl-agenda-glyph' }, glyph),
      h('span', { class: 'tl-agenda-title' }, e.step ? e.step.text : it.title, e.step ? h('span', { class: 'tl-agenda-sub' }, it.title) : it.type === 'phase' ? h('span', { class: 'tl-agenda-sub' }, 'Phase') : null),
      h('span', { class: 'tl-agenda-when' }, agendaWhen(e.span)),
      h('span', { class: 'tl-agenda-progress' }, progress),
      h('span', { class: 'tl-agenda-lane' }, e.lane));
    el.addEventListener('click', () => o.onSelect(it));
    el.addEventListener('dblclick', (ev) => o.onOpen(it.path, ev.ctrlKey || ev.metaKey));
    return el;
  };
  for (const e of entries) {
    const day = Math.max(e.day, o.win.start);
    const { y, m } = parts(day);
    if (!todayShown && e.day > today) {
      root.appendChild(h('div', { class: 'tl-agenda-today' }, h('span', null, 'Today')));
      todayShown = true;
    }
    const q = `Q${Math.floor(m / 3) + 1} ${y}`;
    if (q !== quarter) {
      root.appendChild(h('div', { class: 'tl-agenda-quarter' }, q));
      quarter = q;
      month = '';
    }
    const coarse = e.span.kind === 'point' && ['year', 'half', 'quarter'].includes(e.span.start!.precision);
    const mLabel = coarse ? 'Sometime this quarter or later' : MONTH_LONG[m];
    if (mLabel !== month) {
      root.appendChild(h('div', { class: 'tl-agenda-month' }, coarse ? 'No month yet' : mLabel));
      month = mLabel;
    }
    root.appendChild(row(e));
  }
  if (undated.length) {
    root.appendChild(h('div', { class: 'tl-agenda-quarter' }, 'No date yet'));
    for (const e of undated) root.appendChild(row(e));
  }
  if (!entries.length && !undated.length) root.appendChild(h('div', { class: 'pane-empty' }, 'Nothing planned in this period yet.'));
}
