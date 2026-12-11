import { app } from '../app';
import { debounce } from '../core/events';
import { registerCodeBlock } from '../core/extensions';
import { h, icon, clear } from '../ui/dom';
import { Menu, showMenu, MenuEntry } from '../ui/menu';
import { confirm, Modal, notice } from '../ui/modal';
import { Leaf, View, ViewState } from '../ui/workspace';
import { QuickAddModal } from './tasks-view';
import { addDoneWhen, addStep, collectTimeline, createItem, Deliverable, DELIVERABLE_LABEL, DELIVERABLE_STEPS, DeliverableStatus, gateTask, GateTask, keepAfter, Lane, limitOf, linkPhaseEnd, Milestone, moveItem, Phase, PROJECT_STATUS_LABEL, ProjectStatus, pushPhase, recordBaselines, setAfter, setBaseline, setDeliverableAfter, setDeliverableStatus, setProjectDates, setProjectStatus, setReached, setTaskGate, settleAfter, setTimelineColor, slipOf, Timeline, TIMELINE_PALETTE, timelineByKey, TimelineData, TimelineItem, toggleStep, unlinkPhaseEnd, waitsFor, createTimeline, madeInCairn, removeEmptyTimeline, timelineNameProblem } from './timeline-data';
import { NO_SPAN, Precision, Span, When, dayNum, formatSpan, formatWhen, parseSpanText, parseWhen, parts, periodSpan, pointSpan, shiftSpan, spanToString, splitLeadingDate, todayNum, whenToString, windowOf, withPrecision } from './timeline-dates';
import { AgendaKind, deliverableRel, docGlyph, isOverdue, itemRel, makeWindow, milestoneRel, nextUp, PHASE_STATE_LABEL, phaseRel, phaseState, planSharpness, projectHealth, projectRange, rangeText, renderAgenda, renderLanes, slipWords, stage, statusPill, taskRelText, ViewWindow } from './timeline-render';
import { renderFeed } from './timeline-feed';
import { TimelineExportModal } from './timeline-export';
import { timelineHistory } from './timeline-undo';
import { tasks } from './tasks';
import './timeline.css';

type Mode = 'lanes' | 'agenda' | 'feed';
type NewKind = 'milestone' | 'phase' | 'deliverable';
interface NewInit { type: NewKind; project: string; phasePath: string; when: string; timeline: string | null; afterPath: string }
const KINDS: [AgendaKind, string][] = [['milestone', 'Milestones'], ['phase', 'Phases'], ['deliverable', 'Deliverables'], ['task', 'Tasks']];
const KIND_NAME: Record<NewKind, string> = { milestone: 'milestone', phase: 'phase', deliverable: 'deliverable' };

/** The task numbers the timeline shows, to tell whether a change in the tasks needs a redraw. */
function taskSignature(d: TimelineData): string {
  return d.tasks.map((t) => `${t.path}>${t.milestone}:${t.rel}:${t.status}:${t.done ? 1 : 0}:${t.due ?? ''}:${t.scheduled ?? ''}:${t.title}`).join('|');
}

/** Only what belongs to one timeline. Everything else is still there to look things up by path. */
export function scopeTo(data: TimelineData, tl: Timeline | null): TimelineData {
  if (!tl) return data;
  const lanes = data.lanes.filter((l) => l.timeline === tl.key);
  return { ...data, lanes, milestones: lanes.flatMap((l) => l.milestones), phases: lanes.flatMap((l) => l.phases), deliverables: lanes.flatMap((l) => l.deliverables), tasks: data.tasks.filter((t) => t.timeline === tl.key) };
}

/** How far Shift+arrow moves something, in steps of its own exactness: a week of days, a quarter of months… */
const BIG_STEP: Record<Precision, number> = { day: 7, week: 4, month: 3, quarter: 2, half: 2, year: 1 };
const MONTHS_IN: Record<Precision, number> = { day: 0, week: 0, month: 1, quarter: 3, half: 6, year: 12 };
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Open the year that has something coming up: this year if it does, else the year of the next dated item. */
function defaultYear(data: TimelineData): number {
  const today = todayNum();
  const y = parts(today).y;
  const dated = [...data.milestones, ...data.phases].filter((i) => i.span.kind !== 'none');
  if (dated.some((i) => i.span.to >= today && i.span.from <= dayNum(y, 11, 31))) return y;
  const next = dated.filter((i) => i.span.from > today).sort((a, b) => a.span.from - b.span.from)[0];
  return next ? parts(next.span.from).y : y;
}

function rangeLabel(win: ViewWindow): string {
  const a = parts(win.start);
  const b = parts(win.end);
  if (win.months === 12 && a.m === 0) return String(a.y);
  if (win.months === 3 && a.m % 3 === 0) return `Q${a.m / 3 + 1} ${a.y}`;
  return a.y === b.y ? `${MONTH_SHORT[a.m]} – ${MONTH_SHORT[b.m]} ${a.y}` : `${MONTH_SHORT[a.m]} ${a.y} – ${MONTH_SHORT[b.m]} ${b.y}`;
}

function openNote(path: string, newTab = true): void {
  const existing = app.workspace.allLeaves().find((l) => l.view?.file?.path === path);
  if (existing) app.workspace.setActiveLeaf(existing, true);
  else void app.workspace.openFile(path, { newTab });
}

function seg<T extends string>(options: [T, string][], current: T, pick: (v: T) => void, label: string): HTMLElement {
  const el = h('div', { class: 'tl-switch', role: 'group', 'aria-label': label });
  for (const [value, text] of options) {
    el.appendChild(h('button', { type: 'button', class: value === current ? 'is-active' : '', 'aria-pressed': String(value === current), onclick: () => pick(value) }, text));
  }
  return el;
}

/** Inputs for one date at a chosen level of detail. */
/** `anchor`: when the precision changes, keep the start of the window (a period's From), its end (To) or its middle. */
function whenEditor(w: When, choosePrecision: boolean, onChange: (w: When) => void, anchor: 'start' | 'end' | 'mid' = 'mid'): HTMLElement {
  const wrap = h('div', { class: 'tl-when-editor' });
  const { y, m } = parts(w.from);
  const mid = anchor === 'start' ? w.from : anchor === 'end' ? w.to : Math.floor((w.from + w.to) / 2);
  if (choosePrecision) {
    const options: [Precision, string][] = [['year', 'Year'], ['half', 'Half-year'], ['quarter', 'Quarter'], ['month', 'Month'], ['week', 'Week'], ['day', 'Day']];
    const sel = h('select', { class: 'dropdown', 'aria-label': 'How exact' }, ...options.map(([v, t]) => h('option', { value: v, selected: v === w.precision }, t)));
    sel.addEventListener('change', () => onChange(windowOf(sel.value as Precision, mid)));
    wrap.appendChild(sel);
  }
  const yearInput = () => {
    const input = h('input', { type: 'number', class: 'text-input tl-year', value: String(y), min: '1900', max: '2200', 'aria-label': 'Year' });
    return input;
  };
  const native = (type: string, value: string) => {
    const input = h('input', { type, class: 'text-input', value });
    input.addEventListener('change', () => {
      const next = parseWhen(input.value);
      if (next) onChange(next);
    });
    return input;
  };
  if (w.precision === 'day' || w.precision === 'month' || w.precision === 'week') {
    wrap.appendChild(native(w.precision === 'day' ? 'date' : w.precision, whenToString(w)));
  } else if (w.precision === 'year') {
    const input = yearInput();
    input.addEventListener('change', () => {
      const next = parseWhen(input.value);
      if (next) onChange(next);
    });
    wrap.appendChild(input);
  } else {
    const n = w.precision === 'quarter' ? 4 : 2;
    const size = 12 / n;
    const input = yearInput();
    const current = Math.floor(m / size);
    const buttons = h('div', { class: 'tl-switch' });
    for (let i = 0; i < n; i++) {
      buttons.appendChild(h('button', { type: 'button', class: i === current ? 'is-active' : '', 'aria-pressed': String(i === current), onclick: () => onChange(windowOf(w.precision, dayNum(Number(input.value) || y, i * size, 1))) }, `${n === 4 ? 'Q' : 'H'}${i + 1}`));
    }
    input.addEventListener('change', () => onChange(windowOf(w.precision, dayNum(Number(input.value) || y, current * size, 1))));
    wrap.append(buttons, input);
  }
  return wrap;
}

export class TimelineView extends View {
  readonly type = 'timeline';
  mode: Mode = 'lanes';
  year: number;
  month = 0;
  months = 12;
  hidden = new Set<string>();
  selected: string | null = null;
  showSteps = true;
  /** The project the Feed shows (its lane key), or every one in the timeline. */
  feedLane: string | null = null;
  /** The timeline looked at (its key), or every one. */
  timeline: string | null = null;
  /** Timelines folded to one line in the All view. */
  folded = new Set<string>();
  /** Milestones whose tasks show under them in Lanes. */
  openGates = new Set<string>();
  /** Every milestone's tasks show. */
  allTasks = false;
  /** What the Agenda lists. */
  kinds = new Set<AgendaKind>(['milestone', 'phase', 'deliverable', 'task']);
  /** A milestone just marked reached in the Feed, for a little pop. */
  private celebrate: string | null = null;
  /** The selection last changed from the keyboard, so the selected item gets focus again once redrawn. */
  private keyNav = false;
  /** What the scroll position belongs to (view and Feed project), so it's kept across redraws but not carried to another view. */
  private scrollKey = '';
  /** What the panel showed last time, so its scroll is kept while it shows the same thing. */
  private panelFor: string | null | undefined;
  data: TimelineData;
  private toolbar: HTMLElement;
  private tabs: HTMLElement;
  private main: HTMLElement;
  private content: HTMLElement;
  private panel: HTMLElement;
  private visible = false;
  private stale = true;
  private unsubs: (() => void)[] = [];
  private ro: ResizeObserver;
  private lastWidth = 0;
  private refresh = debounce(() => {
    this.data = collectTimeline();
    if (this.visible) this.render();
    else this.stale = true;
  }, 120);

  constructor(leaf: Leaf) {
    super(leaf);
    this.data = collectTimeline();
    this.year = defaultYear(this.data);
    this.toolbar = h('div', { class: 'tl-toolbar' });
    this.tabs = h('div', { class: 'tl-tabs' });
    this.content = h('div', { class: 'tl-content' });
    this.main = h('div', { class: 'tl-main' }, this.content);
    this.panel = h('aside', { class: 'tl-panel', 'aria-label': 'Details' });
    this.el.append(this.toolbar, this.tabs, h('div', { class: 'tl-split' }, this.main, this.panel));
    this.unsubs.push(
      app.vault.on('changed', () => this.refresh()),
      app.on('settings-changed', () => this.refresh()),
      timelineHistory.onChange(() => this.visible && this.renderToolbar()),
    );
    // Task counts come from the tasks module, which catches up with the vault a little later.
    // Only redraw for that when the numbers actually changed: a second full redraw right after a save is wasted work.
    if (tasks) this.unsubs.push(tasks.on('changed', () => taskSignature(collectTimeline()) !== taskSignature(this.data) && this.refresh()));
    this.ro = new ResizeObserver(() => {
      const w = this.main.clientWidth;
      if (this.visible && this.mode === 'lanes' && Math.abs(w - this.lastWidth) > 2) this.renderMain();
    });
    this.ro.observe(this.main);
    const onKey = (e: KeyboardEvent) => this.onKey(e);
    window.addEventListener('keydown', onKey);
    this.unsubs.push(() => window.removeEventListener('keydown', onKey));
    this.el.addEventListener('mousedown', () => (this.keyNav = false));
  }

  getTitle(): string {
    return 'Timeline';
  }

  getIcon(): string {
    return 'Milestone';
  }

  canShow(state: ViewState): boolean {
    return state.type === 'timeline';
  }

  getState(): ViewState {
    return { type: 'timeline', state: { mode: this.mode, year: this.year, month: this.month, months: this.months, hidden: [...this.hidden], showSteps: this.showSteps, feedLane: this.feedLane, timeline: this.timeline, folded: [...this.folded], allTasks: this.allTasks, kinds: [...this.kinds] } };
  }

  async setState(state: ViewState): Promise<void> {
    const s = state.state ?? {};
    if (s.mode === 'lanes' || s.mode === 'agenda' || s.mode === 'feed') this.mode = s.mode;
    if (typeof s.feedLane === 'string' || s.feedLane === null) this.feedLane = s.feedLane;
    if (typeof s.timeline === 'string' || s.timeline === null) this.timeline = s.timeline;
    if (Array.isArray(s.folded)) this.folded = new Set(s.folded);
    if (typeof s.allTasks === 'boolean') this.allTasks = s.allTasks;
    if (Array.isArray(s.kinds)) this.kinds = new Set(s.kinds.filter((k: string) => KINDS.some(([v]) => v === k)));
    if (Number.isInteger(s.year)) this.year = s.year;
    if (Number.isInteger(s.month)) this.month = s.month;
    if ([3, 6, 12].includes(s.months)) this.months = s.months;
    if (Array.isArray(s.hidden)) this.hidden = new Set(s.hidden);
    if (typeof s.showSteps === 'boolean') this.showSteps = s.showSteps;
    if (typeof s.selected === 'string') this.selected = s.selected;
    this.render();
  }

