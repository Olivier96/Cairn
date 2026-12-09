import YAML, { Document } from 'yaml';
import { app } from '../app';
import type { TFile } from '../core/vault';
import type { FileMeta } from '../core/parse';
import { parseLinkText, splitFrontmatter } from '../core/parse';
import { tasks, projectLink } from './tasks';
import { NO_SPAN, Span, When, endWhenOf, periodSpan, pointSpan, shiftSpan, spanFromProps, splitLeadingDate, whenToString } from './timeline-dates';

/**
 * The timeline is built from ordinary notes:
 *  - a milestone is a note tagged #milestone (or with `type: milestone`)
 *  - a phase is a note tagged #phase; the bullets in it are the steps along its track
 *  - `project: "[[Some project]]"` puts either of them in that project's lane
 */

export interface TimelineSettings {
  milestoneTag: string;
  phaseTag: string;
  folder: string;
}

export const DEFAULT_TIMELINE: TimelineSettings = { milestoneTag: 'milestone', phaseTag: 'phase', folder: 'Milestones' };

export function timelineSettings(): TimelineSettings {
  return { ...DEFAULT_TIMELINE, ...((app.settings as unknown as { timeline?: Partial<TimelineSettings> }).timeline ?? {}) };
}

interface Ref {
  key: string;
  name: string;
  path: string | null;
}

interface ItemBase {
  path: string;
  file: TFile;
  title: string;
  span: Span;
  /** Which property the date was read from (so edits go back to the same one). */
  dateKey: string;
  project: Ref | null;
}

export interface Milestone extends ItemBase {
  type: 'milestone';
  reached: boolean;
  phasePath: string | null;
  tasksDone: number;
  tasksTotal: number;
  openTasks: { title: string; path: string }[];
}

export interface Step {
  line: number;
  raw: string;
  text: string;
  checked: boolean | null;
  span: Span;
  /** Set when the bullet links to a milestone note. */
  milestonePath: string | null;
}

export interface Phase extends ItemBase {
  type: 'phase';
  steps: Step[];
  stepsDone: number;
  /** The milestone this phase ends at (`end: "[[Beta live]]"`): its end follows that milestone's date. */
  endsAt: string | null;
}

export type TimelineItem = Milestone | Phase;

export interface Lane {
  key: string;
  name: string;
  path: string | null;
  phases: Phase[];
  milestones: Milestone[];
}

export interface TimelineData {
  lanes: Lane[];
  milestones: Milestone[];
  phases: Phase[];
  byPath: Map<string, TimelineItem>;
}

function hasTag(tags: string[], tag: string): boolean {
  const t = `#${tag.toLowerCase().replace(/^#/, '')}`;
  return tags.some((x) => {
    const l = x.toLowerCase();
    return l === t || l.startsWith(`${t}/`);
  });
}

function resolveRef(value: unknown, source: string): Ref | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^\[\[([^\]]+)\]\]$/.exec(s);
  const parsed = m ? parseLinkText(m[1]) : { link: s, display: null as string | null };
  const file = app.vault.resolveLink(parsed.link, source);
  if (file && file.ext === 'md') return { key: file.path, name: file.basename, path: file.path };
  const name = parsed.display ?? parsed.link.split('/').pop() ?? parsed.link;
  return name ? { key: `name:${name.toLowerCase()}`, name, path: null } : null;
}

/** The link target when a property holds a wikilink (`"[[Beta live]]"`, or `[[Beta live]]` that YAML read as a list). */
function linkValue(value: unknown): string | null {
  let v: unknown = value;
  while (Array.isArray(v) && v.length === 1) v = v[0];
  if (Array.isArray(value) && typeof v === 'string') return parseLinkText(v).link || null;
  if (typeof v !== 'string') return null;
  const m = /^\s*\[\[([^\]]+)\]\]\s*$/.exec(v);
  return m ? parseLinkText(m[1]).link || null : null;
}

/** The phase's own start, without the end it takes from a milestone. */
function ownStart(span: Span): When | null {
  return span.kind === 'none' ? null : span.start;
}

function isReached(fm: Record<string, unknown>): boolean {
  for (const k of ['reached', 'done', 'completed', 'complete']) if (fm[k] === true) return true;
  const s = typeof fm.status === 'string' ? fm.status.toLowerCase() : '';
  return ['reached', 'done', 'complete', 'completed', 'finished', 'achieved'].includes(s);
}

const TRACK_HEADING = /^(track|steps|plan|path|roadmap|milestones)$/i;

function plainText(s: string): string {
  return s
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, (_m, l: string) => l.split('#')[0].split('/').pop() ?? l)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .replace(/\s\^[A-Za-z0-9-]+$/, '')
    .trim();
}

