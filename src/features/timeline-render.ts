import { h, icon, clear } from '../ui/dom';
import type { Deliverable, GateTask, Lane, Milestone, Phase, ProjectStatus, Step, TimelineData, TimelineItem } from './timeline-data';
import { DELIVERABLE_LABEL, PROJECT_STATUS_LABEL, keepAfter, lastWhen, slipOf, waitsFor } from './timeline-data';
import { Edge, Precision, Span, dayNum, endWhenOf, formatSpan, formatWhen, whenToString, parts, pointSpan, sharpness, shiftSpan, stretchSpan, todayNum, toggleEdge, windowOf } from './timeline-dates';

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
  /** A phase's start was dropped on the end of a phase or on a milestone: make it start after that. */
  onLinkAfter?: (phase: Phase, target: TimelineItem) => void;
  /** Add something to a lane: from its + button (`anchor` is the button) or by double-clicking at `day`. */
  onAdd?: (lane: Lane, day: number | null, anchor?: HTMLElement) => void;
  /** The project's name was clicked: show the project. Without it, clicking opens the project note. */
  onSelectLane?: (lane: Lane) => void;
  /** Show each timeline as a group with its own head (the All view). */
  groups?: boolean;
  /** Timelines folded to one line of markers. */
  folded?: Set<string>;
  onFold?: (timeline: string) => void;
  /** Milestones whose tasks are shown under them; `allTasks` shows every one. */
  openGates?: Set<string>;
  allTasks?: boolean;
  /** "3 tasks ▸" on a milestone was clicked: show or hide its tasks. */
  onToggleGate?: (m: Milestone) => void;
  onSelectTask?: (t: GateTask) => void;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PHASE_ROW = 38;
const MS_ROW = 30;
const TASK_ROW = 32;
const OUT_ROW = 30;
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

export type PhaseState = 'planned' | 'current' | 'done' | 'late';

/** Where a phase stands today: not started, under way, finished, or past its end with work still open. */
export function phaseState(p: Phase, today = todayNum()): PhaseState | null {
  if (p.span.kind === 'none') return null;
  const open = p.steps.length > 0 && p.stepsDone < p.steps.length;
  if (p.endsAt ? p.endReached : p.steps.length > 0 && !open) return 'done';
  if (p.span.to < today) return open || p.endsAt ? 'late' : 'done';
  return p.span.from > today ? 'planned' : 'current';
}

export const PHASE_STATE_LABEL: Record<PhaseState, string> = { planned: 'Not started', current: 'In progress', done: 'Finished', late: 'Running late' };

export function isOverdue(item: TimelineItem): boolean {
  if (item.type === 'phase') return phaseState(item) === 'late';
  return !isFinished(item) && item.span.kind !== 'none' && item.span.to < todayNum();
}

/** Done with: a milestone passed, a deliverable handed in, a phase finished. */
export function isFinished(item: TimelineItem, today = todayNum()): boolean {
  if (item.type === 'milestone') return item.reached;
  if (item.type === 'deliverable') return item.status === 'submitted' || item.status === 'accepted';
  return phaseState(item, today) === 'done';
}

/** How a deliverable stands against today: "due in 3 weeks", "4 days late". Empty once it's handed in. */
export function deliverableRel(d: Deliverable, today = todayNum()): string {
  const s = d.span;
  if (isFinished(d) || s.kind === 'none' || !s.start) return '';
  const due = s.kind === 'period' && s.end ? s.end : s.start;
  if (due.to < today) return `${amount(today - due.to)} late`;
  if (due.from > today) {
    const n = due.from - today;
    if (due.precision === 'day' && n === 1) return 'due tomorrow';
    return `due in ${due.precision === 'day' ? '' : 'about '}${amount(n)}`;
  }
  return due.precision === 'day' ? 'due today' : `due ${THIS[due.precision]}`;
}

/** How anything stands against today, in words. */
export function itemRel(item: TimelineItem, today = todayNum()): string {
  return item.type === 'milestone' ? milestoneRel(item, today) : item.type === 'deliverable' ? deliverableRel(item, today) : phaseRel(item, today);
}

/** A task in words: "Needed for Gate" or "Waiting for Gate". */
export function taskRelText(t: GateTask, data: TimelineData): string {
  const m = data.byPath.get(t.milestone);
  const name = m?.title ?? 'its milestone';
  if (t.rel === 'before') return `Needed for ${name}`;
  return t.waiting ? `Waiting for ${name}` : `After ${name}`;
}

/** "Planned", "Drafting · for Journal". */
export function deliverableText(d: Deliverable): string {
  return [DELIVERABLE_LABEL[d.status], d.kind, d.forWhom ? `for ${d.forWhom}` : ''].filter(Boolean).join(' · ');
}

/** A small icon of a sheet of paper: a deliverable. */
export function docGlyph(cls = ''): HTMLElement {
  return h('span', { class: `tl-doc${cls ? ` ${cls}` : ''}` }, h('i'), h('i'));
}

export function amount(n: number): string {
  if (n < 14) return `${n} day${n === 1 ? '' : 's'}`;
  if (n < 63) return `${Math.round(n / 7)} weeks`;
  if (n < 700) {
    const m = Math.round(n / 30.44);
    return `${m} month${m === 1 ? '' : 's'}`;
  }
  return `${Math.round(n / 365.25)} years`;
}

const THIS: Record<Precision, string> = { year: 'this year', half: 'this half-year', quarter: 'this quarter', month: 'this month', week: 'this week', day: 'today' };

/** How a milestone stands against today: "in 9 days", "12 days late", "due this month". Empty once it's reached. */
export function milestoneRel(m: Milestone, today = todayNum()): string {
  const s = m.span;
  if (m.reached || s.kind === 'none' || !s.start) return '';
  if (s.to < today) return `${amount(today - s.to)} late`;
  if (s.from > today) {
    const n = s.from - today;
    if (s.exact && n === 1) return 'tomorrow';
    return `in ${s.exact ? '' : 'about '}${amount(n)}`;
  }
  if (s.kind === 'period') return 'under way';
  return s.exact ? 'today' : `due ${THIS[s.start.precision]}`;
}

/** How a phase stands against today: "starts in 3 weeks", "ends in 9 days", "12 days late", "finished". */
export function phaseRel(p: Phase, today = todayNum()): string {
  const st = phaseState(p, today);
  const s = p.span;
  if (!st || !s.start) return '';
  const end = s.kind === 'period' && s.end ? s.end : s.start;
  if (st === 'done') return 'finished';
  if (st === 'late') return `${amount(today - s.to)} late`;
  if (st === 'planned') {
    const n = s.from - today;
    const exact = s.start.precision === 'day';
    return exact && n === 1 ? 'starts tomorrow' : `starts in ${exact ? '' : 'about '}${amount(n)}`;
  }
  const n = s.to - today;
  if (end.precision !== 'day') return `ends in about ${amount(Math.max(1, n))}`;
  return n === 0 ? 'ends today' : n === 1 ? 'ends tomorrow' : `ends in ${amount(n)}`;
}

