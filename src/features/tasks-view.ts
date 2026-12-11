import './tasks.css';
import { app } from '../app';
import { debounce } from '../core/events';
import { h, icon, clear, isMod } from '../ui/dom';
import { showMenu, MenuEntry } from '../ui/menu';
import { confirm, Modal, notice } from '../ui/modal';
import { Leaf, View, ViewState } from '../ui/workspace';
import { dayjs, friendlyDate, hasTime, parseTaskDate, today, ISO_DATE } from './dates';
import { isOverdue, NewTask, parseQuickAdd, projectLink, projectName, Task, TaskService } from './tasks';
import { taskTimeline, waitingOn } from './timeline-data';

type Mode = 'list' | 'kanban' | 'agenda';
type StatusFilter = 'all' | 'open' | 'completed';
type GroupBy = 'none' | 'status' | 'priority' | 'due' | 'project' | 'context' | 'timeline';
type SortBy = 'due' | 'priority' | 'title' | 'created';

let svc: TaskService;

// ------------------------------------------------------------------ helpers

/** Open a task note without replacing the Tasks view: reuse a tab that shows it, else a new tab. */
function openTask(path: string): void {
  const existing = app.workspace.allLeaves().find((l) => l.view?.file?.path === path);
  if (existing) app.workspace.setActiveLeaf(existing, true);
  else void app.workspace.openFile(path, { newTab: true });
}

function dateChip(kind: 'due' | 'scheduled', value: string, t: Task): HTMLElement {
  const d = parseTaskDate(value);
  const cls = ['task-chip', `task-chip-${kind}`];
  if (d && !svc.isCompleted(t)) {
    if (kind === 'due' && d.isBefore(today(), 'day')) cls.push('is-overdue');
    else if (d.isSame(today(), 'day')) cls.push('is-today');
  }
  return h('span', { class: cls.join(' '), title: `${kind === 'due' ? 'Due' : 'Scheduled'} ${value}` }, icon(kind === 'due' ? 'Flag' : 'Calendar', 12), friendlyDate(value));
}

/** Change a task's status. Starting one that waits for a milestone that isn't passed yet asks first: the block is soft. */
async function changeStatus(t: Task, value: string): Promise<void> {
  if (t.status === value) return;
  const s = svc.status(value);
  if (!s.isCompleted && value !== svc.openStatus() && value !== 'none' && !svc.isCompleted(t)) {
    const gates = waitingOn(t.path);
    if (gates.length) {
      const ok = await confirm('Start it anyway?', `${t.title} waits for ${gates.map((g) => g.title).join(' and ')}, which isn't passed yet.`, 'Start anyway', false);
      if (!ok) return;
    }
  }
  await svc.setStatus(t, value);
}

/** "Waiting for Beta live": the task waits for a milestone that isn't passed yet. */
function waitChip(t: Task): HTMLElement | null {
  if (svc.isCompleted(t)) return null;
  const gates = waitingOn(t.path);
  if (!gates.length) return null;
  const names = gates.map((g) => g.title).join(', ');
  return h('span', { class: 'task-chip task-waiting', title: `Waits for ${names}, which isn't passed yet. You can still start it: Cairn asks first.` }, icon('Lock', 12), `Waiting for ${names}`);
}

function statusChip(t: Task, clickable = true): HTMLElement {
  const s = svc.status(t.status);
  const el = h('span', { class: 'task-status-chip', style: `--status-color: ${s.color}`, title: clickable ? 'Click to change status' : s.label }, h('span', { class: 'task-status-dot' }), s.label);
  if (clickable) {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const list = svc.config.statuses;
      const next = list[(list.findIndex((s) => s.value === t.status) + 1) % list.length];
      void changeStatus(t, next.value);
    });
  }
  return el;
}

function priorityDot(t: Task): HTMLElement {
  const p = svc.priority(t.priority);
  return h('span', { class: `task-priority-dot${p.weight === 0 ? ' is-none' : ''}`, style: `--prio-color: ${p.color}`, title: `Priority: ${p.label}` });
}