/** The bullets that make up a phase's track: under a "Track" (or "Steps") heading if there is one, else every top-level bullet. */
export function trackRange(text: string, meta: FileMeta): { from: number; to: number; heading: number | null } {
  const lines = text.split('\n');
  const idx = meta.headings.findIndex((hd) => TRACK_HEADING.test(hd.text.trim()));
  if (idx < 0) return { from: meta.fmLines, to: lines.length, heading: null };
  const hd = meta.headings[idx];
  const next = meta.headings.slice(idx + 1).find((x) => x.level <= hd.level);
  return { from: hd.line + 1, to: next ? next.line : lines.length, heading: hd.line };
}

function parseSteps(path: string, text: string, meta: FileMeta): Step[] {
  const lines = text.split('\n');
  const { from, to } = trackRange(text, meta);
  const steps: Step[] = [];
  let fence = false;
  for (let i = from; i < to; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const m = /^[-*+]\s+(?:\[(.)\]\s+)?(.+?)\s*$/.exec(line);
    if (!m) continue;
    const { span, rest } = splitLeadingDate(m[2]);
    const link = /\[\[([^\]]+)\]\]/.exec(rest);
    const target = link ? app.vault.resolveLink(parseLinkText(link[1]).link, path) : null;
    const text2 = plainText(rest);
    if (!text2) continue;
    steps.push({ line: i, raw: line, text: text2, checked: m[1] == null ? null : m[1] !== ' ', span, milestonePath: target?.path ?? null });
  }
  return steps;
}

export function collectTimeline(): TimelineData {
  const cfg = timelineSettings();
  const templates = (app.settings.templates?.folder ?? '').replace(/^\/|\/$/g, '');
  const milestones: Milestone[] = [];
  const phases: Phase[] = [];
  const byPath = new Map<string, TimelineItem>();
  const endLinks = new Map<Phase, string>();

  for (const [path, meta] of app.vault.meta) {
    const fm = (meta.frontmatter ?? {}) as Record<string, unknown>;
    const type = typeof fm.type === 'string' ? fm.type.toLowerCase() : '';
    const isMilestone = type === cfg.milestoneTag.toLowerCase() || hasTag(meta.tags, cfg.milestoneTag);
    const isPhase = !isMilestone && (type === cfg.phaseTag.toLowerCase() || hasTag(meta.tags, cfg.phaseTag));
    if (!isMilestone && !isPhase) continue;
    if (templates && path.startsWith(`${templates}/`)) continue;
    const file = app.vault.getFile(path);
    if (!file) continue;
    // A phase can end at a milestone: `end: "[[Beta live]]"`. Its own dates are read without that link.
    const endLink = isPhase ? linkValue(fm.end ?? fm.until) : null;
    const own = endLink ? { ...fm, end: undefined, until: undefined } : fm;
    const { span, dateKey } = spanFromProps(own);
    const base = { path, file, title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename, span, dateKey, project: resolveRef(fm.project ?? fm.projects, path) };
    if (isMilestone) {
      const phase = resolveRef(fm.phase, path);
      const m: Milestone = { ...base, type: 'milestone', reached: isReached(fm), phasePath: phase?.path ?? null, tasksDone: 0, tasksTotal: 0, openTasks: [] };
      milestones.push(m);
      byPath.set(path, m);
    } else {
      const steps = parseSteps(path, app.vault.content.get(path) ?? '', meta);
      const p: Phase = { ...base, type: 'phase', steps, stepsDone: 0, endsAt: null };
      if (endLink) endLinks.set(p, endLink);
      phases.push(p);
      byPath.set(path, p);
    }
  }

  // Phases that end at a milestone take their end from it.
  for (const [p, link] of endLinks) {
    const file = app.vault.resolveLink(link, p.path);
    const m = file ? byPath.get(file.path) : null;
    if (m?.type !== 'milestone') {
      p.span = { ...p.span, invalid: `[[${link}]]` };
      continue;
    }
    p.endsAt = m.path;
    m.phasePath ??= p.path;
    const end = endWhenOf(m.span);
    if (!end) continue;
    const start = ownStart(p.span);
    p.span = start ? periodSpan(start, end) : pointSpan(end);
  }

  // Bullets that link to a milestone note tie that milestone to the phase.
  for (const p of phases) {
    for (const s of p.steps) {
      const m = s.milestonePath ? byPath.get(s.milestonePath) : null;
      if (m?.type === 'milestone') {
        m.phasePath ??= p.path;
        if (s.span.kind === 'none') s.span = m.span;
        if (m.reached) s.checked = true;
      } else s.milestonePath = null;
    }
    p.stepsDone = p.steps.filter((s) => s.checked === true).length;
  }
  for (const m of milestones) {
    const phase = m.phasePath ? byPath.get(m.phasePath) : null;
    if (!m.project && phase?.project) m.project = phase.project;
  }

  // Tasks that link to a milestone count toward it.
  if (tasks) {
    for (const t of tasks.all()) {
      if (t.archived) continue;
      for (const p of t.projects) {
        const link = projectLink(p);
        const target = link ? app.vault.resolveLink(link, t.path) : null;
        const m = target ? byPath.get(target.path) : null;
        if (m?.type !== 'milestone') continue;
        m.tasksTotal++;
        if (tasks.isCompleted(t)) m.tasksDone++;
        else m.openTasks.push({ title: t.title, path: t.path });
      }
    }
  }

  const lanes = new Map<string, Lane>();
  const laneFor = (ref: Ref | null): Lane => {
    const key = ref?.key ?? '';
    let lane = lanes.get(key);
    if (!lane) lanes.set(key, (lane = { key, name: ref?.name ?? 'No project', path: ref?.path ?? null, phases: [], milestones: [] }));
    return lane;
  };
  for (const p of phases) laneFor(p.project).phases.push(p);
  for (const m of milestones) laneFor(m.project).milestones.push(m);
  const first = (s: Span) => (s.kind === 'none' ? Infinity : s.from);
  const byDate = (a: ItemBase, b: ItemBase) => first(a.span) - first(b.span) || a.title.localeCompare(b.title);
  const list = [...lanes.values()];
  for (const l of list) {
    l.phases.sort(byDate);
    l.milestones.sort(byDate);
  }
  const laneStart = (l: Lane) => Math.min(...l.phases.map((p) => first(p.span)), ...l.milestones.map((m) => first(m.span)), Infinity);
  list.sort((a, b) => Number(a.key === '') - Number(b.key === '') || laneStart(a) - laneStart(b) || a.name.localeCompare(b.name));
  return { lanes: list, milestones, phases, byPath };
}

