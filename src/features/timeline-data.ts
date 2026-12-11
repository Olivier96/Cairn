import YAML, { Document } from 'yaml';
import { app } from '../app';
import type { TFile } from '../core/vault';
import type { FileMeta } from '../core/parse';
import { parseLinkText, splitFrontmatter } from '../core/parse';
import { saveSettings } from '../core/settings';
import { tasks, projectLink } from './tasks';
import type { Task } from './tasks';
import { NO_SPAN, Span, When, endWhenOf, parseSpanText, parseWhen, periodSpan, pointSpan, shiftSpan, spanFromProps, spanToString, splitLeadingDate, whenToString, windowOf } from './timeline-dates';

/**
 * The timeline is built from ordinary notes:
 *  - a milestone is a note tagged #milestone (or with `type: milestone`)
 *  - a phase is a note tagged #phase; the bullets in it are the steps along its track
 *  - `project: "[[Some project]]"` puts either of them in that project's lane
 *  - `after: "[[Design]]"` on a phase: it can't start before Design is done
 *  - `baseline: 2027-03` keeps the first date it was given, to show how far it slipped
 *  - the project note itself can say how it's going (`status: at risk`) and when it runs (`start`, `end`)
 *  - a deliverable is a note tagged #deliverable: something you hand over on a date (`status: drafting`, `for: Journal`)
 *  - a milestone is a gate you mark as passed (`status: passed`); its "Done when" bullets say what passing it means
 *  - a task says how it hangs on a milestone: `before: "[[Gate]]"` (needed to pass it) or `after: "[[Gate]]"` (waits for it)
 *  - every note belongs to a timeline: the top-level folder it sits in, or the one its `timeline:` property names
 */

export interface TimelineSettings {
  milestoneTag: string;
  phaseTag: string;
  deliverableTag: string;
  folder: string;
  /** The colour of each timeline, by its key (lower case name). */
  colors: Record<string, string>;
  /** Timelines made with "New timeline": their folders count as timelines even while they're still empty. */
  timelines: string[];
}

export const DEFAULT_TIMELINE: TimelineSettings = { milestoneTag: 'milestone', phaseTag: 'phase', deliverableTag: 'deliverable', folder: 'Milestones', colors: {}, timelines: [] };

export function timelineSettings(): TimelineSettings {
  const own = (app.settings as unknown as { timeline?: Partial<TimelineSettings> }).timeline ?? {};
  return { ...DEFAULT_TIMELINE, ...own, colors: { ...(own.colors ?? {}) }, timelines: Array.isArray(own.timelines) ? own.timelines.filter((t) => typeof t === 'string' && t) : [] };
}

/** The colours timelines get, in order. Teal and amber are left out: they already mean "accent" and "warning". */
export const TIMELINE_PALETTE: { id: string; name: string; hex: string }[] = [
  { id: 'violet', name: 'Violet', hex: '#9887ef' },
  { id: 'gold', name: 'Gold', hex: '#b8921c' },
  { id: 'magenta', name: 'Magenta', hex: '#e24d8b' },
  { id: 'cyan', name: 'Cyan', hex: '#1fa8c4' },
];

/** The name used for notes at the top of the vault, outside any folder. */
export const TOP_LEVEL = 'Top level';

export interface Timeline {
  /** Lower case name, '' for notes at the top of the vault. */
  key: string;
  name: string;
  /** The top-level folder it comes from, when there is one. */
  folder: string | null;
  color: string;
  lanes: Lane[];
}

