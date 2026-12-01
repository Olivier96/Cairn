import YAML, { isSeq } from 'yaml';
import { app } from '../app';
import { Emitter, debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { splitFrontmatter, toList, parseLinkText } from '../core/parse';
import { h } from '../ui/dom';
import { notice } from '../ui/modal';
import { dayjs, formatTaskDate, matchDate, nowStamp, parseTaskDate, today, ISO_DATE } from './dates';
import { registerTaskViews } from './tasks-view';

// ------------------------------------------------------------------ config

export interface StatusDef {
  value: string;
  label: string;
  color: string;
  isCompleted: boolean;
  order: number;
}

export interface PriorityDef {
  value: string;
  label: string;
  color: string;
  weight: number;
}

export interface FieldMap {
  title: string;
  status: string;
  priority: string;
  due: string;
  scheduled: string;
  contexts: string;
  projects: string;
  timeEstimate: string;
  completedDate: string;
  dateCreated: string;
  dateModified: string;
  recurrence: string;
  archiveTag: string;
  completeInstances: string;
}

export interface TaskConfig {
  tasksFolder: string;
  taskTag: string;
  identification: 'tag' | 'property';
  propertyName: string;
  propertyValue: string;
  statuses: StatusDef[];
  priorities: PriorityDef[];
  defaultStatus: string;
  defaultPriority: string;
  fields: FieldMap;
  importedFromTaskNotes: boolean;
}

const DEFAULT_FIELDS: FieldMap = {
  title: 'title',
  status: 'status',
  priority: 'priority',
  due: 'due',
  scheduled: 'scheduled',
  contexts: 'contexts',
  projects: 'projects',
  timeEstimate: 'timeEstimate',
  completedDate: 'completedDate',
  dateCreated: 'dateCreated',
  dateModified: 'dateModified',
  recurrence: 'recurrence',
  archiveTag: 'archived',
  completeInstances: 'complete_instances',
};

export const DEFAULT_TASK_CONFIG: TaskConfig = {
  tasksFolder: 'TaskNotes/Tasks',
  taskTag: 'task',
  identification: 'tag',
  propertyName: '',
  propertyValue: '',
  statuses: [
    { value: 'none', label: 'None', color: '#9e9e9e', isCompleted: false, order: 0 },
    { value: 'open', label: 'Open', color: '#808b96', isCompleted: false, order: 1 },
    { value: 'in-progress', label: 'In progress', color: '#3d8fe0', isCompleted: false, order: 2 },
    { value: 'done', label: 'Done', color: '#36a85a', isCompleted: true, order: 3 },
  ],
  priorities: [
    { value: 'none', label: 'None', color: '#9e9e9e', weight: 0 },
    { value: 'low', label: 'Low', color: '#36a85a', weight: 1 },
    { value: 'normal', label: 'Normal', color: '#e6a23c', weight: 2 },
    { value: 'high', label: 'High', color: '#e5484d', weight: 3 },
  ],
  defaultStatus: 'open',
  defaultPriority: 'normal',
  fields: { ...DEFAULT_FIELDS },
  importedFromTaskNotes: false,
};

type Obj = Record<string, any>;

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

function readStatuses(v: unknown): StatusDef[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out = v
    .filter((s: Obj) => s && (s.value || s.id))
    .map((s: Obj, i: number) => ({
      value: String(s.value ?? s.id),
      label: String(s.label ?? s.value ?? s.id),
      color: typeof s.color === 'string' ? s.color : '#888888',
      isCompleted: !!s.isCompleted,
      order: typeof s.order === 'number' ? s.order : i,
    }));
  return out.length ? out.sort((a, b) => a.order - b.order) : null;
}

function readPriorities(v: unknown): PriorityDef[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out = v
    .filter((p: Obj) => p && (p.value || p.id))
    .map((p: Obj, i: number) => ({
      value: String(p.value ?? p.id),
      label: String(p.label ?? p.value ?? p.id),
      color: typeof p.color === 'string' ? p.color : '#888888',
      weight: typeof p.weight === 'number' ? p.weight : i,
    }));
  return out.length ? out : null;
}

/** Defaults ← TaskNotes plugin settings (.obsidian) ← Cairn overrides (.cairn/tasks.json). */
export async function loadTaskConfig(): Promise<TaskConfig> {
  const cfg: TaskConfig = structuredClone(DEFAULT_TASK_CONFIG);
  const apply = (d: Obj | null, imported: boolean) => {
    if (!d || typeof d !== 'object') return;
    if (imported) cfg.importedFromTaskNotes = true;
    cfg.tasksFolder = str(d.tasksFolder, cfg.tasksFolder).replace(/^\/+|\/+$/g, '');
    cfg.taskTag = str(d.taskTag, cfg.taskTag).replace(/^#/, '');
    const method = d.taskIdentificationMethod ?? d.identification;
    if (method === 'property' || method === 'tag') cfg.identification = method;
    cfg.propertyName = str(d.taskPropertyName ?? d.propertyName, cfg.propertyName);
    cfg.propertyValue = d.taskPropertyValue != null ? String(d.taskPropertyValue) : d.propertyValue != null ? String(d.propertyValue) : cfg.propertyValue;
    cfg.statuses = readStatuses(d.customStatuses ?? d.statuses) ?? cfg.statuses;
    cfg.priorities = readPriorities(d.customPriorities ?? d.priorities) ?? cfg.priorities;
    cfg.defaultStatus = str(d.defaultTaskStatus ?? d.defaultStatus, cfg.defaultStatus);
    cfg.defaultPriority = str(d.defaultTaskPriority ?? d.defaultPriority, cfg.defaultPriority);
    const fm = d.fieldMapping ?? d.fields;
    if (fm && typeof fm === 'object') {
      for (const k of Object.keys(DEFAULT_FIELDS) as (keyof FieldMap)[]) {
        if (typeof fm[k] === 'string' && fm[k].trim()) cfg.fields[k] = fm[k].trim();
      }
    }
  };
  apply(await app.vault.readJson<Obj>('.obsidian/plugins/tasknotes/data.json'), true);
  apply(await app.vault.readJson<Obj>('.cairn/tasks.json'), false);
  return cfg;
}

// ------------------------------------------------------------------ tasks

export interface Task {
  path: string;
  file: TFile;
  title: string;
  status: string;
  priority: string;
  due: string | null;
  scheduled: string | null;
  contexts: string[];
  projects: string[];
  tags: string[];
  timeEstimate: number | null;
  completedDate: string | null;
  dateCreated: string | null;
  dateModified: string | null;
  recurrence: string | null;
  completeInstances: string[];
  archived: boolean;
}

export type TaskPatch = Partial<Record<keyof FieldMap | 'tags', unknown>>;

function scalar(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return dayjs(v).format(ISO_DATE);
  if (Array.isArray(v)) return v.length ? scalar(v[0]) : null;
  return String(v);
}

export function projectName(p: string): string {
  const m = /^\[\[([^\]]+)\]\]$/.exec(p.trim());
  if (m) {
    const { link, display } = parseLinkText(m[1]);
    return display ?? link.split('/').pop() ?? link;
  }
  return p.replace(/^\+/, '');
}

export function projectLink(p: string): string | null {
  const m = /^\[\[([^\]]+)\]\]$/.exec(p.trim());
  return m ? m[1].split('|')[0] : null;
}