// ------------------------------------------------------------------ writing back

/** Change a note's properties while keeping the rest of its YAML and its body untouched. */
export async function updateFrontmatter(path: string, mutate: (doc: Document) => void): Promise<void> {
  const text = await app.vault.read(path);
  const fm = splitFrontmatter(text);
  const doc = YAML.parseDocument(fm.yaml ?? '') as unknown as Document;
  if (!doc.contents) doc.contents = doc.createNode({}) as never;
  mutate(doc);
  let yamlText = doc.toString({ flowCollectionPadding: false, lineWidth: 0 });
  if (yamlText.trim() === '{}' || !yamlText.trim()) yamlText = '';
  const body = fm.end ? text.slice(fm.end) : text;
  const out = yamlText ? `---\n${yamlText}${yamlText.endsWith('\n') ? '' : '\n'}---\n${body}` : body;
  await app.vault.write(path, out, 'timeline');
}

export async function setSpan(item: { path: string; dateKey: string }, span: Span): Promise<void> {
  await updateFrontmatter(item.path, (doc) => {
    const del = (k: string) => {
      if (doc.has(k)) doc.delete(k);
    };
    if (span.kind === 'period' && span.start && span.end) {
      del(item.dateKey);
      doc.set('start', whenToString(span.start));
      doc.set('end', whenToString(span.end));
      return;
    }
    for (const k of ['start', 'end', 'from', 'until']) del(k);
    if (span.kind === 'none' || !span.start) del(item.dateKey);
    else doc.set(item.dateKey, whenToString(span.start));
  });
}

/**
 * Save a new date for an item. A phase that ends at a milestone keeps that
 * link: only its start is written, and when the whole phase was dragged
 * (`endDelta` days) the milestone moves along with it.
 */
export async function moveItem(data: TimelineData, item: TimelineItem, span: Span, endDelta = 0): Promise<void> {
  if (item.type !== 'phase' || !item.endsAt) return setSpan(item, span);
  const m = data.byPath.get(item.endsAt);
  if (endDelta && m && m.span.kind !== 'none') await setSpan(m, shiftSpan(m.span, endDelta));
  const start = span.kind === 'none' ? null : span.start;
  await updateFrontmatter(item.path, (doc) => {
    for (const k of [item.dateKey, 'from']) if (doc.has(k)) doc.delete(k);
    if (start) doc.set('start', whenToString(start));
    else if (doc.has('start')) doc.delete('start');
  });
}

