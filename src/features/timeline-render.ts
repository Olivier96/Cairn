import { h, icon, clear } from '../ui/dom';
import type { Lane, Milestone, Phase, Step, TimelineData, TimelineItem } from './timeline-data';
import { Edge, Span, dayNum, endWhenOf, formatSpan, whenToString, parts, pointSpan, sharpness, shiftSpan, stretchSpan, todayNum, toggleEdge, windowOf } from './timeline-dates';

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
  /** Save a new date. `endDelta`: the whole item was dragged this many days (moves the milestone a phase ends at). */
  onMove?: (item: TimelineItem, span: Span, endDelta?: number) => void;
  /** A phase's end was dropped on a milestone: make the phase end there. */
  onLink?: (phase: Phase, milestone: Milestone) => void;
  /** Add something to a lane: from its + button (`anchor` is the button) or by double-clicking at `day`. */
  onAdd?: (lane: Lane, day: number | null, anchor?: HTMLElement) => void;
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
    if (!o.compact && o.onAdd) {
      const add: HTMLElement = h('button', { class: 'clickable-icon tl-lane-add', type: 'button', title: `Add a milestone or phase to ${lane.name}`, 'aria-label': `Add a milestone or phase to ${lane.name}`, onclick: () => o.onAdd!(lane, null, add) }, icon('Plus', 14));
      head.appendChild(add);
    }
    laneEl.appendChild(head);

    const track = h('div', { class: 'tl-track' });
    laneEl.appendChild(track);
    const editable = !o.compact && !!o.onMove;
    const anchors: Anchor[] = [];
    const bars = new Map<string, number>();
    const edges: EdgeCtx = { o, data, x, dayAt, W, track, unit: o.win.months > 3 ? 'week' : 'day', anchors };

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
        class: `tl-phase${p.endsAt ? ' ends-at' : ''}${itemClasses(p, o.selected)}`, type: 'button', dataset: { path: p.path },
        title: `${p.title} · ${formatSpan(p.span)}${p.steps.length ? ` · ${p.stepsDone} of ${p.steps.length} steps done` : ''}`,
        style: { left: px(x1), width: px(x2 - x1), top: px(r * PHASE_ROW) },
      }, ...segments(fuzzOf(p.span, x, x1, x2)),
        h('span', { class: 'tl-phase-label' }, p.title, p.steps.length ? h('span', { class: 'tl-phase-count' }, `${p.stepsDone}/${p.steps.length}`) : null));
      wireItem(bar, p, o, W, total, track);
      if (editable && x2 - x1 >= 20) addEdges(bar, bar, p, edges, p.span.from < o.win.start, p.span.to > o.win.end);
      track.appendChild(bar);
      bars.set(p.path, r * PHASE_ROW);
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
      wireItem(el, m, o, W, total, track);
      if (editable && !isDay && shapeW >= 24) addEdges(el, shape, m, edges, m.span.from < o.win.start, m.span.to > o.win.end);
      track.appendChild(el);
      anchors.push({ m, el, x: isDay ? x(m.span.from + 0.5) : Math.min(W, x(m.span.to + 1)), top: phaseH + r * MS_ROW });
    }

    // A phase that ends at a milestone: a thin line from the end of its bar down to the milestone.
    for (const p of phases) {
      const top = bars.get(p.path);
      const a = p.endsAt != null && top != null ? anchors.find((n) => n.m.path === p.endsAt) : null;
      if (!a || top == null) continue;
      track.appendChild(h('span', { class: 'tl-link-line', style: { left: px(a.x), top: px(top + 26), height: px(Math.max(0, a.top + 6 - top - 26)) } }));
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
function wireItem(el: HTMLElement, item: TimelineItem, o: LaneOptions, W: number, totalDays: number, track: HTMLElement): void {
  let startX = 0;
  let dragging = false;
  let moved = 0;
  let tip: HTMLElement | null = null;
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
      if (!when) tip = track.appendChild(h('div', { class: 'tl-drag-tip' }));
    }
    if (!dragging) return;
    el.style.transform = `translateX(${moved}px)`;
    const text = formatSpan(shiftSpan(item.span, (moved / W) * totalDays), true);
    if (when) when.textContent = text;
    if (tip) placeTip(tip, el, e.clientX - track.getBoundingClientRect().left, item.type === 'phase' && item.endsAt ? `${text} (its milestone moves too)` : text);
  });
  const finish = (e: PointerEvent, commit: boolean) => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    el.releasePointerCapture(e.pointerId);
    el.classList.remove('is-dragging');
    el.style.transform = '';
    tip?.remove();
    tip = null;
    if (when) when.textContent = original;
    if (!dragging) {
      if (commit && o.selected !== item.path) o.onSelect?.(item);
      return;
    }
    dragging = false;
    const delta = (moved / W) * totalDays;
    const next = shiftSpan(item.span, delta);
    if (commit && (next.from !== item.span.from || next.to !== item.span.to)) o.onMove!(item, next, delta);
  };
  el.addEventListener('pointerup', (e) => finish(e, true));
  el.addEventListener('pointercancel', (e) => finish(e, false));
}