/** The first milestone still to come (or due right now) that isn't reached yet. */
export function nextUp(ms: Milestone[], today = todayNum()): Milestone | null {
  let best: Milestone | null = null;
  for (const m of ms) {
    if (m.reached || m.span.kind === 'none' || m.span.to < today) continue;
    if (!best || m.span.from < best.span.from || (m.span.from === best.span.from && m.span.to < best.span.to)) best = m;
  }
  return best;
}

/** "2 months later", "3 weeks earlier". A slip between rough dates ("April" to "June") is told in months. */
export function slipText(days: number, rough = false): string {
  const n = Math.abs(days);
  const m = Math.max(1, Math.round(n / 30.44));
  const size = rough && n >= 21 ? `${m} month${m === 1 ? '' : 's'}` : amount(n);
  return `${size} ${days > 0 ? 'later' : 'earlier'}`;
}

/** The slip of an item in words, months for rough dates. */
export function slipWords(slip: { days: number; was: { precision: Precision }; now: { precision: Precision } }): string {
  const rough = (p: Precision) => p !== 'day' && p !== 'week';
  return slipText(slip.days, rough(slip.was.precision) || rough(slip.now.precision));
}

/** "was Mar" next to something that moved off its first date. */
export function wasLabel(item: TimelineItem): string {
  const slip = slipOf(item);
  return slip ? `was ${formatWhen(slip.was, true)}` : '';
}

/** "3 weeks ago" for something already behind us. */
export function ago(n: number): string {
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${amount(n)} ago`;
}

// ------------------------------------------------------------------ projects

export interface Health {
  /** What the plan says: done, off track (something late), at risk (slipped, out of order, behind on tasks), or on track. */
  status: ProjectStatus | null;
  reasons: string[];
  late: TimelineItem[];
  slipped: TimelineItem[];
}

/** Work out how a project is going from its milestones and phases. */
export function projectHealth(lane: Lane, today = todayNum()): Health {
  const items: TimelineItem[] = [...lane.milestones, ...lane.phases];
  if (!items.length) return { status: null, reasons: [], late: [], slipped: [] };
  const finished = (i: TimelineItem) => isFinished(i, today);
  const late = items.filter((i) => isOverdue(i));
  const slipped = items.filter((i) => !finished(i) && (slipOf(i)?.days ?? 0) > 0);
  const conflicts = lane.phases.filter((p) => p.conflict && !finished(p));
  const end = lane.end ? lane.end.to : null;
  const over = end == null ? [] : items.filter((i) => !finished(i) && i.span.kind !== 'none' && i.span.from > end);
  const next = nextUp(lane.milestones, today);
  const behind = next && next.tasksTotal > 0 && next.span.from - today <= 14 && next.tasksDone / next.tasksTotal < 0.5 ? next : null;
  const reasons: string[] = [];
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  if (late.length) reasons.push(`${n(late.length, 'item')} late`);
  if (over.length) reasons.push(`${n(over.length, 'item')} after the project's end`);
  if (slipped.length) reasons.push(`${n(slipped.length, 'item')} slipped`);
  if (conflicts.length) reasons.push(`${n(conflicts.length, 'phase')} starting too early`);
  if (behind) reasons.push(`${behind.title} is ${milestoneRel(behind, today)} with ${behind.tasksDone} of ${behind.tasksTotal} tasks done`);
  const status: ProjectStatus = items.every(finished) ? 'done' : late.length || over.length ? 'off-track' : slipped.length || conflicts.length || behind ? 'at-risk' : 'on-track';
  return { status, reasons: status === 'done' ? ['everything is reached or finished'] : reasons, late, slipped };
}

/** When a project runs: the dates in its note, filled in from its first and last item where the note has none. */
export function projectRange(lane: Lane): { from: number; to: number; own: boolean } | null {
  const dated = [...lane.milestones, ...lane.phases].filter((i) => i.span.kind !== 'none');
  const from = lane.start?.from ?? (dated.length ? Math.min(...dated.map((i) => i.span.from)) : null);
  const to = lane.end?.to ?? (dated.length ? Math.max(...dated.map((i) => i.span.to)) : null);
  if (from == null || to == null) return null;
  return { from, to: Math.max(from, to), own: !!(lane.start || lane.end) };
}

/** "Jan – Sep 2027", "Nov 2026 – Mar 2027". */
export function rangeText(r: { from: number; to: number }): string {
  const a = parts(r.from);
  const b = parts(r.to);
  if (a.y === b.y && a.m === b.m) return `${MONTH_SHORT[a.m]} ${a.y}`;
  return a.y === b.y ? `${MONTH_SHORT[a.m]} – ${MONTH_SHORT[b.m]} ${b.y}` : `${MONTH_SHORT[a.m]} ${a.y} – ${MONTH_SHORT[b.m]} ${b.y}`;
}

