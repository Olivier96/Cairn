import { h, icon, clear } from '../ui/dom';
import type { Deliverable, GateTask, Lane, Milestone, Phase, TimelineData, TimelineItem } from './timeline-data';
import { DELIVERABLE_LABEL, DELIVERABLE_STEPS, slipOf } from './timeline-data';
import { Span, dateOf, formatSpan, formatWhen, parseWhen, parts, todayNum } from './timeline-dates';
import { PHASE_STATE_LABEL, ago, amount, deliverableRel, docGlyph, isOverdue, milestoneRel, nextUp, phaseRel, phaseState, projectHealth, projectRange, rangeText, slipWords, statusPill } from './timeline-render';

export interface FeedOptions {
  /** One project, told top to bottom. */
  lane: Lane;
  /** Or several (a timeline, or every one) told together, under `title`. */
  lanes?: Lane[];
  title?: string;
  selected: string | null;
  /** Inside a note: read only. */
  compact?: boolean;
  /** Just marked reached: give it a little pop. */
  celebrate?: string | null;
  onSelect?: (item: TimelineItem) => void;
  onOpen: (path: string, newTab: boolean) => void;
  onSelectLane?: (lane: Lane) => void;
  onReached?: (m: Milestone, reached: boolean) => void;
  /** Tick (or untick) a task. */
  onTask?: (path: string) => void;
  onAddTask?: (m: Milestone) => void;
  onSelectTask?: (t: GateTask) => void;
}

const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

type MsStatus = 'reached' | 'late' | 'next' | 'upcoming' | 'someday';
const MS_STATUS_LABEL: Record<MsStatus, string> = { reached: 'Passed', late: 'Late', next: 'Next up', upcoming: 'Upcoming', someday: 'Someday' };

/** The heading a dated item sits under: its month, or "Q3 2027" while it's rougher than that. */
function groupOf(span: Span): string {
  const s = span.start!;
  if (span.kind === 'point' && ['year', 'half', 'quarter'].includes(s.precision)) return formatWhen(s);
  const { y, m } = parts(span.from);
  return `${MONTH_LONG[m]} ${y}`;
}

/** "due in 2 days", "due today", "3 days overdue". */
function dueText(due: string | null, today: number): string {
  const w = due ? parseWhen(due.slice(0, 10)) : null;
  if (!w) return '';
  const n = w.from - today;
  if (n === 0) return 'due today';
  if (n === 1) return 'due tomorrow';
  return n > 0 ? `due in ${amount(n)}` : `${amount(-n)} overdue`;
}