/** The timeline a note belongs to: what its `timeline:` property says, else the top-level folder it sits in. */
export function timelineOfNote(path: string, fm: Record<string, unknown> | null | undefined): { key: string; name: string } {
  const raw = fm?.timeline;
  let v: unknown = raw;
  while (Array.isArray(v) && v.length) v = v[0];
  if (typeof v === 'string' && v.trim()) {
    const m = /^\s*\[\[([^\]]+)\]\]\s*$/.exec(v);
    const name = (m ? (parseLinkText(m[1]).display ?? parseLinkText(m[1]).link.split('/').pop() ?? '') : v).trim();
    if (name) return { key: name.toLowerCase(), name };
  }
  const i = path.indexOf('/');
  if (i < 0) return { key: '', name: TOP_LEVEL };
  const name = path.slice(0, i);
  return { key: name.toLowerCase(), name };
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
  /** The timeline it belongs to (its key). */
  timeline: string;
  span: Span;
  /** Which property the date was read from (so edits go back to the same one). */
  dateKey: string;
  project: Ref | null;
  /** The first date it was given (`baseline:`), to see how far it has slipped since. */
  baseline: Span | null;
}

/** A task tied to a milestone: needed to pass it (`before`), or waiting for it (`after`). */
export interface GateTask {
  path: string;
  title: string;
  status: string;
  done: boolean;
  /** Started: not open, not done. */
  active: boolean;
  due: string | null;
  scheduled: string | null;
  /** From its scheduled day to its due day, as far as it has them. */
  span: Span;
  rel: 'before' | 'after';
  /** The milestone it hangs on. */
  milestone: string;
  /** It waits for a milestone that isn't passed yet (and isn't done itself). */
  waiting: boolean;
  timeline: string;
}

export interface Milestone extends ItemBase {
  type: 'milestone';
  /** Passed (or "reached", as older notes say). */
  reached: boolean;
  phasePath: string | null;
  /** What passing it means: the bullets under a "Done when" heading. */
  doneWhen: string[];
  /** Tasks needed to pass it (`before: [[it]]`, or the older `projects: [[it]]`). */
  needed: GateTask[];
  /** Tasks that wait for it (`after: [[it]]`). */
  waiting: GateTask[];
  /** Deliverables that wait for it. */
  outs: string[];
  tasksDone: number;
  tasksTotal: number;
  openTasks: { title: string; path: string; due: string | null }[];
}

export type DeliverableStatus = 'planned' | 'drafting' | 'submitted' | 'accepted';
export const DELIVERABLE_STEPS: DeliverableStatus[] = ['planned', 'drafting', 'submitted', 'accepted'];
export const DELIVERABLE_LABEL: Record<DeliverableStatus, string> = { planned: 'Planned', drafting: 'Drafting', submitted: 'Submitted', accepted: 'Accepted' };

/** Read a deliverable's status the way people write it. */
export function parseDeliverableStatus(value: unknown): DeliverableStatus {
  const s = typeof value === 'string' ? value.toLowerCase().replace(/[^a-z]/g, '') : '';
  if (['drafting', 'draft', 'writing', 'inprogress', 'started', 'working'].includes(s)) return 'drafting';
  if (['submitted', 'sent', 'delivered', 'underreview', 'inreview', 'review'].includes(s)) return 'submitted';
  if (['accepted', 'done', 'published', 'approved', 'complete', 'completed', 'finished'].includes(s)) return 'accepted';
  return 'planned';
}

