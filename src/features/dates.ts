import dayjs, { Dayjs } from 'dayjs';
import advancedFormat from 'dayjs/plugin/advancedFormat';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import isoWeek from 'dayjs/plugin/isoWeek';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import localizedFormat from 'dayjs/plugin/localizedFormat';

// Moment-style formats (as used by Obsidian's daily notes / templates settings).
dayjs.extend(advancedFormat);
dayjs.extend(weekOfYear);
dayjs.extend(isoWeek);
dayjs.extend(customParseFormat);
dayjs.extend(localizedFormat);

export { dayjs };
export type { Dayjs };

export const ISO_DATE = 'YYYY-MM-DD';

export function today(): Dayjs {
  return dayjs().startOf('day');
}

/** Strictly parse text against a Moment-style format, or null. */
export function parseStrict(text: string, format: string): Dayjs | null {
  const d = dayjs(text, format, true);
  return d.isValid() ? d : null;
}

/** Parse a stored task date ("2025-01-03" or "2025-01-03T15:00"). */
export function parseTaskDate(v: unknown): Dayjs | null {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2}))?/.exec(s);
  if (!m) return null;
  const d = dayjs(m[2] ? `${m[1]}T${m[2]}` : m[1]);
  return d.isValid() ? d : null;
}

export function hasTime(v: unknown): boolean {
  return /T\d{1,2}:\d{2}/.test(String(v ?? ''));
}