  onShow(): void {
    this.visible = true;
    if (this.stale) this.data = collectTimeline();
    this.stale = false;
    requestAnimationFrame(() => this.render());
  }

  onHide(): void {
    this.visible = false;
  }

  onClose(): void {
    this.unsubs.forEach((u) => u());
    this.ro.disconnect();
  }

  get win(): ViewWindow {
    return makeWindow(this.year, this.month, this.months);
  }

  private setWindow(year: number, month: number, months = this.months): void {
    const d = parts(dayNum(year, month, 1));
    this.year = d.y;
    this.month = d.m;
    this.months = months;
    this.changed();
  }

  private changed(): void {
    this.render();
    app.workspace.emit('layout-change');
  }

  /** A sensible day for a date that's being set for the first time. */
  private fallbackDay(): number {
    const today = todayNum();
    const w = this.win;
    return today >= w.start && today <= w.end ? today : Math.floor((w.start + w.end) / 2);
  }

  select(path: string | null): void {
    this.selected = path;
    // Picking a milestone opens its tasks; picking something in a folded timeline unfolds it.
    const item = path ? this.data.byPath.get(path) : null;
    const task = path && !item ? gateTask(this.data, path) : null;
    if (item?.type === 'milestone' && (item.needed.length || item.waiting.length)) this.openGates.add(item.path);
    if (task) this.openGates.add(task.milestone);
    const tl = item?.timeline ?? task?.timeline;
    if (tl != null) this.folded.delete(tl);
    this.render();
  }

  /** "3 tasks ▸" on a milestone: show or hide the tasks under it. */
  toggleGate(m: Milestone): void {
    if (this.allTasks) return this.select(m.path);
    if (this.openGates.has(m.path)) this.openGates.delete(m.path);
    else this.openGates.add(m.path);
    this.selected = m.path;
    this.render();
  }

  /** The timeline looked at, or null for all of them. */
  get currentTimeline(): Timeline | null {
    return this.timeline != null ? timelineByKey(this.data, this.timeline) : null;
  }

  /** What the views show: the timeline looked at, or everything. */
  get scoped(): TimelineData {
    return scopeTo(this.data, this.currentTimeline);
  }

  setTimeline(key: string | null): void {
    this.timeline = key;
    const sel = this.selected ? this.data.byPath.get(this.selected) ?? gateTask(this.data, this.selected) : null;
    if (key != null && sel && sel.timeline !== key) this.selected = null;
    if (this.feedLane != null && !this.scoped.lanes.some((l) => l.key === this.feedLane)) this.feedLane = null;
    this.changed();
  }

  /** Show a project in the panel (and in the Feed, when that's open). */
  selectLane(lane: Lane): void {
    this.selected = `lane:${lane.key}`;
    if (this.mode === 'feed') this.feedLane = lane.key;
    this.render();
  }

  /** The project the Feed shows: the one picked, or (with null) every project in the timeline. */
  feedLaneOf(): Lane | null {
    const lanes = this.scoped.lanes;
    return this.feedLane != null ? lanes.find((l) => l.key === this.feedLane) ?? null : null;
  }

  /** The project of what's selected, if any. */
  private selectedLane(): Lane | null {
    const lanes = this.scoped.lanes;
    if (this.selected?.startsWith('lane:')) return lanes.find((l) => `lane:${l.key}` === this.selected) ?? null;
    const task = this.selected ? gateTask(this.data, this.selected) : null;
    const path = task ? task.milestone : this.selected;
    return lanes.find((l) => [...l.milestones, ...l.phases, ...l.deliverables].some((i) => i.path === path)) ?? null;
  }

  /** Select something and bring it into view. */
  reveal(path: string): void {
    const item = this.data.byPath.get(path);
    if (item && this.timeline != null && item.timeline !== this.timeline) this.timeline = item.timeline;
    if (item && item.span.kind !== 'none' && (item.span.to < this.win.start || item.span.from > this.win.end)) {
      const d = parts(Math.max(item.span.from, Math.min(item.span.to, todayNum())));
      this.year = d.y;
      this.month = Math.floor(d.m / this.months) * this.months;
      app.workspace.emit('layout-change');
    }
    this.select(path);
  }

  /**
   * Make a change as one step you can undo, then keep things in order: whatever waits
   * for something that moved, and now starts too early, moves later along with it.
   * `self` is the item being changed, so a nudge back into place can be explained.
   */
  act(label: string, fn: () => Promise<unknown>, self?: string): Promise<void> {
    const before = collectTimeline();
    return timelineHistory
      .record(label, async () => {
        await fn();
        const moved = await settleAfter(before, () => timelineHistory.written());
        // The first time a date moves, remember where it was, so you can see what slipped.
        await recordBaselines(before, collectTimeline());
        const after = collectTimeline();
        const me = moved.find((p) => p.path === self);
        const others = moved.filter((p) => p !== me);
        if (me) {
          const p = after.byPath.get(me.path);
          const by = p?.type === 'phase' && p.earliestBy ? after.byPath.get(p.earliestBy) : null;
          if (p && by && p.span.kind !== 'none') notice(`${p.title} can't start before ${by.title} is done, so it starts ${formatWhen(p.span.start!)}.`, 5000);
        }
        if (others.length) notice(`Also moved, to stay after what ${others.length === 1 ? 'it waits' : 'they wait'} for: ${others.map((p) => p.title).join(', ')}.`, 5000);
      })
      .catch((e) => {
        notice(`Couldn't save: ${e}`);
        // Put back anything left where it was dropped.
        this.render();
      });
  }

  render(): void {
    this.renderToolbar();
    this.renderMain();
    this.renderPanel();
    if (this.keyNav) this.focusSelected();
  }

  // ------------------------------------------------------------------ keyboard

  /** What ↑ and ↓ step through, in the order it's shown: in Lanes each project, then its items by date. */
  private keyOrder(): string[] {
    if (this.mode !== 'lanes') {
      const sel = this.mode === 'agenda' ? '.tl-agenda-row:not(.is-step)[data-path]' : '.tl-feed-item[data-path]';
      return [...this.content.querySelectorAll<HTMLElement>(sel)].map((el) => el.dataset.path!);
    }
    const w = this.win;
    const out: string[] = [];
    const grouped = this.timeline == null && this.data.timelines.length > 1;
    const rank = { phase: 0, milestone: 1, deliverable: 2 };
    for (const lane of this.scoped.lanes) {
      if (this.hidden.has(lane.key) || (grouped && this.folded.has(lane.timeline))) continue;
      if (lane.key) out.push(`lane:${lane.key}`);
      const items: TimelineItem[] = [...lane.phases, ...lane.milestones, ...lane.deliverables];
      const shown = items.filter((i) => i.span.kind !== 'none' && i.span.to >= w.start && i.span.from <= w.end);
      shown.sort((a, b) => a.span.from - b.span.from || rank[a.type] - rank[b.type]);
      out.push(...shown.map((i) => i.path), ...items.filter((i) => i.span.kind === 'none').map((i) => i.path));
    }
    return out;
  }

  /** Arrow keys, Enter, Space and Escape on the timeline. Typing in a field, a dialog or another pane is left alone. */
  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (!this.visible || this.el.hidden || app.workspace.activeLeaf?.view !== this) return;
    if (document.querySelector('.modal-backdrop, .menu')) return;
    const focus = document.activeElement as HTMLElement | null;
    if (focus && focus !== document.body && !this.el.contains(focus)) return;
    if (focus?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
    // Enter and Space on a button (Today, New…) press that button.
    const onButton = !!focus?.closest('button, a[href], [role="button"]') && !focus?.closest('[data-path], .tl-lane-name');
    const sel = this.selected;
    const item = sel ? this.data.byPath.get(sel) ?? null : null;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const order = this.keyOrder();
        if (!order.length) return;
        const i = sel ? order.indexOf(sel) : -1;
        const next = e.key === 'ArrowDown' ? (i < 0 ? 0 : Math.min(order.length - 1, i + 1)) : i < 0 ? order.length - 1 : Math.max(0, i - 1);
        this.keyNav = true;
        if (order[next] === sel) this.focusSelected();
        else this.pick(order[next]);
        break;
      }
      case 'ArrowLeft':
      case 'ArrowRight':
        if (!item) return;
        this.nudge(item, e.key === 'ArrowRight' ? 1 : -1, e.shiftKey);
        break;
      case 'Enter': {
        if (onButton || !sel) return;
        const lane = sel.startsWith('lane:') ? this.data.lanes.find((l) => `lane:${l.key}` === sel) : null;
        if (lane?.path) openNote(lane.path);
        else if (item || gateTask(this.data, sel)) openNote(sel);
        else return;
        break;
      }
      case ' ':
        if (onButton || item?.type !== 'milestone') return;
        this.keyNav = true;
        this.markReached(item, !item.reached);
        break;
      case 'Escape':
        if (!sel) return;
        this.keyNav = false;
        this.select(null);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /** Select a project head or an item from the keyboard, bringing it into view. */
  private pick(key: string): void {
    if (key.startsWith('lane:')) {
      const lane = this.data.lanes.find((l) => `lane:${l.key}` === key);
      if (lane) this.selectLane(lane);
    } else this.reveal(key);
  }

  /** Move the selected item one step of its own exactness: a day, a week, a month… (Shift: a week, 4 weeks, a quarter…). */
  private nudge(item: TimelineItem, dir: 1 | -1, big: boolean): void {
    const w = item.span.kind === 'none' ? null : item.span.start;
    if (!w) {
      notice(`${item.title} has no date yet. Drag it onto the timeline, or give it one in the details.`);
      return;
    }
    const steps = big ? BIG_STEP[w.precision] : 1;
    let to = w;
    for (let k = 0; k < steps; k++) to = windowOf(to.precision, dir > 0 ? to.to + 1 : to.from - 1);
    const delta = to.from - w.from;
    let raw = shiftSpan(item.span, delta);
    // "From March to the 15th of April", a month later, ends on the 15th of May, not 31 days later.
    const months = MONTHS_IN[w.precision] * steps * dir;
    const end = item.span.kind === 'period' ? item.span.end : null;
    if (months && end?.precision === 'day' && raw.kind === 'period' && raw.start) {
      const e = parts(end.from);
      const day = dayNum(e.y, e.m + months, Math.min(e.d, parts(dayNum(e.y, e.m + months + 1, 0)).d));
      if (day >= raw.start.from) raw = periodSpan(raw.start, windowOf('day', day));
    }
    const next = item.type === 'phase' ? keepAfter(item, raw) : raw;
    if (next.kind === 'none' || (next.from === item.span.from && next.to === item.span.to)) {
      const by = item.type === 'phase' && item.earliestBy ? this.data.byPath.get(item.earliestBy) : null;
      if (by) notice(`${item.title} can't start earlier: it waits for ${by.title}.`);
      return;
    }
    this.keyNav = true;
    // Keep it in sight: when it moves out of the months shown, follow it.
    if (this.mode === 'lanes' && (next.to < this.win.start || next.from > this.win.end)) {
      const d = parts(dir > 0 ? next.from : next.to);
      this.year = d.y;
      this.month = Math.floor(d.m / this.months) * this.months;
      app.workspace.emit('layout-change');
    }
    this.move(item, next, delta + (next.from - raw.from));
  }