/** A project's status as a small pill. One worked out by Cairn (not set in the note) is dashed. */
export function statusPill(lane: Lane, health = projectHealth(lane)): HTMLElement | null {
  const st = lane.status ?? health.status;
  if (!st) return null;
  const auto = !lane.status;
  const why = health.reasons.length ? health.reasons.join(', ') : 'nothing late or slipped';
  return h('span', {
    class: `tl-status-pill is-${st}${auto ? ' is-auto' : ''}`,
    title: auto ? `Worked out from the plan: ${why}. Set it yourself in the project's details.` : `Set in the project note.${health.status && health.status !== st ? ` From the plan it looks ${PROJECT_STATUS_LABEL[health.status].toLowerCase()}: ${why}.` : ''}`,
  }, PROJECT_STATUS_LABEL[st]);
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

function itemClasses(item: TimelineItem, selected: string | null, next?: Milestone | null): string {
  const st = item.type === 'phase' ? phaseState(item) : null;
  const out = item.type === 'deliverable' ? ` is-${item.status}${item.waiting ? ' is-waiting' : ''}` : '';
  return `${item.path === selected ? ' is-selected' : ''}${item.type === 'milestone' && item.reached ? ' is-reached' : ''}${isOverdue(item) ? ' is-overdue' : ''}${st ? ` is-${st}` : ''}${next && item === next ? ' is-next' : ''}${out}`;
}

/** The tasks shown under a lane's milestones, each with the stretch it's drawn over. */
function laneTasks(lane: Lane, o: LaneOptions): { t: GateTask; from: number; to: number; guessed: boolean }[] {
  const out: { t: GateTask; from: number; to: number; guessed: boolean }[] = [];
  for (const m of lane.milestones) {
    if (!o.allTasks && !o.openGates?.has(m.path)) continue;
    const at = m.span.kind === 'none' ? null : endWhenOf(m.span);
    for (const t of [...m.needed, ...m.waiting]) {
      if (t.span.kind !== 'none') out.push({ t, from: t.span.from, to: t.span.to, guessed: false });
      // No dates of its own: show it just before (needed) or just after (waiting) its milestone.
      else if (at) out.push(t.rel === 'before' ? { t, from: at.from - 20, to: at.from, guessed: true } : { t, from: at.to + 1, to: at.to + 21, guessed: true });
    }
  }
  return out.sort((a, b) => a.from - b.from || a.t.title.localeCompare(b.t.title));
}

/** Draw one row of months with a lane per project. Returns false when there's no room yet (not visible). */
export function renderLanes(root: HTMLElement, data: TimelineData, o: LaneOptions): boolean {
  // Measure before emptying: laying out an empty timeline would scroll whatever holds it back to the top.
  const prevW = root.querySelector<HTMLElement>(':scope > .tl-body')?.clientWidth ?? 0;
  clear(root);
  root.classList.add('tl-lanes');
  root.classList.toggle('is-compact', !!o.compact);
  const axis = h('div', { class: 'tl-axis' });
  const body = h('div', { class: 'tl-body' });
  root.append(axis, body);
  const W = prevW || body.clientWidth;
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
  // Where each bar and milestone ended up, for the lines between things that wait for each other.
  const placed = new Map<string, HTMLElement>();
  const hue = new Map(data.timelines.map((t) => [t.key, t.color]));
  const drawLane = (lane: Lane): HTMLElement | null => {
    const phases = lane.phases.filter((p) => inWin(p.span));
    const ms = lane.milestones.filter((m) => inWin(m.span));
    const outs = lane.deliverables.filter((d) => inWin(d.span));
    const undated: TimelineItem[] = [...lane.phases, ...lane.milestones, ...lane.deliverables].filter((i) => i.span.kind === 'none');
    if (o.compact && !phases.length && !ms.length && !outs.length && !undated.length) return null;
    shown++;

    const laneEl = h('div', { class: 'tl-lane', dataset: { lane: lane.key, timeline: lane.timeline } });
    const color = hue.get(lane.timeline);
    if (color) laneEl.style.setProperty('--tl-hue', color);
    const selectable = !!o.onSelectLane && lane.key !== '';
    const name = selectable
      ? h('button', { class: 'tl-lane-name', type: 'button', title: 'Show this project', onclick: () => o.onSelectLane!(lane) }, lane.name)
      : lane.path
        ? h('button', { class: 'tl-lane-name', type: 'button', title: 'Open project note', onclick: (e: MouseEvent) => o.onOpen(lane.path!, e.ctrlKey || e.metaKey) }, lane.name)
        : h('span', { class: 'tl-lane-name' }, lane.name);
    const exact = lane.milestones.filter((m) => m.span.exact).length;
    const reached = lane.milestones.filter((m) => m.reached).length;
    const nOut = lane.deliverables.length;
    const range = lane.key ? projectRange(lane) : null;
    const head = h('div', { class: `tl-lane-head${o.selected === `lane:${lane.key}` ? ' is-selected' : ''}` }, name,
      lane.key ? statusPill(lane) : null,
      range ? h('span', { class: `tl-lane-range${range.own ? ' is-own' : ''}`, title: range.own ? 'The dates in the project note' : 'From its first to its last milestone or phase. Set dates in the project\'s details.' }, rangeText(range)) : null,
      h('span', { class: 'tl-lane-meta' }, `${lane.milestones.length} milestone${lane.milestones.length === 1 ? '' : 's'} · ${exact} exact${reached ? ` · ${reached} passed` : ''}${nOut ? ` · ${nOut} deliverable${nOut === 1 ? '' : 's'}` : ''}`));
    if (!o.compact && o.onAdd) {
      const add: HTMLElement = h('button', { class: 'clickable-icon tl-lane-add', type: 'button', title: `Add a milestone, phase or deliverable to ${lane.name}`, 'aria-label': `Add to ${lane.name}`, onclick: () => o.onAdd!(lane, null, add) }, icon('Plus', 14));
      head.appendChild(add);
    }
    laneEl.appendChild(head);

    const track = h('div', { class: 'tl-track' });
    laneEl.appendChild(track);
    const editable = !o.compact && !!o.onMove;
    const anchors: Anchor[] = [];
    const ends: PhaseEnd[] = [];
    const bars = new Map<string, number>();
    const edges: EdgeCtx = { o, data, x, dayAt, W, track, unit: o.win.months > 3 ? 'week' : 'day', anchors, ends };
    const next = nextUp(lane.milestones, today);

    // Phases: bars, stacked when they overlap.
    const phaseRows: number[] = [];
    for (const p of phases) {
      const x1 = Math.max(0, x(p.span.from));
      const x2 = Math.min(W, Math.max(x(p.span.to + 1), x1 + 10));
      let r = phaseRows.findIndex((end) => end <= x1 + 0.5);
      if (r < 0) r = phaseRows.push(0) - 1;
      phaseRows[r] = x2 + 2;
      const own = p.steps.filter((s) => !s.milestonePath);
      const st = phaseState(p, today);
      const rel = phaseRel(p, today);
      const was = wasLabel(p);
      const slip = slipOf(p);
      const bar = h('button', {
        class: `tl-phase${p.endsAt ? ' ends-at' : ''}${p.after.length && !p.afterCycle ? ' has-after' : ''}${p.conflict ? ' has-conflict' : ''}${itemClasses(p, o.selected)}`, type: 'button', dataset: { path: p.path, state: st ?? '' },
        title: `${p.title} · ${formatSpan(p.span)}${rel ? ` · ${rel}` : ''}${p.steps.length ? ` · ${p.stepsDone} of ${p.steps.length} steps done` : ''}${slip ? ` · ends ${slipWords(slip)} than first planned (${formatWhen(slip.was)})` : ''}`,
        style: { left: px(x1), width: px(x2 - x1), top: px(r * PHASE_ROW) },
      }, ...segments(fuzzOf(p.span, x, x1, x2)),
        h('span', { class: 'tl-phase-label' }, p.title, p.steps.length ? h('span', { class: 'tl-phase-count' }, `${p.stepsDone}/${p.steps.length}`) : null, was ? h('span', { class: `tl-was${slip!.days > 0 ? ' is-later' : ''}` }, was) : null));
      wireItem(bar, p, o, W, total, track, data);
      if (editable && x2 - x1 >= 20) addEdges(bar, bar, p, edges, p.span.from < o.win.start, p.span.to > o.win.end);
      track.appendChild(bar);
      // The phase is a tint over its months that fades out down the lane, under its milestones and tasks.
      track.insertBefore(h('span', { class: `tl-phase-tint${p.path === o.selected ? ' is-selected' : ''}`, style: { left: px(x1), width: px(x2 - x1), top: px(r * PHASE_ROW + 26) } }), track.firstChild);
      if (slip && p.path === o.selected) ghost(track, p, x, W, r * PHASE_ROW, 26);
      bars.set(p.path, r * PHASE_ROW);
      placed.set(p.path, bar);
      if (p.span.to <= o.win.end) ends.push({ p, el: bar, x: x2 });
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
    const nTasks = (m: Milestone) => m.needed.length + m.waiting.length;
    const isOpen = (m: Milestone) => !!o.allTasks || !!o.openGates?.has(m.path);
    const taskText = (m: Milestone) => {
      const n = nTasks(m);
      if (!n || m.reached) return n && isOpen(m) ? '▾' : n ? `${n} task${n === 1 ? '' : 's'} ▸` : '';
      if (!isOpen(m)) return `${n} task${n === 1 ? '' : 's'} ▸`;
      return m.needed.length ? `${m.tasksDone} of ${m.needed.length} done ▾` : '▾';
    };
    for (const m of ms) {
      const whenText = formatSpan(m.span, true);
      const tasksText = o.compact ? '' : taskText(m);
      // The next one up and the late ones say how far off they are.
      const rel = m === next || isOverdue(m) ? milestoneRel(m, today) : '';
      const was = wasLabel(m);
      const slip = slipOf(m);
      const tw = textWidth(m.title, true) + 8 + textWidth(whenText) + (rel ? 6 + textWidth(rel, true) : 0) + (was ? 6 + textWidth(was) : 0) + (tasksText ? 8 + textWidth(tasksText) : 0);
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

      const label = h('span', { class: 'tl-ms-label' }, h('b', null, m.title), h('span', { class: 'tl-ms-when' }, whenText), rel ? h('span', { class: 'tl-ms-rel' }, rel) : null, was ? h('span', { class: `tl-was${slip!.days > 0 ? ' is-later' : ''}` }, was) : null,
        tasksText ? h('span', { class: 'tl-ms-tasks', title: isOpen(m) ? 'Hide its tasks' : 'Show its tasks' }, tasksText) : null);
      const shape = isDay
        ? h('span', { class: 'tl-diamond' })
        : h('span', { class: 'tl-pill', style: { width: px(shapeW) } }, ...segments(fuzzOf(m.span, x, x1, x1 + shapeW)), inside ? label : null);
      const el = h('button', {
        class: `tl-ms ${isDay ? 'is-day' : m.span.kind === 'period' ? 'is-period' : 'is-rough'}${flipped ? ' is-flipped' : ''}${itemClasses(m, o.selected, next)}`,
        type: 'button', dataset: { path: m.path, precision: m.span.start?.precision ?? '' },
        title: `${m.title} · ${formatSpan(m.span)}${m.reached ? ' · passed' : milestoneRel(m, today) ? ` · ${milestoneRel(m, today)}` : ''}${m.tasksTotal ? ` · ${m.tasksDone} of ${m.tasksTotal} tasks done` : ''}${m.waiting.length ? ` · ${m.waiting.length} waiting for it` : ''}${slip ? ` · ${slipWords(slip)} than first planned (${formatWhen(slip.was)})` : ''}`,
        style: { left: px(occStart), top: px(phaseH + r * MS_ROW) },
      }, shape, inside ? null : label);
      if (nTasks(m) && !o.compact) el.setAttribute('aria-expanded', String(isOpen(m)));
      wireItem(el, m, o, W, total, track, data);
      if (editable && !isDay && shapeW >= 24) addEdges(el, shape, m, edges, m.span.from < o.win.start, m.span.to > o.win.end);
      track.appendChild(el);
      if (slip && m.path === o.selected) ghost(track, m, x, W, phaseH + r * MS_ROW + 2, 20);
      placed.set(m.path, shape);
      anchors.push({ m, el, x: isDay ? x(m.span.from + 0.5) : Math.min(W, x(m.span.to + 1)), top: phaseH + r * MS_ROW });
    }

    const msH = phaseH + msRows.length * MS_ROW;

    // A line down from each milestone through the lane: what's left of it is needed for it, what's right waits for it.
    for (const a of anchors) {
      if (!a.m.span.exact || a.m.span.kind !== 'point') continue;
      track.insertBefore(h('span', { class: `tl-gate-line${a.m.reached ? ' is-passed' : ''}`, style: { left: px(a.x), top: px(a.top + 20) } }), track.firstChild);
    }

    // Tasks under their milestone, while it's open (or every one with "All tasks").
    const taskRows: number[] = [];
    const sel = o.selected ? data.byPath.get(o.selected) : null;
    const focus = sel?.type === 'milestone' && lane.milestones.includes(sel) ? sel : null;
    if (!o.compact) {
      for (const { t, from, to, guessed } of laneTasks(lane, o)) {
        if (to < o.win.start || from > o.win.end) continue;
        // A chip too short for its name grows away from the milestone: a needed task ends on its day, one that waits starts on it.
        const tw = Math.min(textWidth(t.title) + 34, 200);
        let x1 = Math.max(0, x(from));
        let x2 = Math.min(W, x(to + 1));
        if (x2 - x1 < tw) {
          if (t.rel === 'before') x1 = Math.max(0, x2 - tw);
          else x2 = Math.min(W, x1 + tw);
          if (x2 - x1 < tw) {
            if (x1 <= 0) x2 = Math.min(W, tw);
            else x1 = Math.max(0, W - tw);
          }
        }
        let r = taskRows.findIndex((end) => end <= x1 - 4);
        if (r < 0) r = taskRows.push(0) - 1;
        taskRows[r] = x2;
        const m = data.byPath.get(t.milestone);
        const related = !focus || t.milestone === focus.path;
        const chip = h('button', {
          class: `tl-task${t.done ? ' is-done' : ''}${t.waiting ? ' is-waiting' : ''}${t.active ? ' is-active' : ''}${guessed ? ' is-guessed' : ''}${related ? '' : ' is-dim'}${o.selected === t.path ? ' is-selected' : ''}`,
          type: 'button', dataset: { path: t.path, gate: t.milestone },
          title: `${t.title} · ${t.rel === 'before' ? `needed for ${m?.title ?? 'its milestone'}` : t.waiting ? `waiting for ${m?.title ?? 'its milestone'}` : `after ${m?.title ?? 'its milestone'}`}${t.span.kind === 'none' ? ' · no dates yet' : ` · ${formatSpan(t.span, true)}`}${t.done ? ' · done' : ''}`,
          style: { left: px(x1), width: px(Math.max(24, x2 - x1 - 3)), top: px(msH + r * TASK_ROW) },
        }, t.waiting ? icon('Lock', 11) : t.done ? icon('Check', 11) : t.active ? h('span', { class: 'tl-task-dot' }) : null, h('span', { class: 'tl-task-title' }, t.title));
        chip.addEventListener('click', (e) => (o.onSelectTask ? o.onSelectTask(t) : o.onOpen(t.path, e.ctrlKey || e.metaKey)));
        chip.addEventListener('dblclick', (e) => o.onOpen(t.path, e.ctrlKey || e.metaKey));
        track.appendChild(chip);
      }
    }
    const taskH = msH + taskRows.length * TASK_ROW;

    // Deliverables: a sheet of paper on the day it's due, dashed while it waits for a milestone.
    const outRows: number[] = [];
    for (const d of outs) {
      const due = d.span.kind === 'period' && d.span.end ? d.span.end : d.span.start!;
      const cx = x(due.precision === 'day' ? due.from + 0.5 : (due.from + due.to + 1) / 2);
      const whenText = formatSpan({ ...d.span, kind: 'point', start: due, end: null }, true);
      const rel = deliverableRel(d, today);
      const tw = textWidth(d.title, true) + 8 + textWidth(whenText) + (rel ? 6 + textWidth(rel, true) : 0);
      let occStart = cx - 8;
      let occEnd = cx + 8 + 6 + tw;
      const flipped = occEnd > W && cx - 14 - tw >= 0;
      if (flipped) {
        occStart = cx - 14 - tw;
        occEnd = cx + 8;
      }
      let r = outRows.findIndex((end) => end <= occStart - 4);
      if (r < 0) r = outRows.push(0) - 1;
      outRows[r] = occEnd;
      const gate = d.after ? data.byPath.get(d.after) : null;
      const el = h('button', {
        class: `tl-out${flipped ? ' is-flipped' : ''}${itemClasses(d, o.selected)}`, type: 'button', dataset: { path: d.path },
        title: `${d.title} · deliverable · due ${formatSpan(d.span)} · ${deliverableText(d)}${gate ? ` · ${d.waiting ? 'waiting for' : 'after'} ${gate.title}` : ''}`,
        style: { left: px(occStart), top: px(taskH + r * OUT_ROW) },
      }, docGlyph(), h('span', { class: 'tl-ms-label' }, h('b', null, d.title), h('span', { class: 'tl-ms-when' }, whenText), rel ? h('span', { class: 'tl-ms-rel' }, rel) : null));
      wireItem(el, d, o, W, total, track, data);
      track.appendChild(el);
      placed.set(d.path, el);
    }
    const outH = taskH + outRows.length * OUT_ROW;

    // A phase that ends at a milestone: a thin line from the end of its bar down to the milestone.
    for (const p of phases) {
      const top = bars.get(p.path);
      const a = p.endsAt != null && top != null ? anchors.find((n) => n.m.path === p.endsAt) : null;
      if (!a || top == null) continue;
      track.appendChild(h('span', { class: 'tl-link-line', style: { left: px(a.x), top: px(top + 26), height: px(Math.max(0, a.top + 6 - top - 26)) } }));
    }
    track.style.height = px(Math.max(outH, phases.length || ms.length || outs.length ? 0 : 26));
    if (!phases.length && !ms.length && !outs.length) track.appendChild(h('div', { class: 'tl-track-empty' }, undated.length ? 'Nothing dated in this period yet.' : 'Nothing planned in this period.'));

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
        if ((e.target as HTMLElement).closest('.tl-ms, .tl-phase, .tl-task, .tl-out')) return;
        o.onAdd?.(lane, dayAt(e.clientX - track.getBoundingClientRect().left));
      });
    }

    if (undated.length) {
      const tray = h('div', { class: 'tl-tray' }, h('span', { class: 'tl-tray-label' }, 'No date yet'));
      for (const item of undated) {
        const chip = h('button', {
          class: `tl-chip is-${item.type}${itemClasses(item, o.selected)}`, type: 'button', draggable: !o.compact, dataset: { path: item.path },
          title: item.span.invalid ? `Couldn't read the date "${item.span.invalid}"` : o.compact ? item.title : 'Drag onto the timeline to give it a month',
        }, item.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : item.type === 'deliverable' ? docGlyph('is-small') : h('span', { class: 'tl-chip-dot' }), item.title, item.span.invalid ? icon('TriangleAlert', 12) : null);
        chip.addEventListener('click', (e) => (o.onSelect ? o.onSelect(item) : o.onOpen(item.path, e.ctrlKey || e.metaKey)));
        chip.addEventListener('dblclick', (e) => o.onOpen(item.path, e.ctrlKey || e.metaKey));
        chip.addEventListener('dragstart', (e) => e.dataTransfer?.setData('text/cairn-timeline', item.path));
        tray.appendChild(chip);
      }
      laneEl.appendChild(tray);
    }
    return laneEl;
  };

  const lanesOf = (lanes: Lane[]) => lanes.filter((l) => !o.hidden?.has(l.key) && data.lanes.includes(l));
  const groups = o.groups ? data.timelines.filter((t) => lanesOf(t.lanes).length) : [];
  if (groups.length > 1) {
    // The All view: each timeline under its own head, in its colour. A folded one is a single line of its milestones and deliverables.
    for (const tl of groups) {
      const lanes = lanesOf(tl.lanes);
      const folded = !!o.folded?.has(tl.key);
      const ms = lanes.flatMap((l) => l.milestones);
      const outsN = lanes.reduce((n, l) => n + l.deliverables.length, 0);
      const tasksAll = ms.flatMap((m) => [...m.needed, ...m.waiting]);
      const open = tasksAll.filter((t) => !t.done).length;
      const group = h('section', { class: `tl-group${folded ? ' is-folded' : ''}`, dataset: { timeline: tl.key } });
      group.style.setProperty('--tl-hue', tl.color);
      const head = h('button', { class: 'tl-group-head', type: 'button', 'aria-expanded': String(!folded), title: folded ? 'Open this timeline' : 'Fold this timeline', onclick: () => o.onFold?.(tl.key) },
        icon('ChevronDown', 14), h('span', { class: 'tl-group-dot' }), h('span', { class: 'tl-group-name' }, tl.name),
        h('span', { class: 'tl-group-meta' }, [`${lanes.length} project${lanes.length === 1 ? '' : 's'}`, `${ms.length} milestone${ms.length === 1 ? '' : 's'}`, outsN ? `${outsN} deliverable${outsN === 1 ? '' : 's'}` : '', tasksAll.length ? (open ? `${open} open task${open === 1 ? '' : 's'}` : 'all tasks done') : ''].filter(Boolean).join(' · ')));
      group.appendChild(head);
      if (folded) {
        const strip = h('div', { class: 'tl-group-strip' });
        for (const it of [...ms, ...lanes.flatMap((l) => l.deliverables)]) {
          if (!inWin(it.span)) continue;
          const at = it.type === 'milestone' && it.span.kind === 'point' && it.span.exact ? it.span.from + 0.5 : (it.span.from + it.span.to + 1) / 2;
          const mk = h('button', {
            class: `tl-marker is-${it.type}${itemClasses(it, o.selected)}`, type: 'button', dataset: { path: it.path },
            title: `${it.title} · ${it.type === 'milestone' ? 'milestone' : 'deliverable'} · ${formatSpan(it.span, true)}`, 'aria-label': `${it.title}, ${it.type}, ${formatSpan(it.span, true)}`,
            style: { left: px(x(at)) },
          }, it.type === 'milestone' ? h('span', { class: 'tl-diamond' }) : docGlyph('is-small'));
          mk.addEventListener('click', (e) => (o.onSelect ? o.onSelect(it) : o.onOpen(it.path, e.ctrlKey || e.metaKey)));
          mk.addEventListener('dblclick', (e) => o.onOpen(it.path, e.ctrlKey || e.metaKey));
          strip.appendChild(mk);
        }
        group.appendChild(strip);
        shown++;
      } else {
        for (const lane of lanes) {
          const el = drawLane(lane);
          if (el) group.appendChild(el);
        }
      }
      body.appendChild(group);
    }
  } else {
    for (const lane of lanesOf(data.lanes)) {
      const el = drawLane(lane);
      if (el) body.appendChild(el);
    }
  }
  if (!shown) body.appendChild(h('div', { class: 'pane-empty' }, 'No milestones or phases to show here yet.'));
  drawAfterLines(body, data, placed);
  return true;
}