/** One project (or a whole timeline) told top to bottom: its milestones, phases and deliverables in date order, today in between. */
export function renderFeed(root: HTMLElement, data: TimelineData, o: FeedOptions): void {
  clear(root);
  root.classList.add('tl-feed');
  root.classList.toggle('is-compact', !!o.compact);
  const lanes = o.lanes ?? [o.lane];
  const many = lanes.length > 1;
  const lane = o.lane;
  const today = todayNum();
  const nexts = new Set(lanes.map((l) => nextUp(l.milestones, today)).filter(Boolean));
  const ms = lanes.flatMap((l) => l.milestones);
  const reached = ms.filter((m) => m.reached).length;
  const total = ms.length;
  const pct = total ? Math.round((reached / total) * 100) : 0;
  const hue = new Map(data.timelines.map((t) => [t.key, t]));
  const laneOf = new Map<string, Lane>();
  for (const l of lanes) for (const i of [...l.milestones, ...l.phases, ...l.deliverables]) laneOf.set(i.path, l);
  const tlOf = (l: Lane | undefined) => (l ? hue.get(l.timeline) : undefined);

  // Head: the project (or timeline), how it's going, and how far along.
  if (many) {
    root.appendChild(h('header', { class: 'tl-feed-head' },
      h('div', { class: 'tl-feed-titles' },
        h('div', { class: 'tl-feed-kicker' }, 'Feed'),
        h('h2', null, h('span', { class: 'tl-feed-name' }, o.title ?? 'Everything')),
        h('div', { class: 'tl-feed-meta' }, h('span', null, `${lanes.length} projects`))),
      total
        ? h('div', { class: 'tl-feed-progress', title: `${reached} of ${total} milestones passed` },
          h('span', null, `${reached} of ${total} passed`),
          h('div', { class: 'tl-feed-bar' }, h('div', { style: { width: `${pct}%` } })))
        : null));
  } else {
    const health = projectHealth(lane, today);
    const range = lane.key ? projectRange(lane) : null;
    const name = o.onSelectLane && lane.key
      ? h('button', { class: 'tl-feed-name', type: 'button', title: 'Show this project', onclick: () => o.onSelectLane!(lane) }, lane.name)
      : h('span', { class: 'tl-feed-name' }, lane.name);
    root.appendChild(h('header', { class: 'tl-feed-head' },
      h('div', { class: 'tl-feed-titles' },
        h('div', { class: 'tl-feed-kicker' }, lane.key ? 'Project' : 'Milestones'),
        h('h2', null, name),
        h('div', { class: 'tl-feed-meta' }, lane.key ? statusPill(lane, health) : null, range ? h('span', null, rangeText(range)) : null)),
      total
        ? h('div', { class: 'tl-feed-progress', title: `${reached} of ${total} milestones passed` },
          h('span', null, `${reached} of ${total} passed`),
          h('div', { class: 'tl-feed-bar' }, h('div', { style: { width: `${pct}%` } })))
        : null));
  }

  const all: TimelineItem[] = lanes.flatMap((l) => [...l.milestones, ...l.phases, ...l.deliverables]);
  const dated = all.filter((i) => i.span.kind !== 'none');
  const undated = all.filter((i) => i.span.kind === 'none');
  // Phases come before a milestone on the same day: the work leads up to it. Deliverables come after.
  const order = (i: TimelineItem) => (i.type === 'phase' ? 0 : i.type === 'milestone' ? 1 : 2);
  dated.sort((a, b) => a.span.from - b.span.from || order(a) - order(b) || a.title.localeCompare(b.title));

  const card = (item: TimelineItem): HTMLElement => {
    const el = item.type === 'milestone' ? milestoneCard(item, nexts.has(item), data, o, today) : item.type === 'deliverable' ? deliverableCard(item, data, o, today) : phaseCard(item, data, o, today);
    const l = laneOf.get(item.path);
    const tl = tlOf(l);
    if (tl) el.style.setProperty('--tl-hue', tl.color);
    if (many && l) el.querySelector('.tl-feed-top')?.appendChild(h('span', { class: 'tl-feed-lane', title: tl ? `${l.name} · ${tl.name}` : l.name }, h('span', { class: 'tl-tl-dot' }), l.name));
    return el;
  };
  const list = h('div', { class: 'tl-feed-list' });
  let group = '';
  let todayShown = false;
  const todayRow = () =>
    h('div', { class: 'tl-feed-today' }, h('span', { class: 'tl-feed-dot' }),
      h('span', { class: 'tl-feed-today-chip' }, `Today · ${dateOf(today).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}`));
  for (const item of dated) {
    if (!todayShown && item.span.from > today) {
      list.appendChild(todayRow());
      todayShown = true;
    }
    const g = groupOf(item.span);
    if (g !== group) {
      list.appendChild(h('div', { class: 'tl-feed-month' }, g));
      group = g;
    }
    list.appendChild(card(item));
  }
  if (!todayShown && dated.length) list.appendChild(todayRow());
  if (undated.length) {
    list.appendChild(h('div', { class: 'tl-feed-month' }, 'No date yet'));
    for (const item of undated) list.appendChild(card(item));
  }
  if (!dated.length && !undated.length) list.appendChild(h('div', { class: 'pane-empty' }, many ? 'Nothing planned here yet.' : 'Nothing planned for this project yet.'));
  root.appendChild(list);
}

/** Click the card to show it in the panel, double-click to open the note. */
function wireCard(card: HTMLElement, item: TimelineItem, o: FeedOptions): void {
  card.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    if (o.onSelect) o.onSelect(item);
    else o.onOpen(item.path, e.ctrlKey || e.metaKey);
  });
  card.addEventListener('dblclick', (e) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    o.onOpen(item.path, e.ctrlKey || e.metaKey);
  });
}

function titleButton(item: TimelineItem, o: FeedOptions): HTMLElement {
  return h('button', { class: 'tl-feed-title', type: 'button', title: o.onSelect ? 'Show details (double-click opens the note)' : 'Open note', onclick: (e: MouseEvent) => (o.onSelect ? o.onSelect(item) : o.onOpen(item.path, e.ctrlKey || e.metaKey)), ondblclick: (e: MouseEvent) => o.onOpen(item.path, e.ctrlKey || e.metaKey) }, item.title);
}