  /** Give the selected item keyboard focus and scroll it into view, unless you've moved on to something else. */
  private focusSelected(): void {
    const focus = document.activeElement;
    if (!this.selected || (focus && focus !== document.body && !this.el.contains(focus))) return;
    const k = CSS.escape(this.selected);
    const el = this.selected.startsWith('lane:')
      ? this.content.querySelector<HTMLElement>(`.tl-lane[data-lane="${CSS.escape(this.selected.slice(5))}"] .tl-lane-name, .tl-feed-name`)
      : this.content.querySelector<HTMLElement>(`.tl-phase[data-path="${k}"], .tl-ms[data-path="${k}"], .tl-out[data-path="${k}"], .tl-task[data-path="${k}"], .tl-marker[data-path="${k}"], .tl-chip[data-path="${k}"], .tl-agenda-row:not(.is-step)[data-path="${k}"], .tl-feed-item[data-path="${k}"] .tl-feed-title, .tl-feed-task[data-path="${k}"] .tl-feed-task-title`);
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** Export what the timeline shows now, as a PDF or a PNG, for a status meeting. */
  exportDialog(format?: 'pdf' | 'png'): void {
    let win = this.win;
    let hidden = this.hidden;
    const scoped = this.scoped;
    let title = this.currentTimeline?.name ?? 'Timeline';
    const shown = scoped.lanes.filter((l) => !hidden.has(l.key) && l.key);
    if (this.mode === 'feed') {
      // The Feed shows one project from start to end, so export that.
      const lane = this.feedLaneOf();
      if (lane) {
        hidden = new Set(scoped.lanes.filter((l) => l !== lane).map((l) => l.key));
        title = lane.name;
        const r = projectRange(lane);
        if (r) {
          const a = parts(r.from);
          const b = parts(r.to);
          const first = a.m - (a.m % 3);
          const months = Math.ceil(((b.y - a.y) * 12 + b.m - first + 1) / 3) * 3;
          win = makeWindow(a.y, first, Math.max(3, months));
        }
      }
    } else if (shown.length === 1) title = shown[0].name;
    new TimelineExportModal(scoped, { win, hidden, title }, format).open();
  }

  private renderToolbar(): void {
    clear(this.toolbar);
    const w = this.win;
    const scoped = this.scoped;
    const today = parts(todayNum());
    const goToday = () => this.setWindow(today.y, Math.floor(today.m / this.months) * this.months);
    const zoom = (n: number) => {
      const t = todayNum();
      const anchor = parts(t >= w.start && t <= w.end ? t : w.start);
      this.setWindow(anchor.y, Math.floor(anchor.m / n) * n, n);
    };
    const sharp = planSharpness(scoped, this.hidden);
    const newMenu = (e: MouseEvent) =>
      showMenu(e, [
        { title: 'New milestone', icon: 'Milestone', onClick: () => this.newItem({ type: 'milestone' }) },
        { title: 'New phase', icon: 'Rows3', onClick: () => this.newItem({ type: 'phase' }) },
        { title: 'New deliverable', icon: 'FileCheck2', onClick: () => this.newItem({ type: 'deliverable' }) },
        'separator',
        { title: 'New timeline…', icon: 'FolderPlus', onClick: () => this.newTimeline() },
      ]);
    const lanesMenu = (e: MouseEvent) => {
      const entries: MenuEntry[] = scoped.lanes.map((l) => ({
        title: this.timeline == null && this.data.timelines.length > 1 ? `${l.name} · ${timelineByKey(this.data, l.timeline)?.name ?? ''}` : l.name,
        checked: !this.hidden.has(l.key),
        onClick: () => {
          if (this.hidden.has(l.key)) this.hidden.delete(l.key);
          else this.hidden.add(l.key);
          this.changed();
        },
      }));
      if (this.hidden.size) entries.push('separator', { title: 'Show all projects', onClick: () => { this.hidden.clear(); this.changed(); } });
      showMenu(e, entries.length ? entries : [{ title: 'No projects yet', disabled: true }]);
    };
    const shownLanes = scoped.lanes.length - scoped.lanes.filter((l) => this.hidden.has(l.key)).length;
    const feedLane = this.mode === 'feed' ? this.feedLaneOf() : null;
    const visibleMs = feedLane ? feedLane.milestones : scoped.lanes.filter((l) => !this.hidden.has(l.key)).flatMap((l) => l.milestones);
    const next = nextUp(visibleMs);
    const late = visibleMs.filter((m) => isOverdue(m)).sort((a, b) => a.span.to - b.span.to);
    const mod = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+';
    const undoLabel = timelineHistory.undoLabel;
    const redoLabel = timelineHistory.redoLabel;
    const history = h('div', { class: 'tl-history' },
      h('button', { class: 'clickable-icon tl-undo', type: 'button', disabled: !undoLabel, title: undoLabel ? `Undo: ${undoLabel} (${mod}Z)` : 'Nothing to undo', 'aria-label': 'Undo', onclick: () => void timelineHistory.undo() }, icon('Undo2', 16)),
      h('button', { class: 'clickable-icon tl-redo', type: 'button', disabled: !redoLabel, title: redoLabel ? `Redo: ${redoLabel} (${mod}Shift+Z)` : 'Nothing to redo', 'aria-label': 'Redo', onclick: () => void timelineHistory.redo() }, icon('Redo2', 16)));
    const status = h('div', { class: 'tl-status' },
      next
        ? h('button', { class: 'tl-next', type: 'button', title: `${next.title} · ${formatSpan(next.span)}`, onclick: () => this.reveal(next.path) },
          h('span', { class: 'tl-next-label' }, 'Next up'), h('b', null, next.title), h('span', { class: 'tl-next-rel' }, milestoneRel(next)))
        : null,
      late.length
        ? h('button', { class: 'tl-late', type: 'button', title: late.map((m) => `${m.title}: ${milestoneRel(m)}`).join('\n'), onclick: () => this.reveal(late[0].path) }, icon('CircleAlert', 13), `${late.length} late`)
        : null);
    // The Feed tells a whole timeline (or one project of it) top to bottom, so it picks a project instead of a stretch of time.
    let nav: HTMLElement;
    if (this.mode === 'feed') {
      const pick = h('select', { class: 'dropdown tl-feed-pick', 'aria-label': 'Project' },
        h('option', { value: '', selected: !feedLane }, 'All projects'),
        ...scoped.lanes.map((l) => h('option', { value: l.key, selected: l === feedLane }, l.name)));
      pick.addEventListener('change', () => {
        this.feedLane = pick.value === '' ? null : pick.value;
        if (this.selected?.startsWith('lane:') && pick.value) this.selected = `lane:${pick.value}`;
        this.changed();
      });
      nav = h('div', { class: 'tl-nav' }, pick,
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => this.content.querySelector('.tl-feed-today')?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, 'Today'));
    } else {
      nav = h('div', { class: 'tl-nav' },
        h('button', { class: 'clickable-icon', type: 'button', title: 'Earlier', 'aria-label': 'Earlier', onclick: () => this.setWindow(this.year, this.month - this.months) }, icon('ChevronLeft', 16)),
        h('div', { class: 'tl-range' }, rangeLabel(w)),
        h('button', { class: 'clickable-icon', type: 'button', title: 'Later', 'aria-label': 'Later', onclick: () => this.setWindow(this.year, this.month + this.months) }, icon('ChevronRight', 16)),
        h('button', { class: 'btn btn-small', type: 'button', onclick: goToday }, 'Today'));
    }
    const views = h('div', { class: 'tl-switch tl-views', role: 'tablist', 'aria-label': 'View' });
    for (const [value, text] of [['lanes', 'Lanes'], ['agenda', 'Agenda'], ['feed', 'Feed']] as [Mode, string][]) {
      views.appendChild(h('button', {
        type: 'button', role: 'tab', class: value === this.mode ? 'is-active' : '', 'aria-selected': String(value === this.mode), 'aria-pressed': String(value === this.mode),
        onclick: () => {
          if (value === this.mode) return;
          // The Feed starts on the project of what's selected, else every project in the timeline.
          if (value === 'feed') this.feedLane = this.selectedLane()?.key ?? null;
          this.mode = value;
          this.changed();
        },
      }, text));
    }
    const bits: (HTMLElement | null)[] = [
      nav,
      this.mode === 'feed' ? null : seg<string>([['12', 'Year'], ['6', 'Half'], ['3', 'Quarter']], String(this.months), (v) => zoom(Number(v)), 'Zoom'),
      history,
      status,
      h('div', { class: 'tl-sharp', title: 'How much of the plan has exact dates' },
        h('div', { class: 'tl-sharp-top' }, h('span', null, 'Plan sharpness'), h('b', null, `${sharp.pct}%`)),
        h('div', { class: 'tl-sharp-bar' }, h('div', { style: { width: `${sharp.pct}%` } })),
        h('div', { class: 'tl-sharp-sub' }, `${sharp.exact} exact · ${sharp.rough} rough · ${sharp.undated} no date`)),
      h('div', { class: 'tl-toolbar-end' },
        this.mode === 'feed' ? null : h('button', { class: 'btn btn-small', type: 'button', onclick: lanesMenu }, icon('Filter', 13), `Projects (${shownLanes})`),
        h('button', { class: 'btn btn-small tl-export', type: 'button', title: 'Save a picture of the timeline as a PDF or PNG, for a status meeting', onclick: () => this.exportDialog() }, icon('Download', 13), 'Export'),
        h('button', { class: 'btn btn-small mod-cta', type: 'button', onclick: newMenu }, icon('Plus', 13), 'New'),
        views),
    ];
    this.toolbar.append(...bits.filter((x): x is HTMLElement => !!x));
    this.renderTabs();
  }

