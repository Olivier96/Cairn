/**
 * Dates for the timeline can be as rough or as exact as you know them:
 *
 *   (nothing)              no date yet
 *   2027                   sometime in 2027
 *   2027-H1                first half of 2027
 *   2027-Q2                second quarter
 *   2027-06                June
 *   2027-W24               ISO week 24
 *   2027-06-17             an exact day
 *   2027-06..2027-06-30    a period: starts sometime in June, ends on the 30th
 *
 * Every date resolves to the first and last day it could mean, so rough and
 * exact dates can be drawn on the same axis.
 */

export type Precision = 'year' | 'half' | 'quarter' | 'month' | 'week' | 'day';

export interface When {
  precision: Precision;
  /** First and last possible day, as whole days since 1970-01-01 (UTC). */
  from: number;
  to: number;
}

export interface Span {
  kind: 'none' | 'point' | 'period';
  start: When | null;
  end: When | null;
  /** Full extent: earliest possible start to latest possible end. */
  from: number;
  to: number;
  /** True when nothing about it is rough: an exact day, or a period with exact ends. */
  exact: boolean;
  /** Set when the note has a date we couldn't read. */
  invalid?: string;
}

const DAY = 86400000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const dayNum = (y: number, m: number, d: number): number => Math.round(Date.UTC(y, m, d) / DAY);
export const dateOf = (n: number): Date => new Date(n * DAY);

export function parts(n: number): { y: number; m: number; d: number } {
  const dt = dateOf(n);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth(), d: dt.getUTCDate() };
}

export function todayNum(): number {
  const t = new Date();
  return dayNum(t.getFullYear(), t.getMonth(), t.getDate());
}

function mondayOfIsoWeek(year: number, week: number): number {
  const jan4 = dayNum(year, 0, 4);
  const dow = (dateOf(jan4).getUTCDay() + 6) % 7;
  return jan4 - dow + (week - 1) * 7;
}

function isoWeekOf(n: number): { year: number; week: number } {
  const dow = (dateOf(n).getUTCDay() + 6) % 7;
  const thursday = n - dow + 3;
  const year = parts(thursday).y;
  return { year, week: Math.floor((thursday - mondayOfIsoWeek(year, 1)) / 7) + 1 };
}

/** The window of the given precision that contains day `n`. */
export function windowOf(precision: Precision, n: number): When {
  const { y, m } = parts(n);
  switch (precision) {
    case 'year':
      return { precision, from: dayNum(y, 0, 1), to: dayNum(y, 11, 31) };
    case 'half': {
      const s = m < 6 ? 0 : 6;
      return { precision, from: dayNum(y, s, 1), to: dayNum(y, s + 6, 0) };
    }
    case 'quarter': {
      const s = Math.floor(m / 3) * 3;
      return { precision, from: dayNum(y, s, 1), to: dayNum(y, s + 3, 0) };
    }
    case 'month':
      return { precision, from: dayNum(y, m, 1), to: dayNum(y, m + 1, 0) };
    case 'week': {
      const from = n - ((dateOf(n).getUTCDay() + 6) % 7);
      return { precision, from, to: from + 6 };
    }
    default:
      return { precision: 'day', from: n, to: n };
  }
}

const NONE_RE = /^(\?+|-+|tbd|tba|none|no date( yet)?|someday|unknown)$/i;