function slipLine(item: TimelineItem): HTMLElement | null {
  const slip = slipOf(item);
  if (!slip) return null;
  return h('div', { class: `tl-feed-slip${slip.days > 0 ? ' is-later' : ''}` }, icon('History', 13), `First planned for ${formatWhen(slip.was)} · ${slipWords(slip)}`);
}

function progress(done: number, total: number, what: string): HTMLElement {
  if (!total) return h('div', { class: 'tl-feed-tasks is-empty' }, `No ${what}s yet`);
  return h('div', { class: 'tl-feed-tasks' },
    h('div', { class: 'tl-feed-bar' }, h('div', { style: { width: `${Math.round((done / total) * 100)}%` } })),
    h('span', null, `${done} of ${total} ${what}${total === 1 ? '' : 's'} done`));
}

function milestoneCard(m: Milestone, isNext: boolean, data: TimelineData, o: FeedOptions, today: number): HTMLElement {
  const status: MsStatus = m.reached ? 'reached' : isOverdue(m) ? 'late' : isNext ? 'next' : m.span.kind === 'none' ? 'someday' : 'upcoming';
  const rel = m.reached ? (m.span.kind !== 'none' && m.span.to < today ? ago(today - m.span.to) : '') : milestoneRel(m, today);
  const glyph = h('span', { class: `tl-feed-diamond${m.span.exact ? '' : ' is-rough'}` });
  const mark = o.onReached && !o.compact
    ? h('button', { class: 'tl-feed-mark', type: 'button', 'aria-pressed': String(m.reached), 'aria-label': `${m.title}: ${m.reached ? 'passed. Mark not passed' : 'mark as passed'}`, title: m.reached ? 'Passed. Click to undo' : 'Mark as passed', onclick: () => o.onReached!(m, !m.reached) }, glyph)
    : h('span', { class: 'tl-feed-mark' }, glyph);
  const card = h('div', { class: `tl-feed-card${m.path === o.selected ? ' is-selected' : ''}`, dataset: { path: m.path } },
    h('div', { class: 'tl-feed-top' }, titleButton(m, o), h('span', { class: 'tl-feed-status' }, MS_STATUS_LABEL[status])),
    h('div', { class: 'tl-feed-when' }, formatSpan(m.span), rel ? h('span', { class: 'tl-feed-rel' }, ` · ${rel}`) : null),
    m.doneWhen.length && !m.reached ? h('div', { class: 'tl-feed-sub' }, `Done when: ${m.doneWhen.join('; ')}`) : null,
    slipLine(m),
    m.reached && !m.tasksTotal ? null : progress(m.tasksDone, m.tasksTotal, 'task'),
    o.compact ? null : taskLists(m, data, o, today));
  wireCard(card, m, o);
  return h('div', { class: `tl-feed-item is-milestone is-${status}${m.path === o.celebrate ? ' is-pop' : ''}`, dataset: { path: m.path } }, mark, card);
}

/** The tasks that hang on a milestone: what's still needed to pass it, and what waits for it. Always shown here: they still need doing. */
function taskLists(m: Milestone, data: TimelineData, o: FeedOptions, today: number): HTMLElement | null {
  const open = m.needed.filter((t) => !t.done);
  const waiting = m.waiting.filter((t) => !t.done);
  if (!open.length && !waiting.length && !o.onAddTask) return null;
  const box = h('div', { class: 'tl-feed-open' });
  const row = (t: GateTask) => {
    const due = dueText(t.due, today);
    return h('div', { class: `tl-feed-task${t.waiting ? ' is-waiting' : ''}${o.selected === t.path ? ' is-selected' : ''}`, dataset: { path: t.path } },
      o.onTask
        ? h('button', { class: 'tl-feed-check', type: 'button', title: t.waiting ? `Mark done (it waits for ${m.title})` : 'Mark done', 'aria-label': `Mark "${t.title}" done`, onclick: () => o.onTask!(t.path) })
        : h('span', { class: 'tl-box' }),
      t.waiting ? icon('Lock', 12) : null,
      h('button', { class: 'tl-feed-task-title', type: 'button', title: o.onSelectTask ? 'Show this task (double-click opens it)' : 'Open task', onclick: (e: MouseEvent) => (o.onSelectTask ? o.onSelectTask(t) : o.onOpen(t.path, e.ctrlKey || e.metaKey)), ondblclick: (e: MouseEvent) => o.onOpen(t.path, e.ctrlKey || e.metaKey) }, t.title),
      t.active ? h('span', { class: 'tl-feed-due' }, 'in progress') : null,
      due ? h('span', { class: `tl-feed-due${/overdue/.test(due) ? ' is-overdue' : ''}` }, due) : null);
  };
  if (!m.reached || open.length) {
    box.appendChild(h('div', { class: 'tl-feed-open-label' }, open.length ? `Needed to pass it` : m.needed.length ? 'Everything needed is done' : 'No tasks needed for it yet'));
    for (const t of open.slice(0, 8)) box.appendChild(row(t));
    if (open.length > 8) box.appendChild(h('div', { class: 'tl-feed-more' }, `and ${open.length - 8} more`));
  }
  if (waiting.length) {
    box.appendChild(h('div', { class: 'tl-feed-open-label' }, m.reached ? 'Can start now' : 'Waits for it'));
    for (const t of waiting.slice(0, 6)) box.appendChild(row(t));
    if (waiting.length > 6) box.appendChild(h('div', { class: 'tl-feed-more' }, `and ${waiting.length - 6} more`));
  }
  if (o.onAddTask) box.appendChild(h('button', { class: 'btn btn-small tl-feed-add', type: 'button', onclick: () => o.onAddTask!(m) }, icon('Plus', 13), 'Add task'));
  return box;
}