/** Where a selected item was first planned: a faint outline, so you can see how far it moved. */
function ghost(track: HTMLElement, item: TimelineItem, x: (d: number) => number, W: number, top: number, height: number): void {
  const b = item.baseline;
  if (!b || b.kind === 'none') return;
  const end = lastWhen(b)!;
  // A phase's ghost is its first planned stretch; a milestone's is the window it was first given.
  const from = item.type === 'phase' ? b.from : end.from;
  const x1 = Math.max(0, x(from));
  const x2 = Math.min(W, Math.max(x(end.to + 1), x1 + 12));
  if (x2 <= 0 || x1 >= W) return;
  track.appendChild(h('span', { class: 'tl-ghost', style: { left: px(x1), width: px(x2 - x1), top: px(top), height: px(height) }, title: `First planned: ${formatSpan(b)}` },
    x2 - x1 >= 64 ? h('span', { class: 'tl-ghost-label' }, 'first planned') : null));
}

let arrowSeq = 0;

/** A line from the end of each thing to the start of the phase that waits for it; red when the phase starts too early. */
function drawAfterLines(body: HTMLElement, data: TimelineData, placed: Map<string, HTMLElement>): void {
  const links: { from: HTMLElement; to: HTMLElement; bad: boolean; a: string; b: string }[] = [];
  for (const p of data.phases) {
    const to = placed.get(p.path);
    if (!to || p.afterCycle) continue;
    for (const a of p.after) {
      const from = placed.get(a);
      if (from) links.push({ from, to, bad: p.conflict && p.earliestBy === a, a, b: p.path });
    }
  }
  if (!links.length) return;
  const NS = 'http://www.w3.org/2000/svg';
  const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const id = `tl-arrow-${++arrowSeq}`;
  const svg = el('svg', { class: 'tl-deps', 'aria-hidden': 'true' });
  const defs = el('defs', {});
  for (const [suffix, cls] of [['', 'tl-dep-head'], ['-bad', 'tl-dep-head is-conflict']]) {
    const marker = el('marker', { id: id + suffix, viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '7', markerHeight: '7', orient: 'auto' });
    marker.appendChild(el('path', { d: 'M0,0 L8,4 L0,8 z', class: cls }));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);
  const box = body.getBoundingClientRect();
  for (const l of links) {
    const a = l.from.getBoundingClientRect();
    const b = l.to.getBoundingClientRect();
    const x1 = a.right - box.left;
    const y1 = a.top + a.height / 2 - box.top;
    const x2 = b.left - box.left;
    const y2 = b.top + b.height / 2 - box.top;
    const dx = Math.max(18, Math.abs(x2 - x1) / 2);
    svg.appendChild(el('path', {
      d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      class: `tl-dep${l.bad ? ' is-conflict' : ''}`, 'marker-end': `url(#${id}${l.bad ? '-bad' : ''})`, 'data-from': l.a, 'data-to': l.b,
    }));
  }
  body.insertBefore(svg, body.firstChild);
}