export class TaskService extends Emitter {
  config: TaskConfig = structuredClone(DEFAULT_TASK_CONFIG);
  private cache: Task[] | null = null;

  constructor() {
    super();
    const invalidate = debounce(() => {
      this.cache = null;
      this.emit('changed');
    }, 150);
    app.vault.on('changed', invalidate);
  }

  async reloadConfig(): Promise<void> {
    this.config = await loadTaskConfig();
    this.cache = null;
    this.emit('changed');
  }

  async saveOverrides(patch: Partial<{ tasksFolder: string; taskTag: string; identification: string; propertyName: string; propertyValue: string; defaultStatus: string; defaultPriority: string }>): Promise<void> {
    const cur = (await app.vault.readJson<Obj>('.cairn/tasks.json')) ?? {};
    await app.vault.writeJson('.cairn/tasks.json', { ...cur, ...patch });
    await this.reloadConfig();
  }

  status(value: string): StatusDef {
    return this.config.statuses.find((s) => s.value === value) ?? { value, label: value || 'None', color: '#9e9e9e', isCompleted: false, order: 99 };
  }

  priority(value: string): PriorityDef {
    return this.config.priorities.find((p) => p.value === value) ?? { value, label: value || 'None', color: '#9e9e9e', weight: 0 };
  }