/** A dated output: a paper, an abstract, a report. It blocks nothing; it can wait for a milestone. */
export interface Deliverable extends ItemBase {
  type: 'deliverable';
  status: DeliverableStatus;
  /** Who it's for (`for:`), as written. */
  forWhom: string;
  /** What sort of thing it is (`kind:`), as written: paper, abstract, talk… */
  kind: string;
  /** The milestone it waits for (`after: [[Gate]]`). */
  after: string | null;
  afterBroken: string | null;
  /** It waits for a milestone that isn't passed yet, and isn't handed in yet. */
  waiting: boolean;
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

export type TimelineItem = Milestone | Phase | Deliverable;

export type ProjectStatus = 'on-track' | 'at-risk' | 'off-track' | 'done';

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = { 'on-track': 'On track', 'at-risk': 'At risk', 'off-track': 'Off track', done: 'Done' };

export interface Lane {
  key: string;
  name: string;
  path: string | null;
  /** The timeline this lane is in (its key). */
  timeline: string;
  phases: Phase[];
  milestones: Milestone[];
  deliverables: Deliverable[];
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
  deliverables: Deliverable[];
  /** Every task tied to a milestone. */
  tasks: GateTask[];
  timelines: Timeline[];
  byPath: Map<string, TimelineItem>;
}

/** The task with this path, as the timeline knows it. */
export function gateTask(data: TimelineData, path: string): GateTask | null {
  return data.tasks.find((t) => t.path === path) ?? null;
}

/** The timeline with this key. */
export function timelineByKey(data: TimelineData, key: string): Timeline | null {
  return data.timelines.find((t) => t.key === key) ?? null;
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

const REACHED_KEYS = ['passed', 'reached', 'done', 'completed', 'complete'];
const REACHED_WORDS = ['passed', 'reached', 'done', 'complete', 'completed', 'finished', 'achieved', 'met'];

function isReached(fm: Record<string, unknown>): boolean {
  for (const k of REACHED_KEYS) if (fm[k] === true) return true;
  const s = typeof fm.status === 'string' ? fm.status.toLowerCase() : '';
  return REACHED_WORDS.includes(s);
}

/** The milestone notes a task links with `before:`, `after:` or (the older way) as its project. Cheap: reads only the notes it links. */
function taskGates(taskPath: string): { path: string; title: string; reached: boolean; rel: 'before' | 'after'; fm: Record<string, unknown> }[] {
  const fm = (app.vault.meta.get(taskPath)?.frontmatter ?? null) as Record<string, unknown> | null;
  if (!fm) return [];
  const cfg = timelineSettings();
  const out: { path: string; title: string; reached: boolean; rel: 'before' | 'after'; fm: Record<string, unknown> }[] = [];
  const visit = (links: string[], rel: 'before' | 'after') => {
    for (const l of links) {
      const f = app.vault.resolveLink(l, taskPath);
      const meta = f ? app.vault.meta.get(f.path) : null;
      if (!f || !meta || out.some((x) => x.path === f.path)) continue;
      const mfm = (meta.frontmatter ?? {}) as Record<string, unknown>;
      const type = typeof mfm.type === 'string' ? mfm.type.toLowerCase() : '';
      if (type !== cfg.milestoneTag.toLowerCase() && !hasTag(meta.tags, cfg.milestoneTag)) continue;
      out.push({ path: f.path, title: typeof mfm.title === 'string' && mfm.title.trim() ? mfm.title.trim() : f.basename, reached: isReached(mfm), rel, fm: mfm });
    }
  };
  visit(linkValues(fm.before), 'before');
  visit(linkValues(fm.after), 'after');
  visit(linkValues(fm.projects ?? fm.project), 'before');
  return out;
}

/** The milestones a task waits for (`after:`) that aren't passed yet. */
export function waitingOn(taskPath: string): { path: string; title: string }[] {
  return taskGates(taskPath).filter((g) => g.rel === 'after' && !g.reached).map(({ path, title }) => ({ path, title }));
}

/** The timeline of the milestone a task hangs on, if it hangs on one. */
export function taskTimeline(taskPath: string): { key: string; name: string } | null {
  const g = taskGates(taskPath)[0];
  return g ? timelineOfNote(g.path, g.fm) : null;
}

const TRACK_HEADING = /^(track|steps|plan|path|roadmap|milestones)$/i;
const DONE_WHEN_HEADING = /^(done when|passed when|definition of done|criteria|exit criteria|pass when)\b/i;

/** The bullets under the first heading that matches, as plain text. */
function bulletsUnder(text: string, meta: FileMeta, heading: RegExp): string[] {
  const idx = meta.headings.findIndex((hd) => heading.test(hd.text.trim()));
  if (idx < 0) return [];
  const hd = meta.headings[idx];
  const next = meta.headings.slice(idx + 1).find((x) => x.level <= hd.level);
  const lines = text.split('\n').slice(hd.line + 1, next ? next.line : undefined);
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*[-*+]\s+(?:\[.\]\s+)?(.+?)\s*$/.exec(line.replace(/\r$/, ''));
    const t = m ? plainText(m[1]) : '';
    if (t) out.push(t);
  }
  return out;
}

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
  const deliverables: Deliverable[] = [];
  const byPath = new Map<string, TimelineItem>();
  const names = new Map<string, string>();
  const outAfter = new Map<Deliverable, string>();
  const endLinks = new Map<Phase, string>();
  const afterLinks = new Map<Phase, { links: string[]; ownStart: boolean }>();

