import YAML, { Document } from 'yaml';
import { app } from '../app';
import type { TFile } from '../core/vault';
import type { FileMeta } from '../core/parse';
import { parseLinkText, splitFrontmatter } from '../core/parse';
import { tasks, projectLink } from './tasks';
import { NO_SPAN, Span, When, endWhenOf, parseSpanText, parseWhen, periodSpan, pointSpan, shiftSpan, spanFromProps, spanToString, splitLeadingDate, whenToString, windowOf } from './timeline-dates';

/**
 * The timeline is built from ordinary notes:
 *  - a milestone is a note tagged #milestone (or with `type: milestone`)
 *  - a phase is a note tagged #phase; the bullets in it are the steps along its track
 *  - `project: "[[Some project]]"` puts either of them in that project's lane
 *  - `after: "[[Design]]"` on a phase: it can't start before Design is done
 *  - `baseline: 2027-03` keeps the first date it was given, to show how far it slipped
 *  - the project note itself can say how it's going (`status: at risk`) and when it runs (`start`, `end`)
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
  /** The first date it was given (`baseline:`), to see how far it has slipped since. */
  baseline: Span | null;
}

export interface Milestone extends ItemBase {
  type: 'milestone';
  reached: boolean;
  phasePath: string | null;
  tasksDone: number;
  tasksTotal: number;
  openTasks: { title: string; path: string; due: string | null }[];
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
  /** That milestone has been reached. */
  endReached: boolean;
  /** What this phase waits for (`after: "[[Design]]"`): the phases and milestones it can't start before. */
  after: string[];
  /** `after` links that don't lead to a milestone or phase. */
  afterBroken: string[];
  /** It waits for something that (in the end) waits for it, so its `after` is ignored. */
  afterCycle: boolean;
  /** The first day it may start, set by what it waits for, and the item that sets it. */
  earliest: number | null;
  earliestBy: string | null;
  /** No start date of its own: it starts right after what it waits for. */
  startDerived: boolean;
  /** Its end as written (or its milestone's), for a phase whose start is derived. */
  ownEnd: When | null;
  /** It starts before what it waits for is done, or ends before it can start. */
  conflict: boolean;
}

export type TimelineItem = Milestone | Phase;

export type ProjectStatus = 'on-track' | 'at-risk' | 'off-track' | 'done';

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = { 'on-track': 'On track', 'at-risk': 'At risk', 'off-track': 'Off track', done: 'Done' };

export interface Lane {
  key: string;
  name: string;
  path: string | null;
  phases: Phase[];
  milestones: Milestone[];
  /** How the project is going, as its note says (`status: at risk`). */
  status: ProjectStatus | null;
  /** When the project runs, as its note says (`start` and `end`). Either can be missing. */
  start: When | null;
  end: When | null;
}

/**
 * Read a project status the way people write it: "on track", "At risk", "red", "done"…
 * Words that only say the project is running ("active", "planning") aren't a status: Cairn works that out.
 */
export function parseProjectStatus(value: unknown): ProjectStatus | null {
  if (typeof value !== 'string') return null;
  const s = value.toLowerCase().replace(/[^a-z]/g, '');
  if (['ontrack', 'green', 'good'].includes(s)) return 'on-track';
  if (['atrisk', 'amber', 'yellow', 'orange', 'risky', 'watch'].includes(s)) return 'at-risk';
  if (['offtrack', 'red', 'late', 'blocked', 'behind', 'critical'].includes(s)) return 'off-track';
  if (['done', 'complete', 'completed', 'finished', 'shipped', 'closed'].includes(s)) return 'done';
  return null;
}

/**
 * A project's own dates: `start` and `end`. Other dates in a project note (`date`, `due`) are
 * left alone: they're often when the note was made or a deadline for something else.
 */
function projectDates(fm: Record<string, unknown> | null | undefined): { start: When | null; end: When | null } {
  if (!fm) return { start: null, end: null };
  const start = parseWhen(fm.start ?? fm.from);
  const end = parseWhen(fm.end ?? fm.until);
  return { start, end: end && (!start || end.to >= start.from) ? end : null };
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

/**
 * Every link in a property: `"[[Design]]"`, a list of them, or a bare note name.
 * (YAML reads an unquoted `[[Design]]` as a list inside a list.)
 */
function linkValues(value: unknown): string[] {
  const out: string[] = [];
  const visit = (v: unknown): void => {
    if (typeof v === 'string') {
      const m = /^\s*\[\[([^\]]+)\]\]\s*$/.exec(v);
      const link = parseLinkText(m ? m[1] : v.trim()).link;
      if (link && !out.includes(link)) out.push(link);
    } else if (Array.isArray(v)) v.forEach(visit);
  };
  visit(value);
  return out;
}