  completedStatus(): string {
    return this.config.statuses.find((s) => s.isCompleted)?.value ?? 'done';
  }

  openStatus(): string {
    const d = this.config.defaultStatus;
    if (!this.status(d).isCompleted) return d;
    return this.config.statuses.find((s) => !s.isCompleted)?.value ?? 'open';
  }

  isTaskFrontmatter(fm: Obj | null): boolean {
    if (!fm) return false;
    const c = this.config;
    if (c.identification === 'property' && c.propertyName) {
      const v = fm[c.propertyName];
      if (v == null) return false;
      if (!c.propertyValue) return v !== false;
      return toList(v).some((x) => x.toLowerCase() === c.propertyValue.toLowerCase()) || String(v).toLowerCase() === c.propertyValue.toLowerCase();
    }
    const tag = c.taskTag.toLowerCase();
    return toList(fm.tags ?? fm.tag).some((t) => {
      const n = t.replace(/^#/, '').toLowerCase();
      return n === tag || n.startsWith(`${tag}/`);
    });
  }

  isCompleted(t: Task): boolean {
    if (t.recurrence) return t.completeInstances.includes(this.instanceDate(t));
    return this.status(t.status).isCompleted;
  }

  /** The date a recurring task's current instance is for. */
  instanceDate(t: Task): string {
    const d = parseTaskDate(t.scheduled) ?? parseTaskDate(t.due);
    return (d && !d.isAfter(today(), 'day') ? today() : d ?? today()).format(ISO_DATE);
  }

  private fromFile(file: TFile, fm: Obj): Task {
    const f = this.config.fields;
    const tags = toList(fm.tags ?? fm.tag).map((t) => t.replace(/^#/, ''));
    const est = Number(fm[f.timeEstimate]);
    return {
      path: file.path,
      file,
      title: scalar(fm[f.title]) ?? file.basename,
      status: scalar(fm[f.status]) ?? this.config.defaultStatus,
      priority: scalar(fm[f.priority]) ?? this.config.defaultPriority,
      due: scalar(fm[f.due]),
      scheduled: scalar(fm[f.scheduled]),
      contexts: toList(fm[f.contexts]).map((c) => c.replace(/^@/, '')),
      projects: toList(fm[f.projects]),
      tags,
      timeEstimate: Number.isFinite(est) && est > 0 ? est : null,
      completedDate: scalar(fm[f.completedDate]),
      dateCreated: scalar(fm[f.dateCreated]),
      dateModified: scalar(fm[f.dateModified]),
      recurrence: scalar(fm[f.recurrence]),
      completeInstances: toList(fm[f.completeInstances]),
      archived: tags.some((t) => t.toLowerCase() === f.archiveTag.toLowerCase()),
    };
  }

  all(): Task[] {
    if (this.cache) return this.cache;
    const out: Task[] = [];
    for (const [path, meta] of app.vault.meta) {
      if (!this.isTaskFrontmatter(meta.frontmatter as Obj | null)) continue;
      const file = app.vault.getFile(path);
      if (file) out.push(this.fromFile(file, meta.frontmatter as Obj));
    }
    this.cache = out;
    return out;
  }

  get(path: string): Task | null {
    return this.all().find((t) => t.path === path) ?? null;
  }

  /** Rewrite frontmatter fields in place, keeping the rest of the YAML and the body. */
  async update(path: string, patch: TaskPatch): Promise<void> {
    const f = this.config.fields;
    const text = await app.vault.read(path);
    const fm = splitFrontmatter(text);
    const doc = YAML.parseDocument(fm.yaml ?? '');
    if (!doc.contents) doc.contents = doc.createNode({}) as any;
    const setField = (key: string, value: unknown) => {
      const empty = value == null || value === '' || (Array.isArray(value) && value.length === 0);
      if (empty) {
        doc.delete(key);
        return;
      }
      const existing = doc.get(key, true);
      const node = doc.createNode(value) as any;
      if (isSeq(existing) && isSeq(node)) node.flow = existing.flow;
      doc.set(key, node);
    };
    for (const [k, v] of Object.entries(patch)) {
      const key = k === 'tags' ? 'tags' : f[k as keyof FieldMap];
      if (key) setField(key, v);
    }
    setField(f.dateModified, nowStamp());
    let yamlText = doc.toString({ flowCollectionPadding: false, lineWidth: 0 });
    if (yamlText.trim() === '{}' || !yamlText.trim()) yamlText = '';
    const body = text.slice(fm.end);
    const out = `---\n${yamlText}${yamlText && !yamlText.endsWith('\n') ? '\n' : ''}---\n${fm.end ? body : text}`;
    await app.vault.write(path, out, 'tasks');
  }

  async setStatus(t: Task, value: string): Promise<void> {
    const done = this.status(value).isCompleted;
    await this.update(t.path, {
      status: value,
      completedDate: done ? (t.completedDate ?? dayjs().format(ISO_DATE)) : null,
    });
  }

  async toggleComplete(t: Task): Promise<void> {
    if (t.recurrence) {
      const inst = this.instanceDate(t);
      const set = new Set(t.completeInstances);
      if (set.has(inst)) set.delete(inst);
      else set.add(inst);
      await this.update(t.path, { completeInstances: [...set].sort() });
      return;
    }
    if (this.isCompleted(t)) await this.setStatus(t, this.openStatus());
    else await this.setStatus(t, this.completedStatus());
  }

  cycleStatus(t: Task): Promise<void> {
    const list = this.config.statuses;
    const i = list.findIndex((s) => s.value === t.status);
    const next = list[(i + 1) % list.length];
    return this.setStatus(t, next.value);
  }

  async archive(t: Task): Promise<void> {
    const archiveTag = this.config.fields.archiveTag;
    const tags = t.archived ? t.tags.filter((x) => x.toLowerCase() !== archiveTag.toLowerCase()) : [...t.tags, archiveTag];
    await this.update(t.path, { tags });
  }

  async create(input: NewTask): Promise<TFile> {
    const c = this.config;
    const f = c.fields;
    const title = input.title.trim() || 'Untitled task';
    const folder = c.tasksFolder;
    if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
    const safe = title.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled task';
    const path = app.vault.availablePath(folder, safe, 'md');
    const fm: Obj = {};
    fm[f.title] = title;
    fm[f.status] = input.status ?? c.defaultStatus;
    fm[f.priority] = input.priority ?? c.defaultPriority;
    if (input.due) fm[f.due] = input.due;
    if (input.scheduled) fm[f.scheduled] = input.scheduled;
    if (input.contexts?.length) fm[f.contexts] = input.contexts;
    if (input.projects?.length) fm[f.projects] = input.projects;
    if (input.timeEstimate) fm[f.timeEstimate] = input.timeEstimate;
    if (input.recurrence) fm[f.recurrence] = input.recurrence;
    if (this.status(fm[f.status]).isCompleted) fm[f.completedDate] = dayjs().format(ISO_DATE);
    const stamp = nowStamp();
    fm[f.dateCreated] = stamp;
    fm[f.dateModified] = stamp;
    const tags = [...(input.tags ?? [])];
    if (c.identification === 'tag') {
      if (!tags.some((t) => t.toLowerCase() === c.taskTag.toLowerCase())) tags.unshift(c.taskTag);
    } else if (c.propertyName) {
      fm[c.propertyName] = c.propertyValue || true;
    }
    if (tags.length) fm.tags = tags;
    const text = `---\n${YAML.stringify(fm)}---\n${input.details ? `\n${input.details.trim()}\n` : ''}`;
    return app.vault.create(path, text);
  }
}

export interface NewTask {
  title: string;
  status?: string;
  priority?: string;
  due?: string | null;
  scheduled?: string | null;
  contexts?: string[];
  projects?: string[];
  tags?: string[];
  timeEstimate?: number | null;
  recurrence?: string | null;
  details?: string;
}

// ------------------------------------------------------------------ natural language

const RECURRENCE: Record<string, string> = {
  daily: 'FREQ=DAILY',
  weekly: 'FREQ=WEEKLY',
  monthly: 'FREQ=MONTHLY',
  yearly: 'FREQ=YEARLY',
  annually: 'FREQ=YEARLY',
};
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/**
 * "Call Bob tomorrow 3pm @phone +[[Website relaunch]] #work high 30m"
 * → title, due, contexts, projects, tags, priority, time estimate.
 */
export function parseQuickAdd(input: string, svc: TaskService): NewTask {
  const out: NewTask = { title: '', contexts: [], projects: [], tags: [] };
  // Pull out [[links]] first so spaces inside them don't split tokens.
  const links: string[] = [];
  let text = input.replace(/\+?\[\[[^\]]+\]\]/g, (m) => {
    links.push(m);
    return ` \u0000${links.length - 1} `;
  });
  text = text.replace(/\s+/g, ' ').trim();
  const tokens = text ? text.split(' ') : [];
  const title: string[] = [];
  const prios = svc.config.priorities;
  const statuses = svc.config.statuses;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const low = tok.toLowerCase().replace(/[,.;]$/, '');
    if (tok.startsWith('\u0000')) {
      const link = links[Number(tok.slice(1))];
      if (link.startsWith('+')) out.projects!.push(link.slice(1));
      else title.push(link);
      continue;
    }
    if (/^@[\p{L}\p{N}_\/-]+$/u.test(tok)) {
      out.contexts!.push(tok.slice(1));
      continue;
    }
    if (/^\+[\p{L}\p{N}_\/-]+$/u.test(tok)) {
      out.projects!.push(`[[${tok.slice(1)}]]`);
      continue;
    }
    if (/^#[\p{L}\p{N}_\/-]*[\p{L}_\/-][\p{L}\p{N}_\/-]*$/u.test(tok)) {
      out.tags!.push(tok.slice(1));
      continue;
    }
    // Priority: "high", "!high", "priority high", "high priority", "urgent", p1-p3
    const pm = /^!?([\p{L}-]+)$/u.exec(low);
    const prio = pm ? prios.find((p) => p.value !== 'none' && (p.value.toLowerCase() === pm[1] || p.label.toLowerCase() === pm[1])) : undefined;
    if (prio && (low.startsWith('!') || !out.priority)) {
      out.priority = prio.value;
      if (tokens[i + 1]?.toLowerCase() === 'priority') i++;
      continue;
    }
    if (low === 'priority' && tokens[i + 1]) {
      const p = prios.find((x) => x.value.toLowerCase() === tokens[i + 1].toLowerCase() || x.label.toLowerCase() === tokens[i + 1].toLowerCase());
      if (p) {
        out.priority = p.value;
        i++;
        continue;
      }
    }
    if ((low === 'urgent' || low === '!!') && prios.length) {
      out.priority = [...prios].sort((a, b) => b.weight - a.weight)[0].value;
      continue;
    }
    if (/^\*[\p{L}-]+$/u.test(low)) {
      const s = statuses.find((x) => x.value.toLowerCase() === low.slice(1) || x.label.toLowerCase().replace(/\s+/g, '-') === low.slice(1));
      if (s) {
        out.status = s.value;
        continue;
      }
    }
    // Time estimate: 30m, 2h, 1h30m, ~45min
    const est = /^~?(?:(\d+)h)?(?:(\d+)(?:m|min|mins))?$/.exec(low);
    if (est && (est[1] || est[2])) {
      out.timeEstimate = Number(est[1] ?? 0) * 60 + Number(est[2] ?? 0);
      continue;
    }
    // Recurrence
    if (RECURRENCE[low]) {
      out.recurrence = RECURRENCE[low];
      continue;
    }
    if (low === 'every' && tokens[i + 1]) {
      const n = tokens[i + 1].toLowerCase();
      const map: Record<string, string> = { day: 'FREQ=DAILY', week: 'FREQ=WEEKLY', month: 'FREQ=MONTHLY', year: 'FREQ=YEARLY', weekday: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' };
      const wd = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].findIndex((d) => d.startsWith(n.slice(0, 3)) && n.length >= 3);
      if (map[n]) {
        out.recurrence = map[n];
        i++;
        continue;
      }
      if (wd >= 0) {
        out.recurrence = `FREQ=WEEKLY;BYDAY=${BYDAY[wd]}`;
        i++;
        continue;
      }
    }
    // Dates: "due X", "scheduled X" / "on X" / "start X", or a bare date (= due)
    let target: 'due' | 'scheduled' = 'due';
    let skip = 0;
    if (low === 'due' || low === 'by') skip = 1;
    else if (low === 'scheduled' || low === 'on' || low === 'start' || low === 'starting' || low === 'sched') {
      target = 'scheduled';
      skip = 1;
    }
    const dm = matchDate(tokens, i + skip);
    if (dm) {
      const value = formatTaskDate(dm.date, dm.withTime);
      if (target === 'due' && !out.due) out.due = value;
      else if (target === 'scheduled' && !out.scheduled) out.scheduled = value;
      else if (!out.scheduled) out.scheduled = value;
      i += skip + dm.len - 1;
      continue;
    }
    title.push(tok);
  }
  out.title = title.join(' ').replace(/\s+/g, ' ').trim();
  return out;
}

// ------------------------------------------------------------------ registration

export let tasks: TaskService;

export function registerTasks(): void {
  tasks = new TaskService();
  void tasks.reloadConfig();
  registerTaskViews(tasks);

  app.on('settings-tasks', (el: HTMLElement, row: (name: string, desc: string, control: HTMLElement) => void) => {
    const c = tasks.config;
    const text = (value: string, placeholder: string, save: (v: string) => void) => {
      const input = h('input', { type: 'text', class: 'text-input', value, placeholder });
      input.addEventListener('change', () => save(input.value.trim()));
      return input;
    };
    const select = (value: string, opts: [string, string][], save: (v: string) => void) => {
      const s = h('select', { class: 'dropdown' }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
      s.addEventListener('change', () => save(s.value));
      return s;
    };
    el.appendChild(
      h('p', { class: 'setting-desc' },
        c.importedFromTaskNotes
          ? 'Statuses, priorities and field names were read from your TaskNotes plugin settings (.obsidian/plugins/tasknotes). Changes here are saved in .cairn/tasks.json.'
          : 'Tasks are notes with a task tag and properties like status, priority and due — the same format the TaskNotes plugin uses.'),
    );
    row('Tasks folder', 'Where new task notes are created.', text(c.tasksFolder, 'TaskNotes/Tasks', (v) => void tasks.saveOverrides({ tasksFolder: v })));
    row('Identify tasks by', '', select(c.identification, [['tag', 'Tag'], ['property', 'Property']], (v) => void tasks.saveOverrides({ identification: v })));
    row('Task tag', 'Notes with this tag are tasks (when identifying by tag).', text(c.taskTag, 'task', (v) => void tasks.saveOverrides({ taskTag: v.replace(/^#/, '') })));
    row('Task property', 'Property name and value (when identifying by property), e.g. "type" = "task".', h('div', { class: 'range-wrap' },
      text(c.propertyName, 'name', (v) => void tasks.saveOverrides({ propertyName: v })),
      text(c.propertyValue, 'value', (v) => void tasks.saveOverrides({ propertyValue: v }))));
    row('Default status', '', select(c.defaultStatus, c.statuses.map((s) => [s.value, s.label]), (v) => void tasks.saveOverrides({ defaultStatus: v })));
    row('Default priority', '', select(c.defaultPriority, c.priorities.map((p) => [p.value, p.label]), (v) => void tasks.saveOverrides({ defaultPriority: v })));
    el.appendChild(h('p', { class: 'setting-desc' }, `${tasks.all().length} tasks found.`));
  });

  void notice;
}

export function isOverdue(t: Task, svc: TaskService): boolean {
  const d = parseTaskDate(t.due);
  return !!d && !svc.isCompleted(t) && d.isBefore(today(), 'day');
}