  /** The second row: a tab per timeline, and the switches of the view that's open. */
  private renderTabs(): void {
    clear(this.tabs);
    const tls = this.data.timelines;
    const cur = this.currentTimeline;
    if (tls.length > 1) {
      const group = h('div', { class: 'tl-tl-tabs', role: 'group', 'aria-label': 'Timeline' });
      const tab = (key: string | null, name: string, colors: string[], title: string) => {
        const on = (cur?.key ?? null) === key;
        const el = h('button', { type: 'button', class: `tl-tl-tab${on ? ' is-active' : ''}`, 'aria-pressed': String(on), title, onclick: () => this.setTimeline(key) },
          h('span', { class: 'tl-tl-dots' }, ...colors.map((c) => {
            const dot = h('span', { class: 'tl-tl-dot' });
            dot.style.setProperty('--tl-hue', c);
            return dot;
          })),
          h('span', null, name));
        if (key != null) {
          el.style.setProperty('--tl-hue', colors[0]);
          el.addEventListener('contextmenu', (e) => this.colorMenu(e, key));
        }
        return el;
      };
      group.appendChild(tab(null, 'All', tls.map((t) => t.color), 'Every timeline, stacked'));
      for (const t of tls) group.appendChild(tab(t.key, t.name, [t.color], `${t.name}${t.folder ? ` (the ${t.folder} folder)` : t.key ? ' (notes with this timeline)' : ' (notes at the top of the vault)'}. Right-click to change its colour.`));
      group.appendChild(h('button', { type: 'button', class: 'tl-tl-add', title: 'New timeline', 'aria-label': 'New timeline', onclick: () => this.newTimeline() }, icon('Plus', 14)));
      this.tabs.appendChild(group);
    }
    // How much is waiting for a milestone that isn't passed yet.
    const scoped = this.scoped;
    const waitTasks = scoped.tasks.filter((t) => t.waiting).length;
    const waitOuts = scoped.deliverables.filter((d) => d.waiting).length;
    if (waitTasks || waitOuts) {
      const parts2 = [waitTasks ? `${waitTasks} task${waitTasks === 1 ? '' : 's'}` : '', waitOuts ? `${waitOuts} deliverable${waitOuts === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      this.tabs.appendChild(h('div', { class: 'tl-waiting', title: 'They can still be started: Cairn asks first.' }, icon('Lock', 13), `${parts2} waiting for a milestone`));
    }
    const end = h('div', { class: 'tl-tabs-end' });
    if (this.mode === 'lanes') {
      const groups = this.timeline == null && tls.filter((t) => t.lanes.some((l) => !this.hidden.has(l.key))).length > 1;
      if (groups) {
        const all = tls.every((t) => this.folded.has(t.key));
        end.appendChild(h('button', { class: 'btn btn-small tl-fold-all', type: 'button', onclick: () => {
          if (all) this.folded.clear();
          else for (const t of tls) this.folded.add(t.key);
          this.changed();
        } }, all ? 'Open timelines' : 'Fold timelines'));
      }
      if (scoped.tasks.length) {
        end.appendChild(h('button', {
          class: `tl-toggle${this.allTasks ? ' is-on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(this.allTasks),
          title: this.allTasks ? 'Fold the tasks back under their milestones' : 'Show every task under its milestone. Click a milestone to open just its own.',
          onclick: () => {
            this.allTasks = !this.allTasks;
            this.openGates.clear();
            this.changed();
          },
        }, h('span', { class: 'tl-toggle-track' }, h('span', { class: 'tl-toggle-knob' })), 'All tasks'));
      }
    } else if (this.mode === 'agenda') {
      const kinds = h('div', { class: 'tl-kinds', role: 'group', 'aria-label': 'Show' });
      for (const [k, label] of KINDS) {
        const on = this.kinds.has(k);
        kinds.appendChild(h('button', { type: 'button', class: `tl-kind${on ? ' is-on' : ''}`, 'aria-pressed': String(on), onclick: () => {
          if (on) this.kinds.delete(k);
          else this.kinds.add(k);
          if (!this.kinds.size) this.kinds.add(k);
          this.changed();
        } }, label));
      }
      end.appendChild(kinds);
      if (this.kinds.has('phase')) end.appendChild(h('button', { class: `btn btn-small${this.showSteps ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(this.showSteps), onclick: () => { this.showSteps = !this.showSteps; this.changed(); } }, 'Phase steps'));
    }
    if (end.childElementCount) this.tabs.appendChild(end);
    this.tabs.hidden = !this.tabs.childElementCount;
  }

  /** Right-click a timeline's tab: pick its colour. */
  private colorMenu(e: MouseEvent, key: string): void {
    e.preventDefault();
    const tl = timelineByKey(this.data, key);
    if (!tl) return;
    const own = (app.settings as unknown as { timeline?: { colors?: Record<string, string> } }).timeline?.colors?.[key];
    showMenu(e, [
      ...TIMELINE_PALETTE.map((c) => ({ title: c.name, checked: tl.color.toLowerCase() === c.hex.toLowerCase(), onClick: () => void setTimelineColor(key, c.hex) })),
      'separator',
      { title: 'Automatic', checked: !own, onClick: () => void setTimelineColor(key, null) },
      ...(madeInCairn(key) && !tl.lanes.length ? ['separator' as const, { title: 'Remove this timeline', icon: 'Trash2', danger: true, onClick: () => void this.removeTimeline(tl) }] : []),
    ]);
  }

  /** "New timeline": a name, then a folder at the top of the vault, and its tab opens. */
  newTimeline(): void {
    new NewTimelineModal(this.data, async (name) => {
      const key = await createTimeline(name, this.data);
      this.data = collectTimeline();
      this.setTimeline(key);
      notice(`New timeline: ${timelineByKey(this.data, key)?.name ?? name}. Add its first milestone, phase or deliverable.`);
    }).open();
  }

  /** Forget an empty timeline made in Cairn (and its folder, if nothing was put in it). */
  private async removeTimeline(tl: Timeline): Promise<void> {
    await removeEmptyTimeline(tl);
    this.data = collectTimeline();
    this.setTimeline(this.timeline === tl.key ? null : this.timeline);
  }

  private renderMain(): void {
    // Redrawing rebuilds everything inside, so keep the scroll position (clicking or saving shouldn't jump to the top).
    const key = `${this.mode}|${this.timeline ?? ''}|${this.mode === 'feed' ? this.feedLaneOf()?.key ?? '' : ''}`;
    const keep = key === this.scrollKey;
    const top = this.main.scrollTop;
    const left = this.main.scrollLeft;
    this.scrollKey = key;
    this.drawMain();
    if (keep) {
      this.main.scrollTop = top;
      this.main.scrollLeft = left;
    } else this.main.scrollTop = 0;
  }

  private drawMain(): void {
    this.lastWidth = this.main.clientWidth;
    this.content.className = 'tl-content';
    const tl = this.currentTimeline;
    this.content.classList.toggle('is-one-timeline', !!tl);
    if (tl) this.content.style.setProperty('--tl-hue', tl.color);
    else this.content.style.removeProperty('--tl-hue');
    const data = this.scoped;
    if (tl && !data.milestones.length && !data.phases.length && !data.deliverables.length) {
      // A timeline with nothing on it yet, most likely just made.
      clear(this.content);
      this.content.appendChild(
        h('div', { class: 'tl-empty' },
          h('div', { class: 'tl-empty-title' }, `Nothing on ${tl.name} yet`),
          h('p', null, tl.folder
            ? `Add its first milestone, phase or deliverable. They're saved in the ${tl.folder} folder, and anything tagged #milestone, #phase or #deliverable that you put in that folder shows up here.`
            : `Add its first milestone, phase or deliverable. They get timeline: ${tl.name} in their properties.`),
          h('div', { class: 'tl-empty-actions' },
            h('button', { class: 'btn mod-cta', type: 'button', onclick: () => this.newItem({ type: 'milestone' }) }, icon('Plus', 14), 'New milestone'),
            h('button', { class: 'btn', type: 'button', onclick: () => this.newItem({ type: 'phase' }) }, 'New phase'),
            h('button', { class: 'btn', type: 'button', onclick: () => this.newItem({ type: 'deliverable' }) }, 'New deliverable'))),
      );
      return;
    }
    if (!this.data.milestones.length && !this.data.phases.length && !this.data.deliverables.length) {
      clear(this.content);
      this.content.appendChild(
        h('div', { class: 'tl-empty' },
          h('div', { class: 'tl-empty-title' }, 'Plan your year'),
          h('p', null, 'A milestone is a gate you mark as passed, like "Beta live": a note tagged #milestone, with what passing it means under a "Done when" heading. A phase is a stretch of work you\'re in, like "Build": a note tagged #phase, whose bullets are the steps along the way. A deliverable is something you hand over on a date, like a paper or a report: a note tagged #deliverable. Give any of them a project to put it in that project\'s lane.'),
          h('p', null, 'Tasks hang on a milestone: before: [[Beta live]] if it\'s needed to pass it, after: [[Beta live]] if it waits for it. Each top-level folder is its own timeline, with its own colour.'),
          h('p', null, 'Dates can start rough and get sharper: leave it empty, or write 2027-Q2, 2027-06, 2027-06-17, or a period like 2027-06..2027-06-30.'),
          h('div', { class: 'tl-empty-actions' },
            h('button', { class: 'btn mod-cta', type: 'button', onclick: () => this.newItem({ type: 'milestone' }) }, icon('Plus', 14), 'New milestone'),
            h('button', { class: 'btn', type: 'button', onclick: () => this.newItem({ type: 'phase' }) }, 'New phase'))),
      );
      return;
    }
    const onOpen = (path: string) => openNote(path);
    if (this.mode === 'feed') {
      const lane = this.feedLaneOf();
      const lanes = lane ? [lane] : data.lanes.filter((l) => !this.hidden.has(l.key));
      if (!lanes.length) {
        clear(this.content);
        this.content.appendChild(h('div', { class: 'pane-empty' }, 'Nothing in this timeline yet.'));
        return;
      }
      renderFeed(this.content, data, {
        lane: lanes[0], lanes: lane ? undefined : lanes, title: tl ? tl.name : 'All timelines', selected: this.selected, celebrate: this.celebrate,
        onSelect: (i) => this.select(i.path),
        onOpen,
        onSelectLane: (l) => this.selectLane(l),
        onReached: (m, reached) => this.markReached(m, reached),
        onTask: (path) => this.tickTask(path),
        onSelectTask: (t) => this.select(t.path),
        onAddTask: (m) => this.addTask(m, 'before'),
      });
      this.celebrate = null;
      return;
    }
    if (this.mode === 'agenda') {
      renderAgenda(this.content, data, {
        win: this.win, selected: this.selected, hidden: this.hidden, showSteps: this.showSteps, kinds: this.kinds, showTimeline: !tl && this.data.timelines.length > 1,
        onSelect: (i) => this.select(i.path), onOpen, onMove: (item, span) => this.move(item, span),
        onSelectTask: (t) => this.select(t.path), onTask: (t) => this.tickTask(t.path),
      });
      return;
    }
    renderLanes(this.content, data, {
      win: this.win,
      selected: this.selected,
      hidden: this.hidden,
      groups: !tl,
      folded: this.folded,
      onFold: (key) => {
        if (this.folded.has(key)) this.folded.delete(key);
        else this.folded.add(key);
        this.changed();
      },
      openGates: this.openGates,
      allTasks: this.allTasks,
      onToggleGate: (m) => this.toggleGate(m),
      onSelectTask: (t) => this.select(t.path),
      onSelect: (i) => this.select(i.path),
      onOpen,
      onMove: (item, span, endDelta) => this.move(item, span, endDelta),
      onSelectLane: (lane) => this.selectLane(lane),
      onLink: (phase, m) => {
        this.selected = phase.path;
        void this.act(`Make "${phase.title}" end at "${m.title}"`, async () => {
          await linkPhaseEnd(phase, m);
          notice(`${phase.title} now ends at ${m.title}.`);
        }, phase.path);
      },
      onLinkAfter: (phase, target) => {
        this.selected = phase.path;
        void this.act(`Make "${phase.title}" start after "${target.title}"`, async () => {
          await setAfter(this.data, phase, phase.after.includes(target.path) ? phase.after : [...phase.after, target.path]);
          // Dropped right on it: the phase now starts as soon as that's done.
          const lim = limitOf(target);
          const s = phase.span.kind !== 'none' && !phase.startDerived ? phase.span.start : null;
          if (lim && s) {
            const start = s.precision === 'day' ? windowOf('day', lim.day) : windowOf(s.precision, lim.day);
            const end = phase.span.kind === 'period' ? phase.span.end : null;
            await moveItem(this.data, phase, end && end.to >= start.from ? periodSpan(start, end) : shiftSpan(phase.span, start.from - s.from));
          }
          notice(`${phase.title} now starts after ${target.title}.`);
        }, phase.path);
      },
      onAdd: (lane, day, anchor) => {
        const init = { project: lane.key ? lane.name : '', when: day == null ? '' : whenToString(windowOf('month', day)), timeline: lane.timeline };
        if (!anchor) return this.newItem({ type: 'milestone', ...init });
        new Menu([
          { title: `New milestone in ${lane.name}`, icon: 'Milestone', onClick: () => this.newItem({ type: 'milestone', ...init }) },
          { title: `New phase in ${lane.name}`, icon: 'Rows3', onClick: () => this.newItem({ type: 'phase', ...init }) },
          { title: `New deliverable in ${lane.name}`, icon: 'FileCheck2', onClick: () => this.newItem({ type: 'deliverable', ...init }) },
        ]).showBelow(anchor);
      },
    });
  }

  /** Tick a task done, or not. */
  tickTask(path: string): void {
    const t = tasks?.get(path);
    if (t) void this.act(`${tasks.isCompleted(t) ? 'Untick' : 'Tick'} "${t.title}"`, () => tasks.toggleComplete(t));
  }

  /**
   * Start a task (or set another status). One that waits for a milestone that isn't passed
   * yet can still be started: the block is soft, so Cairn asks first.
   */
  async setTaskStatus(g: GateTask, value: string): Promise<void> {
    const t = tasks?.get(g.path);
    if (!t || t.status === value) return;
    if (g.waiting && !tasks.status(value).isCompleted && value !== tasks.openStatus()) {
      const m = this.data.byPath.get(g.milestone);
      const ok = await confirm('Start it anyway?', `${g.title} waits for ${m?.title ?? 'a milestone'}, which isn't passed yet.`, 'Start anyway', false);
      if (!ok) return;
    }
    void this.act(`Set "${t.title}" to ${tasks.status(value).label}`, () => tasks.setStatus(t, value));
  }

  /** A new task, needed for a milestone or waiting for it. */
  addTask(m: Milestone, rel: 'before' | 'after'): void {
    new QuickAddModal('', (path) => {
      this.selected = m.path;
      this.openGates.add(m.path);
      void this.act(`Add a task ${rel === 'before' ? 'needed for' : 'waiting for'} "${m.title}"`, () => setTaskGate(path, rel, m));
    }).open();
  }

  /** Mark a milestone reached (or not), and say how far along its project is. */
  markReached(m: Milestone, reached: boolean): void {
    this.selected = m.path;
    if (reached) this.celebrate = m.path;
    void this.act(reached ? `Mark "${m.title}" passed` : `Mark "${m.title}" not passed`, async () => {
      await setReached(m, reached);
      if (!reached) return;
      const lane = this.data.lanes.find((l) => l.milestones.includes(m));
      const done = (lane?.milestones.filter((x) => x.reached).length ?? 0) + 1;
      const total = lane?.milestones.length ?? 1;
      const free = m.waiting.filter((t) => !t.done).length + m.outs.length;
      const unlocked = free ? ` ${free === 1 ? 'One thing that waited for it can' : `${free} things that waited for it can`} start now.` : '';
      notice(done >= total ? `${m.title} passed. That's every milestone${lane?.key ? ` in ${lane.name}` : ''}!${unlocked}` : `${m.title} passed. ${done} of ${total} milestones done.${unlocked}`);
    });
  }

  private move(item: TimelineItem, span: Span, endDelta?: number): void {
    this.selected = item.path;
    void this.act(`Move "${item.title}"`, () => moveItem(this.data, item, span, endDelta), item.path);
  }

  newItem(init: Partial<NewInit>): void {
    if (init.timeline === undefined) init = { ...init, timeline: this.timeline };
    new NewItemModal(this.data, init, (path, span) => {
      this.selected = path;
      if (span.kind !== 'none' && (span.to < this.win.start || span.from > this.win.end)) {
        const d = parts(span.from);
        this.year = d.y;
        this.month = Math.floor(d.m / this.months) * this.months;
      }
      this.refresh();
    }).open();
  }

  // ------------------------------------------------------------------ detail panel

  private renderPanel(): void {
    const same = this.panelFor === this.selected;
    const top = this.panel.scrollTop;
    this.panelFor = this.selected;
    this.drawPanel();
    this.panel.scrollTop = same ? top : 0;
  }

  private drawPanel(): void {
    clear(this.panel);
    this.panel.style.removeProperty('--tl-hue');
    const laneSel = this.selected?.startsWith('lane:') ? this.data.lanes.find((l) => `lane:${l.key}` === this.selected) : null;
    if (laneSel) return this.projectPanel(laneSel);
    const item = this.selected ? this.data.byPath.get(this.selected) : null;
    if (!item) {
      const task = this.selected ? gateTask(this.data, this.selected) : null;
      if (task) return this.taskPanel(task);
      this.panel.append(
        h('div', { class: 'tl-panel-hint' }, 'Select a milestone, phase, deliverable or task to refine it.'),
        h('div', { class: 'tl-legend' },
          h('div', null, h('span', { class: 'tl-glyph' }), 'Milestone: a gate you mark as passed. Click it to show its tasks.'),
          h('div', null, h('span', { class: 'tl-glyph is-reached' }), 'Passed'),
          h('div', null, h('span', { class: 'tl-glyph is-rough' }), 'Rough date: sometime in a quarter, month or week'),
          h('div', null, h('span', { class: 'tl-task-sample' }), 'Task: needed for a milestone (left of its line) or waiting for it (right, dashed with a lock)'),
          h('div', null, docGlyph(), 'Deliverable: something handed over on a date. Dashed while it waits for a milestone.'),
          h('div', null, h('span', { class: 'tl-chip-bar is-tint' }), 'Phase: a tint over its months, with a dot for each step'),
          h('div', null, h('span', { class: 'tl-tl-dot' }), 'Colour says which timeline: the top-level folder a note is in, or its timeline: property. Right-click a timeline tab to change its colour.'),
          h('div', null, h('span', { class: 'tl-chip-bar is-current' }), 'Phase in progress (strong edge), finished (filled) or running late (red)'),
          h('div', null, h('span', { class: 'tl-glyph is-next' }), 'Next up: the first milestone still to come in each project'),
          h('div', null, h('span', { class: 'tl-dep-sample' }), 'A phase that waits for something: it starts after that is done'),
          h('div', null, h('span', { class: 'tl-was is-later' }, 'was Mar'), 'Slipped: it moved off the first date it had'),
          h('div', null, h('span', { class: 'tl-status-pill is-at-risk' }, 'At risk'), 'How a project is going. Click its name to set it, or let Cairn work it out (dashed).'),
          h('div', null, 'Drag a bar or milestone to move it, or drag its edge to stretch it. Double-click an edge to make it rough or exact. Drop the end of a phase on a milestone to make the phase end there, or drop its start on the end of something to make it wait for that.'),
          h('div', null, `Made a mistake? ${navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+'}Z undoes it.`),
          h('div', { class: 'tl-keys' }, 'Keyboard: ', h('kbd', null, '↑'), h('kbd', null, '↓'), ' pick a project or item, ', h('kbd', null, '←'), h('kbd', null, '→'), ' move it a step (', h('kbd', null, 'Shift'), ' for bigger steps), ', h('kbd', null, 'Enter'), ' opens it, ', h('kbd', null, 'Space'), ' marks a milestone passed, ', h('kbd', null, 'Esc'), ' lets go.'),
          h('div', null, 'Drag a "no date yet" chip onto a lane, or onto a month in the Agenda, to give it a month. The + next to a project adds a milestone or phase to it; double-clicking a lane adds a milestone in that month.')),
      );
      return;
    }
    const lane = this.data.lanes.find((l) => [...l.milestones, ...l.phases, ...l.deliverables].some((x) => x.path === item.path));
    const apply = (span: Span) => void this.act(`Change the date of "${item.title}"`, () => moveItem(this.data, item, span), item.path);
    const section = (title: string, ...children: (HTMLElement | null)[]) => h('div', { class: 'tl-panel-section' }, h('div', { class: 'tl-panel-label' }, title), ...children);
    const tl = timelineByKey(this.data, item.timeline);
    if (tl) this.panel.style.setProperty('--tl-hue', tl.color);
    const kind = item.type === 'milestone' ? 'Milestone' : item.type === 'deliverable' ? 'Deliverable' : 'Phase';

    this.panel.append(
      h('div', { class: 'tl-panel-head' },
        h('div', { class: 'tl-panel-kind' }, this.data.timelines.length > 1 && tl ? h('span', { class: 'tl-tl-dot', title: tl.name }) : null, `${kind}${lane?.key ? ` · ${lane.name}` : ''}${this.data.timelines.length > 1 && tl ? ` · ${tl.name}` : ''}`),
        h('button', { class: 'clickable-icon tl-panel-close', type: 'button', title: 'Close', 'aria-label': 'Close details', onclick: () => this.select(null) }, icon('X', 14))),
      h('button', { class: 'tl-panel-title', type: 'button', title: 'Open note', onclick: () => openNote(item.path) }, item.title),
    );

    // When
    if (item.type === 'phase' && item.endsAt) this.panel.appendChild(this.linkedWhen(item, section));
    else {
      const span = item.span;
      // A phase is a stretch of time, so it always gets From and To; a milestone is one date, rough or exact.
      let when: HTMLElement;
      if (item.type === 'phase') when = this.phaseWhen(item, apply, section);
      else {
        const mode = span.kind === 'none' ? 'none' : span.kind === 'period' ? 'period' : span.start!.precision;
        const setMode = (m: string) => {
          if (m === mode) return;
          if (m === 'none') return apply(NO_SPAN);
          if (m === 'period') {
            const s = span.start ?? windowOf('month', this.fallbackDay());
            return apply(periodSpan(s, windowOf('day', s.precision === 'day' ? s.from + 7 : s.to)));
          }
          apply(withPrecision(span, m as Precision, this.fallbackDay()));
        };
        when = section(item.type === 'deliverable' ? 'Due' : 'When',
          h('div', { class: `tl-when-text${isOverdue(item) ? ' is-overdue' : ''}` }, formatSpan(span), itemRel(item) ? ` · ${itemRel(item)}` : ''),
          seg<string>([['none', 'No date'], ['quarter', 'Quarter'], ['month', 'Month'], ['day', 'Day'], ['period', 'Period']], mode, setMode, 'How exact'));
        when.classList.add('tl-when');
        if (span.kind === 'point' && span.start) {
          when.appendChild(whenEditor(span.start, !['quarter', 'month', 'day'].includes(span.start.precision), (w) => apply(pointSpan(w))));
        } else if (span.kind === 'period' && span.start && span.end) {
          when.append(
            h('div', { class: 'tl-period-row' }, h('span', null, 'From'), whenEditor(span.start, true, (w) => apply(periodSpan(w, span.end!)), 'start')),
            h('div', { class: 'tl-period-row' }, h('span', null, 'To'), whenEditor(span.end, true, (w) => apply(periodSpan(span.start!, w)), 'end')),
            h('div', { class: 'tl-panel-note' }, 'Either end can be rough. A rough start fades in; a rough end fades out.'));
        }
      }
      const raw = h('input', { type: 'text', class: 'text-input tl-raw', value: spanToString(span), placeholder: 'e.g. 2027-Q2, 2027-06, 2027-06-17', spellcheck: false, 'aria-label': 'Date as written in the note' });
      const commitRaw = () => {
        if (raw.value.trim() === spanToString(span)) return;
        const next = parseSpanText(raw.value);
        if (next.invalid) {
          notice(`Couldn't read "${raw.value}". Try 2027-Q2, 2027-06, 2027-06-17 or 2027-06..2027-06-30.`, 5000);
          raw.value = spanToString(span);
          return;
        }
        apply(next);
      };
      raw.addEventListener('change', commitRaw);
      when.appendChild(h('label', { class: 'tl-raw-row' }, h('span', null, 'In the note'), raw));
      if (span.invalid) when.appendChild(h('div', { class: 'tl-panel-note is-warning' }, `The note says "${span.invalid}", which isn't a date Cairn can read.`));
      this.panel.appendChild(when);
    }

    // Slip: where it was first planned.
    if (item.baseline) this.panel.appendChild(this.slipSection(item, section));

    // Stage: how sure the date is, and for a milestone whether it's passed; a deliverable has its own steps.
    if (item.type === 'deliverable') this.deliverableSections(item, section);
    else {
      const st = stage(item);
      const stageRow = h('div', { class: 'tl-stages' },
        h('span', { class: st === 'hopeful' ? 'is-active' : '' }, 'Hopeful'),
        h('span', { class: st === 'planned' ? 'is-active' : '' }, 'Planned'),
        item.type === 'milestone' ? h('span', { class: st === 'reached' ? 'is-active' : '' }, 'Passed') : null);
      this.panel.appendChild(section('Stage', stageRow,
        item.type === 'milestone'
          ? h('button', { class: `btn btn-small${item.reached ? '' : ' mod-cta'}`, type: 'button', onclick: () => this.markReached(item, !item.reached) }, item.reached ? 'Not passed after all' : 'Mark as passed')
          : null));
    }

    if (item.type === 'milestone') this.milestoneSections(item, section);
    else if (item.type === 'phase') this.phaseSections(item, section);

    this.panel.appendChild(h('div', { class: 'tl-panel-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => openNote(item.path) }, icon('FileText', 14), 'Open note')));
  }

  private milestoneSections(m: Milestone, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): void {
    // What passing it means.
    const crit = h('ul', { class: 'tl-done-when' }, ...m.doneWhen.map((c) => h('li', null, c)));
    const addCrit = h('input', { type: 'text', class: 'text-input', placeholder: 'Add what has to be true, e.g. Results checked by my supervisor', 'aria-label': 'Add to Done when' });
    addCrit.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !addCrit.value.trim()) return;
      e.preventDefault();
      const text = addCrit.value;
      addCrit.value = '';
      void this.act(`Add "${text.trim()}" to what "${m.title}" needs`, () => addDoneWhen(m, text));
    });
    this.panel.appendChild(section('Done when', m.doneWhen.length ? crit : h('div', { class: 'tl-panel-note' }, 'Say what has to be true to pass it. It\'s kept as bullets under "Done when" in the note.'), addCrit));

    const taskRow = (t: GateTask) => {
      const box = h('input', { type: 'checkbox', class: 'task-checkbox', checked: t.done, 'aria-label': t.title });
      box.addEventListener('change', () => this.tickTask(t.path));
      return h('div', { class: `tl-list-row is-step${t.done ? ' is-done' : ''}${t.waiting ? ' is-waiting' : ''}`, dataset: { path: t.path } }, box,
        t.waiting ? icon('Lock', 12) : null,
        h('button', { class: 'tl-link', type: 'button', title: 'Show this task (double-click opens it)', onclick: () => this.select(t.path), ondblclick: () => openNote(t.path) }, t.title),
        h('span', { class: 'tl-step-when' }, t.active ? 'in progress' : t.span.kind === 'none' ? '' : formatSpan(t.span, true)));
    };
    const needed = h('div', { class: 'tl-list' }, ...m.needed.map(taskRow));
    this.panel.appendChild(section(`Needed to pass it${m.needed.length ? ` · ${m.tasksDone} of ${m.needed.length} done` : ''}`,
      m.needed.length ? needed : h('div', { class: 'tl-panel-note' }, 'No tasks yet. A task is needed for this milestone when its note says before: [[' + m.title + ']].'),
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => this.addTask(m, 'before') }, icon('Plus', 13), 'Add a task it needs')));

    const outs = m.outs.map((p) => this.data.byPath.get(p)).filter((x): x is Deliverable => x?.type === 'deliverable');
    const waits = h('div', { class: 'tl-list' }, ...m.waiting.map(taskRow), ...outs.map((d) => h('button', { class: 'tl-list-row', type: 'button', onclick: () => this.select(d.path) }, docGlyph(d.waiting ? 'is-waiting' : ''), h('span', null, d.title), h('span', { class: 'tl-step-when' }, DELIVERABLE_LABEL[d.status]))));
    this.panel.appendChild(section('Waits for it',
      m.waiting.length || outs.length ? waits : null,
      h('div', { class: 'tl-panel-note' }, m.reached ? 'It\'s passed, so all of these can go ahead.' : m.waiting.length || outs.length ? 'These can still be started: Cairn asks first.' : 'Nothing waits for it yet. A task waits for it when its note says after: [[' + m.title + ']].'),
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => this.addTask(m, 'after') }, icon('Plus', 13), 'Add a task that waits for it')));

    const phase = m.phasePath ? this.data.byPath.get(m.phasePath) : null;
    if (phase) this.panel.appendChild(section('Phase', h('button', { class: 'tl-link', type: 'button', onclick: () => this.select(phase.path) }, phase.title)));
  }

  /** A deliverable: how far along it is, who it's for, and what it waits for. */
  private deliverableSections(d: Deliverable, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): void {
    const steps = seg<DeliverableStatus>(DELIVERABLE_STEPS.map((s) => [s, DELIVERABLE_LABEL[s]]), d.status, (v) => {
      if (v !== d.status) void this.act(`Set "${d.title}" to ${DELIVERABLE_LABEL[v].toLowerCase()}`, () => setDeliverableStatus(d, v), d.path);
    }, 'Status');
    steps.classList.add('tl-out-steps');
    this.panel.appendChild(section('Status', steps,
      d.waiting ? h('div', { class: 'tl-panel-note' }, 'It waits for a milestone that isn\'t passed yet. You can still work on it.') : null));
    const gate = d.after ? this.data.byPath.get(d.after) : null;
    const lane = this.data.lanes.find((l) => l.deliverables.includes(d));
    const own = lane?.milestones ?? [];
    const rest = this.data.milestones.filter((m) => !own.includes(m));
    const option = (m: Milestone) => h('option', { value: m.path, selected: m.path === d.after }, `${m.title} · ${formatSpan(m.span, true)}`);
    const pick = h('select', { class: 'dropdown', 'aria-label': 'Waits for' },
      h('option', { value: '', selected: !d.after }, 'Nothing: it can go ahead any time'),
      ...(own.length ? [h('optgroup', { label: lane?.key ? lane.name : 'No project' }, ...own.map(option))] : []),
      ...(rest.length ? [h('optgroup', { label: 'Other projects' }, ...rest.map(option))] : []));
    pick.addEventListener('change', () => {
      const m = pick.value ? this.data.byPath.get(pick.value) : null;
      void this.act(m ? `Make "${d.title}" wait for "${m.title}"` : `Let "${d.title}" go ahead any time`, () => setDeliverableAfter(d, m?.type === 'milestone' ? m : null), d.path);
    });
    this.panel.appendChild(section('Waits for', pick,
      d.afterBroken ? h('div', { class: 'tl-panel-note is-warning' }, `The note says after: ${d.afterBroken}, which isn't a milestone.`) : null,
      gate ? h('button', { class: 'tl-link', type: 'button', onclick: () => this.select(gate.path) }, `Show ${gate.title}`) : null));
    this.panel.appendChild(section('For', h('div', { class: 'tl-panel-note' }, d.forWhom || d.kind ? [d.kind, d.forWhom ? `for ${d.forWhom}` : ''].filter(Boolean).join(' · ') : 'Who it goes to and what it is are kept in the note as for: and kind:.')));
  }

  /** A task that hangs on a milestone. */
  private taskPanel(g: GateTask): void {
    const section = (title: string, ...children: (HTMLElement | null)[]) => h('div', { class: 'tl-panel-section' }, h('div', { class: 'tl-panel-label' }, title), ...children);
    const m = this.data.byPath.get(g.milestone) as Milestone | undefined;
    const tl = timelineByKey(this.data, g.timeline);
    if (tl) this.panel.style.setProperty('--tl-hue', tl.color);
    this.panel.append(
      h('div', { class: 'tl-panel-head' },
        h('div', { class: 'tl-panel-kind' }, `Task${m ? ` · ${m.title}` : ''}`),
        h('button', { class: 'clickable-icon tl-panel-close', type: 'button', title: 'Close', 'aria-label': 'Close details', onclick: () => this.select(null) }, icon('X', 14))),
      h('button', { class: 'tl-panel-title', type: 'button', title: 'Open note', onclick: () => openNote(g.path) }, g.title),
    );
    if (tasks) {
      const svc = tasks;
      const statuses = svc.config.statuses.filter((x) => x.value !== 'none');
      const pick = h('select', { class: 'dropdown', 'aria-label': 'Status' }, ...statuses.map((x) => h('option', { value: x.value, selected: x.value === g.status }, x.label)));
      pick.addEventListener('change', () => {
        const value = pick.value;
        pick.value = g.status;
        void this.setTaskStatus(g, value);
      });
      this.panel.appendChild(section('Status', pick,
        h('button', { class: `btn btn-small${g.done ? '' : ' mod-cta'}`, type: 'button', onclick: () => this.tickTask(g.path) }, g.done ? 'Not done after all' : 'Mark done')));
    }
    this.panel.appendChild(section('When', h('div', { class: 'tl-when-text' }, g.span.kind === 'none' ? 'No dates yet' : formatSpan(g.span)),
      h('div', { class: 'tl-panel-note' }, 'From its scheduled day to its due day, as the task note says.')));
    if (m) {
      const rel = seg<'before' | 'after'>([['before', 'Needed for it'], ['after', 'Waits for it']], g.rel, (v) => {
        if (v !== g.rel) void this.act(`Make "${g.title}" ${v === 'before' ? 'needed for' : 'wait for'} "${m.title}"`, () => setTaskGate(g.path, v, m, m));
      }, 'How it hangs on the milestone');
      this.panel.appendChild(section('Milestone',
        h('button', { class: 'tl-link', type: 'button', onclick: () => this.select(m.path) }, h('span', { class: `tl-glyph${m.span.exact ? '' : ' is-rough'}${m.reached ? ' is-reached' : ''}` }), ` ${m.title}`),
        rel,
        h('div', { class: `tl-panel-note${g.waiting ? ' is-waiting' : ''}` }, taskRelText(g, this.data) + (g.waiting ? '. You can still start it: Cairn asks first.' : m.reached && g.rel === 'after' ? '. It\'s passed, so this can go ahead.' : '.')),
        h('button', { class: 'tl-link', type: 'button', onclick: () => void this.act(`Untie "${g.title}" from "${m.title}"`, () => setTaskGate(g.path, null, null, m)) }, 'Untie it from this milestone')));
    }
    this.panel.appendChild(h('div', { class: 'tl-panel-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => openNote(g.path) }, icon('FileText', 14), 'Open task')));
  }

  /** The When section of a phase: where it starts and where it ends, each as rough or exact as you know it. */
  private phaseWhen(p: Phase, apply: (span: Span) => void, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): HTMLElement {
    const span = p.span;
    const s = span.kind === 'none' ? null : span.start!;
    const e = span.kind === 'none' ? null : span.kind === 'period' && span.end ? span.end : span.start!;
    const join = (a: When, b: When) => (a.precision === b.precision && a.from === b.from ? pointSpan(a) : periodSpan(a, b));
    const summary = span.kind === 'none' ? 'No dates yet' : span.kind === 'point' ? `During ${formatSpan(span)}` : formatSpan(span);
    const when = section('When', h('div', { class: 'tl-when-text' }, summary), this.phaseStatus(p));
    when.classList.add('tl-when');
    const row = (edge: 'start' | 'end') => {
      const w = edge === 'start' ? s : e;
      const set = (nw: When) => apply(edge === 'start' ? join(nw, e ?? nw) : join(s ?? nw, nw));
      return h('div', { class: 'tl-period-row', dataset: { edge } }, h('span', null, edge === 'start' ? 'From' : 'To'),
        w
          ? whenEditor(w, true, set, edge)
          : h('button', { class: 'btn btn-small', type: 'button', onclick: () => set(windowOf('month', this.fallbackDay())) }, edge === 'start' ? 'Set a start' : 'Set an end'));
    };
    when.append(row('start'), row('end'),
      h('div', { class: 'tl-panel-note' }, 'Either end can be rough ("sometime in June") or an exact day. You can also drag the ends of the bar, or pick a milestone under Ends at.'));
    if (span.kind !== 'none') when.appendChild(h('button', { class: 'tl-link tl-clear-dates', type: 'button', onclick: () => apply(NO_SPAN) }, 'Clear dates'));
    return when;
  }

  /** The When section of a phase that ends at a milestone: its own start, and the milestone as its end. */
  private linkedWhen(p: Phase, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): HTMLElement {
    const m = this.data.byPath.get(p.endsAt!) as Milestone;
    const start = m.span.kind === 'none' ? (p.span.kind === 'none' ? null : p.span.start) : p.span.kind === 'period' ? p.span.start : null;
    const apply = (span: Span) => void this.act(`Change the date of "${p.title}"`, () => moveItem(this.data, p, span), p.path);
    const when = section('When', h('div', { class: 'tl-when-text' }, m.span.kind === 'none' ? `${start ? formatWhen(start) : 'No start yet'} to when ${m.title} is reached` : formatSpan(p.span)), this.phaseStatus(p));
    when.classList.add('tl-when');
    when.append(
      h('div', { class: 'tl-period-row' }, h('span', null, 'From'),
        start
          ? whenEditor(start, true, (w) => apply(pointSpan(w)), 'start')
          : h('button', { class: 'btn btn-small', type: 'button', onclick: () => apply(pointSpan(windowOf('month', this.fallbackDay()))) }, 'Add a start')),
      h('div', { class: 'tl-period-row' }, h('span', null, 'To'),
        h('button', { class: 'tl-link tl-ends-at', type: 'button', title: 'Show this milestone', onclick: () => this.select(m.path) },
          h('span', { class: `tl-glyph${m.span.exact ? '' : ' is-rough'}${m.reached ? ' is-reached' : ''}` }), m.title),
        h('span', { class: 'tl-step-when' }, formatSpan(m.span, true))),
      h('div', { class: 'tl-panel-note' }, `This phase ends when ${m.title} is reached. Move ${m.title} and the phase stretches with it.`));
    return when;
  }

  /** How far something moved from the first date it had. */
  private slipSection(item: TimelineItem, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): HTMLElement {
    const slip = slipOf(item);
    const base = item.baseline!;
    const what = item.type === 'phase' ? 'end' : 'date';
    const children: (HTMLElement | null)[] = [];
    if (slip) {
      children.push(h('div', { class: `tl-slip-text${slip.days > 0 ? ' is-later' : ''}` }, `${formatWhen(slip.was)} → ${formatWhen(slip.now)}`, h('span', null, ` · ${slipWords(slip)}`)));
      children.push(h('div', { class: 'tl-panel-note' }, item.type === 'phase' ? `First planned as ${formatSpan(base)}. It's the end that counts.` : `First planned for ${formatSpan(base)}.`));
      children.push(h('button', { class: 'btn btn-small', type: 'button', onclick: () => void this.act(`Make the new ${what} of "${item.title}" the plan`, () => setBaseline(item, item.span)) }, `Make ${formatWhen(slip.now, true)} the plan`));
    } else {
      children.push(h('div', { class: 'tl-panel-note' }, `First planned for ${formatSpan(base)}. It hasn't slipped${item.span.kind !== 'none' && item.span.exact && !base.exact ? ', just got more exact' : ''}.`));
    }
    const sec = section('Slip', ...children);
    sec.classList.add('tl-slip');
    return sec;
  }

  // ------------------------------------------------------------------ project panel

  private projectPanel(lane: Lane): void {
    const section = (title: string, ...children: (HTMLElement | null)[]) => h('div', { class: 'tl-panel-section' }, h('div', { class: 'tl-panel-label' }, title), ...children);
    const health = projectHealth(lane);
    const range = projectRange(lane);
    const why = health.reasons.length ? health.reasons.join(', ') : 'nothing late or slipped';
    const label = (st: ProjectStatus) => PROJECT_STATUS_LABEL[st].toLowerCase();
    const items = [...lane.milestones, ...lane.phases];
    this.panel.append(
      h('div', { class: 'tl-panel-head' },
        h('div', { class: 'tl-panel-kind' }, 'Project'),
        h('button', { class: 'clickable-icon tl-panel-close', type: 'button', title: 'Close', 'aria-label': 'Close details', onclick: () => this.select(null) }, icon('X', 14))),
      lane.path
        ? h('button', { class: 'tl-panel-title', type: 'button', title: 'Open note', onclick: () => openNote(lane.path!) }, lane.name)
        : h('div', { class: 'tl-panel-title' }, lane.name),
    );

    // Status: set in the note, or worked out from the plan.
    const statusSeg = seg<string>(
      (Object.keys(PROJECT_STATUS_LABEL) as ProjectStatus[]).map((k) => [k, PROJECT_STATUS_LABEL[k]]), lane.status ?? '',
      (v) => {
        if (v === lane.status) return;
        void this.act(`Set "${lane.name}" to ${label(v as ProjectStatus)}`, () => setProjectStatus(lane, v as ProjectStatus));
      }, 'Project status');
    statusSeg.classList.add('tl-status-seg');
    const statusNote = lane.status
      ? h('div', { class: 'tl-panel-note' }, health.status && health.status !== lane.status ? `Saved in the project note. From the plan it looks ${label(health.status)}: ${why}.` : 'Saved in the project note.')
      : h('div', { class: 'tl-panel-note' }, health.status ? `Not set, so Cairn works it out: ${label(health.status)} (${why}). Pick one to say it yourself.` : 'Nothing planned yet. Pick one to say how it\'s going.');
    this.panel.appendChild(section('Status', h('div', { class: 'tl-status-now' }, statusPill(lane, health)), statusSeg, statusNote,
      lane.status ? h('button', { class: 'tl-link tl-status-auto', type: 'button', onclick: () => void this.act(`Let Cairn work out how "${lane.name}" is going`, () => setProjectStatus(lane, null)) }, 'Let Cairn work it out') : null,
      lane.path ? null : h('div', { class: 'tl-panel-note' }, `There's no note for ${lane.name} yet. Setting a status or dates makes one.`)));

    // Dates
    const applyDates = (start: When | null, end: When | null) => void this.act(`Change the dates of "${lane.name}"`, () => setProjectDates(lane, start, end));
    const fallback = (edge: 'start' | 'end') => windowOf('month', range ? (edge === 'start' ? range.from : range.to) : this.fallbackDay());
    const row = (edge: 'start' | 'end') => {
      const w = edge === 'start' ? lane.start : lane.end;
      const set = (nw: When) => applyDates(edge === 'start' ? nw : lane.start, edge === 'end' ? nw : lane.end);
      return h('div', { class: 'tl-period-row', dataset: { edge } }, h('span', null, edge === 'start' ? 'From' : 'To'),
        w ? whenEditor(w, true, set, edge) : h('button', { class: 'btn btn-small', type: 'button', onclick: () => set(fallback(edge)) }, edge === 'start' ? 'Set a start' : 'Set an end'));
    };
    const dates = section('Dates',
      h('div', { class: 'tl-when-text' }, range ? rangeText(range) : 'No dates yet'),
      h('div', { class: 'tl-panel-note' }, range && !range.own ? 'From its first to its last milestone or phase. Set dates to say when it should run; anything planned after the end makes it off track.' : 'Saved in the project note as start and end. Anything planned after the end makes it off track.'),
      row('start'), row('end'),
      lane.start || lane.end ? h('button', { class: 'tl-link tl-clear-dates', type: 'button', onclick: () => applyDates(null, null) }, 'Clear dates') : null);
    dates.classList.add('tl-when');
    this.panel.appendChild(dates);

    // How far along
    const reached = lane.milestones.filter((m) => m.reached).length;
    const finished = lane.phases.filter((p) => phaseState(p) === 'done').length;
    const next = nextUp(lane.milestones);
    const link = (i: TimelineItem, text: string, cls = '') => h('button', { class: `tl-list-row ${cls}`, type: 'button', onclick: () => this.reveal(i.path) },
      i.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : h('span', { class: `tl-glyph${i.span.exact ? '' : ' is-rough'}` }), h('span', null, i.title), h('span', { class: 'tl-step-when' }, text));
    const list = h('div', { class: 'tl-list' });
    if (next) list.appendChild(link(next, `next · ${milestoneRel(next)}`, 'is-next'));
    for (const i of health.late) list.appendChild(link(i, itemRel(i), 'is-late'));
    for (const i of health.slipped.filter((x) => !health.late.includes(x))) list.appendChild(link(i, `was ${formatWhen(slipOf(i)!.was, true)}`, 'is-slipped'));
    this.panel.appendChild(section('Progress',
      h('div', { class: 'tl-panel-note' }, `${reached} of ${lane.milestones.length} milestone${lane.milestones.length === 1 ? '' : 's'} reached${lane.phases.length ? ` · ${finished} of ${lane.phases.length} phase${lane.phases.length === 1 ? '' : 's'} finished` : ''}`),
      list.childElementCount ? list : null));

    // The plan to compare against
    const dated = items.filter((i) => i.span.kind !== 'none');
    this.panel.appendChild(section('Slip',
      h('div', { class: 'tl-panel-note' }, 'Cairn remembers the first date each milestone and phase had (baseline in the note), so you can see what slipped. Starting a new round? Make today\'s dates the plan.'),
      dated.length ? h('button', { class: 'btn btn-small', type: 'button', onclick: () => void this.act(`Make today's dates of "${lane.name}" the plan`, async () => { for (const i of dated) await setBaseline(i, i.span); }) }, 'Make today\'s dates the plan') : null));

    this.panel.appendChild(h('div', { class: 'tl-panel-foot tl-project-foot' },
      this.mode === 'feed' ? null : h('button', { class: 'btn', type: 'button', onclick: () => { this.feedLane = lane.key; this.mode = 'feed'; this.changed(); } }, icon('ListTree', 14), 'Show as feed'),
      lane.path ? h('button', { class: 'btn', type: 'button', onclick: () => openNote(lane.path!) }, icon('FileText', 14), 'Open note') : null));
  }

  /** "In progress · ends in 9 days". */
  private phaseStatus(p: Phase): HTMLElement | null {
    const st = phaseState(p);
    if (!st) return null;
    const rel = phaseRel(p);
    return h('div', { class: `tl-phase-status is-${st}` }, h('span', { class: 'tl-phase-dot' }), PHASE_STATE_LABEL[st], rel && rel !== 'finished' ? ` · ${rel}` : '');
  }

  /** What a phase waits for, and whether it's in order. */
  private afterSection(p: Phase, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): HTMLElement {
    const preds = p.after.map((a) => this.data.byPath.get(a)).filter((x): x is TimelineItem => !!x);
    const glyph = (x: TimelineItem) => (x.type === 'phase' ? h('span', { class: 'tl-chip-bar' }) : x.type === 'deliverable' ? docGlyph() : h('span', { class: `tl-glyph${x.span.exact ? '' : ' is-rough'}${x.reached ? ' is-reached' : ''}` }));
    const endText = (x: TimelineItem) => {
      if (x.span.kind === 'none') return 'no date yet';
      if (x.type === 'milestone') return formatSpan(x.span, true);
      const e = x.span.kind === 'period' && x.span.end ? x.span.end : x.span.start!;
      return `ends ${formatWhen(e, true)}`;
    };
    const list = h('div', { class: 'tl-list tl-after-list' });
    for (const x of preds) {
      list.appendChild(h('div', { class: 'tl-list-row tl-after-row', dataset: { path: x.path } }, glyph(x),
        h('button', { class: 'tl-link', type: 'button', title: `Show ${x.title}`, onclick: () => this.select(x.path) }, x.title),
        h('span', { class: 'tl-step-when' }, endText(x)),
        h('button', { class: 'clickable-icon tl-after-remove', type: 'button', title: `Don't wait for ${x.title}`, 'aria-label': `Don't wait for ${x.title}`, onclick: () => void this.act(`Stop "${p.title}" waiting for "${x.title}"`, () => setAfter(this.data, p, p.after.filter((a) => a !== x.path)), p.path) }, icon('X', 12))));
    }
    // Anything it could wait for: not itself, not what it already waits for, and nothing that waits for it.
    const lane = this.data.lanes.find((l) => l.phases.includes(p));
    const ok = (x: TimelineItem) => x !== p && !p.after.includes(x.path) && !waitsFor(this.data, x.path, p.path);
    const option = (x: TimelineItem) => h('option', { value: x.path }, `${x.title} · ${endText(x)}`);
    const ownItems = lane ? [...lane.phases, ...lane.milestones].filter(ok) : [];
    const rest = [...this.data.phases, ...this.data.milestones].filter((x) => ok(x) && !ownItems.includes(x));
    const add = h('select', { class: 'dropdown', 'aria-label': 'Starts after' },
      h('option', { value: '', selected: true }, preds.length ? 'Also wait for…' : 'Pick what it waits for…'),
      ...(ownItems.length ? [h('optgroup', { label: lane?.key ? lane.name : 'No project' }, ...ownItems.map(option))] : []),
      ...(rest.length ? [h('optgroup', { label: 'Other projects' }, ...rest.map(option))] : []));
    add.addEventListener('change', () => {
      const x = add.value ? this.data.byPath.get(add.value) : null;
      if (x) void this.act(`Make "${p.title}" start after "${x.title}"`, () => setAfter(this.data, p, [...p.after, x.path]), p.path);
    });
    const by = p.earliestBy ? this.data.byPath.get(p.earliestBy) : null;
    const lim = by ? limitOf(by) : null;
    const notes: (HTMLElement | null)[] = [];
    if (p.afterCycle) notes.push(h('div', { class: 'tl-panel-note is-warning' }, `${p.title} waits for something that waits for it, so Cairn can't keep them in order. Remove one of the links.`));
    if (p.afterBroken.length) notes.push(h('div', { class: 'tl-panel-note is-warning' }, `The note says after: ${p.afterBroken.join(', ')}, which isn't a milestone or phase.`));
    if (p.conflict && by && lim) {
      notes.push(h('div', { class: 'tl-panel-note is-warning tl-after-conflict' }, p.startDerived ? `It ends before ${by.title} is done (${formatWhen(lim.when)}).` : `It starts before ${by.title} is done (${formatWhen(lim.when)}).`));
      if (!p.startDerived) notes.push(h('button', { class: 'btn btn-small mod-cta tl-after-fix', type: 'button', onclick: () => void this.act(`Move "${p.title}" after "${by.title}"`, () => pushPhase(this.data, p, p.earliest!)) }, `Move it to start after ${by.title}`));
    } else if (by && lim) {
      notes.push(h('div', { class: 'tl-panel-note' }, p.startDerived
        ? `It starts right after ${by.title} (${formatWhen(lim.when)}) and moves with it. Give it a start of its own to wait longer.`
        : `It can't start before ${by.title} is done (${formatWhen(lim.when)}). If that moves later, this phase is pushed along.`));
    } else if (!preds.length && !p.afterBroken.length) {
      notes.push(h('div', { class: 'tl-panel-note' }, 'Pick a phase or milestone that has to be done first. Moving it later then pushes this phase along. You can also drag the start of the bar onto it.'));
    }
    const sec = section('Starts after', preds.length ? list : null, add, ...notes);
    sec.classList.add('tl-after');
    return sec;
  }

  private phaseSections(p: Phase, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): void {
    // Ends at: its own date, or a milestone.
    const lane = this.data.lanes.find((l) => l.phases.includes(p));
    const own = lane?.milestones ?? [];
    const rest = this.data.milestones.filter((m) => !own.includes(m));
    const option = (m: Milestone) => h('option', { value: m.path, selected: m.path === p.endsAt }, `${m.title} · ${formatSpan(m.span, true)}`);
    const ends = h('select', { class: 'dropdown', 'aria-label': 'Ends at' },
      h('option', { value: '', selected: !p.endsAt }, 'Its own date'),
      ...(own.length ? [h('optgroup', { label: lane?.key ? lane.name : 'No project' }, ...own.map(option))] : []),
      ...(rest.length ? [h('optgroup', { label: 'Other projects' }, ...rest.map(option))] : []));
    ends.addEventListener('change', () => {
      const m = ends.value ? this.data.byPath.get(ends.value) : null;
      void this.act(m ? `Make "${p.title}" end at "${m.title}"` : `Give "${p.title}" its own end`, () => (m?.type === 'milestone' ? linkPhaseEnd(p, m) : unlinkPhaseEnd(this.data, p)), p.path);
    });
    this.panel.appendChild(this.afterSection(p, section));
    this.panel.appendChild(section('Ends at', ends, p.endsAt ? null : h('div', { class: 'tl-panel-note' }, 'Pick the milestone this phase leads to, and its end follows that milestone. You can also drag the end of the bar onto it.')));

    const list = h('div', { class: 'tl-list' });
    for (const s of p.steps) {
      const linked = s.milestonePath ? this.data.byPath.get(s.milestonePath) : null;
      const box = h('input', { type: 'checkbox', class: 'task-checkbox', checked: s.checked === true, 'aria-label': s.text });
      box.addEventListener('change', () => {
        const checked = box.checked;
        void this.act(`${checked ? 'Tick' : 'Untick'} "${s.text}"`, async () => {
          if (linked?.type === 'milestone') await setReached(linked, checked);
          await toggleStep(p, s, checked);
        });
      });
      list.appendChild(h('div', { class: `tl-list-row is-step${s.checked ? ' is-done' : ''}` }, box,
        linked ? h('button', { class: 'tl-link', type: 'button', title: 'Show this milestone', onclick: () => this.select(linked.path) }, s.text) : h('span', { class: 'tl-step-text' }, s.text),
        h('span', { class: 'tl-step-when' }, s.span.kind === 'none' ? '' : formatSpan(s.span, true))));
    }
    const add = h('input', { type: 'text', class: 'text-input', placeholder: 'Add a step, e.g. 2027-03 Wireframes', 'aria-label': 'Add a step' });
    add.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !add.value.trim()) return;
      e.preventDefault();
      const text = add.value;
      add.value = '';
      void this.act(`Add step "${text.trim()}"`, () => addStep(p, text));
    });
    this.panel.appendChild(section(`Track${p.steps.length ? ` · ${p.stepsDone} of ${p.steps.length} done` : ''}`,
      p.steps.length ? list : h('div', { class: 'tl-panel-note' }, 'The bullets in this phase\'s note are its steps. Start a bullet with a date to place it on the bar.'),
      add));
    const inSteps = new Set(p.steps.map((s) => s.milestonePath).filter(Boolean));
    const others = this.data.milestones.filter((m) => m.phasePath === p.path && !inSteps.has(m.path));
    const ms = h('div', { class: 'tl-list' });
    for (const m of others) ms.appendChild(h('button', { class: 'tl-list-row', type: 'button', onclick: () => this.select(m.path) }, h('span', { class: `tl-glyph${m.span.exact ? '' : ' is-rough'}${m.reached ? ' is-reached' : ''}` }), h('span', null, m.title), h('span', { class: 'tl-step-when' }, formatSpan(m.span, true))));
    this.panel.appendChild(section('Milestones', others.length ? ms : null,
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => this.newItem({ type: 'milestone', project: p.project?.name ?? '', phasePath: p.path }) }, icon('Plus', 13), 'Add milestone to this phase')));
  }
}