/** The last date of a span: the end of a period, or the date itself. */
export function lastWhen(span: Span): When | null {
  if (span.kind === 'none' || !span.start) return null;
  return span.kind === 'period' && span.end ? span.end : span.start;
}

/**
 * The first day something that waits for `x` may start: the day after a phase's
 * exact end, the day of an exact milestone. A rough end ("sometime in March")
 * lets it start in that same window, so rough plans don't get pushed around.
 */
export function limitOf(x: TimelineItem): { day: number; when: When } | null {
  const e = x.type === 'milestone' ? endWhenOf(x.span) : lastWhen(x.span);
  if (!e) return null;
  if (e.precision !== 'day') return { day: e.from, when: e };
  const day = x.type === 'phase' ? e.to + 1 : e.from;
  return { day, when: windowOf('day', day) };
}

/** Does `a` wait for `b`, directly or through what it waits for? */
export function waitsFor(data: TimelineData, a: string, b: string, seen = new Set<string>()): boolean {
  if (seen.has(a)) return false;
  seen.add(a);
  const item = data.byPath.get(a);
  if (item?.type !== 'phase') return false;
  return item.after.some((x) => x === b || waitsFor(data, x, b, seen));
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
  const afterLinks = new Map<Phase, { links: string[]; ownStart: boolean }>();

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
    const baseline = fm.baseline != null && fm.baseline !== '' ? parseSpanText(fm.baseline) : null;
    const base = {
      path, file, title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename, span, dateKey, project: resolveRef(fm.project ?? fm.projects, path),
      baseline: baseline && baseline.kind !== 'none' && !baseline.invalid ? baseline : null,
    };
    if (isMilestone) {
      const phase = resolveRef(fm.phase, path);
      const m: Milestone = { ...base, type: 'milestone', reached: isReached(fm), phasePath: phase?.path ?? null, tasksDone: 0, tasksTotal: 0, openTasks: [] };
      milestones.push(m);
      byPath.set(path, m);
    } else {
      const steps = parseSteps(path, app.vault.content.get(path) ?? '', meta);
      const p: Phase = {
        ...base, type: 'phase', steps, stepsDone: 0, endsAt: null, endReached: false,
        after: [], afterBroken: [], afterCycle: false, earliest: null, earliestBy: null, startDerived: false, ownEnd: null, conflict: false,
      };
      if (endLink) endLinks.set(p, endLink);
      const after = linkValues(fm.after);
      if (after.length) {
        // Without a start of its own (only an end, or nothing), it starts right after what it waits for.
        const filled = (v: unknown) => v != null && v !== '';
        const ownStart = filled(own.start ?? own.from) || (!filled(own.end ?? own.until) && filled(own[dateKey]));
        afterLinks.set(p, { links: after, ownStart });
      }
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
    p.endReached = m.reached;
    m.phasePath ??= p.path;
    const end = endWhenOf(m.span);
    if (!end) continue;
    const start = ownStart(p.span);
    p.span = start ? periodSpan(start, end) : pointSpan(end);
  }

  // Phases that wait for something can't start before it's done.
  for (const [p, { links }] of afterLinks) {
    for (const link of links) {
      const file = app.vault.resolveLink(link, p.path);
      const x = file ? byPath.get(file.path) : undefined;
      if (!x || x === p) p.afterBroken.push(`[[${link}]]`);
      else if (!p.after.includes(x.path)) p.after.push(x.path);
    }
  }
  const data0 = { byPath } as TimelineData;
  for (const p of afterLinks.keys()) p.afterCycle = waitsFor(data0, p.path, p.path) || p.after.some((x) => waitsFor(data0, x, p.path));
  const settled = new Set<Phase>();
  const settle = (p: Phase): void => {
    if (settled.has(p)) return;
    settled.add(p);
    const raw = afterLinks.get(p);
    if (!raw || p.afterCycle || p.span.invalid) return;
    let best: { day: number; when: When; by: string } | null = null;
    for (const path of p.after) {
      const x = byPath.get(path)!;
      if (x.type === 'phase') settle(x);
      const lim = limitOf(x);
      if (lim && (!best || lim.day > best.day)) best = { ...lim, by: x.path };
    }
    if (!best) return;
    p.earliest = best.day;
    p.earliestBy = best.by;
    if (raw.ownStart) {
      p.conflict = p.span.kind !== 'none' && p.span.start!.to < best.day;
      return;
    }
    // Only an end (or nothing): the start comes from what it waits for.
    const end = lastWhen(p.span);
    p.startDerived = true;
    p.ownEnd = end;
    if (end && end.to < best.when.from) {
      p.conflict = true;
      p.span = pointSpan(best.when);
    } else p.span = end ? periodSpan(best.when, end) : pointSpan(best.when);
  };
  for (const p of afterLinks.keys()) settle(p);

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
        else m.openTasks.push({ title: t.title, path: t.path, due: t.due });
      }
    }
  }

  const lanes = new Map<string, Lane>();
  const laneFor = (ref: Ref | null): Lane => {
    const key = ref?.key ?? '';
    let lane = lanes.get(key);
    if (!lane) {
      const fm = (ref?.path ? app.vault.meta.get(ref.path)?.frontmatter : null) as Record<string, unknown> | null | undefined;
      lane = { key, name: ref?.name ?? 'No project', path: ref?.path ?? null, phases: [], milestones: [], status: parseProjectStatus(fm?.status), ...projectDates(fm) };
      lanes.set(key, lane);
    }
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
  // A phase that starts right after something keeps doing so when only its end changes.
  const keepsStart = item.type === 'phase' && item.startDerived && span.kind !== 'none' && item.span.kind !== 'none' && sameWhen(span.start, item.span.start);
  if (item.type !== 'phase' || !item.endsAt) {
    if (!keepsStart) return setSpan(item, span);
    const end = span.kind === 'period' && span.end ? span.end : null;
    return updateFrontmatter(item.path, (doc) => {
      for (const k of ['until', 'from', 'start', item.dateKey]) if (doc.has(k)) doc.delete(k);
      if (end) doc.set('end', whenToString(end));
      else if (doc.has('end')) doc.delete('end');
    });
  }
  const m = data.byPath.get(item.endsAt);
  if (endDelta && m && m.span.kind !== 'none') await setSpan(m, shiftSpan(m.span, endDelta));
  if (keepsStart) return;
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

/** Write what a phase waits for: `after: "[[Design]]"`, or a list when it's more than one. */
export async function setAfter(data: TimelineData, p: Phase, paths: string[]): Promise<void> {
  const links = paths.map((path) => data.byPath.get(path)).filter((x): x is TimelineItem => !!x).map((x) => `[[${app.vault.linkText(x.file)}]]`);
  // A phase that started right after what it waited for keeps that day as its own start.
  const keep = !links.length && p.startDerived && p.span.kind !== 'none' ? p.span.start : null;
  await updateFrontmatter(p.path, (doc) => {
    if (doc.has('after')) doc.delete('after');
    if (links.length === 1) doc.set('after', links[0]);
    else if (links.length) doc.set('after', links);
    if (keep) {
      for (const k of ['from', 'start']) if (doc.has(k)) doc.delete(k);
      doc.set('start', whenToString(keep));
    }
  });
}

/** How far a phase has to move so it starts no earlier than `day`, keeping how rough its start is. */
function pushDelta(p: Phase, day: number): number {
  if (p.span.kind === 'none' || !p.span.start) return 0;
  const s = p.span.start;
  const target = s.precision === 'day' ? day : windowOf(s.precision, day).from;
  return Math.max(0, target - s.from);
}

/** The span a phase would have after being moved `delta` days but no earlier than it may start. */
export function keepAfter(p: Phase, span: Span): Span {
  if (p.earliest == null || p.afterCycle || span.kind === 'none' || !span.start || span.start.to >= p.earliest) return span;
  const s = span.start;
  const target = s.precision === 'day' ? p.earliest : windowOf(s.precision, p.earliest).from;
  return shiftSpan(span, target - s.from);
}

/** Move a phase later so it starts no earlier than `day`. Its length stays; a milestone it ends at moves too. */
export async function pushPhase(data: TimelineData, p: Phase, day: number): Promise<boolean> {
  const delta = pushDelta(p, day);
  if (!delta) return false;
  await moveItem(data, p, shiftSpan(p.span, delta), delta);
  return true;
}

const sameWhen = (a: When | null, b: When | null) => (!a && !b) || (!!a && !!b && a.precision === b.precision && a.from === b.from && a.to === b.to);

/**
 * After a change, keep everything in order: a phase that now starts before what it
 * waits for is done moves later (and so does what waits for it, and so on), and a
 * phase that starts right after something keeps its length when that moves.
 * Only phases touched by the change move; older clashes are left for you to see.
 * `written` gives the notes changed so far. Returns the phases that moved.
 */
export async function settleAfter(before: TimelineData, written: () => Set<string>): Promise<Phase[]> {
  const moved = new Map<string, Phase>();
  let prev = before;
  for (let round = 0; round < 40; round++) {
    const now = collectTimeline();
    const changed = written();
    for (const item of now.byPath.values()) {
      const old = before.byPath.get(item.path);
      if (!old || old.span.from !== item.span.from || old.span.to !== item.span.to || old.span.kind !== item.span.kind) changed.add(item.path);
    }
    let acted = false;
    for (const p of now.phases) {
      if (!p.after.length || p.afterCycle) continue;
      if (p.startDerived) {
        // It starts right after something that just moved: its end moves along, so it keeps its length.
        const old = prev.byPath.get(p.path);
        if (old?.type !== 'phase' || !old.startDerived || old.span.kind === 'none' || p.span.kind === 'none' || !p.ownEnd || !sameWhen(old.ownEnd, p.ownEnd)) continue;
        const d = p.span.start!.from - old.span.start!.from;
        if (!d) continue;
        const m = p.endsAt ? now.byPath.get(p.endsAt) : null;
        if (m) await setSpan(m, shiftSpan(m.span, d));
        else {
          const end = shiftSpan(pointSpan(p.ownEnd), d).start!;
          await updateFrontmatter(p.path, (doc) => {
            if (doc.has('until')) doc.delete('until');
            doc.set('end', whenToString(end));
          });
        }
        moved.set(p.path, p);
        acted = true;
      } else if (p.conflict && p.earliest != null && (changed.has(p.path) || p.after.some((a) => changed.has(a)))) {
        if (await pushPhase(now, p, p.earliest)) {
          moved.set(p.path, p);
          acted = true;
        }
      }
    }
    if (!acted) break;
    prev = now;
  }
  return [...moved.values()];
}

// ------------------------------------------------------------------ slipping

export interface Slip {
  /** How many days later (or, below zero, earlier) than first planned. */
  days: number;
  was: When;
  now: When;
}

/**
 * How far something has moved from the first date it was given. Sharpening a date
 * inside the window it had ("Q2" to "May 14") isn't slipping; only leaving it is.
 * For a phase it's the end that counts: that's when the work is done.
 */
export function slipOf(item: TimelineItem): Slip | null {
  if (!item.baseline || item.span.kind === 'none') return null;
  const was = lastWhen(item.baseline);
  const now = lastWhen(item.span);
  if (!was || !now || (now.from <= was.to && now.to >= was.from)) return null;
  const days = Math.round((now.from + now.to) / 2 - (was.from + was.to) / 2);
  return days ? { days, was, now } : null;
}

/** Write (or with null, remove) the date something was first planned for. */
export async function setBaseline(item: { path: string }, span: Span | null): Promise<void> {
  await updateFrontmatter(item.path, (doc) => {
    if (span && span.kind !== 'none') doc.set('baseline', spanToString(span));
    else if (doc.has('baseline')) doc.delete('baseline');
  });
}

/**
 * The first time a date changes, keep what it was as its baseline. Everything that
 * moved counts, so a phase pushed along by what it waits for gets one too.
 */
export async function recordBaselines(before: TimelineData, after: TimelineData): Promise<void> {
  for (const item of after.byPath.values()) {
    const old = before.byPath.get(item.path);
    if (!old || old.baseline || item.baseline || old.span.kind === 'none' || old.span.invalid) continue;
    if (spanToString(old.span) === spanToString(item.span)) continue;
    await setBaseline(item, old.span);
  }
}

// ------------------------------------------------------------------ projects

/** The project's note, made in the timeline folder if it doesn't exist yet. */
export async function ensureProjectNote(lane: Lane): Promise<string> {
  if (lane.path && app.vault.getFile(lane.path)) return lane.path;
  const folder = timelineSettings().folder.replace(/^\/|\/$/g, '');
  if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
  const file = await app.vault.create(app.vault.availablePath(folder, lane.name, 'md'), `# ${lane.name}\n`);
  return file.path;
}

export async function setProjectStatus(lane: Lane, status: ProjectStatus | null): Promise<void> {
  const path = await ensureProjectNote(lane);
  await updateFrontmatter(path, (doc) => {
    if (status) doc.set('status', PROJECT_STATUS_LABEL[status].toLowerCase());
    else if (doc.has('status')) doc.delete('status');
  });
}

export async function setProjectDates(lane: Lane, start: When | null, end: When | null): Promise<void> {
  const path = await ensureProjectNote(lane);
  await updateFrontmatter(path, (doc) => {
    for (const k of ['from', 'until']) if (doc.has(k)) doc.delete(k);
    if (start) doc.set('start', whenToString(start));
    else if (doc.has('start')) doc.delete('start');
    if (end) doc.set('end', whenToString(end));
    else if (doc.has('end')) doc.delete('end');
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
