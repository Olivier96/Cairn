import { app } from '../app';
import { debounce } from '../core/events';
import { registerCodeBlock } from '../core/extensions';
import { h, icon, clear } from '../ui/dom';
import { Menu, showMenu, MenuEntry } from '../ui/menu';
import { Modal, notice } from '../ui/modal';
import { Leaf, View, ViewState } from '../ui/workspace';
import { QuickAddModal } from './tasks-view';
import { addStep, collectTimeline, createItem, Lane, linkPhaseEnd, Milestone, moveItem, Phase, setReached, TimelineData, TimelineItem, toggleStep, unlinkPhaseEnd } from './timeline-data';
import { NO_SPAN, Precision, Span, When, dayNum, formatSpan, formatWhen, parseSpanText, parseWhen, parts, periodSpan, pointSpan, spanToString, splitLeadingDate, todayNum, whenToString, windowOf, withPrecision } from './timeline-dates';
import { isOverdue, makeWindow, planSharpness, renderAgenda, renderLanes, stage, ViewWindow } from './timeline-render';
import './timeline.css';

type Mode = 'lanes' | 'agenda';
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
  data: TimelineData;
  private toolbar: HTMLElement;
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
    this.content = h('div', { class: 'tl-content' });
    this.main = h('div', { class: 'tl-main' }, this.content);
    this.panel = h('aside', { class: 'tl-panel', 'aria-label': 'Details' });
    this.el.append(this.toolbar, h('div', { class: 'tl-split' }, this.main, this.panel));
    this.unsubs.push(app.vault.on('changed', () => this.refresh()), app.on('settings-changed', () => this.refresh()));
    this.ro = new ResizeObserver(() => {
      const w = this.main.clientWidth;
      if (this.visible && this.mode === 'lanes' && Math.abs(w - this.lastWidth) > 2) this.renderMain();
    });
    this.ro.observe(this.main);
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
    return { type: 'timeline', state: { mode: this.mode, year: this.year, month: this.month, months: this.months, hidden: [...this.hidden], showSteps: this.showSteps } };
  }

  async setState(state: ViewState): Promise<void> {
    const s = state.state ?? {};
    if (s.mode === 'lanes' || s.mode === 'agenda') this.mode = s.mode;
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
    this.render();
  }

  render(): void {
    this.renderToolbar();
    this.renderMain();
    this.renderPanel();
  }

  private renderToolbar(): void {
    clear(this.toolbar);
    const w = this.win;
    const today = parts(todayNum());
    const goToday = () => this.setWindow(today.y, Math.floor(today.m / this.months) * this.months);
    const zoom = (n: number) => {
      const t = todayNum();
      const anchor = parts(t >= w.start && t <= w.end ? t : w.start);
      this.setWindow(anchor.y, Math.floor(anchor.m / n) * n, n);
    };
    const sharp = planSharpness(this.data, this.hidden);
    const newMenu = (e: MouseEvent) =>
      showMenu(e, [
        { title: 'New milestone', icon: 'Milestone', onClick: () => this.newItem({ type: 'milestone' }) },
        { title: 'New phase', icon: 'Rows3', onClick: () => this.newItem({ type: 'phase' }) },
      ]);
    const lanesMenu = (e: MouseEvent) => {
      const entries: MenuEntry[] = this.data.lanes.map((l) => ({
        title: l.name,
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
    const shownLanes = this.data.lanes.length - this.data.lanes.filter((l) => this.hidden.has(l.key)).length;
    this.toolbar.append(
      h('div', { class: 'tl-nav' },
        h('button', { class: 'clickable-icon', type: 'button', title: 'Earlier', 'aria-label': 'Earlier', onclick: () => this.setWindow(this.year, this.month - this.months) }, icon('ChevronLeft', 16)),
        h('div', { class: 'tl-range' }, rangeLabel(w)),
        h('button', { class: 'clickable-icon', type: 'button', title: 'Later', 'aria-label': 'Later', onclick: () => this.setWindow(this.year, this.month + this.months) }, icon('ChevronRight', 16)),
        h('button', { class: 'btn btn-small', type: 'button', onclick: goToday }, 'Today')),
      seg<string>([['12', 'Year'], ['6', 'Half'], ['3', 'Quarter']], String(this.months), (v) => zoom(Number(v)), 'Zoom'),
      seg<Mode>([['lanes', 'Lanes'], ['agenda', 'Agenda']], this.mode, (v) => { this.mode = v; this.changed(); }, 'View'),
      h('div', { class: 'tl-sharp', title: 'How much of the plan has exact dates' },
        h('div', { class: 'tl-sharp-top' }, h('span', null, 'Plan sharpness'), h('b', null, `${sharp.pct}%`)),
        h('div', { class: 'tl-sharp-bar' }, h('div', { style: { width: `${sharp.pct}%` } })),
        h('div', { class: 'tl-sharp-sub' }, `${sharp.exact} exact · ${sharp.rough} rough · ${sharp.undated} no date`)),
      h('div', { class: 'tl-toolbar-end' },
        this.mode === 'agenda' ? h('button', { class: `btn btn-small${this.showSteps ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(this.showSteps), onclick: () => { this.showSteps = !this.showSteps; this.changed(); } }, 'Phase steps') : null,
        h('button', { class: 'btn btn-small', type: 'button', onclick: lanesMenu }, icon('Filter', 13), `Projects (${shownLanes})`),
        h('button', { class: 'btn btn-small mod-cta', type: 'button', onclick: newMenu }, icon('Plus', 13), 'New')),
    );
  }

  private renderMain(): void {
    this.lastWidth = this.main.clientWidth;
    this.content.className = 'tl-content';
    if (!this.data.milestones.length && !this.data.phases.length) {
      clear(this.content);
      this.content.appendChild(
        h('div', { class: 'tl-empty' },
          h('div', { class: 'tl-empty-title' }, 'Plan your year'),
          h('p', null, 'A milestone is a moment you tick off, like "Beta live": a note tagged #milestone. A phase is a stretch of work you\'re in, like "Build": a note tagged #phase, whose bullets are the steps along the way. A phase can end at a milestone, and then moves with it. Give either one a project to put it in that project\'s lane.'),
          h('p', null, 'Dates can start rough and get sharper: leave it empty, or write 2027-Q2, 2027-06, 2027-06-17, or a period like 2027-06..2027-06-30.'),
          h('div', { class: 'tl-empty-actions' },
            h('button', { class: 'btn mod-cta', type: 'button', onclick: () => this.newItem({ type: 'milestone' }) }, icon('Plus', 14), 'New milestone'),
            h('button', { class: 'btn', type: 'button', onclick: () => this.newItem({ type: 'phase' }) }, 'New phase'))),
      );
      return;
    }
    const onOpen = (path: string) => openNote(path);
    if (this.mode === 'agenda') {
      renderAgenda(this.content, this.data, { win: this.win, selected: this.selected, hidden: this.hidden, showSteps: this.showSteps, onSelect: (i) => this.select(i.path), onOpen, onMove: (item, span) => this.move(item, span) });
      return;
    }
    renderLanes(this.content, this.data, {
      win: this.win,
      selected: this.selected,
      hidden: this.hidden,
      onSelect: (i) => this.select(i.path),
      onOpen,
      onMove: (item, span, endDelta) => this.move(item, span, endDelta),
      onLink: (phase, m) => {
        this.selected = phase.path;
        void linkPhaseEnd(phase, m).then(() => notice(`${phase.title} now ends at ${m.title}.`)).catch((e) => notice(`Couldn't link them: ${e}`));
      },
      onAdd: (lane, day, anchor) => {
        const init = { project: lane.key ? lane.name : '', when: day == null ? '' : whenToString(windowOf('month', day)) };
        if (!anchor) return this.newItem({ type: 'milestone', ...init });
        new Menu([
          { title: `New milestone in ${lane.name}`, icon: 'Milestone', onClick: () => this.newItem({ type: 'milestone', ...init }) },
          { title: `New phase in ${lane.name}`, icon: 'Rows3', onClick: () => this.newItem({ type: 'phase', ...init }) },
        ]).showBelow(anchor);
      },
    });
  }

  private move(item: TimelineItem, span: Span, endDelta?: number): void {
    this.selected = item.path;
    void moveItem(this.data, item, span, endDelta).catch((e) => notice(`Couldn't save the date: ${e}`));
  }

  newItem(init: Partial<{ type: 'milestone' | 'phase'; project: string; phasePath: string; when: string }>): void {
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
    clear(this.panel);
    const item = this.selected ? this.data.byPath.get(this.selected) : null;
    if (!item) {
      this.panel.append(
        h('div', { class: 'tl-panel-hint' }, 'Select a milestone or phase to refine it.'),
        h('div', { class: 'tl-legend' },
          h('div', null, h('span', { class: 'tl-glyph is-rough' }), 'Rough date: sometime in a quarter, month or week'),
          h('div', null, h('span', { class: 'tl-glyph' }), 'Exact day'),
          h('div', null, h('span', { class: 'tl-glyph is-reached' }), 'Reached'),
          h('div', null, h('span', { class: 'tl-chip-bar' }), 'Phase, with a dot for each step'),
          h('div', null, 'Drag a bar or milestone to move it, or drag its edge to stretch it. Double-click an edge to make it rough or exact. Drop the end of a phase on a milestone to make the phase end there.'),
          h('div', null, 'Drag a "no date yet" chip onto a lane, or onto a month in the Agenda, to give it a month. The + next to a project adds a milestone or phase to it; double-clicking a lane adds a milestone in that month.')),
      );
      return;
    }
    const lane = this.data.lanes.find((l) => (item.type === 'milestone' ? l.milestones.includes(item) : l.phases.includes(item)));
    const apply = (span: Span) => void moveItem(this.data, item, span).catch((e) => notice(`Couldn't save the date: ${e}`));
    const section = (title: string, ...children: (HTMLElement | null)[]) => h('div', { class: 'tl-panel-section' }, h('div', { class: 'tl-panel-label' }, title), ...children);

    this.panel.append(
      h('div', { class: 'tl-panel-head' },
        h('div', { class: 'tl-panel-kind' }, `${item.type === 'milestone' ? 'Milestone' : 'Phase'}${lane?.key ? ` · ${lane.name}` : ''}`),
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
        when = section('When',
          h('div', { class: `tl-when-text${isOverdue(item) ? ' is-overdue' : ''}` }, formatSpan(span), isOverdue(item) ? ' · overdue' : ''),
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

    // Stage
    const st = stage(item);
    const stageRow = h('div', { class: 'tl-stages' },
      h('span', { class: st === 'hopeful' ? 'is-active' : '' }, 'Hopeful'),
      h('span', { class: st === 'planned' ? 'is-active' : '' }, 'Planned'),
      item.type === 'milestone' ? h('span', { class: st === 'reached' ? 'is-active' : '' }, 'Reached') : null);
    this.panel.appendChild(section('Stage', stageRow,
      item.type === 'milestone'
        ? h('button', { class: `btn btn-small${item.reached ? '' : ' mod-cta'}`, type: 'button', onclick: () => void setReached(item, !item.reached) }, item.reached ? 'Not reached after all' : 'Mark reached')
        : null));

    if (item.type === 'milestone') this.milestoneSections(item, section);
    else this.phaseSections(item, section);

    this.panel.appendChild(h('div', { class: 'tl-panel-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => openNote(item.path) }, icon('FileText', 14), 'Open note')));
  }

  private milestoneSections(m: Milestone, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): void {
    const phase = m.phasePath ? this.data.byPath.get(m.phasePath) : null;
    if (phase) this.panel.appendChild(section('Phase', h('button', { class: 'tl-link', type: 'button', onclick: () => this.select(phase.path) }, phase.title)));
    const list = h('div', { class: 'tl-list' });
    for (const t of m.openTasks.slice(0, 8)) list.appendChild(h('button', { class: 'tl-list-row', type: 'button', onclick: () => openNote(t.path) }, h('span', { class: 'tl-box' }), h('span', null, t.title)));
    this.panel.appendChild(section('Tasks',
      h('div', { class: 'tl-panel-note' }, m.tasksTotal ? `${m.tasksDone} of ${m.tasksTotal} done` : 'None yet. A task counts toward this milestone when it has this note as its project.'),
      m.openTasks.length ? list : null,
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => new QuickAddModal(` +[[${app.vault.linkText(m.file)}]]`).open() }, icon('Plus', 13), 'Add task')));
  }

  /** The When section of a phase: where it starts and where it ends, each as rough or exact as you know it. */
  private phaseWhen(p: Phase, apply: (span: Span) => void, section: (title: string, ...children: (HTMLElement | null)[]) => HTMLElement): HTMLElement {
    const span = p.span;
    const s = span.kind === 'none' ? null : span.start!;
    const e = span.kind === 'none' ? null : span.kind === 'period' && span.end ? span.end : span.start!;
    const join = (a: When, b: When) => (a.precision === b.precision && a.from === b.from ? pointSpan(a) : periodSpan(a, b));
    const summary = span.kind === 'none' ? 'No dates yet' : span.kind === 'point' ? `During ${formatSpan(span)}` : formatSpan(span);
    const when = section('When', h('div', { class: 'tl-when-text' }, summary));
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
    const apply = (span: Span) => void moveItem(this.data, p, span).catch((e) => notice(`Couldn't save the date: ${e}`));
    const when = section('When', h('div', { class: 'tl-when-text' }, m.span.kind === 'none' ? `${start ? formatWhen(start) : 'No start yet'} to when ${m.title} is reached` : formatSpan(p.span)));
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
      const done = m?.type === 'milestone' ? linkPhaseEnd(p, m) : unlinkPhaseEnd(this.data, p);
      void done.catch((e) => notice(`Couldn't save: ${e}`));
    });
    this.panel.appendChild(section('Ends at', ends, p.endsAt ? null : h('div', { class: 'tl-panel-note' }, 'Pick the milestone this phase leads to, and its end follows that milestone. You can also drag the end of the bar onto it.')));

    const list = h('div', { class: 'tl-list' });
    for (const s of p.steps) {
      const linked = s.milestonePath ? this.data.byPath.get(s.milestonePath) : null;
      const box = h('input', { type: 'checkbox', class: 'task-checkbox', checked: s.checked === true, 'aria-label': s.text });
      box.addEventListener('change', () => {
        if (linked?.type === 'milestone') void setReached(linked, box.checked);
        void toggleStep(p, s, box.checked);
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
      void addStep(p, text);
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
  constructor(data: TimelineData, init: Partial<{ type: 'milestone' | 'phase'; project: string; phasePath: string; when: string }>, onCreated: (path: string, span: Span) => void) {
    super('', 'tl-new-modal');
    let type: 'milestone' | 'phase' = init.type ?? 'milestone';
    const heading = h('div', { class: 'modal-title' });
    const title = h('input', { type: 'text', class: 'text-input', placeholder: 'Name', 'aria-label': 'Name' });
    const listId = `tl-projects-${Date.now()}`;
    const project = h('input', { type: 'text', class: 'text-input', value: init.project ?? '', placeholder: 'Project (a note name)', list: listId, 'aria-label': 'Project' });
    const projects = h('datalist', { id: listId }, ...data.lanes.filter((l) => l.key).map((l) => h('option', { value: l.name })));
    const phase = h('select', { class: 'dropdown', 'aria-label': 'Phase' });
    const when = h('input', { type: 'text', class: 'text-input', value: init.when ?? '', placeholder: 'Leave empty, or 2027-Q2, 2027-06, 2027-06-17, 2027-06..2027-06-30', spellcheck: false, 'aria-label': 'When' });
    const until = h('input', { type: 'text', class: 'text-input', placeholder: 'Leave empty, or 2027-06, 2027-06-30', spellcheck: false, 'aria-label': 'To' });
    const whenLabel = h('span', null, 'When');
    const untilRow = h('label', { class: 'tl-form-row' }, h('span', null, 'To'), until);
    const preview = h('div', { class: 'tl-panel-note' });
    const phaseRow = h('label', { class: 'tl-form-row' }, h('span', null, 'Phase'), phase);
    const fillPhases = () => {
      clear(phase);
      phase.appendChild(h('option', { value: '' }, 'None'));
      const wanted = project.value.trim().toLowerCase();
      for (const p of data.phases) {
        if (wanted && p.project?.name.toLowerCase() !== wanted) continue;
        phase.appendChild(h('option', { value: p.path, selected: p.path === init.phasePath }, p.title));
      }
    };
    const readSpan = (): Span => {
      const from = parseSpanText(when.value);
      if (type === 'milestone' || !until.value.trim() || from.invalid || from.kind === 'period') return from;
      const to = parseSpanText(until.value);
      if (to.invalid || to.kind !== 'point' || !to.start) return to.invalid ? to : from;
      return from.start ? periodSpan(from.start, to.start) : to;
    };
    const update = () => {
      heading.textContent = type === 'milestone' ? 'New milestone' : 'New phase';
      phaseRow.hidden = type !== 'milestone';
      untilRow.hidden = type !== 'phase';
      whenLabel.textContent = type === 'phase' ? 'From' : 'When';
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
        const file = await createItem({ type, title: name, project: project.value, phasePath: type === 'milestone' ? phase.value || null : null, span });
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
    project.addEventListener('input', fillPhases);
    when.addEventListener('input', update);
    until.addEventListener('input', update);
    this.content.append(
      heading,
      seg<'milestone' | 'phase'>([['milestone', 'Milestone'], ['phase', 'Phase']], type, (v) => { type = v; this.content.querySelectorAll('.tl-switch button').forEach((b, i) => b.classList.toggle('is-active', (i === 0) === (v === 'milestone'))); update(); }, 'Kind'),
      h('label', { class: 'tl-form-row' }, h('span', null, 'Name'), title),
      h('label', { class: 'tl-form-row' }, h('span', null, 'Project'), project, projects),
      phaseRow,
      h('label', { class: 'tl-form-row' }, whenLabel, when),
      untilRow,
      preview,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'),
        h('button', { class: 'btn mod-cta', type: 'button', onclick: () => void create() }, 'Create')),
    );
    fillPhases();
    update();
    setTimeout(() => title.focus());
  }
}

// ------------------------------------------------------------------ ```timeline blocks in notes

/**
 * A compact, read-only timeline inside a note. Options (all optional):
 *   project: Website relaunch, Garden plan   (default: this note's project)
 *   year: 2027                               (or  from: 2027-04  and  months: 6)
 *   view: agenda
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
      inline.push({ type: 'milestone', path: sourcePath, file, title: rest.replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1'), span, dateKey: 'date', project: null, reached: bullet[1] != null && bullet[1] !== ' ', phasePath: null, tasksDone: 0, tasksTotal: 0, openTasks: [] });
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
    if (inline.length) lanes = [{ key: `inline:${sourcePath}`, name: file?.basename ?? 'This note', path: null, phases: [], milestones: inline }, ...(wanted.length || !inline.length ? lanes : [])];
    const shown: TimelineData = { ...data, lanes, milestones: lanes.flatMap((l) => l.milestones), phases: lanes.flatMap((l) => l.phases) };
    const months = Math.min(24, Math.max(1, Number(opts.months) || 12));
    const from = opts.from ? parseWhen(opts.from) : null;
    const start = from ? parts(from.from) : { y: Number(opts.year) || defaultYear(shown), m: 0 };
    const win = makeWindow(start.y, start.m, months);
    head.replaceChildren(
      h('span', { class: 'tl-embed-range' }, rangeLabel(win)),
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => void openTimeline({ year: start.y, month: start.m, months: [3, 6, 12].includes(months) ? months : 12 }) }, icon('Milestone', 13), 'Open timeline'));
    const onOpen = (path: string) => openNote(path);
    if ((opts.view ?? '').toLowerCase() === 'agenda') renderAgenda(body, shown, { win, selected: null, showSteps: true, onSelect: (i) => openNote(i.path), onOpen });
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
  app.layout.addRibbon({ id: 'timeline', icon: 'Milestone', title: 'Open timeline', run: () => void openTimeline() });
  registerCodeBlock('timeline', (source, el, ctx) => renderBlock(source, el, ctx.sourcePath));
}

export type { Lane, TimelineItem };