// ------------------------------------------------------------------ new milestone / phase

class NewItemModal extends Modal {
  constructor(data: TimelineData, init: Partial<NewInit>, onCreated: (path: string, span: Span) => void) {
    super('', 'tl-new-modal');
    let type: NewKind = init.type ?? 'milestone';
    const heading = h('div', { class: 'modal-title' });
    const title = h('input', { type: 'text', class: 'text-input', placeholder: 'Name', 'aria-label': 'Name' });
    const listId = `tl-projects-${Date.now()}`;
    const project = h('input', { type: 'text', class: 'text-input', value: init.project ?? '', placeholder: 'Project (a note name)', list: listId, 'aria-label': 'Project' });
    const projects = h('datalist', { id: listId }, ...[...new Set(data.lanes.filter((l) => l.key).map((l) => l.name))].map((n) => h('option', { value: n })));
    // Which timeline it goes in: that decides the folder the note is made in.
    const timeline = h('select', { class: 'dropdown', 'aria-label': 'Timeline' }, ...data.timelines.map((t) => h('option', { value: t.key, selected: t.key === (init.timeline ?? null) }, t.name)));
    if (init.timeline == null && data.timelines.length) {
      const byProject = data.lanes.find((l) => l.key && l.name.toLowerCase() === (init.project ?? '').toLowerCase());
      timeline.value = byProject?.timeline ?? data.timelines[0].key;
    }
    const timelineRow = h('label', { class: 'tl-form-row' }, h('span', null, 'Timeline'), timeline);
    timelineRow.hidden = data.timelines.length < 2;
    const phase = h('select', { class: 'dropdown', 'aria-label': 'Phase' });
    const gate = h('select', { class: 'dropdown', 'aria-label': 'Waits for' });
    const when = h('input', { type: 'text', class: 'text-input', value: init.when ?? '', placeholder: 'Leave empty, or 2027-Q2, 2027-06, 2027-06-17, 2027-06..2027-06-30', spellcheck: false, 'aria-label': 'When' });
    const until = h('input', { type: 'text', class: 'text-input', placeholder: 'Leave empty, or 2027-06, 2027-06-30', spellcheck: false, 'aria-label': 'To' });
    const whenLabel = h('span', null, 'When');
    const untilRow = h('label', { class: 'tl-form-row' }, h('span', null, 'To'), until);
    const preview = h('div', { class: 'tl-panel-note' });
    const phaseRow = h('label', { class: 'tl-form-row' }, h('span', null, 'Phase'), phase);
    const gateRow = h('label', { class: 'tl-form-row' }, h('span', null, 'Waits for'), gate);
    const fillLists = () => {
      clear(phase);
      clear(gate);
      phase.appendChild(h('option', { value: '' }, 'None'));
      gate.appendChild(h('option', { value: '' }, 'Nothing'));
      const wanted = project.value.trim().toLowerCase();
      const inTl = (i: TimelineItem) => data.timelines.length < 2 || i.timeline === timeline.value;
      for (const p of data.phases) {
        if (!inTl(p) || (wanted && p.project?.name.toLowerCase() !== wanted)) continue;
        phase.appendChild(h('option', { value: p.path, selected: p.path === init.phasePath }, p.title));
      }
      for (const m of data.milestones) {
        if (!inTl(m)) continue;
        gate.appendChild(h('option', { value: m.path, selected: m.path === init.afterPath }, `${m.title} · ${formatSpan(m.span, true)}`));
      }
    };
    const readSpan = (): Span => {
      const from = parseSpanText(when.value);
      if (type !== 'phase' || !until.value.trim() || from.invalid || from.kind === 'period') return from;
      const to = parseSpanText(until.value);
      if (to.invalid || to.kind !== 'point' || !to.start) return to.invalid ? to : from;
      return from.start ? periodSpan(from.start, to.start) : to;
    };
    const update = () => {
      heading.textContent = `New ${KIND_NAME[type]}`;
      phaseRow.hidden = type !== 'milestone';
      gateRow.hidden = type !== 'deliverable';
      untilRow.hidden = type !== 'phase';
      whenLabel.textContent = type === 'phase' ? 'From' : type === 'deliverable' ? 'Due' : 'When';
      when.placeholder = type === 'phase' ? 'Leave empty, or 2027-03, 2027-03-15, 2027-Q2' : 'Leave empty, or 2027-Q2, 2027-06, 2027-06-17, 2027-06..2027-06-30';
      const s = readSpan();
      preview.textContent = s.invalid ? `Couldn't read "${s.invalid}".` : s.kind === 'none' ? 'No date yet. You can sharpen it later.' : formatSpan(s);
      preview.classList.toggle('is-warning', !!s.invalid);
    };
    const create = async () => {
      const name = title.value.trim();
      const span = readSpan();
      if (!name) return title.focus();
      if (span.invalid) return when.focus();
      this.close();
      try {
        const file = await createItem({
          type, title: name, project: project.value, span, timeline: data.timelines.length ? timeline.value : null,
          phasePath: type === 'milestone' ? phase.value || null : null, afterPath: type === 'deliverable' ? gate.value || null : null,
        }, data);
        onCreated(file.path, span);
      } catch (e) {
        notice(`Couldn't create it: ${e}`);
      }
    };
    for (const input of [title, project, when, until]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          void create();
        }
      });
    }
    project.addEventListener('input', () => {
      const lane = data.lanes.find((l) => l.key && l.name.toLowerCase() === project.value.trim().toLowerCase());
      if (lane) timeline.value = lane.timeline;
      fillLists();
    });
    timeline.addEventListener('change', fillLists);
    when.addEventListener('input', update);
    until.addEventListener('input', update);
    const kinds: [NewKind, string][] = [['milestone', 'Milestone'], ['phase', 'Phase'], ['deliverable', 'Deliverable']];
    this.content.append(
      heading,
      seg<NewKind>(kinds, type, (v) => { type = v; this.content.querySelectorAll('.tl-switch button').forEach((b, i) => b.classList.toggle('is-active', kinds[i]?.[0] === v)); update(); }, 'Kind'),
      h('label', { class: 'tl-form-row' }, h('span', null, 'Name'), title),
      timelineRow,
      h('label', { class: 'tl-form-row' }, h('span', null, 'Project'), project, projects),
      phaseRow,
      gateRow,
      h('label', { class: 'tl-form-row' }, whenLabel, when),
      untilRow,
      preview,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'),
        h('button', { class: 'btn mod-cta', type: 'button', onclick: () => void create() }, 'Create')),
    );
    fillLists();
    update();
    setTimeout(() => title.focus());
  }
}