/** "Today", "Tomorrow", "Fri", "Dec 3", "Dec 3, 2027" (+ time if present). */
export function friendlyDate(v: unknown): string {
  const d = parseTaskDate(v);
  if (!d) return String(v ?? '');
  const t = today();
  const day = d.startOf('day');
  const diff = day.diff(t, 'day');
  let label: string;
  if (diff === 0) label = 'Today';
  else if (diff === 1) label = 'Tomorrow';
  else if (diff === -1) label = 'Yesterday';
  else if (diff > 1 && diff < 7) label = d.format('dddd');
  else if (d.year() === t.year()) label = d.format('MMM D');
  else label = d.format('MMM D, YYYY');
  if (hasTime(v)) label += ` ${d.format('h:mma').replace(':00', '')}`;
  return label;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_SHORT = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function weekdayIndex(w: string): number {
  const s = w.toLowerCase().replace(/\.$/, '');
  let i = WEEKDAYS.indexOf(s);
  if (i < 0) i = WEEKDAY_SHORT.indexOf(s.slice(0, 3));
  if (i >= 0 && (WEEKDAYS[i].startsWith(s) && s.length >= 3)) return i;
  return -1;
}

function monthIndex(w: string): number {
  const s = w.toLowerCase().replace(/\.$/, '');
  if (s.length < 3) return -1;
  return MONTHS.findIndex((m) => m.startsWith(s));
}

export interface DateMatch {
  date: Dayjs;
  /** number of tokens consumed */
  len: number;
  withTime: boolean;
}

/**
 * Try to read a date phrase starting at tokens[i]:
 * today, tomorrow, yesterday, (next|this) <weekday>, next week/month/year,
 * in N days/weeks/months, YYYY-MM-DD, M/D, M/D/YYYY, "Dec 5", "5 Dec",
 * optionally followed by a time ("3pm", "15:30", "at 9am").
 */
export function matchDate(tokens: string[], i: number, now: Dayjs = today()): DateMatch | null {
  const w = (k: number) => (tokens[i + k] ?? '').toLowerCase().replace(/[,.]$/, '');
  let date: Dayjs | null = null;
  let len = 0;
  const t0 = w(0);
  if (t0 === 'today' || t0 === 'tod') {
    date = now;
    len = 1;
  } else if (t0 === 'tomorrow' || t0 === 'tmr' || t0 === 'tmrw') {
    date = now.add(1, 'day');
    len = 1;
  } else if (t0 === 'yesterday') {
    date = now.subtract(1, 'day');
    len = 1;
  } else if ((t0 === 'next' || t0 === 'this') && w(1)) {
    const t1 = w(1);
    const wd = weekdayIndex(t1);
    if (wd >= 0) {
      let diff = (wd - now.day() + 7) % 7;
      if (t0 === 'next' && diff === 0) diff = 7;
      date = now.add(diff, 'day');
      len = 2;
    } else if (t1 === 'week') {
      date = now.add(1, 'week').isoWeekday(1);
      len = 2;
    } else if (t1 === 'month') {
      date = now.add(1, 'month').startOf('month');
      len = 2;
    } else if (t1 === 'year') {
      date = now.add(1, 'year').startOf('year');
      len = 2;
    }
  } else if (t0 === 'in' && /^\d+$/.test(w(1)) && /^(day|days|d|week|weeks|w|month|months|year|years)$/.test(w(2))) {
    const n = Number(w(1));
    const unit = w(2)[0] === 'd' ? 'day' : w(2)[0] === 'w' ? 'week' : w(2)[0] === 'm' ? 'month' : 'year';
    date = now.add(n, unit);
    len = 3;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(t0)) {
    const d = dayjs(t0, 'YYYY-MM-DD', true);
    if (d.isValid()) {
      date = d;
      len = 1;
    }
  } else if (/^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(t0)) {
    const [m, d, y] = t0.split('/').map(Number);
    let cand = dayjs(new Date(y ? (y < 100 ? 2000 + y : y) : now.year(), m - 1, d));
    if (!y && cand.isBefore(now, 'day')) cand = cand.add(1, 'year');
    if (cand.isValid() && cand.month() === m - 1) {
      date = cand;
      len = 1;
    }
  } else if (weekdayIndex(t0) >= 0 && t0.length >= 3) {
    const wd = weekdayIndex(t0);
    const diff = (wd - now.day() + 7) % 7;
    date = now.add(diff === 0 ? 7 : diff, 'day');
    len = 1;
  } else if (monthIndex(t0) >= 0 && /^\d{1,2}(st|nd|rd|th)?$/.test(w(1))) {
    const m = monthIndex(t0);
    const d = parseInt(w(1), 10);
    let cand = dayjs(new Date(now.year(), m, d));
    let used = 2;
    if (/^\d{4}$/.test(w(2))) {
      cand = dayjs(new Date(Number(w(2)), m, d));
      used = 3;
    } else if (cand.isBefore(now, 'day')) cand = cand.add(1, 'year');
    if (cand.isValid() && cand.date() === d) {
      date = cand;
      len = used;
    }
  } else if (/^\d{1,2}(st|nd|rd|th)?$/.test(t0) && monthIndex(w(1)) >= 0) {
    const m = monthIndex(w(1));
    const d = parseInt(t0, 10);
    let cand = dayjs(new Date(now.year(), m, d));
    if (cand.isBefore(now, 'day')) cand = cand.add(1, 'year');
    if (cand.isValid() && cand.date() === d) {
      date = cand;
      len = 2;
    }
  }
  if (!date) return null;
  // Optional time
  let k = len;
  if (w(k) === 'at' && parseTime(w(k + 1))) k++;
  const time = parseTime(w(k));
  if (time) {
    date = date.hour(time.h).minute(time.m);
    return { date, len: k + 1, withTime: true };
  }
  return { date, len, withTime: false };
}

export function parseTime(s: string): { h: number; m: number } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/i.exec(s);
  if (!m) return null;
  if (!m[2] && !m[3]) return null; // a bare number isn't a time
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase();
  if (ap?.startsWith('p') && h < 12) h += 12;
  if (ap?.startsWith('a') && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

export function formatTaskDate(d: Dayjs, withTime: boolean): string {
  return withTime ? d.format('YYYY-MM-DDTHH:mm') : d.format(ISO_DATE);
}

export function nowStamp(): string {
  return dayjs().format('YYYY-MM-DDTHH:mm:ss.SSSZ');
}