function formatEstimate(min: number): string {
  const hrs = Math.floor(min / 60);
  const m = min % 60;
  return hrs ? `${hrs}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

function metaRow(t: Task): HTMLElement {
  const row = h('div', { class: 'task-meta' });
  row.appendChild(statusChip(t));
  const wait = waitChip(t);
  if (wait) row.appendChild(wait);
  if (t.due) row.appendChild(dateChip('due', t.due, t));
  if (t.scheduled) row.appendChild(dateChip('scheduled', t.scheduled, t));
  if (t.recurrence) row.appendChild(h('span', { class: 'task-chip', title: t.recurrence }, icon('RefreshCw', 12), recurrenceLabel(t.recurrence)));
  if (t.timeEstimate) row.appendChild(h('span', { class: 'task-chip', title: 'Time estimate' }, icon('Timer', 12), formatEstimate(t.timeEstimate)));
  for (const c of t.contexts) row.appendChild(h('span', { class: 'task-context' }, `@${c}`));
  for (const p of t.projects) {
    const link = projectLink(p);
    const el = h('span', { class: `task-project${link ? ' is-link' : ''}` }, icon('FolderKanban', 12), projectName(p));
    if (link) {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        void app.workspace.openLinkText(link, t.path, { newTab: isMod(e) });
      });
    }
    row.appendChild(el);
  }
  return row;
}

function recurrenceLabel(r: string): string {
  const freq = /FREQ=(\w+)/.exec(r)?.[1];
  const byday = /BYDAY=([\w,]+)/.exec(r)?.[1];
  if (freq === 'WEEKLY' && byday) {
    if (byday === 'MO,TU,WE,TH,FR') return 'Weekdays';
    return `Weekly (${byday.toLowerCase()})`;
  }
  return { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' }[freq ?? ''] ?? 'Repeats';
}

function taskMenu(t: Task): MenuEntry[] {
  return [
    { title: 'Open note', icon: 'FileText', onClick: () => openTask(t.path) },
    { title: 'Open in new tab', icon: 'Plus', onClick: () => void app.workspace.openFile(t.path, { newTab: true }) },
    { title: 'Edit task…', icon: 'Pencil', onClick: () => editTask(t) },
    'separator',
    { title: 'Status', icon: 'CircleDot', submenu: svc.config.statuses.map((s) => ({ title: s.label, checked: t.status === s.value, onClick: () => void changeStatus(t, s.value) })) },
    { title: 'Priority', icon: 'Flag', submenu: svc.config.priorities.map((p) => ({ title: p.label, checked: t.priority === p.value, onClick: () => void svc.update(t.path, { priority: p.value }) })) },
    { title: 'Set due date…', icon: 'Calendar', onClick: () => pickDate('Due date', t.due, (v) => void svc.update(t.path, { due: v })) },
    { title: 'Set scheduled date…', icon: 'CalendarDays', onClick: () => pickDate('Scheduled date', t.scheduled, (v) => void svc.update(t.path, { scheduled: v })) },
    'separator',
    { title: t.archived ? 'Unarchive' : 'Archive', icon: 'Archive', onClick: () => void svc.archive(t) },
    { title: 'Delete', icon: 'Trash2', danger: true, onClick: () => void app.notes.delete(t.path) },
  ];
}

// ------------------------------------------------------------------ modals

function pickDate(title: string, current: string | null, done: (v: string | null) => void): void {
  const m = new Modal(title, 'task-date-modal');
  const input = h('input', { type: 'date', class: 'text-input', value: parseTaskDate(current)?.format(ISO_DATE) ?? '' });
  const quick = (label: string, d: () => string) => h('button', { class: 'btn btn-small', onclick: () => { input.value = d(); } }, label);
  const finish = (v: string | null) => {
    m.close();
    if (v && current && hasTime(current) && parseTaskDate(current)?.format(ISO_DATE) === v) return;
    done(v);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(input.value || null);
  });
  m.content.append(
    input,
    h('div', { class: 'task-date-quick' },
      quick('Today', () => today().format(ISO_DATE)),
      quick('Tomorrow', () => today().add(1, 'day').format(ISO_DATE)),
      quick('Next week', () => today().add(1, 'week').isoWeekday(1).format(ISO_DATE))),
    h('div', { class: 'modal-buttons' },
      h('button', { class: 'btn', onclick: () => finish(null) }, 'Clear'),
      h('button', { class: 'btn mod-cta', onclick: () => finish(input.value || null) }, 'Save')),
  );
  m.open();
  input.focus();
}

function listToText(list: string[] | undefined): string {
  return (list ?? []).join(', ');
}

function textToList(s: string): string[] {
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

function projectsFromText(s: string): string[] {
  return textToList(s).map((p) => (/^\[\[.*\]\]$/.test(p) ? p : `[[${p.replace(/^\+/, '')}]]`));
}

/** Full form for creating or editing a task. */
class TaskFormModal extends Modal {
  constructor(private initial: NewTask, private onSave: (t: NewTask) => Promise<void>, title: string) {
    super(title, 'task-form-modal');
    const s = svc.config;
    const field = (label: string, control: HTMLElement) => h('label', { class: 'task-field' }, h('span', { class: 'task-field-label' }, label), control);
    const titleIn = h('input', { type: 'text', class: 'text-input', value: initial.title, placeholder: 'Task title' });
    const status = h('select', { class: 'dropdown' }, ...s.statuses.map((x) => h('option', { value: x.value, selected: x.value === (initial.status ?? s.defaultStatus) }, x.label)));
    const prio = h('select', { class: 'dropdown' }, ...s.priorities.map((x) => h('option', { value: x.value, selected: x.value === (initial.priority ?? s.defaultPriority) }, x.label)));
    const dateInput = (v: string | null | undefined) => {
      const withTime = hasTime(v);
      const d = parseTaskDate(v);
      return h('input', { type: withTime ? 'datetime-local' : 'date', class: 'text-input', value: d ? d.format(withTime ? 'YYYY-MM-DDTHH:mm' : ISO_DATE) : '' });
    };
    const due = dateInput(initial.due);
    const sched = dateInput(initial.scheduled);
    const contexts = h('input', { type: 'text', class: 'text-input', value: listToText(initial.contexts), placeholder: 'home, phone' });
    const projects = h('input', { type: 'text', class: 'text-input', value: listToText(initial.projects), placeholder: '[[Project]], Another' });
    const tags = h('input', { type: 'text', class: 'text-input', value: listToText(initial.tags?.filter((t) => t.toLowerCase() !== s.taskTag.toLowerCase())), placeholder: 'work, errands' });
    const est = h('input', { type: 'number', class: 'text-input', min: '0', step: '5', value: initial.timeEstimate ? String(initial.timeEstimate) : '', placeholder: 'minutes' });
    const recOpts: [string, string][] = [['', 'Does not repeat'], ['FREQ=DAILY', 'Daily'], ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Weekdays'], ['FREQ=WEEKLY', 'Weekly'], ['FREQ=MONTHLY', 'Monthly'], ['FREQ=YEARLY', 'Yearly']];
    if (initial.recurrence && !recOpts.some(([v]) => v === initial.recurrence)) recOpts.push([initial.recurrence, `Custom (${initial.recurrence})`]);
    const rec = h('select', { class: 'dropdown' }, ...recOpts.map(([v, l]) => h('option', { value: v, selected: v === (initial.recurrence ?? '') }, l)));
    const save = async () => {
      const keepTime = (input: HTMLInputElement) => (input.value ? input.value : null);
      const keptTags = initial.tags?.filter((t) => t.toLowerCase() === s.taskTag.toLowerCase()) ?? [];
      const out: NewTask = {
        title: titleIn.value.trim(),
        status: status.value,
        priority: prio.value,
        due: keepTime(due),
        scheduled: keepTime(sched),
        contexts: textToList(contexts.value).map((c) => c.replace(/^@/, '')),
        projects: projectsFromText(projects.value),
        tags: [...keptTags, ...textToList(tags.value).map((t) => t.replace(/^#/, ''))],
        timeEstimate: est.value ? Number(est.value) : null,
        recurrence: rec.value || null,
      };
      if (!out.title) {
        titleIn.focus();
        return;
      }
      this.close();
      await this.onSave(out);
    };
    this.box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target === titleIn))) {
        e.preventDefault();
        void save();
      }
    });
    this.content.append(
      field('Title', titleIn),
      h('div', { class: 'task-field-row' }, field('Status', status), field('Priority', prio)),
      h('div', { class: 'task-field-row' }, field('Due', due), field('Scheduled', sched)),
      h('div', { class: 'task-field-row' }, field('Contexts', contexts), field('Projects', projects)),
      h('div', { class: 'task-field-row' }, field('Tags', tags), field('Time estimate', est)),
      field('Repeats', rec),
      h('div', { class: 'modal-buttons' }, h('button', { class: 'btn', onclick: () => this.close() }, 'Cancel'), h('button', { class: 'btn mod-cta', onclick: () => void save() }, 'Save')),
    );
    setTimeout(() => titleIn.focus());
  }
}

export function editTask(t: Task): void {
  new TaskFormModal(
    { title: t.title, status: t.status, priority: t.priority, due: t.due, scheduled: t.scheduled, contexts: t.contexts, projects: t.projects, tags: t.tags, timeEstimate: t.timeEstimate, recurrence: t.recurrence },
    async (v) => {
      await svc.update(t.path, {
        title: v.title,
        status: v.status,
        priority: v.priority,
        due: v.due,
        scheduled: v.scheduled,
        contexts: v.contexts,
        projects: v.projects,
        tags: v.tags,
        timeEstimate: v.timeEstimate,
        recurrence: v.recurrence,
        completedDate: svc.status(v.status ?? '').isCompleted ? t.completedDate ?? dayjs().format(ISO_DATE) : null,
      });
    },
    'Edit task',
  ).open();
}

/** One-line natural-language task entry with a live preview of what was understood. */
export class QuickAddModal extends Modal {
  input: HTMLInputElement;
  preview: HTMLElement;
  details: HTMLTextAreaElement;
  constructor(initial = '', private onCreated?: (path: string) => void) {
    super('New task', 'task-quick-modal');
    this.input = h('input', { type: 'text', class: 'text-input task-quick-input', value: initial, placeholder: 'e.g. Call Bob tomorrow 3pm @phone +[[Website relaunch]] #work high' });
    this.preview = h('div', { class: 'task-quick-preview' });
    this.details = h('textarea', { class: 'text-input task-quick-details', placeholder: 'Details (optional)', rows: 2 });
    const hint = h('div', { class: 'task-quick-hint' }, 'Understands dates (today, tomorrow, friday, next week, in 3 days, 2025-03-01, "scheduled monday"), @context, +project or +[[Project]], #tag, priority (high/low), 30m estimates and "every week".');
    this.input.addEventListener('input', () => this.renderPreview());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void this.create();
      }
    });
    this.content.append(
      this.input,
      this.preview,
      this.details,
      hint,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', onclick: () => this.openForm() }, 'More options…'),
        h('button', { class: 'btn mod-cta', onclick: () => void this.create() }, 'Create task')),
    );
    this.renderPreview();
  }

  onOpen(): void {
    this.input.focus();
  }

  parsed(): NewTask {
    return { ...parseQuickAdd(this.input.value, svc), details: this.details.value };
  }

  renderPreview(): void {
    clear(this.preview);
    const p = this.parsed();
    const chip = (ic: string, label: string, cls = '') => h('span', { class: `task-chip ${cls}` }, icon(ic, 12), label);
    this.preview.append(h('span', { class: 'task-quick-title' }, p.title || h('span', { class: 'faint' }, 'Title')));
    if (p.due) this.preview.append(chip('Flag', `Due ${friendlyDate(p.due)}`));
    if (p.scheduled) this.preview.append(chip('Calendar', `Scheduled ${friendlyDate(p.scheduled)}`));
    if (p.priority) {
      const pr = svc.priority(p.priority);
      this.preview.append(h('span', { class: 'task-chip' }, h('span', { class: 'task-priority-dot', style: `--prio-color: ${pr.color}` }), pr.label));
    }
    if (p.status) this.preview.append(chip('CircleDot', svc.status(p.status).label));
    for (const c of p.contexts ?? []) this.preview.append(h('span', { class: 'task-context' }, `@${c}`));
    for (const pr of p.projects ?? []) this.preview.append(h('span', { class: 'task-project' }, icon('FolderKanban', 12), projectName(pr)));
    for (const t of p.tags ?? []) this.preview.append(h('span', { class: 'task-tag' }, `#${t}`));
    if (p.timeEstimate) this.preview.append(chip('Timer', formatEstimate(p.timeEstimate)));
    if (p.recurrence) this.preview.append(chip('RefreshCw', recurrenceLabel(p.recurrence)));
  }

  private openForm(): void {
    const p = this.parsed();
    this.close();
    new TaskFormModal(p, async (v) => {
      const f = await svc.create({ ...v, details: p.details });
      notice(`Created task "${v.title}"`);
      this.onCreated?.(f.path);
    }, 'New task').open();
  }

  private async create(): Promise<void> {
    const p = this.parsed();
    if (!p.title) {
      this.input.focus();
      return;
    }
    this.close();
    try {
      const f = await svc.create(p);
      notice(`Created task "${p.title}"`);
      this.onCreated?.(f.path);
    } catch (e) {
      notice(`Couldn't create task: ${e instanceof Error ? e.message : e}`);
    }
  }
}