/** Name a new timeline. It becomes a folder at the top of the vault. */
class NewTimelineModal extends Modal {
  constructor(data: TimelineData, onCreate: (name: string) => Promise<void>) {
    super('New timeline', 'tl-new-modal tl-new-timeline');
    const name = h('input', { type: 'text', class: 'text-input', placeholder: 'e.g. Study, Home, Work', 'aria-label': 'Name', spellcheck: false });
    const note = h('div', { class: 'tl-panel-note' });
    const ok = h('button', { class: 'btn mod-cta', type: 'button' }, 'Create') as HTMLButtonElement;
    let busy = false;
    const update = () => {
      const v = name.value.trim();
      const problem = v ? timelineNameProblem(data, v) : null;
      const there = v && !problem ? [...app.vault.folders].find((f) => !f.includes('/') && f.toLowerCase() === v.toLowerCase()) : null;
      note.classList.toggle('is-warning', !!problem);
      note.textContent = problem
        ?? (there ? `The ${there} folder is already there: it becomes this timeline, and what's in it tagged #milestone, #phase or #deliverable shows up on it.`
          : v ? `Makes a folder called ${v} at the top of your vault. Everything you plan on this timeline is saved there, and gets its own colour.`
            : 'A timeline is a folder at the top of your vault. Everything you plan on it is saved there, and gets its own colour.');
      ok.disabled = !v || !!problem || busy;
    };
    const create = async () => {
      if (ok.disabled) return;
      busy = true;
      update();
      try {
        await onCreate(name.value.trim());
        this.close();
      } catch (e) {
        busy = false;
        update();
        note.classList.add('is-warning');
        note.textContent = `Couldn't make it: ${e instanceof Error ? e.message : String(e)}`;
      }
    };
    ok.addEventListener('click', () => void create());
    name.addEventListener('input', update);
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void create();
      }
    });
    this.content.append(
      h('label', { class: 'tl-form-row' }, h('span', null, 'Name'), name),
      note,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'),
        ok),
    );
    update();
    setTimeout(() => name.focus());
  }
}