  for (const [path, meta] of app.vault.meta) {
    const fm = (meta.frontmatter ?? {}) as Record<string, unknown>;
    const type = typeof fm.type === 'string' ? fm.type.toLowerCase() : '';
    const isMilestone = type === cfg.milestoneTag.toLowerCase() || hasTag(meta.tags, cfg.milestoneTag);
    const isOut = !isMilestone && (type === cfg.deliverableTag.toLowerCase() || hasTag(meta.tags, cfg.deliverableTag));
    const isPhase = !isMilestone && !isOut && (type === cfg.phaseTag.toLowerCase() || hasTag(meta.tags, cfg.phaseTag));
    if (!isMilestone && !isPhase && !isOut) continue;
    if (templates && path.startsWith(`${templates}/`)) continue;
    const file = app.vault.getFile(path);
    if (!file) continue;
    // A phase can end at a milestone: `end: "[[Beta live]]"`. Its own dates are read without that link.
    const endLink = isPhase ? linkValue(fm.end ?? fm.until) : null;
    const own = endLink ? { ...fm, end: undefined, until: undefined } : fm;
    const { span, dateKey } = spanFromProps(own);
    const baseline = fm.baseline != null && fm.baseline !== '' ? parseSpanText(fm.baseline) : null;
    const tl = timelineOfNote(path, fm);
    if (!names.has(tl.key)) names.set(tl.key, tl.name);
    const base = {
      path, file, title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : file.basename, timeline: tl.key, span, dateKey, project: resolveRef(fm.project ?? fm.projects, path),
      baseline: baseline && baseline.kind !== 'none' && !baseline.invalid ? baseline : null,
    };
    if (isMilestone) {
      const phase = resolveRef(fm.phase, path);
      const doneWhen = bulletsUnder(app.vault.content.get(path) ?? '', meta, DONE_WHEN_HEADING);
      const m: Milestone = { ...base, type: 'milestone', reached: isReached(fm), phasePath: phase?.path ?? null, doneWhen, needed: [], waiting: [], outs: [], tasksDone: 0, tasksTotal: 0, openTasks: [] };
      milestones.push(m);
      byPath.set(path, m);
    } else if (isOut) {
      const text = (v: unknown) => (Array.isArray(v) ? v.map(String).join(', ') : v == null ? '' : String(v)).replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1').trim();
      const d: Deliverable = { ...base, type: 'deliverable', status: parseDeliverableStatus(fm.status), forWhom: text(fm.for ?? fm.audience ?? fm.venue), kind: text(fm.kind), after: null, afterBroken: null, waiting: false };
      const after = linkValues(fm.after)[0];
      if (after) outAfter.set(d, after);
      deliverables.push(d);
      byPath.set(path, d);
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

  // A deliverable can wait for a milestone: `after: "[[Gate]]"`.
  for (const [d, link] of outAfter) {
    const file = app.vault.resolveLink(link, d.path);
    const m = file ? byPath.get(file.path) : null;
    if (m?.type !== 'milestone') {
      d.afterBroken = `[[${link}]]`;
      continue;
    }
    d.after = m.path;
    m.outs.push(d.path);
    d.waiting = !m.reached && (d.status === 'planned' || d.status === 'drafting');
  }

  // Tasks hang on milestones: `before:` (needed to pass it) or `after:` (waits for it).
  // A task whose project is a milestone (the older way) counts as needed for it.
  const gateTasks: GateTask[] = [];
  if (tasks) {
    const svc = tasks;
    const open = new Set(['', 'none', 'open', svc.openStatus()]);
    const resolve = (link: string, from: string): Milestone | null => {
      const target = link ? app.vault.resolveLink(link, from) : null;
      const m = target ? byPath.get(target.path) : null;
      return m?.type === 'milestone' ? m : null;
    };
    for (const t of svc.all()) {
      if (t.archived) continue;
      const fm = (app.vault.meta.get(t.path)?.frontmatter ?? {}) as Record<string, unknown>;
      const links: { m: Milestone; rel: 'before' | 'after' }[] = [];
      const add = (m: Milestone | null, rel: 'before' | 'after') => {
        if (m && !links.some((x) => x.m === m)) links.push({ m, rel });
      };
      for (const l of linkValues(fm.before)) add(resolve(l, t.path), 'before');
      for (const l of linkValues(fm.after)) add(resolve(l, t.path), 'after');
      for (const p of t.projects) add(resolve(projectLink(p) ?? '', t.path), 'before');
      if (!links.length) continue;
      const done = svc.isCompleted(t);
      const active = !done && !open.has(t.status);
      for (const { m, rel } of links) {
        const g: GateTask = {
          path: t.path, title: t.title, status: t.status, done, active, due: t.due, scheduled: t.scheduled, span: taskSpan(t), rel, milestone: m.path,
          waiting: rel === 'after' && !m.reached && !done, timeline: m.timeline,
        };
        gateTasks.push(g);
        if (rel === 'after') {
          m.waiting.push(g);
          continue;
        }
        m.needed.push(g);
        m.tasksTotal++;
        if (done) m.tasksDone++;
        else m.openTasks.push({ title: t.title, path: t.path, due: t.due });
      }
    }
  }

  const lanes = new Map<string, Lane>();
  // A lane is a project within a timeline.
  const laneFor = (ref: Ref | null, tl: string): Lane => {
    const id = `${tl}\u0001${ref?.key ?? ''}`;
    let lane = lanes.get(id);
    if (!lane) {
      const fm = (ref?.path ? app.vault.meta.get(ref.path)?.frontmatter : null) as Record<string, unknown> | null | undefined;
      lane = { key: ref?.key ?? '', name: ref?.name ?? 'No project', path: ref?.path ?? null, timeline: tl, phases: [], milestones: [], deliverables: [], status: parseProjectStatus(fm?.status), ...projectDates(fm) };
      lanes.set(id, lane);
    }
    return lane;
  };
  for (const p of phases) laneFor(p.project, p.timeline).phases.push(p);
  for (const m of milestones) laneFor(m.project, m.timeline).milestones.push(m);
  for (const d of deliverables) laneFor(d.project, d.timeline).deliverables.push(d);
  const first = (s: Span) => (s.kind === 'none' ? Infinity : s.from);
  const byDate = (a: ItemBase, b: ItemBase) => first(a.span) - first(b.span) || a.title.localeCompare(b.title);
  const list = [...lanes.values()];
  for (const l of list) {
    l.phases.sort(byDate);
    l.milestones.sort(byDate);
    l.deliverables.sort(byDate);
  }
  for (const m of milestones) for (const g of [m.needed, m.waiting]) g.sort((a, b) => first(a.span) - first(b.span) || a.title.localeCompare(b.title));
  const laneStart = (l: Lane) => Math.min(...l.phases.map((p) => first(p.span)), ...l.milestones.map((m) => first(m.span)), ...l.deliverables.map((d) => first(d.span)), Infinity);
  list.sort((a, b) => Number(a.key === '') - Number(b.key === '') || laneStart(a) - laneStart(b) || a.name.localeCompare(b.name));

  // Timelines made in Cairn count while they're still empty, as long as their folder is there.
  for (const name of cfg.timelines) if (app.vault.isFolder(name) && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);

  // Timelines: by name, notes at the top of the vault last. Each gets the next colour unless you picked one.
  const keys = [...names.keys()].sort((a, b) => Number(a === '') - Number(b === '') || names.get(a)!.localeCompare(names.get(b)!));
  const timelines: Timeline[] = keys.map((key, i) => ({
    key, name: names.get(key)!, folder: key && app.vault.isFolder(names.get(key)!) ? names.get(key)! : null,
    color: cfg.colors[key] ?? TIMELINE_PALETTE[i % TIMELINE_PALETTE.length].hex,
    lanes: list.filter((l) => l.timeline === key),
  }));
  return { lanes: keys.flatMap((k) => list.filter((l) => l.timeline === k)), milestones, phases, deliverables, tasks: gateTasks, timelines, byPath };
}

/** A task's stretch on the timeline: from its scheduled day to its due day, as far as it has them. */
function taskSpan(t: Task): Span {
  const a = t.scheduled ? parseWhen(t.scheduled.slice(0, 10)) : null;
  const b = t.due ? parseWhen(t.due.slice(0, 10)) : null;
  if (a && b && b.to >= a.from) return periodSpan(a, b);
  if (a || b) return pointSpan((b ?? a)!);
  return NO_SPAN;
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

/**
 * Mark a milestone passed (or not). A note that already says so with a yes/no property
 * (`reached: true`) keeps using it; otherwise it's `status: passed`.
 */
export async function setReached(m: { path: string }, reached: boolean): Promise<void> {
  await updateFrontmatter(m.path, (doc) => {
    for (const k of REACHED_KEYS) {
      if (typeof doc.get(k) === 'boolean') {
        doc.set(k, reached);
        return;
      }
    }
    const status = doc.get('status');
    if (reached) doc.set('status', 'passed');
    else if (typeof status === 'string' && REACHED_WORDS.includes(status.toLowerCase())) doc.delete('status');
  });
}

export async function setDeliverableStatus(d: { path: string }, status: DeliverableStatus): Promise<void> {
  await updateFrontmatter(d.path, (doc) => {
    if (status === 'planned' && !doc.has('status')) return;
    doc.set('status', status);
  });
}

/** Set (or with null, clear) the milestone a deliverable waits for. */
export async function setDeliverableAfter(d: { path: string }, m: Milestone | null): Promise<void> {
  await updateFrontmatter(d.path, (doc) => {
    if (doc.has('after')) doc.delete('after');
    if (m) doc.set('after', `[[${app.vault.linkText(m.file)}]]`);
  });
}

/**
 * Tie a task to a milestone: needed to pass it (`before:`) or waiting for it (`after:`).
 * With null it comes loose from `from` (its old milestone), however it was tied.
 */
export async function setTaskGate(taskPath: string, rel: 'before' | 'after' | null, m: Milestone | null, from?: Milestone | null): Promise<void> {
  const linkTo = (x: Milestone) => `[[${app.vault.linkText(x.file)}]]`;
  const same = (v: unknown, x: Milestone) => linkValues(v).some((l) => app.vault.resolveLink(l, taskPath)?.path === x.path);
  await updateFrontmatter(taskPath, (doc) => {
    const drop = (key: string, x: Milestone) => {
      const v = doc.toJS()[key];
      if (v == null) return;
      const keep = (Array.isArray(v) ? v : [v]).filter((item: unknown) => !same(item, x));
      if (!keep.length) doc.delete(key);
      else doc.set(key, keep.length === 1 && !Array.isArray(v) ? keep[0] : keep);
    };
    for (const x of [from, m]) {
      if (!x) continue;
      drop('before', x);
      drop('after', x);
      drop('projects', x);
    }
    if (rel && m) doc.set(rel, linkTo(m));
  });
}

/** Save the colour of a timeline in Cairn's own settings (never in .obsidian). */
export async function setTimelineColor(key: string, hex: string | null): Promise<void> {
  const s = app.settings as unknown as { timeline: Partial<TimelineSettings> };
  const colors = { ...(s.timeline.colors ?? {}) };
  if (hex) colors[key] = hex;
  else delete colors[key];
  s.timeline = { ...s.timeline, colors };
  await saveSettings(app.vault, app.settings);
  app.emit('settings-changed');
}

/** What's wrong with a name for a new timeline, or null when it's fine. */
export function timelineNameProblem(data: TimelineData, raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Give it a name.';
  if (/[\\/:*?"<>|#^[\]]/.test(name) || name.startsWith('.')) return 'The name becomes a folder, so leave out / \\ : * ? " < > | # ^ [ ] and don\'t start it with a dot.';
  const same = data.timelines.find((t) => t.key === name.toLowerCase());
  if (same) return `There's already a timeline called ${same.name}.`;
  const templates = (app.settings.templates?.folder ?? '').replace(/^\/|\/$/g, '');
  if (templates && templates.toLowerCase() === name.toLowerCase()) return 'That\'s your templates folder: notes in it never show on the timeline.';
  return null;
}

/**
 * A new timeline: a folder at the top of the vault (made if it isn't there yet), remembered in Cairn's own settings
 * so it shows while it's still empty. Returns its key.
 */
export async function createTimeline(raw: string, data: TimelineData): Promise<string> {
  const name = raw.trim();
  const existing = [...app.vault.folders].find((f) => !f.includes('/') && f.toLowerCase() === name.toLowerCase());
  const folder = existing ?? name;
  const key = folder.toLowerCase();
  if (!existing) await app.vault.createFolder(folder);
  const s = app.settings as unknown as { timeline: Partial<TimelineSettings> };
  const list = (s.timeline.timelines ?? []).filter((t) => t.toLowerCase() !== key);
  // Colours go by name order, so a new name in between would shift the others: keep theirs as they are,
  // and give the new one the first colour no other timeline has.
  const colors = { ...(s.timeline.colors ?? {}) };
  for (const t of data.timelines) if (!colors[t.key]) colors[t.key] = t.color;
  const taken = new Set(data.timelines.map((t) => colors[t.key].toLowerCase()));
  colors[key] = (TIMELINE_PALETTE.find((c) => !taken.has(c.hex.toLowerCase())) ?? TIMELINE_PALETTE[data.timelines.length % TIMELINE_PALETTE.length]).hex;
  s.timeline = { ...s.timeline, timelines: [...list, folder], colors };
  await saveSettings(app.vault, app.settings);
  app.emit('settings-changed');
  return folder.toLowerCase();
}

/** Forget a timeline made in Cairn that has nothing on it, and remove its folder if that's still empty. */
export async function removeEmptyTimeline(tl: Timeline): Promise<void> {
  const s = app.settings as unknown as { timeline: Partial<TimelineSettings> };
  const colors = { ...(s.timeline.colors ?? {}) };
  delete colors[tl.key];
  s.timeline = { ...s.timeline, timelines: (s.timeline.timelines ?? []).filter((t) => t.toLowerCase() !== tl.key), colors };
  const folder = tl.folder;
  const empty = !!folder && ![...app.vault.files.keys()].some((p) => p.startsWith(`${folder}/`)) && ![...app.vault.folders].some((f) => f.startsWith(`${folder}/`));
  if (empty) await app.vault.delete(folder!);
  await saveSettings(app.vault, app.settings);
  app.emit('settings-changed');
}

/** Whether a timeline was made in Cairn (and so can be removed while it's empty). */
export function madeInCairn(key: string): boolean {
  return timelineSettings().timelines.some((t) => t.toLowerCase() === key);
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

/** Add a line to what passing a milestone means: a bullet under its "Done when" heading (made if missing). */
export async function addDoneWhen(m: { path: string }, text: string): Promise<void> {
  const src = await app.vault.read(m.path);
  const lines = src.split('\n');
  const meta = app.vault.meta.get(m.path);
  const bullet = `- ${text.trim()}`;
  const idx = meta ? meta.headings.findIndex((hd) => DONE_WHEN_HEADING.test(hd.text.trim())) : -1;
  if (meta && idx >= 0) {
    const hd = meta.headings[idx];
    const next = meta.headings.slice(idx + 1).find((x) => x.level <= hd.level);
    let at = hd.line + 1;
    // After the last bullet of the section; an empty "- " left by a new note is filled in instead.
    for (let i = hd.line + 1; i < (next ? next.line : lines.length); i++) {
      if (/^\s*[-*+]\s*$/.test(lines[i])) {
        lines[i] = bullet;
        return app.vault.write(m.path, lines.join('\n'), 'timeline');
      }
      if (/^\s*[-*+]\s+/.test(lines[i])) at = i + 1;
    }
    if (at === hd.line + 1) lines.splice(at, 0, '', bullet);
    else lines.splice(at, 0, bullet);
  } else {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push('', '## Done when', '', bullet, '');
  }
  await app.vault.write(m.path, lines.join('\n'), 'timeline');
}

export interface NewItem {
  type: 'milestone' | 'phase' | 'deliverable';
  title: string;
  project: string;
  phasePath?: string | null;
  span: Span;
  /** The timeline to put it in (its key). */
  timeline?: string | null;
  /** For a deliverable: the milestone it waits for. */
  afterPath?: string | null;
}

/**
 * Where a new note for a timeline goes: next to its project's note when that's in the
 * timeline, else at the top of the timeline's folder. A timeline that isn't a folder
 * (it comes from `timeline:` properties) gets the usual timeline folder and the property.
 */
export function newItemPlace(data: TimelineData | null, timeline: string | null | undefined, project: string): { folder: string; property: string | null } {
  const cfg = timelineSettings();
  const fallback = cfg.folder.replace(/^\/|\/$/g, '');
  const tl = data && timeline != null ? timelineByKey(data, timeline) : null;
  if (!tl) return { folder: fallback, property: null };
  const name = project.trim().replace(/^\[\[|\]\]$/g, '').toLowerCase();
  const lane = name ? tl.lanes.find((l) => l.name.toLowerCase() === name && l.path) : null;
  if (lane?.path && timelineOfNote(lane.path, app.vault.meta.get(lane.path)?.frontmatter as Record<string, unknown>).key === tl.key) {
    const dir = lane.path.includes('/') ? lane.path.slice(0, lane.path.lastIndexOf('/')) : '';
    if (timelineOfNote(`${dir}/x`, null).key === tl.key) return { folder: dir, property: null };
  }
  if (tl.folder) return { folder: tl.folder, property: null };
  if (!tl.key) return { folder: '', property: null };
  return { folder: fallback, property: tl.name };
}

export async function createItem(item: NewItem, data: TimelineData | null = null): Promise<TFile> {
  const cfg = timelineSettings();
  const place = newItemPlace(data, item.timeline, item.project);
  const folder = place.folder;
  if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
  const path = app.vault.availablePath(folder, item.title, 'md');
  const tag = item.type === 'milestone' ? cfg.milestoneTag : item.type === 'deliverable' ? cfg.deliverableTag : cfg.phaseTag;
  const fm: Record<string, unknown> = { tags: [tag] };
  const project = item.project.trim().replace(/^\[\[|\]\]$/g, '');
  if (project) fm.project = `[[${project}]]`;
  if (place.property) fm.timeline = place.property;
  const phase = item.phasePath ? app.vault.getFile(item.phasePath) : null;
  if (phase) fm.phase = `[[${app.vault.linkText(phase)}]]`;
  if (item.span.kind === 'period' && item.span.start && item.span.end) {
    fm.start = whenToString(item.span.start);
    fm.end = whenToString(item.span.end);
  } else if (item.span.start) fm[item.type === 'deliverable' ? 'due' : 'date'] = whenToString(item.span.start);
  if (item.type === 'deliverable') {
    fm.status = 'planned';
    const gate = item.afterPath ? app.vault.getFile(item.afterPath) : null;
    if (gate) fm.after = `[[${app.vault.linkText(gate)}]]`;
  }
  const doc = new YAML.Document(fm);
  const tagsNode = doc.get('tags', true) as { flow?: boolean } | undefined;
  if (tagsNode) tagsNode.flow = true;
  const body = item.type === 'phase' ? '\n## Track\n\n' : item.type === 'milestone' ? '\n## Done when\n\n- \n' : '\n';
  return app.vault.create(path, `---\n${doc.toString({ flowCollectionPadding: false, lineWidth: 0 })}---\n${body}`);
}

export { NO_SPAN };