// ------------------------------------------------------------------ view

export class TasksView extends View {
  readonly type = 'tasks';
  mode: Mode = 'list';
  query = '';
  statusFilter: StatusFilter = 'open';
  groupBy: GroupBy = 'status';
  sortBy: SortBy = 'due';
  showArchived = false;
  private toolbar: HTMLElement;
  private body: HTMLElement;
  private modeButtons = new Map<Mode, HTMLElement>();
  private groupBtn!: HTMLElement;
  private statusSel!: HTMLSelectElement;
  private sortBtn!: HTMLElement;
  private groupLabels: Record<string, string> = {};
  private sortLabels: Record<string, string> = {};
  private searchIn!: HTMLInputElement;
  private unsub: (() => void) | null = null;
  private visible = false;
  private stale = true;
  private rerender = debounce(() => this.render(), 60);

  constructor(leaf: Leaf) {
    super(leaf);
    this.toolbar = h('div', { class: 'tasks-toolbar' });
    this.body = h('div', { class: 'tasks-body' });
    this.el.append(this.toolbar, this.body);
    this.buildToolbar();
    this.unsub = svc.on('changed', () => {
      if (this.visible) this.rerender();
      else this.stale = true;
    });
  }

  getTitle(): string {
    return 'Tasks';
  }