// ------------------------------------------------------------------ ```timeline blocks in notes

/**
 * A compact, read-only timeline inside a note. Options (all optional):
 *   project: Website relaunch, Garden plan   (default: this note's project)
 *   year: 2027                               (or  from: 2027-04  and  months: 6)
 *   view: agenda                             (or  view: feed  for one project told top to bottom)
 * Lines that start with "-" are quick milestones typed right in the block.
 */
function renderBlock(source: string, el: HTMLElement, sourcePath: string): void {
  const opts: Record<string, string> = {};
  const inline: Milestone[] = [];
  const file = app.vault.getFile(sourcePath);
  for (const line of source.split('\n')) {
    const bullet = /^\s*[-*+]\s+(?:\[(.)\]\s+)?(.+?)\s*$/.exec(line);
    if (bullet && file) {
      const { span, rest } = splitLeadingDate(bullet[2]);
      inline.push({ type: 'milestone', path: sourcePath, file, title: rest.replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1'), timeline: '', span, dateKey: 'date', project: null, reached: bullet[1] != null && bullet[1] !== ' ', phasePath: null, doneWhen: [], needed: [], waiting: [], outs: [], tasksDone: 0, tasksTotal: 0, openTasks: [], baseline: null });
      continue;
    }
    const kv = /^\s*([A-Za-z]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (kv) opts[kv[1].toLowerCase()] = kv[2];
  }
  el.classList.add('tl-embed');
  const head = h('div', { class: 'tl-embed-head' });
  const body = h('div');
  el.replaceChildren(head, body);

  const draw = () => {
    const data = collectTimeline();
    let lanes = data.lanes;
    const wanted = (opts.project ?? '').split(',').map((s) => s.trim().replace(/^\[\[|\]\]$/g, '').toLowerCase()).filter(Boolean);
    const self = data.byPath.get(sourcePath);
    if (wanted.length) lanes = lanes.filter((l) => wanted.includes(l.name.toLowerCase()));
    else if (lanes.some((l) => l.path === sourcePath)) lanes = lanes.filter((l) => l.path === sourcePath);
    else if (self?.project) lanes = lanes.filter((l) => l.key === self.project!.key);
    if (inline.length) lanes = [{ key: `inline:${sourcePath}`, name: file?.basename ?? 'This note', path: null, timeline: '', phases: [], milestones: inline, deliverables: [], status: null, start: null, end: null }, ...(wanted.length || !inline.length ? lanes : [])];
    const shown: TimelineData = { ...data, lanes, milestones: lanes.flatMap((l) => l.milestones), phases: lanes.flatMap((l) => l.phases), deliverables: lanes.flatMap((l) => l.deliverables) };
    const months = Math.min(24, Math.max(1, Number(opts.months) || 12));
    const from = opts.from ? parseWhen(opts.from) : null;
    const start = from ? parts(from.from) : { y: Number(opts.year) || defaultYear(shown), m: 0 };
    const win = makeWindow(start.y, start.m, months);
    head.replaceChildren(
      h('span', { class: 'tl-embed-range' }, rangeLabel(win)),
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => void openTimeline({ year: start.y, month: start.m, months: [3, 6, 12].includes(months) ? months : 12 }) }, icon('Milestone', 13), 'Open timeline'));
    const onOpen = (path: string) => openNote(path);
    const view = (opts.view ?? '').toLowerCase();
    if (view === 'feed') {
      head.replaceChildren(head.lastChild!);
      if (lanes[0]) renderFeed(body, shown, { lane: lanes[0], selected: null, compact: true, onOpen });
      else body.replaceChildren(h('div', { class: 'pane-empty' }, 'No project to show.'));
    } else if (view === 'agenda') renderAgenda(body, shown, { win, selected: null, showSteps: true, onSelect: (i) => openNote(i.path), onOpen });
    else if (!renderLanes(body, shown, { win, selected: null, compact: true, onOpen })) requestAnimationFrame(() => el.isConnected && body.clientWidth > 60 && renderLanes(body, shown, { win, selected: null, compact: true, onOpen }));
  };
  const redraw = debounce(() => {
    if (!el.isConnected) return off();
    draw();
  }, 200);
  const unsub = app.vault.on('changed', redraw);
  const ro = new ResizeObserver(redraw);
  const off = () => {
    unsub();
    ro.disconnect();
  };
  ro.observe(el);
  requestAnimationFrame(draw);
}

async function openTimeline(state: Record<string, unknown> = {}): Promise<TimelineView> {
  const leaf = await app.workspace.openView('timeline', state);
  const view = leaf.view as TimelineView;
  if (Object.keys(state).length) await view.setState({ type: 'timeline', state });
  return view;
}

export function registerTimeline(): void {
  app.workspace.registerView('timeline', (leaf) => new TimelineView(leaf));
  app.commands.add({ id: 'open-timeline', name: 'Timeline: Open timeline', icon: 'Milestone', run: () => void openTimeline() });
  app.commands.add({ id: 'new-milestone', name: 'Timeline: Create new milestone', run: async () => (await openTimeline()).newItem({ type: 'milestone' }) });
  app.commands.add({ id: 'new-phase', name: 'Timeline: Create new phase', run: async () => (await openTimeline()).newItem({ type: 'phase' }) });
  app.commands.add({ id: 'new-deliverable', name: 'Timeline: Create new deliverable', run: async () => (await openTimeline()).newItem({ type: 'deliverable' }) });
  app.commands.add({ id: 'new-timeline', name: 'Timeline: Create new timeline', run: async () => (await openTimeline()).newTimeline() });
  // Ctrl+Z on the timeline undoes the last change made there (typing in a field keeps its own undo).
  const onTimeline = () => {
    const view = app.workspace.activeLeaf?.view;
    const focus = document.activeElement as HTMLElement | null;
    return view instanceof TimelineView && !view.el.hidden && !focus?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  };
  app.commands.add({ id: 'timeline-undo', name: 'Timeline: Undo', icon: 'Undo2', hotkeys: ['Mod+Z'], check: onTimeline, run: () => timelineHistory.undo() });
  app.commands.add({ id: 'timeline-redo', name: 'Timeline: Redo', icon: 'Redo2', hotkeys: ['Mod+Shift+Z', 'Mod+Y'], check: onTimeline, run: () => timelineHistory.redo() });
  // Export a picture of the plan for a status meeting (opens the timeline first if needed).
  const exportAs = async (format: 'pdf' | 'png') => {
    const view = app.workspace.activeLeaf?.view;
    (view instanceof TimelineView ? view : await openTimeline()).exportDialog(format);
  };
  app.commands.add({ id: 'timeline-export-pdf', name: 'Timeline: Export to PDF…', icon: 'Download', run: () => void exportAs('pdf') });
  app.commands.add({ id: 'timeline-export-png', name: 'Timeline: Export as image (PNG)…', icon: 'Image', run: () => void exportAs('png') });
  app.layout.addRibbon({ id: 'timeline', icon: 'Milestone', title: 'Open timeline', run: () => void openTimeline() });
  registerCodeBlock('timeline', (source, el, ctx) => renderBlock(source, el, ctx.sourcePath));
}

export type { Lane, TimelineItem };