export function parseWhen(raw: unknown): When | null {
  if (raw == null) return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : windowOf('day', dayNum(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()));
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1900 && raw <= 2200 ? windowOf('year', dayNum(raw, 0, 1)) : null;
  const s = String(raw).trim().replace(/^["']|["']$/g, '').trim();
  if (!s || NONE_RE.test(s)) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s))) {
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return windowOf('day', dayNum(Number(m[1]), mo - 1, d));
  }
  if ((m = /^(\d{4})-(\d{1,2})$/.exec(s))) {
    const mo = Number(m[2]);
    return mo >= 1 && mo <= 12 ? windowOf('month', dayNum(Number(m[1]), mo - 1, 1)) : null;
  }
  if ((m = /^(\d{4})[-\s]?Q([1-4])$/i.exec(s))) return windowOf('quarter', dayNum(Number(m[1]), (Number(m[2]) - 1) * 3, 1));
  if ((m = /^Q([1-4])[-\s]?(\d{4})$/i.exec(s))) return windowOf('quarter', dayNum(Number(m[2]), (Number(m[1]) - 1) * 3, 1));
  if ((m = /^(\d{4})[-\s]?H([12])$/i.exec(s))) return windowOf('half', dayNum(Number(m[1]), (Number(m[2]) - 1) * 6, 1));
  if ((m = /^H([12])[-\s]?(\d{4})$/i.exec(s))) return windowOf('half', dayNum(Number(m[2]), (Number(m[1]) - 1) * 6, 1));
  if ((m = /^(\d{4})[-\s]?W(\d{1,2})$/i.exec(s))) {
    const w = Number(m[2]);
    return w >= 1 && w <= 53 ? windowOf('week', mondayOfIsoWeek(Number(m[1]), w)) : null;
  }
  if ((m = /^(19|20|21)\d\d$/.exec(s))) return windowOf('year', dayNum(Number(s), 0, 1));
  if ((m = /^([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(s))) {
    const idx = MONTHS.findIndex((name) => name.toLowerCase().startsWith(m![1].toLowerCase().slice(0, 3)) && name.toLowerCase().startsWith(m![1].toLowerCase()));
    return idx >= 0 ? windowOf('month', dayNum(Number(m[2]), idx, 1)) : null;
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The canonical text for a date, as stored in a note. */
export function whenToString(w: When): string {
  const { y, m, d } = parts(w.from);
  switch (w.precision) {
    case 'year':
      return String(y);
    case 'half':
      return `${y}-H${m < 6 ? 1 : 2}`;
    case 'quarter':
      return `${y}-Q${Math.floor(m / 3) + 1}`;
    case 'month':
      return `${y}-${pad(m + 1)}`;
    case 'week': {
      const iso = isoWeekOf(w.from);
      return `${iso.year}-W${pad(iso.week)}`;
    }
    default:
      return `${y}-${pad(m + 1)}-${pad(d)}`;
  }
}

export function formatWhen(w: When, short = false): string {
  const { y, m } = parts(w.from);
  switch (w.precision) {
    case 'year':
      return String(y);
    case 'half':
      return short ? `H${m < 6 ? 1 : 2}` : `${m < 6 ? 'First' : 'Second'} half of ${y}`;
    case 'quarter':
      return short ? `Q${Math.floor(m / 3) + 1}` : `Q${Math.floor(m / 3) + 1} ${y}`;
    case 'month':
      return short ? MONTHS[m] : `${MONTHS[m]} ${y}`;
    case 'week': {
      const iso = isoWeekOf(w.from);
      return short ? `Week ${iso.week}` : `Week ${iso.week}, ${iso.year}`;
    }
    default:
      return dateOf(w.from).toLocaleDateString(undefined, short ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
}

export const NO_SPAN: Span = { kind: 'none', start: null, end: null, from: 0, to: 0, exact: false };

export function pointSpan(w: When): Span {
  return { kind: 'point', start: w, end: null, from: w.from, to: w.to, exact: w.precision === 'day' };
}

export function periodSpan(start: When, end: When): Span {
  if (end.to < start.from) [start, end] = [end, start];
  return { kind: 'period', start, end, from: start.from, to: Math.max(end.to, start.from), exact: start.precision === 'day' && end.precision === 'day' };
}

const SEP = /\s*(?:\.{2,}|→|->|–|—|\/)\s*|\s+(?:to|until|till)\s+/i;

/** Read a date, or a period like "2027-06..2027-06-30", from one value. */
export function parseSpanText(raw: unknown): Span {
  if (raw == null || raw === '') return NO_SPAN;
  if (Array.isArray(raw)) {
    const a = parseWhen(raw[0]);
    const b = parseWhen(raw[1]);
    if (a && b) return periodSpan(a, b);
    return a ? pointSpan(a) : b ? pointSpan(b) : NO_SPAN;
  }
  const single = parseWhen(raw);
  if (single) return pointSpan(single);
  const s = String(raw).trim();
  if (!s || NONE_RE.test(s)) return NO_SPAN;
  const m = SEP.exec(s);
  if (m) {
    const a = parseWhen(s.slice(0, m.index));
    const b = parseWhen(s.slice(m.index + m[0].length));
    if (a && b) return periodSpan(a, b);
  }
  return { ...NO_SPAN, invalid: s };
}

/** Read the timing of a note from its properties (`date`, or `start` and `end`). */
export function spanFromProps(fm: Record<string, unknown>): { span: Span; dateKey: string } {
  const dateKey = ['date', 'when', 'due', 'target'].find((k) => fm[k] != null && fm[k] !== '') ?? 'date';
  const start = fm.start ?? fm.from;
  const end = fm.end ?? fm.until;
  if ((start != null && start !== '') || (end != null && end !== '')) {
    const a = parseWhen(start);
    const b = parseWhen(end);
    if (a && b) return { span: periodSpan(a, b), dateKey };
    if (a || b) return { span: pointSpan((a ?? b)!), dateKey };
    return { span: { ...NO_SPAN, invalid: String(start ?? end) }, dateKey };
  }
  return { span: parseSpanText(fm[dateKey]), dateKey };
}

export function spanToString(span: Span): string {
  if (span.kind === 'none' || !span.start) return '';
  if (span.kind === 'period' && span.end) return `${whenToString(span.start)}..${whenToString(span.end)}`;
  return whenToString(span.start);
}

export function formatSpan(span: Span, short = false): string {
  if (span.kind === 'none' || !span.start) return 'No date yet';
  if (span.kind === 'period' && span.end) {
    if (short) return `${formatWhen(span.start, true)} to ${formatWhen(span.end, true)}`;
    const a = span.start.precision === 'day' ? formatWhen(span.start) : `Sometime in ${formatWhen(span.start)}`;
    return `${a} to ${formatWhen(span.end)}`;
  }
  return formatWhen(span.start, short);
}

function shiftWhen(w: When, deltaDays: number): When {
  const { y, m } = parts(w.from);
  switch (w.precision) {
    case 'day':
      return windowOf('day', w.from + Math.round(deltaDays));
    case 'week':
      return windowOf('week', w.from + Math.round(deltaDays / 7) * 7);
    case 'month':
      return windowOf('month', dayNum(y, m + Math.round(deltaDays / 30.44), 1));
    case 'quarter':
      return windowOf('quarter', dayNum(y, m + Math.round(deltaDays / 91.31) * 3, 1));
    case 'half':
      return windowOf('half', dayNum(y, m + Math.round(deltaDays / 182.62) * 6, 1));
    default:
      return windowOf('year', dayNum(y + Math.round(deltaDays / 365.25), 0, 1));
  }
}

/** Move a date or period along the axis, keeping how rough each end is. */
export function shiftSpan(span: Span, deltaDays: number): Span {
  if (span.kind === 'none' || !span.start) return span;
  if (span.kind === 'period' && span.end) return periodSpan(shiftWhen(span.start, deltaDays), shiftWhen(span.end, deltaDays));
  return pointSpan(shiftWhen(span.start, deltaDays));
}

/** Change how exact a date is, staying as close as possible to where it was. */
export function withPrecision(span: Span, precision: Precision, fallbackDay: number): Span {
  const mid = span.kind === 'none' ? fallbackDay : Math.floor((span.from + span.to) / 2);
  return pointSpan(windowOf(precision, mid));
}

const SCORE: Record<Precision, number> = { year: 0.15, half: 0.3, quarter: 0.45, month: 0.65, week: 0.85, day: 1 };

/** 0 = no date at all, 1 = exact. Used for the "plan sharpness" meter. */
export function sharpness(span: Span): number {
  if (span.kind === 'none' || !span.start) return 0;
  if (span.kind === 'period' && span.end) return (SCORE[span.start.precision] + SCORE[span.end.precision]) / 2;
  return SCORE[span.start.precision];
}

const TOKEN = '((?:19|20|21)\\d\\d(?:-(?:\\d{1,2}(?:-\\d{1,2})?|Q[1-4]|H[12]|W\\d{1,2}))?|[QH][1-4][- ](?:19|20|21)\\d\\d)';
const LEAD_PERIOD = new RegExp(`^${TOKEN}\\s*(?:\\.{2,}|→|->|–|—|/|\\bto\\b)\\s*${TOKEN}(?:\\s*[:,-]\\s*|\\s+)(.+)$`, 'i');
const LEAD_SINGLE = new RegExp(`^${TOKEN}(?:\\s*[:,-]\\s+|\\s+)(.+)$`, 'i');

/** Split "2027-03 Wireframes" into its date and its text. */
export function splitLeadingDate(text: string): { span: Span; rest: string } {
  let m = LEAD_PERIOD.exec(text);
  if (m) {
    const a = parseWhen(m[1]);
    const b = parseWhen(m[2]);
    if (a && b) return { span: periodSpan(a, b), rest: m[3].trim() };
  }
  m = LEAD_SINGLE.exec(text);
  if (m) {
    const a = parseWhen(m[1]);
    if (a) return { span: pointSpan(a), rest: m[2].trim() };
  }
  return { span: NO_SPAN, rest: text.trim() };
}

// ------------------------------------------------------------------ stretching bars

/** The smallest kind of window that covers `from`..`to`, for a phase that ends "sometime in" a milestone's window. */
export function coverWhen(from: number, to: number): When {
  if (to <= from) return { precision: 'day', from, to: from };
  const len = to - from + 1;
  const precision: Precision = len <= 7 ? 'week' : len <= 31 ? 'month' : len <= 92 ? 'quarter' : len <= 184 ? 'half' : 'year';
  return { precision, from, to };
}

/** When a phase that ends at this milestone ends: its day, its rough window, or the whole window of a period. */
export function endWhenOf(span: Span): When | null {
  if (span.kind === 'none' || !span.start) return null;
  if (span.kind === 'point') return span.start;
  return coverWhen(span.from, span.to);
}

export type Edge = 'start' | 'end';

/** The two ends of a span; a single date is both. */
function ends(span: Span): [When, When] | null {
  if (span.kind === 'none' || !span.start) return null;
  return [span.start, span.kind === 'period' && span.end ? span.end : span.start];
}

function join(a: When, b: When): Span {
  return a.precision === b.precision && a.from === b.from ? pointSpan(a) : periodSpan(a, b);
}

/**
 * Drag one end of a bar to `day`. An exact end snaps to the nearest day, or to
 * the nearest week boundary when `unit` is 'week' (Mondays for a start,
 * Sundays for an end). A rough end ("sometime in June") stays rough and moves
 * a whole window at a time. The end never crosses the other end.
 */
export function stretchSpan(span: Span, edge: Edge, day: number, unit: 'day' | 'week'): Span {
  const e = ends(span);
  if (!e) return span;
  const [s, t] = e;
  const moving = edge === 'start' ? s : t;
  let d = day;
  if (moving.precision === 'day' && unit === 'week') {
    const monday = d - ((dateOf(d).getUTCDay() + 6) % 7);
    if (edge === 'start') d = d - monday < 4 ? monday : monday + 7;
    else d = d - monday < 3 ? monday - 1 : monday + 6;
  }
  if (edge === 'start') d = Math.min(d, t.to);
  else d = Math.max(d, s.from);
  const w = windowOf(moving.precision === 'day' ? 'day' : moving.precision, d);
  return edge === 'start' ? join(w, t) : join(s, w);
}

/** Make one end rough (the month it falls in) or exact (the outer day of its window). */
export function toggleEdge(span: Span, edge: Edge): Span {
  const e = ends(span);
  if (!e) return span;
  const [s, t] = e;
  const moving = edge === 'start' ? s : t;
  const w = moving.precision === 'day' ? windowOf('month', moving.from) : windowOf('day', edge === 'start' ? moving.from : moving.to);
  return edge === 'start' ? join(w, t) : join(s, w);
}