  getIcon(): string {
    return 'ListTodo';
  }

  canShow(state: ViewState): boolean {
    return state.type === 'tasks';
  }

  getState(): ViewState {
    return { type: 'tasks', state: { mode: this.mode, statusFilter: this.statusFilter, groupBy: this.groupBy, sortBy: this.sortBy, showArchived: this.showArchived } };
  }

  async setState(state: ViewState): Promise<void> {
    const s = state.state ?? {};
    if (s.mode) this.mode = s.mode;
    if (s.statusFilter) this.statusFilter = s.statusFilter;
    if (s.groupBy) this.groupBy = s.groupBy;
    if (s.sortBy) this.sortBy = s.sortBy;
    if (typeof s.showArchived === 'boolean') this.showArchived = s.showArchived;
    this.syncToolbar();
    this.render();
  }

  onShow(): void {
    this.visible = true;
    if (this.stale) this.render();
  }

  onHide(): void {
    this.visible = false;
  }

  onClose(): void {
    this.unsub?.();
  }

  focus(): void {
    this.searchIn?.focus({ preventScroll: true });
  }

  private buildToolbar(): void {
    const seg = h('div', { class: 'tasks-seg' });
    for (const [m, label, ic] of [['list', 'List', 'List'], ['kanban', 'Kanban', 'SquareKanban'], ['agenda', 'Agenda', 'CalendarDays']] as [Mode, string, string][]) {
      const b = h('button', { class: 'tasks-seg-btn', 'data-mode': m, title: label, onclick: () => { this.mode = m; this.syncToolbar(); this.render(); this.leaf.pane.workspace.emit('layout-change'); } }, icon(ic, 14), h('span', null, label));
      this.modeButtons.set(m, b);
      seg.appendChild(b);
    }
    this.searchIn = h('input', { type: 'search', class: 'text-input tasks-search', placeholder: 'Filter tasks…' });
    this.searchIn.addEventListener('input', () => {
      this.query = this.searchIn.value;
      this.rerender();
    });
    const sel = <T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void, title: string) => {
      const s = h('select', { class: 'dropdown', title }, ...opts.map(([v, l]) => h('option', { value: v }, l)));
      s.value = get();
      s.addEventListener('change', () => {
        set(s.value as T);
        this.render();
        this.leaf.pane.workspace.emit('layout-change');
      });
      return s;
    };
    this.statusSel = sel<StatusFilter>([['open', 'Open'], ['completed', 'Completed'], ['all', 'All tasks']], () => this.statusFilter, (v) => (this.statusFilter = v), 'Show');
    const GROUPS: [GroupBy, string][] = [['none', 'None'], ['status', 'Status'], ['priority', 'Priority'], ['due', 'Due date'], ['project', 'Project'], ['context', 'Context'], ['timeline', 'Timeline']];
    const SORTS: [SortBy, string][] = [['due', 'Due date'], ['priority', 'Priority'], ['title', 'Title'], ['created', 'Newest']];
    this.groupBtn = h('button', { class: 'tasks-menu-btn', title: 'Group by' });
    this.groupBtn.addEventListener('click', (e) => showMenu(e, GROUPS.map(([v, l]) => ({ title: l, checked: this.groupBy === v, onClick: () => { this.groupBy = v; this.syncToolbar(); this.render(); this.leaf.pane.workspace.emit('layout-change'); } }))));
    this.sortBtn = h('button', { class: 'tasks-menu-btn', title: 'Sort by' });
    this.sortBtn.addEventListener('click', (e) => showMenu(e, SORTS.map(([v, l]) => ({ title: l, checked: this.sortBy === v, onClick: () => { this.sortBy = v; this.syncToolbar(); this.render(); this.leaf.pane.workspace.emit('layout-change'); } }))));
    this.groupLabels = Object.fromEntries(GROUPS);
    this.sortLabels = Object.fromEntries(SORTS);
    const more = h('button', { class: 'clickable-icon', title: 'More', onclick: (e: MouseEvent) => showMenu(e, [
      { title: 'Show archived tasks', checked: this.showArchived, onClick: () => { this.showArchived = !this.showArchived; this.render(); } },
      { title: 'Task settings…', icon: 'Settings', onClick: () => app.commands.run('settings') },
    ]) }, icon('Ellipsis', 16));
    const add = h('button', { class: 'btn mod-cta tasks-new', title: 'New task', onclick: () => new QuickAddModal().open() }, icon('Plus', 14), h('span', null, 'New task'));
    this.toolbar.append(seg, h('div', { class: 'tasks-search-wrap' }, icon('Search', 14), this.searchIn), this.statusSel, this.groupBtn, this.sortBtn, more, add);
    this.syncToolbar();
  }

  private syncToolbar(): void {
    for (const [m, b] of this.modeButtons) b.classList.toggle('is-active', m === this.mode);
    if (this.statusSel) {
      this.statusSel.value = this.statusFilter;
      this.statusSel.hidden = this.mode === 'kanban';
    }
    if (this.groupBtn) {
      this.groupBtn.replaceChildren(icon('Rows3', 14), h('span', null, `Group: ${this.groupLabels[this.groupBy] ?? ''}`));
      this.groupBtn.hidden = this.mode !== 'list';
    }
    if (this.sortBtn) this.sortBtn.replaceChildren(icon('ArrowUpDown', 14), h('span', null, `Sort: ${this.sortLabels[this.sortBy] ?? ''}`));
  }

  private filtered(): Task[] {
    const q = this.query.trim().toLowerCase();
    return svc.all().filter((t) => {
      if (t.archived && !this.showArchived) return false;
      const done = svc.isCompleted(t);
      if (this.mode !== 'kanban') {
        if (this.statusFilter === 'open' && done) return false;
        if (this.statusFilter === 'completed' && !done) return false;
      }
      if (!q) return true;
      const hay = [t.title, t.path, ...t.contexts.map((c) => `@${c}`), ...t.projects.map(projectName), ...t.tags.map((x) => `#${x}`), svc.status(t.status).label, svc.priority(t.priority).label].join(' ').toLowerCase();
      return q.split(/\s+/).every((w) => hay.includes(w));
    });
  }

  private sorted(list: Task[]): Task[] {
    const far = '9999-12-31';
    const key = (t: Task) => parseTaskDate(t.due)?.format('YYYY-MM-DDTHH:mm') ?? parseTaskDate(t.scheduled)?.format('YYYY-MM-DDTHH:mm') ?? far;
    const prio = (t: Task) => svc.priority(t.priority).weight;
    return [...list].sort((a, b) => {
      switch (this.sortBy) {
        case 'priority':
          return prio(b) - prio(a) || key(a).localeCompare(key(b)) || a.title.localeCompare(b.title);
        case 'title':
          return a.title.localeCompare(b.title);
        case 'created':
          return (b.dateCreated ?? '').localeCompare(a.dateCreated ?? '');
        default:
          return key(a).localeCompare(key(b)) || prio(b) - prio(a) || a.title.localeCompare(b.title);
      }
    });
  }

  render(): void {
    this.stale = false;
    clear(this.body);
    this.body.className = `tasks-body tasks-mode-${this.mode}`;
    const list = this.sorted(this.filtered());
    if (!svc.all().length) {
      this.body.appendChild(h('div', { class: 'tasks-empty' },
        h('div', { class: 'tasks-empty-title' }, 'No tasks yet'),
        h('p', null, `Tasks are notes tagged #${svc.config.taskTag} with properties like status, priority and due. They live in "${svc.config.tasksFolder || '/'}".`),
        h('button', { class: 'btn mod-cta', onclick: () => new QuickAddModal().open() }, icon('Plus', 14), 'Create a task')));
      return;
    }
    if (this.mode === 'kanban') this.renderKanban(list);
    else if (this.mode === 'agenda') this.renderAgenda(list);
    else this.renderList(list);
  }

  private row(t: Task): HTMLElement {
    const done = svc.isCompleted(t);
    const box = h('input', { type: 'checkbox', class: 'task-checkbox', title: done ? 'Mark as not done' : 'Mark as done' });
    box.checked = done;
    box.addEventListener('click', (e) => {
      e.stopPropagation();
      void svc.toggleComplete(t);
    });
    const title = h('span', { class: 'task-title', title: t.path }, t.title);
    title.addEventListener('click', (e) => {
      e.stopPropagation();
      openTask(t.path);
    });
    const el = h('div', { class: `task-row${done ? ' is-done' : ''}${isOverdue(t, svc) ? ' is-overdue' : ''}${t.archived ? ' is-archived' : ''}`, 'data-path': t.path },
      box,
      h('div', { class: 'task-main' }, h('div', { class: 'task-title-line' }, priorityDot(t), title), metaRow(t)),
      h('button', { class: 'clickable-icon task-row-menu', title: 'Task options', onclick: (e: MouseEvent) => showMenu(e, taskMenu(t)) }, icon('Ellipsis', 15)));
    el.addEventListener('contextmenu', (e) => showMenu(e, taskMenu(t)));
    el.addEventListener('dblclick', () => editTask(t));
    return el;
  }

  private group(t: Task): { key: string; label: string; order: number; color?: string }[] {
    switch (this.groupBy) {
      case 'status': {
        const s = svc.status(t.status);
        return [{ key: s.value, label: s.label, order: s.order, color: s.color }];
      }
      case 'priority': {
        const p = svc.priority(t.priority);
        return [{ key: p.value, label: p.label, order: -p.weight, color: p.color }];
      }
      case 'due': {
        const d = parseTaskDate(t.due);
        if (!d) return [{ key: 'none', label: 'No due date', order: 99999 }];
        const diff = d.startOf('day').diff(today(), 'day');
        if (diff < 0 && !svc.isCompleted(t)) return [{ key: 'overdue', label: 'Overdue', order: -1 }];
        if (diff === 0) return [{ key: 'today', label: 'Today', order: 0 }];
        if (diff === 1) return [{ key: 'tomorrow', label: 'Tomorrow', order: 1 }];
        if (diff > 1 && diff < 7) return [{ key: 'week', label: 'Next 7 days', order: 2 }];
        if (diff < 0) return [{ key: 'past', label: 'Past', order: -2 }];
        return [{ key: 'later', label: 'Later', order: 3 }];
      }
      case 'project':
        return t.projects.length ? t.projects.map((p, i) => ({ key: projectName(p).toLowerCase(), label: projectName(p), order: i })) : [{ key: '~none', label: 'No project', order: 1e9 }];
      case 'timeline': {
        // The timeline of the milestone the task hangs on (before:, after:, or a milestone as its project).
        const tl = taskTimeline(t.path);
        return tl ? [{ key: tl.key || '~top', label: tl.name, order: 0 }] : [{ key: '~none', label: 'Not on a timeline', order: 1e9 }];
      }
      case 'context':
        return t.contexts.length ? t.contexts.map((c) => ({ key: c.toLowerCase(), label: `@${c}`, order: 0 })) : [{ key: '~none', label: 'No context', order: 1e9 }];
      default:
        return [{ key: 'all', label: '', order: 0 }];
    }
  }

  private renderList(list: Task[]): void {
    if (!list.length) {
      this.body.appendChild(h('div', { class: 'pane-empty' }, this.query ? 'No tasks match the filter.' : this.statusFilter === 'open' ? 'Nothing open. Nice work.' : 'No tasks.'));
      return;
    }
    const groups = new Map<string, { label: string; order: number; color?: string; tasks: Task[] }>();
    for (const t of list) {
      for (const g of this.group(t)) {
        let entry = groups.get(g.key);
        if (!entry) groups.set(g.key, (entry = { label: g.label, order: g.order, color: g.color, tasks: [] }));
        entry.tasks.push(t);
      }
    }
    const sortedGroups = [...groups.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    for (const g of sortedGroups) {
      const section = h('div', { class: 'task-group' });
      if (this.groupBy !== 'none') {
        section.appendChild(h('div', { class: 'task-group-header' },
          g.color ? h('span', { class: 'task-status-dot', style: `--status-color: ${g.color}` }) : null,
          h('span', null, g.label), h('span', { class: 'task-group-count' }, String(g.tasks.length))));
      }
      for (const t of g.tasks) section.appendChild(this.row(t));
      this.body.appendChild(section);
    }
  }

  private renderKanban(list: Task[]): void {
    const board = h('div', { class: 'kanban-board' });
    for (const s of svc.config.statuses) {
      const unique = list.filter((t) => t.status === s.value);
      if (s.value === 'none' && !unique.length) continue;
      const cards = h('div', { class: 'kanban-cards' });
      const col = h('div', { class: 'kanban-column', 'data-status': s.value, style: `--status-color: ${s.color}` },
        h('div', { class: 'kanban-column-header' }, h('span', { class: 'task-status-dot' }), h('span', null, s.label), h('span', { class: 'task-group-count' }, String(unique.length)),
          h('button', { class: 'clickable-icon', title: `New ${s.label.toLowerCase()} task`, onclick: () => new TaskFormModal({ title: '', status: s.value }, async (v) => { await svc.create(v); }, 'New task').open() }, icon('Plus', 14))),
        cards);
      for (const t of unique) cards.appendChild(this.card(t));
      col.addEventListener('dragover', (e) => {
        if (!e.dataTransfer?.types.includes('text/cairn-task')) return;
        e.preventDefault();
        col.classList.add('is-drop-target');
      });
      col.addEventListener('dragleave', (e) => {
        if (!col.contains(e.relatedTarget as Node)) col.classList.remove('is-drop-target');
      });
      col.addEventListener('drop', (e) => {
        col.classList.remove('is-drop-target');
        const path = e.dataTransfer?.getData('text/cairn-task');
        if (!path) return;
        e.preventDefault();
        const t = svc.get(path);
        if (t && t.status !== s.value) void changeStatus(t, s.value);
      });
      board.appendChild(col);
    }
    this.body.appendChild(board);
  }

  private card(t: Task): HTMLElement {
    const done = svc.isCompleted(t);
    const meta = h('div', { class: 'task-meta' });
    if (t.due) meta.appendChild(dateChip('due', t.due, t));
    if (t.scheduled && !t.due) meta.appendChild(dateChip('scheduled', t.scheduled, t));
    const wait = waitChip(t);
    if (wait) meta.appendChild(wait);
    for (const c of t.contexts) meta.appendChild(h('span', { class: 'task-context' }, `@${c}`));
    for (const p of t.projects) meta.appendChild(h('span', { class: 'task-project' }, icon('FolderKanban', 12), projectName(p)));
    const card = h('div', { class: `kanban-card${done ? ' is-done' : ''}`, draggable: true, title: t.path },
      h('div', { class: 'task-title-line' }, priorityDot(t), h('span', { class: 'task-title' }, t.title)), meta.childNodes.length ? meta : null);
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/cairn-task', t.path);
      e.dataTransfer?.setData('text/cairn-file', t.path);
      e.dataTransfer!.effectAllowed = 'move';
      card.classList.add('is-dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('is-dragging'));
    card.addEventListener('click', () => openTask(t.path));
    card.addEventListener('contextmenu', (e) => showMenu(e, taskMenu(t)));
    card.addEventListener('dblclick', (e) => {
      e.preventDefault();
      editTask(t);
    });
    return card;
  }

  private renderAgenda(list: Task[]): void {
    const t0 = today();
    interface Bucket { label: string; sub?: string; tasks: Task[]; cls?: string }
    const buckets = new Map<string, Bucket>();
    const order: string[] = [];
    const add = (key: string, label: string, sub?: string, cls?: string) => {
      if (!buckets.has(key)) {
        buckets.set(key, { label, sub, tasks: [], cls });
        order.push(key);
      }
    };
    add('overdue', 'Overdue', undefined, 'is-overdue');
    add('d0', 'Today', t0.format('dddd, MMM D'), 'is-today');
    add('d1', 'Tomorrow', t0.add(1, 'day').format('dddd, MMM D'));
    for (let i = 2; i < 8; i++) add(`d${i}`, t0.add(i, 'day').format('dddd'), t0.add(i, 'day').format('MMM D'));
    add('later', 'Later');
    add('past', 'Earlier');
    add('none', 'No date');
    for (const t of list) {
      const due = parseTaskDate(t.due);
      const sched = parseTaskDate(t.scheduled);
      const dates = [sched, due].filter(Boolean) as ReturnType<typeof dayjs>[];
      if (!dates.length) {
        buckets.get('none')!.tasks.push(t);
        continue;
      }
      const done = svc.isCompleted(t);
      if (!done && due && due.isBefore(t0, 'day')) {
        buckets.get('overdue')!.tasks.push(t);
        continue;
      }
      const placed = new Set<string>();
      for (const d of dates) {
        const diff = d.startOf('day').diff(t0, 'day');
        let key: string;
        if (diff < 0) key = done ? 'past' : 'd0';
        else if (diff < 8) key = `d${diff}`;
        else key = 'later';
        if (!placed.has(key)) {
          placed.add(key);
          buckets.get(key)!.tasks.push(t);
        }
      }
    }
    let any = false;
    for (const key of order) {
      const b = buckets.get(key)!;
      if (!b.tasks.length && key !== 'd0') continue;
      any = true;
      const section = h('div', { class: `task-group agenda-day ${b.cls ?? ''}` },
        h('div', { class: 'task-group-header' }, h('span', null, b.label), b.sub ? h('span', { class: 'agenda-sub' }, b.sub) : null, h('span', { class: 'task-group-count' }, String(b.tasks.length))));
      if (!b.tasks.length) section.appendChild(h('div', { class: 'agenda-empty' }, 'Nothing scheduled.'));
      for (const t of b.tasks) section.appendChild(this.row(t));
      this.body.appendChild(section);
    }
    if (!any) this.body.appendChild(h('div', { class: 'pane-empty' }, 'No tasks.'));
  }
}

// ------------------------------------------------------------------ registration

function activeEditorView(): { editor: import('@codemirror/view').EditorView; path: string } | null {
  const v = app.workspace.activeLeaf?.view as unknown as { type: string; editor?: import('@codemirror/view').EditorView | null; file?: { path: string } | null } | undefined;
  if (v?.type !== 'markdown' || !v.editor || !v.file) return null;
  return { editor: v.editor, path: v.file.path };
}

async function convertCheckbox(): Promise<void> {
  const ctx = activeEditorView();
  if (!ctx) {
    notice('Open a note and put the cursor on a checkbox line.');
    return;
  }
  const { editor } = ctx;
  const line = editor.state.doc.lineAt(editor.state.selection.main.head);
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s+)(.+)$/.exec(line.text);
  if (!m) {
    notice('The current line is not a checkbox (e.g. "- [ ] Do something").');
    return;
  }
  if (/^\[\[[^\]]+\]\]\s*$/.test(m[3])) {
    notice('This checkbox already links to a note.');
    return;
  }
  const parsed = parseQuickAdd(m[3], svc);
  if (!parsed.title) parsed.title = m[3].trim();
  if (m[2] !== ' ') parsed.status = svc.completedStatus();
  const file = await svc.create(parsed);
  const link = `[[${app.vault.linkText(file)}${app.vault.linkText(file) !== parsed.title ? `|${parsed.title}` : ''}]]`;
  const from = line.from + m[1].length;
  // The line may have moved while the note was being created.
  const cur = editor.state.doc.lineAt(Math.min(from, editor.state.doc.length));
  if (cur.text === line.text) editor.dispatch({ changes: { from, to: cur.to, insert: link } });
  notice(`Converted to task "${parsed.title}"`);
}

export function registerTaskViews(service: TaskService): void {
  svc = service;
  app.workspace.registerView('tasks', (leaf) => new TasksView(leaf));
  const c = app.commands;
  c.add({ id: 'open-tasks', name: 'Tasks: Open tasks', icon: 'ListTodo', run: () => void app.workspace.openView('tasks', {}, { newTab: true }) });
  c.add({ id: 'new-task', name: 'Tasks: Create new task', icon: 'Plus', run: () => { new QuickAddModal().open(); } });
  c.add({ id: 'convert-checkbox-to-task', name: 'Tasks: Convert checkbox to task note', run: () => convertCheckbox() });
  c.add({
    id: 'toggle-task-status',
    name: 'Tasks: Toggle current task note complete',
    check: () => !!app.workspace.getActiveFile() && !!svc.get(app.workspace.getActiveFile()!.path),
    run: () => {
      const t = svc.get(app.workspace.getActiveFile()!.path);
      if (t) void svc.toggleComplete(t);
    },
  });
  app.layout.addRibbon({ id: 'tasks', icon: 'ListTodo', title: 'Open tasks', run: () => void app.workspace.openView('tasks', {}, { newTab: true }) });
}