/** Click selects, double-click opens the note, dragging moves the date. */
function wireItem(el: HTMLElement, item: TimelineItem, o: LaneOptions, W: number, totalDays: number, track: HTMLElement, data: TimelineData): void {
  let startX = 0;
  let dragging = false;
  let moved = 0;
  let tip: HTMLElement | null = null;
  const when = el.querySelector<HTMLElement>('.tl-ms-when');
  const original = when?.textContent ?? '';
  let onToggle = false;
  const toggles = (e: Event) => item.type === 'milestone' && !!o.onToggleGate && !!(e.target as HTMLElement | null)?.closest?.('.tl-ms-tasks');
  el.addEventListener('dblclick', (e) => {
    if (!toggles(e)) o.onOpen(item.path, e.ctrlKey || e.metaKey);
  });
  if (o.compact || !o.onMove) {
    el.addEventListener('click', (e) => {
      if (toggles(e) && item.type === 'milestone') return o.onToggleGate!(item);
      if (o.onSelect) o.onSelect(item);
      else o.onOpen(item.path, e.ctrlKey || e.metaKey);
    });
    return;
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    onToggle = toggles(e);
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
    const raw = shiftSpan(item.span, (moved / W) * totalDays);
    const span = item.type === 'phase' ? keepAfter(item, raw) : raw;
    const held = span !== raw;
    el.style.transform = `translateX(${held ? ((span.from - item.span.from) / totalDays) * W : moved}px)`;
    const text = formatSpan(span, true);
    if (when) when.textContent = text;
    const by = item.type === 'phase' && item.earliestBy ? data.byPath.get(item.earliestBy) : null;
    if (tip) placeTip(tip, el, e.clientX - track.getBoundingClientRect().left, held ? `${text} (can't start before ${by?.title ?? 'what it waits for'} is done)` : item.type === 'phase' && item.endsAt ? `${text} (its milestone moves too)` : text);
  });
  const finish = (e: PointerEvent, commit: boolean) => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    el.releasePointerCapture(e.pointerId);
    el.classList.remove('is-dragging');
    tip?.remove();
    tip = null;
    const delta = (moved / W) * totalDays;
    const raw = shiftSpan(item.span, delta);
    const next = item.type === 'phase' ? keepAfter(item, raw) : raw;
    const moving = dragging && commit && (next.from !== item.span.from || next.to !== item.span.to);
    // Dropped somewhere new: stay there until the timeline redraws with the saved date, instead of
    // jumping back to the old spot for a moment.
    if (!moving) {
      el.style.transform = '';
      if (when) when.textContent = original;
    }
    if (!dragging) {
      if (commit && onToggle && item.type === 'milestone') o.onToggleGate!(item);
      else if (commit && o.selected !== item.path) o.onSelect?.(item);
      return;
    }
    dragging = false;
    if (moving) o.onMove!(item, next, delta + (next.from - raw.from));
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