// ------------------------------------------------------------------ stretching

interface Anchor {
  m: Milestone;
  el: HTMLElement;
  /** Where a phase that ends here would end. */
  x: number;
  top: number;
}

interface EdgeCtx {
  o: LaneOptions;
  data: TimelineData;
  x: (d: number) => number;
  dayAt: (px: number) => number;
  W: number;
  track: HTMLElement;
  /** What an exact end snaps to: weeks when zoomed out, days in the quarter view. */
  unit: 'day' | 'week';
  anchors: Anchor[];
}

function placeTip(tip: HTMLElement, el: HTMLElement, at: number, text: string): void {
  tip.textContent = text;
  tip.style.left = px(at);
  tip.style.top = px(el.offsetTop - 24);
}

/** Handles on both ends of a bar (`box`) that stretch it. Ends cut off by the view get none. */
function addEdges(el: HTMLElement, box: HTMLElement, item: TimelineItem, c: EdgeCtx, cutStart: boolean, cutEnd: boolean): void {
  for (const edge of ['start', 'end'] as Edge[]) {
    if (edge === 'start' ? cutStart : cutEnd) continue;
    const linked = edge === 'end' && item.type === 'phase' && item.endsAt ? c.data.byPath.get(item.endsAt) : undefined;
    const title = linked
      ? `Ends at ${linked.title}. Drag to move ${linked.title}; double-click to make it rough or exact.`
      : `Drag to change the ${edge}. Double-click to make it rough or exact.${edge === 'end' && item.type === 'phase' ? ' Drop it on a milestone to end there.' : ''}`;
    const handle = h('span', { class: `tl-edge is-${edge}${linked ? ' is-linked' : ''}`, title });
    box.appendChild(handle);
    wireEdge(handle, el, box, item, edge, linked?.type === 'milestone' ? linked : null, c);
  }
}

function wireEdge(handle: HTMLElement, el: HTMLElement, box: HTMLElement, item: TimelineItem, edge: Edge, linked: Milestone | null, c: EdgeCtx): void {
  let startX = 0;
  let active = false;
  let next: Span | null = null;
  let moveTo: Span | null = null;
  let target: Anchor | null = null;
  let tip: HTMLElement | null = null;
  const width0 = box.style.width;
  const x0 = Math.max(0, c.x(item.span.from));
  const markTarget = (a: Anchor | null) => {
    for (const n of c.anchors) n.el.classList.toggle('is-link-target', n === a);
  };
  const reset = () => {
    el.style.transform = '';
    box.style.width = width0;
  };

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    startX = e.clientX;
    active = false;
    next = moveTo = target = null;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    if (!active && Math.abs(e.clientX - startX) < 3) return;
    if (!active) {
      active = true;
      el.classList.add('is-stretching');
      tip = c.track.appendChild(h('div', { class: 'tl-drag-tip' }));
    }
    const left = c.track.getBoundingClientRect().left;
    const at = e.clientX - left;
    let from: number;
    let to: number;
    let text: string;
    if (linked && linked.span.kind !== 'none') {
      // This end is the milestone: dragging it moves the milestone.
      moveTo = shiftSpan(linked.span, c.dayAt(at) - c.dayAt(startX - left));
      from = item.span.from;
      to = endWhenOf(moveTo)!.to;
      text = `${linked.title}: ${formatSpan(moveTo, true)}`;
    } else {
      next = stretchSpan(item.span, edge, c.dayAt(at), c.unit);
      from = next.from;
      to = next.to;
      text = formatSpan(next, true);
      if (edge === 'end' && item.type === 'phase' && c.o.onLink) {
        target = c.anchors.reduce<Anchor | null>((best, a) => (Math.abs(a.x - at) <= 10 && (!best || Math.abs(a.x - at) < Math.abs(best.x - at)) ? a : best), null);
        markTarget(target);
        if (target) text = `End at ${target.m.title}`;
      }
    }
    const x1 = Math.max(0, c.x(from));
    const x2 = Math.min(c.W, Math.max(c.x(to + 1), x1 + 10));
    el.style.transform = `translateX(${x1 - x0}px)`;
    box.style.width = px(x2 - x1);
    placeTip(tip!, el, at, text);
  });
  const finish = (e: PointerEvent, commit: boolean) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    el.classList.remove('is-stretching');
    tip?.remove();
    tip = null;
    markTarget(null);
    if (!active) {
      // Re-rendering on the first click would swallow a double-click.
      if (commit && c.o.selected !== item.path) c.o.onSelect?.(item);
      return;
    }
    active = false;
    if (commit && target && item.type === 'phase') return c.o.onLink?.(item, target.m);
    if (commit && linked && moveTo && moveTo.from !== linked.span.from) return c.o.onMove!(linked, moveTo);
    if (commit && next && (next.from !== item.span.from || next.to !== item.span.to)) return c.o.onMove!(item, next);
    reset();
  };
  handle.addEventListener('pointerup', (e) => finish(e, true));
  handle.addEventListener('pointercancel', (e) => finish(e, false));
  handle.addEventListener('click', (e) => e.stopPropagation());
  handle.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (!linked) return c.o.onMove!(item, toggleEdge(item.span, edge));
    if (linked.span.kind !== 'point' || !linked.span.start) return;
    const exact = linked.span.start.precision === 'day';
    c.o.onMove!(linked, pointSpan(exact ? windowOf('month', linked.span.from) : windowOf('day', linked.span.to)));
  });
}