function deliverableCard(d: Deliverable, data: TimelineData, o: FeedOptions, today: number): HTMLElement {
  const rel = deliverableRel(d, today);
  const gate = d.after ? data.byPath.get(d.after) : null;
  const step = DELIVERABLE_STEPS.indexOf(d.status);
  const card = h('div', { class: `tl-feed-card is-deliverable${d.path === o.selected ? ' is-selected' : ''}`, dataset: { path: d.path } },
    h('div', { class: 'tl-feed-top' }, titleButton(d, o), h('span', { class: 'tl-feed-status' }, DELIVERABLE_LABEL[d.status])),
    h('div', { class: 'tl-feed-when' }, d.span.kind === 'none' ? 'No date yet' : `Due ${formatSpan(d.span)}`, rel ? h('span', { class: 'tl-feed-rel' }, ` · ${rel}`) : null),
    d.kind || d.forWhom ? h('div', { class: 'tl-feed-sub' }, [d.kind, d.forWhom ? `for ${d.forWhom}` : ''].filter(Boolean).join(' · ')) : null,
    gate ? h('div', { class: `tl-feed-sub${d.waiting ? ' is-waiting' : ''}` }, d.waiting ? icon('Lock', 12) : null, `${d.waiting ? 'Waiting for' : 'After'} ${gate.title}`) : null,
    h('div', { class: 'tl-feed-steps', 'aria-label': `Status: ${DELIVERABLE_LABEL[d.status]}` }, ...DELIVERABLE_STEPS.map((s, i) => h('span', { class: i <= step ? 'is-on' : '' }, DELIVERABLE_LABEL[s]))),
    slipLine(d));
  wireCard(card, d, o);
  return h('div', { class: `tl-feed-item is-deliverable is-${d.status}${d.waiting ? ' is-waiting' : ''}`, dataset: { path: d.path } }, h('span', { class: 'tl-feed-mark' }, docGlyph(d.waiting ? 'is-waiting' : '')), card);
}

function phaseCard(p: Phase, data: TimelineData, o: FeedOptions, today: number): HTMLElement {
  const st = phaseState(p, today);
  const rel = phaseRel(p, today);
  const waits = p.afterCycle ? [] : p.after.map((a) => data.byPath.get(a)?.title).filter(Boolean);
  const card = h('div', { class: `tl-feed-card is-phase${p.path === o.selected ? ' is-selected' : ''}`, dataset: { path: p.path } },
    h('div', { class: 'tl-feed-top' }, titleButton(p, o), h('span', { class: 'tl-feed-status' }, st ? PHASE_STATE_LABEL[st] : 'Phase')),
    h('div', { class: 'tl-feed-when' }, p.span.kind === 'none' ? 'No dates yet' : formatSpan(p.span), rel && rel !== 'finished' ? h('span', { class: 'tl-feed-rel' }, ` · ${rel}`) : null),
    waits.length ? h('div', { class: 'tl-feed-sub' }, `Starts after ${waits.join(', ')}`) : null,
    slipLine(p),
    p.steps.length ? progress(p.stepsDone, p.steps.length, 'step') : null);
  wireCard(card, p, o);
  return h('div', { class: `tl-feed-item is-phase is-${st ?? 'undated'}`, dataset: { path: p.path } }, h('span', { class: 'tl-feed-mark' }, h('span', { class: 'tl-feed-bar-glyph' })), card);
}