interface PhaseEnd {
  p: Phase;
  el: HTMLElement;
  /** Where the bar ends. */
  x: number;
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
  ends: PhaseEnd[];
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
    const by = edge === 'start' && item.type === 'phase' && item.earliestBy && !item.afterCycle ? c.data.byPath.get(item.earliestBy) : undefined;
    const title = linked
      ? `Ends at ${linked.title}. Drag to move ${linked.title}; double-click to make it rough or exact.`
      : by && item.type === 'phase' && item.startDerived
        ? `Starts right after ${by.title}. Drag to start later; double-click to make it rough or exact.`
        : `Drag to change the ${edge}. Double-click to make it rough or exact.${item.type === 'phase' ? edge === 'end' ? ' Drop it on a milestone to end there.' : ' Drop it on the end of a phase or a milestone to start after it.' : ''}`;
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
  let after: { item: TimelineItem; el: HTMLElement; x: number } | null = null;
  let tip: HTMLElement | null = null;
  const phase = item.type === 'phase' ? item : null;
  const markAfter = (t: typeof after) => {
    for (const n of c.anchors) n.el.classList.toggle('is-link-target', !!t && n.el === t.el);
    for (const n of c.ends) n.el.classList.toggle('is-link-target', !!t && n.el === t.el);
  };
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
    next = moveTo = target = after = null;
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
      text = formatSpan(next, true);
      if (edge === 'start' && phase && phase.earliest != null && !phase.afterCycle && next.kind !== 'none' && next.start!.to < phase.earliest) {
        // It can't start before what it waits for is done.
        next = stretchSpan(item.span, 'start', phase.earliest, 'day');
        text = `${formatSpan(next, true)} (can't start earlier)`;
      }
      from = next.from;
      to = next.to;
      if (edge === 'end' && item.type === 'phase' && c.o.onLink) {
        target = c.anchors.reduce<Anchor | null>((best, a) => (Math.abs(a.x - at) <= 10 && (!best || Math.abs(a.x - at) < Math.abs(best.x - at)) ? a : best), null);
        markTarget(target);
        if (target) text = `End at ${target.m.title}`;
      }
      if (edge === 'start' && phase && c.o.onLinkAfter) {
        // Drop the start on the end of another phase, or on a milestone, to start after it.
        const options = [...c.anchors.map((a) => ({ item: a.m as TimelineItem, el: a.el, x: a.x })), ...c.ends.map((n) => ({ item: n.p as TimelineItem, el: n.el, x: n.x }))]
          .filter((t) => t.item !== item && !waitsFor(c.data, t.item.path, item.path));
        after = options.reduce<typeof after>((best, t) => (Math.abs(t.x - at) <= 10 && (!best || Math.abs(t.x - at) < Math.abs(best.x - at)) ? t : best), null);
        markAfter(after);
        if (after) text = `Start after ${after.item.title}`;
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
    markAfter(null);
    if (!active) {
      // Re-rendering on the first click would swallow a double-click.
      if (commit && c.o.selected !== item.path) c.o.onSelect?.(item);
      return;
    }
    active = false;
    if (commit && target && item.type === 'phase') return c.o.onLink?.(item, target.m);
    if (commit && after && phase) return c.o.onLinkAfter?.(phase, after.item);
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

export type AgendaKind = 'milestone' | 'phase' | 'deliverable' | 'task';

export interface AgendaOptions {
  win: ViewWindow;
  selected: string | null;
  hidden?: Set<string>;
  showSteps: boolean;
  /** Which kinds to list; everything when left out. */
  kinds?: Set<AgendaKind>;
  /** Name the timeline on each row (the All view). */
  showTimeline?: boolean;
  onSelect: (item: TimelineItem) => void;
  onOpen: (path: string, newTab: boolean) => void;
  /** Lets "no date yet" rows be dragged onto a month or quarter. */
  onMove?: (item: TimelineItem, span: Span) => void;
  onSelectTask?: (t: GateTask) => void;
  /** Tick a task done, or not. */
  onTask?: (t: GateTask) => void;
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
  /** A task, listed by its own dates or, without any, by its milestone's. */
  task?: GateTask;
  lane: Lane;
}

/** The same plan as a list you read top to bottom: quarter by quarter, month by month. */
export function renderAgenda(root: HTMLElement, data: TimelineData, o: AgendaOptions): void {
  clear(root);
  root.classList.add('tl-agenda');
  const entries: Entry[] = [];
  const undated: Entry[] = [];
  const inWin = (s: Span) => s.to >= o.win.start && s.from <= o.win.end;
  const today = todayNum();
  const nexts = new Set<Milestone>();
  const want = (k: AgendaKind) => !o.kinds || o.kinds.has(k);
  const hue = new Map(data.timelines.map((t) => [t.key, t]));
  const place = (e: Entry) => {
    if (e.span.kind === 'none') undated.push(e);
    else if (inWin(e.span)) entries.push(e);
  };
  for (const lane of data.lanes) {
    if (o.hidden?.has(lane.key)) continue;
    const n = nextUp(lane.milestones, today);
    if (n) nexts.add(n);
    for (const m of lane.milestones) {
      if (want('milestone')) place({ day: m.span.from, span: m.span, item: m, lane });
      if (!want('task')) continue;
      // Tasks show in the Agenda whether their milestone is open on the timeline or not: they still need doing.
      for (const t of [...m.needed, ...m.waiting]) {
        if (t.span.kind !== 'none') place({ day: t.span.from, span: t.span, item: m, task: t, lane });
        else place({ day: m.span.kind === 'none' ? 0 : m.span.from, span: m.span, item: m, task: t, lane });
      }
    }
    if (want('deliverable')) for (const d of lane.deliverables) place({ day: d.span.from, span: d.span, item: d, lane });
    for (const p of lane.phases) {
      if (want('phase')) place({ day: p.span.from, span: p.span, item: p, lane });
      if (!o.showSteps || !want('phase')) continue;
      for (const s of p.steps) {
        if (s.milestonePath || s.span.kind === 'none' || !inWin(s.span)) continue;
        entries.push({ day: s.span.from, span: s.span, item: p, step: s, lane });
      }
    }
  }
  const rank = (s: Span) => (s.kind === 'period' ? 3 : { year: 0, half: 1, quarter: 2, month: 3, week: 4, day: 4 }[s.start!.precision]);
  // A task without dates of its own sits right under its milestone.
  const sub = (e: Entry) => (e.task && e.task.span.kind === 'none' ? 1 : 0);
  entries.sort((a, b) => a.day - b.day || rank(a.span) - rank(b.span) || (a.task ? a.item.title : '').localeCompare(b.task ? b.item.title : '') || sub(a) - sub(b) || (a.task?.title ?? a.item.title).localeCompare(b.task?.title ?? b.item.title));

  let todayShown = today < o.win.start || today > o.win.end;
  const coarse = (s: Span) => s.kind === 'point' && ['year', 'half', 'quarter'].includes(s.start!.precision);
  // Rows without a month yet can be dragged onto one.
  const draggable = (e: Entry) => !!o.onMove && !e.step && !e.task && (e.span.kind === 'none' || coarse(e.span));
  const laneCell = (lane: Lane) => {
    const tl = hue.get(lane.timeline);
    return h('span', { class: 'tl-agenda-lane', title: tl ? `${lane.name} · ${tl.name}` : lane.name }, h('span', { class: 'tl-tl-dot' }), o.showTimeline && tl ? `${tl.name} · ${lane.name}` : lane.name);
  };
  const tint = (el: HTMLElement, lane: Lane) => {
    const tl = hue.get(lane.timeline);
    if (tl) el.style.setProperty('--tl-hue', tl.color);
    return el;
  };
  const taskRow = (e: Entry, t: GateTask): HTMLElement => {
    const check = h('button', {
      class: `tl-agenda-check${t.done ? ' is-done' : ''}`, type: 'button', 'aria-pressed': String(t.done),
      'aria-label': `${t.title}: ${t.done ? 'done. Mark not done' : 'mark done'}`, title: t.done ? 'Done. Click to undo' : t.waiting ? 'Mark done (it waits for its milestone)' : 'Mark done',
      onclick: (ev: MouseEvent) => {
        ev.stopPropagation();
        o.onTask?.(t);
      },
    }, t.done ? icon('Check', 11) : null);
    const when = t.span.kind === 'none' ? 'No date of its own' : agendaWhen(t.span);
    const el = h('button', { class: `tl-agenda-row is-task${t.done ? ' is-done' : ''}${t.waiting ? ' is-waiting' : ''}${o.selected === t.path ? ' is-selected' : ''}`, type: 'button', dataset: { path: t.path } },
      h('span', { class: 'tl-agenda-glyph' }, o.onTask ? check : h('span', { class: `tl-box${t.done ? ' is-done' : ''}` })),
      h('span', { class: 'tl-agenda-title' }, t.title, h('span', { class: 'tl-agenda-sub' }, t.waiting ? icon('Lock', 11) : null, taskRelText(t, data))),
      h('span', { class: 'tl-agenda-when' }, when),
      h('span', { class: 'tl-agenda-progress' }, t.done ? 'Done' : t.active ? 'In progress' : ''),
      laneCell(e.lane));
    el.addEventListener('click', (ev) => (o.onSelectTask ? o.onSelectTask(t) : o.onOpen(t.path, ev.ctrlKey || ev.metaKey)));
    el.addEventListener('dblclick', (ev) => o.onOpen(t.path, ev.ctrlKey || ev.metaKey));
    return tint(el, e.lane);
  };
  const row = (e: Entry): HTMLElement => {
    if (e.task) return taskRow(e, e.task);
    const it = e.item;
    const rough = !e.span.exact;
    const done = e.step ? e.step.checked === true : it.type === 'milestone' && it.reached;
    const glyph = e.step ? h('span', { class: `tl-step is-inline${done ? ' is-done' : ''}` }) : it.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : it.type === 'deliverable' ? docGlyph(it.waiting ? 'is-waiting' : '') : h('span', { class: `tl-glyph${rough ? ' is-rough' : ''}${done ? ' is-reached' : ''}` });
    const progress = e.step ? '' : it.type === 'milestone' ? (it.tasksTotal ? `${it.tasksDone}/${it.tasksTotal} tasks` : '') : it.type === 'deliverable' ? DELIVERABLE_LABEL[it.status] : it.steps.length ? `${it.stepsDone}/${it.steps.length} steps` : '';
    const next = it.type === 'milestone' && nexts.has(it) ? it : null;
    // The next one up and anything late say how far off they are; so do phases under way and deliverables still to hand in.
    const st = it.type === 'phase' ? phaseState(it, today) : null;
    const rel = e.step ? '' : it.type === 'milestone' ? (next || isOverdue(it) ? milestoneRel(it, today) : '') : it.type === 'deliverable' ? deliverableRel(it, today) : st === 'current' || st === 'late' ? phaseRel(it, today) : '';
    const waits = it.type === 'phase' && !it.afterCycle ? it.after.map((a) => data.byPath.get(a)?.title).filter(Boolean) : [];
    const gate = it.type === 'deliverable' && it.after ? data.byPath.get(it.after) : null;
    const subText = e.step ? it.title : it.type === 'phase' ? (waits.length ? `Phase · after ${waits.join(', ')}` : 'Phase') : it.type === 'deliverable' ? ['Deliverable', it.kind, it.forWhom ? `for ${it.forWhom}` : '', gate ? `${it.waiting ? 'waiting for' : 'after'} ${gate.title}` : ''].filter(Boolean).join(' · ') : it.reached ? 'Milestone · passed' : null;
    const el = h('button', { class: `tl-agenda-row${e.step ? ' is-step' : ''}${e.step ? '' : itemClasses(it, o.selected, next)}`, type: 'button', dataset: { path: it.path } },
      h('span', { class: 'tl-agenda-glyph' }, glyph),
      h('span', { class: 'tl-agenda-title' }, e.step ? e.step.text : it.title, subText ? h('span', { class: 'tl-agenda-sub' }, it.type === 'deliverable' && it.waiting ? icon('Lock', 11) : null, subText) : null),
      h('span', { class: 'tl-agenda-when' }, agendaWhen(e.span), rel ? h('span', { class: 'tl-agenda-rel' }, `${next ? 'Next up · ' : ''}${rel}`) : null, !e.step && wasLabel(it) ? h('span', { class: `tl-was${slipOf(it)!.days > 0 ? ' is-later' : ''}` }, wasLabel(it)) : null),
      h('span', { class: 'tl-agenda-progress' }, progress),
      laneCell(e.lane));
    tint(el, e.lane);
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
  if (!entries.length && !undated.length) root.appendChild(h('div', { class: 'pane-empty' }, o.kinds && o.kinds.size < 4 ? 'Nothing of these kinds in this period.' : 'Nothing planned in this period yet.'));
}