// ------------------------------------------------------------------ agenda

export interface AgendaOptions {
  win: ViewWindow;
  selected: string | null;
  hidden?: Set<string>;
  showSteps: boolean;
  onSelect: (item: TimelineItem) => void;
  onOpen: (path: string, newTab: boolean) => void;
  /** Lets "no date yet" rows be dragged onto a month or quarter. */
  onMove?: (item: TimelineItem, span: Span) => void;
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
  let todayShown = today < o.win.start || today > o.win.end;
  const coarse = (s: Span) => s.kind === 'point' && ['year', 'half', 'quarter'].includes(s.start!.precision);
  // Rows without a month yet can be dragged onto one.
  const draggable = (e: Entry) => !!o.onMove && !e.step && (e.span.kind === 'none' || coarse(e.span));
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
    if (draggable(e)) {
      el.draggable = true;
      el.classList.add('is-draggable');
      el.title = 'Drag onto a month to plan it';
      el.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/cairn-timeline', it.path);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
        root.classList.add('is-dropping');
      });
      el.addEventListener('dragend', () => root.classList.remove('is-dropping'));
    }
    return el;
  };
  const dropOn = (el: HTMLElement, precision: 'month' | 'quarter', day: number) => {
    if (!o.onMove) return;
    el.addEventListener('dragover', (ev) => {
      if (!ev.dataTransfer?.types.includes('text/cairn-timeline')) return;
      ev.preventDefault();
      el.classList.add('is-drop-target');
    });
    el.addEventListener('dragleave', (ev) => {
      if (!el.contains(ev.relatedTarget as Node | null)) el.classList.remove('is-drop-target');
    });
    el.addEventListener('drop', (ev) => {
      el.classList.remove('is-drop-target');
      root.classList.remove('is-dropping');
      const item = data.byPath.get(ev.dataTransfer?.getData('text/cairn-timeline') ?? '');
      if (!item) return;
      ev.preventDefault();
      o.onMove!(item, pointSpan(windowOf(precision, day)));
    });
  };
  const addRows = (into: HTMLElement, list: Entry[]) => {
    for (const e of list) {
      if (!todayShown && e.day > today) {
        into.appendChild(h('div', { class: 'tl-agenda-today' }, h('span', null, 'Today')));
        todayShown = true;
      }
      into.appendChild(row(e));
    }
  };

  // Every month of the view gets a group. Where you can plan, empty months stay as faint slots to drop onto;
  // a read-only agenda in a note leaves them out.
  root.classList.toggle('is-plannable', !!o.onMove);
  const at = (e: Entry) => Math.max(e.day, o.win.start);
  const first = parts(o.win.start);
  for (let k = 0; k < o.win.months; k++) {
    const mStart = dayNum(first.y, first.m + k, 1);
    const mEnd = dayNum(first.y, first.m + k + 1, 0);
    const { y, m } = parts(mStart);
    if (m % 3 === 0 || k === 0) {
      const qEnd = Math.min(o.win.end, windowOf('quarter', mStart).to);
      const any = entries.some((e) => at(e) >= mStart && at(e) <= qEnd);
      const head = h('div', { class: `tl-agenda-quarter${any ? '' : ' is-empty'}` }, `Q${Math.floor(m / 3) + 1} ${y}`);
      if (o.onMove) head.title = 'Drop here for "sometime this quarter"';
      dropOn(head, 'quarter', mStart);
      root.appendChild(head);
    }
    const inMonth = entries.filter((e) => at(e) >= mStart && at(e) <= mEnd);
    const rough = inMonth.filter((e) => coarse(e.span));
    if (rough.length) {
      const group = h('div', { class: 'tl-agenda-group is-rough' }, h('div', { class: 'tl-agenda-month' }, 'No month yet'));
      addRows(group, rough);
      root.appendChild(group);
    }
    const fine = inMonth.filter((e) => !coarse(e.span));
    const group = h('div', { class: `tl-agenda-group${fine.length ? '' : ' is-empty'}`, dataset: { month: whenToString(windowOf('month', mStart)) } },
      h('div', { class: 'tl-agenda-month' }, MONTH_LONG[m]));
    addRows(group, fine);
    dropOn(group, 'month', mStart);
    root.appendChild(group);
  }
  if (undated.length) {
    root.appendChild(h('div', { class: 'tl-agenda-quarter' }, 'No date yet'));
    if (o.onMove) root.appendChild(h('div', { class: 'tl-agenda-hint' }, 'Drag one onto a month or quarter above to plan it.'));
    for (const e of undated) root.appendChild(row(e));
  }
  if (!entries.length && !undated.length) root.appendChild(h('div', { class: 'pane-empty' }, 'Nothing planned in this period yet.'));
}