/** Make a phase end at a milestone: `end: "[[Beta live]]"`. Its start stays as it was. */
export async function linkPhaseEnd(p: Phase, m: Milestone): Promise<void> {
  const start = p.endsAt ? (p.span.kind === 'period' ? p.span.start : null) : p.span.kind === 'none' ? null : p.span.start;
  await updateFrontmatter(p.path, (doc) => {
    for (const k of [p.dateKey, 'from', 'until']) if (doc.has(k)) doc.delete(k);
    if (start) doc.set('start', whenToString(start));
    if (doc.has('end')) doc.delete('end');
    doc.set('end', `[[${app.vault.linkText(m.file)}]]`);
  });
}

/** Give a phase its own end again, on the date of the milestone it ended at. */
export async function unlinkPhaseEnd(data: TimelineData, p: Phase): Promise<void> {
  const m = p.endsAt ? data.byPath.get(p.endsAt) : null;
  const end = !m || m.span.kind === 'none' ? null : m.span.kind === 'period' ? m.span.end : m.span.start;
  await updateFrontmatter(p.path, (doc) => {
    for (const k of ['end', 'until']) if (doc.has(k)) doc.delete(k);
    if (end) doc.set(p.span.kind === 'period' ? 'end' : p.dateKey, whenToString(end));
  });
}

export async function setReached(m: { path: string }, reached: boolean): Promise<void> {
  await updateFrontmatter(m.path, (doc) => {
    for (const k of ['reached', 'done', 'completed', 'complete']) {
      if (typeof doc.get(k) === 'boolean') {
        doc.set(k, reached);
        return;
      }
    }
    if (reached) doc.set('status', 'reached');
    else if (doc.has('status')) doc.delete('status');
  });
}

/** Tick or untick one bullet in a phase note. */
export async function toggleStep(phase: Phase, step: Step, checked: boolean): Promise<void> {
  const text = await app.vault.read(phase.path);
  const lines = text.split('\n');
  let idx = step.line;
  if ((lines[idx] ?? '').replace(/\r$/, '') !== step.raw) idx = lines.findIndex((l) => l.replace(/\r$/, '') === step.raw);
  const m = idx >= 0 ? /^(\s*[-*+]\s+)(?:\[.\]\s+)?(.*)$/.exec(lines[idx]) : null;
  if (!m) return;
  lines[idx] = `${m[1]}[${checked ? 'x' : ' '}] ${m[2]}`;
  await app.vault.write(phase.path, lines.join('\n'), 'timeline');
}

/** Add a bullet to a phase's track. */
export async function addStep(phase: Phase, text: string): Promise<void> {
  const src = await app.vault.read(phase.path);
  const lines = src.split('\n');
  const meta = app.vault.meta.get(phase.path);
  const last = phase.steps[phase.steps.length - 1];
  const bullet = `- [ ] ${text.trim()}`;
  if (last && (lines[last.line] ?? '').replace(/\r$/, '') === last.raw) lines.splice(last.line + 1, 0, bullet);
  else {
    const range = meta ? trackRange(src, meta) : null;
    if (range?.heading != null) lines.splice(range.heading + 1, 0, '', bullet);
    else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push('', '## Track', '', bullet, '');
    }
  }
  await app.vault.write(phase.path, lines.join('\n'), 'timeline');
}

export interface NewItem {
  type: 'milestone' | 'phase';
  title: string;
  project: string;
  phasePath?: string | null;
  span: Span;
}

export async function createItem(item: NewItem): Promise<TFile> {
  const cfg = timelineSettings();
  const folder = cfg.folder.replace(/^\/|\/$/g, '');
  if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
  const path = app.vault.availablePath(folder, item.title, 'md');
  const fm: Record<string, unknown> = { tags: [item.type === 'milestone' ? cfg.milestoneTag : cfg.phaseTag] };
  const project = item.project.trim().replace(/^\[\[|\]\]$/g, '');
  if (project) fm.project = `[[${project}]]`;
  const phase = item.phasePath ? app.vault.getFile(item.phasePath) : null;
  if (phase) fm.phase = `[[${app.vault.linkText(phase)}]]`;
  if (item.span.kind === 'period' && item.span.start && item.span.end) {
    fm.start = whenToString(item.span.start);
    fm.end = whenToString(item.span.end);
  } else if (item.span.start) fm.date = whenToString(item.span.start);
  const doc = new YAML.Document(fm);
  const tagsNode = doc.get('tags', true) as { flow?: boolean } | undefined;
  if (tagsNode) tagsNode.flow = true;
  const body = item.type === 'phase' ? '\n## Track\n\n' : '\n';
  return app.vault.create(path, `---\n${doc.toString({ flowCollectionPadding: false, lineWidth: 0 })}---\n${body}`);
}

export { NO_SPAN };
