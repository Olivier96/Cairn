import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { app } from '../app';
import type { TFile } from '../core/vault';
import { parseLinkText } from '../core/parse';

dayjs.extend(relativeTime);

/**
 * The small expression language used by Bases filters, formulas and columns:
 * literals, `== != > >= < <= && || ! + - * / %`, member access, calls and
 * methods (`file.hasTag("x")`, `due < today() + "7d"`, `if(a, b, c)`…).
 */

export class BaseError extends Error {}

export type Node =
  | { t: 'lit'; v: unknown }
  | { t: 'id'; name: string }
  | { t: 'list'; items: Node[] }
  | { t: 'un'; op: string; e: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'mem'; obj: Node; name: string }
  | { t: 'idx'; obj: Node; index: Node }
  | { t: 'call'; fn: Node; args: Node[] };

interface Tok {
  k: 'num' | 'str' | 'id' | 'op' | 'eof';
  v: string;
  pos: number;
}

const OPS = ['==', '!=', '>=', '<=', '&&', '||', '>', '<', '!', '+', '-', '*', '/', '%', '(', ')', '[', ']', ',', '.', '='];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/\d/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i))!;
      out.push({ k: 'num', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new BaseError(`Unclosed string starting at ${i + 1}`);
      out.push({ k: 'str', v: s, pos: i });
      i = j + 1;
      continue;
    }
    const id = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(src.slice(i));
    if (id) {
      const w = id[0];
      if (w === 'and') out.push({ k: 'op', v: '&&', pos: i });
      else if (w === 'or') out.push({ k: 'op', v: '||', pos: i });
      else if (w === 'not') out.push({ k: 'op', v: '!', pos: i });
      else out.push({ k: 'id', v: w, pos: i });
      i += w.length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new BaseError(`Unexpected "${c}" at ${i + 1}`);
    out.push({ k: 'op', v: op === '=' ? '==' : op, pos: i });
    i += op.length;
  }
  out.push({ k: 'eof', v: '', pos: src.length });
  return out;
}

const PREC: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

export function parseExpr(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const expect = (v: string) => {
    const t = next();
    if (t.v !== v || t.k === 'str') throw new BaseError(`Expected "${v}" at ${t.pos + 1} in: ${src}`);
  };
  const parseBinary = (min: number): Node => {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      const prec = t.k === 'op' ? PREC[t.v] : undefined;
      if (prec == null || prec < min) return left;
      next();
      left = { t: 'bin', op: t.v, a: left, b: parseBinary(prec + 1) };
    }
  };
  const parseUnary = (): Node => {
    const t = peek();
    if (t.k === 'op' && (t.v === '!' || t.v === '-')) {
      next();
      return { t: 'un', op: t.v, e: parseUnary() };
    }
    return parsePostfix(parsePrimary());
  };
  const parsePostfix = (node: Node): Node => {
    for (;;) {
      const t = peek();
      if (t.k !== 'op') return node;
      if (t.v === '.') {
        next();
        const name = next();
        if (name.k !== 'id') throw new BaseError(`Expected a name after "." at ${name.pos + 1}`);
        node = { t: 'mem', obj: node, name: name.v };
      } else if (t.v === '(') {
        next();
        const args: Node[] = [];
        if (!(peek().k === 'op' && peek().v === ')')) {
          for (;;) {
            args.push(parseBinary(1));
            if (peek().k === 'op' && peek().v === ',') next();
            else break;
          }
        }
        expect(')');
        node = { t: 'call', fn: node, args };
      } else if (t.v === '[') {
        next();
        const index = parseBinary(1);
        expect(']');
        node = { t: 'idx', obj: node, index };
      } else return node;
    }
  };
  const parsePrimary = (): Node => {
    const t = next();
    if (t.k === 'num') return { t: 'lit', v: Number(t.v) };
    if (t.k === 'str') return { t: 'lit', v: t.v };
    if (t.k === 'id') {
      if (t.v === 'true') return { t: 'lit', v: true };
      if (t.v === 'false') return { t: 'lit', v: false };
      if (t.v === 'null') return { t: 'lit', v: null };
      return { t: 'id', name: t.v };
    }
    if (t.k === 'op' && t.v === '(') {
      const e = parseBinary(1);
      expect(')');
      return e;
    }
    if (t.k === 'op' && t.v === '[') {
      const items: Node[] = [];
      if (!(peek().k === 'op' && peek().v === ']')) {
        for (;;) {
          items.push(parseBinary(1));
          if (peek().k === 'op' && peek().v === ',') next();
          else break;
        }
      }
      expect(']');
      return { t: 'list', items };
    }
    throw new BaseError(t.k === 'eof' ? `Unexpected end of expression: ${src}` : `Unexpected "${t.v}" at ${t.pos + 1} in: ${src}`);
  };
  const node = parseBinary(1);
  if (peek().k !== 'eof') throw new BaseError(`Unexpected "${peek().v}" at ${peek().pos + 1} in: ${src}`);
  return node;
}

const parseCache = new Map<string, Node>();
export function compile(src: string): Node {
  let n = parseCache.get(src);
  if (!n) {
    n = parseExpr(src);
    if (parseCache.size > 2000) parseCache.clear();
    parseCache.set(src, n);
  }
  return n;
}

// ---------------------------------------------------------------- values

export class FileVal {
  constructor(readonly file: TFile) {}
}
/** A wikilink value, e.g. a "[[Note]]" property. */
export class LinkVal {
  constructor(readonly link: string, readonly display: string | null, readonly sourcePath: string) {}
  get file(): TFile | null {
    return app.vault.resolveLink(this.link, this.sourcePath);
  }
}
/** `note`, `this` and similar objects exposing a file's properties. */
export class NoteVal {
  constructor(readonly file: TFile, readonly asRow = false) {}
}
class FormulaVal {}

export interface RowCtx {
  file: TFile;
  thisFile: TFile | null;
  formulas: Record<string, string>;
  cache: Map<string, unknown>;
  evaluating: Set<string>;
}

export function frontmatter(file: TFile): Record<string, unknown> {
  return (app.vault.meta.get(file.path)?.frontmatter as Record<string, unknown>) ?? {};
}

/** Convert a raw frontmatter value into an expression value (wikilinks become links). */
export function fromRaw(v: unknown, sourcePath: string): unknown {
  if (typeof v === 'string') {
    const m = /^\s*\[\[([^\]]+)\]\]\s*$/.exec(v);
    if (m) {
      const { link, subpath, display } = parseLinkText(m[1]);
      return new LinkVal(link + subpath, display, sourcePath);
    }
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => fromRaw(x, sourcePath));
  if (v instanceof Date) return v;
  return v === undefined ? null : v;
}

function getProp(file: TFile, name: string): unknown {
  const fm = frontmatter(file);
  if (name in fm) return fromRaw(fm[name], file.path);
  const lower = name.toLowerCase();
  for (const k of Object.keys(fm)) if (k.toLowerCase() === lower) return fromRaw(fm[k], file.path);
  return null;
}

const DURATION_UNITS: [RegExp, number | 'M' | 'y'][] = [
  [/^(y|yr|yrs|year|years)$/, 'y'],
  [/^(M|mo|month|months)$/, 'M'],
  [/^(w|wk|wks|week|weeks)$/, 7 * 86400000],
  [/^(d|day|days)$/, 86400000],
  [/^(h|hr|hrs|hour|hours)$/, 3600000],
  [/^(m|min|mins|minute|minutes)$/, 60000],
  [/^(s|sec|secs|second|seconds)$/, 1000],
];

/** Parse "1d", "2 weeks", "-3h 30m" into parts, or null. */
function parseDuration(s: string): { ms: number; months: number } | null {
  const re = /([+-]?\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g;
  let ms = 0;
  let months = 0;
  let matched = '';
  for (let m; (m = re.exec(s)); ) {
    const n = Number(m[1]);
    const unit = DURATION_UNITS.find(([r]) => r.test(m[2]))?.[1];
    if (unit == null) return null;
    if (unit === 'y') months += n * 12;
    else if (unit === 'M') months += n;
    else ms += n * unit;
    matched += m[0];
  }
  if (!matched || s.replace(/\s+/g, '').length !== matched.replace(/\s+/g, '').length) return null;
  return { ms, months };
}

export function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) {
    const d = dayjs(v.trim());
    return d.isValid() ? d.toDate() : null;
  }
  return null;
}

function addDuration(d: Date, dur: { ms: number; months: number }, sign: 1 | -1): Date {
  let r = dayjs(d);
  if (dur.months) r = r.add(sign * dur.months, 'month');
  return new Date(r.valueOf() + sign * dur.ms);
}

export function truthy(v: unknown): boolean {
  if (v == null || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function typeName(v: unknown): string {
  if (v == null) return 'null';
  if (Array.isArray(v)) return 'list';
  if (v instanceof Date) return 'date';
  if (v instanceof FileVal) return 'file';
  if (v instanceof LinkVal) return 'link';
  if (v instanceof NoteVal) return 'note';
  return typeof v;
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

/** Path a value points at, if it's a file-ish value. */
function pathOf(v: unknown): string | null {
  if (v instanceof FileVal) return v.file.path;
  if (v instanceof NoteVal) return v.file.path;
  if (v instanceof LinkVal) return v.file?.path ?? null;
  if (typeof v === 'string') return app.vault.resolveLink(v.replace(/^\[\[|\]\]$/g, '').split('|')[0], '')?.path ?? null;
  return null;
}

export function toText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return formatDate(v);
  if (v instanceof FileVal) return v.file.basename;
  if (v instanceof NoteVal) return v.file.basename;
  if (v instanceof LinkVal) return v.display ?? (v.file?.basename ?? v.link);
  if (Array.isArray(v)) return v.map(toText).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function formatDate(d: Date): string {
  const x = dayjs(d);
  return x.hour() === 0 && x.minute() === 0 && x.second() === 0 ? x.format('YYYY-MM-DD') : x.format('YYYY-MM-DD HH:mm');
}

export function equals(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  const pa = a instanceof FileVal || a instanceof LinkVal || a instanceof NoteVal ? pathOf(a) : null;
  const pb = b instanceof FileVal || b instanceof LinkVal || b instanceof NoteVal ? pathOf(b) : null;
  if (pa || pb) return (pa ?? pathOf(a)) === (pb ?? pathOf(b));
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return !!da && !!db && da.getTime() === db.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equals(x, b[i]));
  if (typeof a === 'number' || typeof b === 'number') {
    const na = asNumber(a);
    const nb = asNumber(b);
    if (na != null && nb != null) return na === nb;
  }
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  return a === b || toText(a) === toText(b);
}

/** Ordering used by comparisons and sorting. Nulls sort last. */
export function compare(a: unknown, b: unknown): number {
  if (a == null || b == null) return a == null && b == null ? 0 : a == null ? 1 : -1;
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    if (da && db) return da.getTime() - db.getTime();
  }
  const na = asNumber(a);
  const nb = asNumber(b);
  if (na != null && nb != null) return na - nb;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const da = toDate(a);
  const db = toDate(b);
  if (da && db) return da.getTime() - db.getTime();
  return toText(a).localeCompare(toText(b), undefined, { numeric: true, sensitivity: 'base' });
}

// ---------------------------------------------------------------- evaluation

export function evaluate(node: Node, ctx: RowCtx): unknown {
  switch (node.t) {
    case 'lit':
      return node.v;
    case 'list':
      return node.items.map((n) => evaluate(n, ctx));
    case 'id':
      return evalId(node.name, ctx);
    case 'un': {
      const v = evaluate(node.e, ctx);
      if (node.op === '!') return !truthy(v);
      const n = asNumber(v);
      if (n == null) throw new BaseError(`Can't negate ${typeName(v)}`);
      return -n;
    }
    case 'bin':
      return evalBinary(node.op, node.a, node.b, ctx);
    case 'mem':
      return member(evaluate(node.obj, ctx), node.name, ctx);
    case 'idx': {
      const obj = evaluate(node.obj, ctx);
      const key = evaluate(node.index, ctx);
      if (Array.isArray(obj) && typeof key === 'number') return obj[key < 0 ? obj.length + key : key] ?? null;
      return member(obj, String(key), ctx);
    }
    case 'call':
      return evalCall(node, ctx);
  }
}

function evalId(name: string, ctx: RowCtx): unknown {
  switch (name) {
    case 'file':
      return new FileVal(ctx.file);
    case 'note':
      return new NoteVal(ctx.file);
    case 'formula':
      return new FormulaVal();
    case 'this':
      return ctx.thisFile ? new NoteVal(ctx.thisFile, true) : null;
    default:
      return getProp(ctx.file, name);
  }
}

function evalBinary(op: string, an: Node, bn: Node, ctx: RowCtx): unknown {
  if (op === '&&') {
    const a = evaluate(an, ctx);
    return truthy(a) ? evaluate(bn, ctx) : a;
  }
  if (op === '||') {
    const a = evaluate(an, ctx);
    return truthy(a) ? a : evaluate(bn, ctx);
  }
  const a = evaluate(an, ctx);
  const b = evaluate(bn, ctx);
  switch (op) {
    case '==':
      return equals(a, b);
    case '!=':
      return !equals(a, b);
    case '<':
      return a != null && b != null && compare(a, b) < 0;
    case '>':
      return a != null && b != null && compare(a, b) > 0;
    case '<=':
      return a != null && b != null && compare(a, b) <= 0;
    case '>=':
      return a != null && b != null && compare(a, b) >= 0;
    case '+':
    case '-': {
      const sign = op === '+' ? 1 : -1;
      const da = a instanceof Date ? a : null;
      if (da) {
        if (b instanceof Date && sign === -1) return da.getTime() - b.getTime();
        const dur = typeof b === 'string' ? parseDuration(b) : typeof b === 'number' ? { ms: b, months: 0 } : null;
        if (!dur) throw new BaseError(`Can't ${op === '+' ? 'add' : 'subtract'} ${typeName(b)} ${op === '+' ? 'to' : 'from'} a date`);
        return addDuration(da, dur, sign);
      }
      const dateA = toDate(a);
      if (dateA && typeof b === 'string' && parseDuration(b)) return addDuration(dateA, parseDuration(b)!, sign);
      if (sign === -1 && dateA && toDate(b)) return dateA.getTime() - toDate(b)!.getTime();
      const na = asNumber(a);
      const nb = asNumber(b);
      if (na != null && nb != null && !(typeof a === 'string' && typeof b === 'string' && op === '+')) return na + sign * nb;
      if (op === '+') {
        if (Array.isArray(a)) return [...a, ...(Array.isArray(b) ? b : [b])];
        return toText(a) + toText(b);
      }
      throw new BaseError(`Can't subtract ${typeName(b)} from ${typeName(a)}`);
    }
    default: {
      const na = asNumber(a);
      const nb = asNumber(b);
      if (na == null || nb == null) return null;
      if (op === '*') return na * nb;
      if (op === '/') return nb === 0 ? null : na / nb;
      return nb === 0 ? null : na % nb;
    }
  }
}

function fileProp(file: TFile, name: string): unknown {
  const meta = app.vault.meta.get(file.path);
  switch (name) {
    case 'name':
      return file.name;
    case 'basename':
      return file.basename;
    case 'path':
      return file.path;
    case 'folder':
      return file.parent;
    case 'ext':
    case 'extension':
      return file.ext;
    case 'size':
      return file.size;
    case 'mtime':
    case 'ctime': // creation time isn't tracked; modified time is the closest we have
      return new Date(file.mtime);
    case 'tags':
      return meta?.tags ?? [];
    case 'links':
      return [...(app.vault.resolved.get(file.path)?.keys() ?? [])].map((p) => new FileVal(app.vault.getFile(p)!)).filter((f) => f.file);
    case 'backlinks':
      return app.vault.backlinks(file.path).map((b) => new FileVal(app.vault.getFile(b.source)!)).filter((f) => f.file);
    case 'embeds':
      return (meta?.links ?? []).filter((l) => l.embed).map((l) => new LinkVal(l.link + l.subpath, l.display, file.path));
    case 'properties':
      return frontmatter(file);
    case 'file':
      return new FileVal(file);
    default:
      throw new BaseError(`Unknown file property "file.${name}"`);
  }
}

function member(obj: unknown, name: string, ctx: RowCtx): unknown {
  if (obj == null) return null;
  if (obj instanceof FileVal) return fileProp(obj.file, name);
  if (obj instanceof NoteVal) return obj.asRow && name === 'file' ? new FileVal(obj.file) : getProp(obj.file, name);
  if (obj instanceof FormulaVal) return formula(name, ctx);
  if (obj instanceof LinkVal) {
    if (name === 'file') return obj.file ? new FileVal(obj.file) : null;
    return obj.file ? fileProp(obj.file, name) : null;
  }
  if (obj instanceof Date) {
    const d = dayjs(obj);
    const parts: Record<string, number> = { year: d.year(), month: d.month() + 1, day: d.date(), hour: d.hour(), minute: d.minute(), second: d.second(), millisecond: d.millisecond() };
    if (name in parts) return parts[name];
    throw new BaseError(`Unknown date field "${name}"`);
  }
  if (typeof obj === 'string' || Array.isArray(obj)) {
    if (name === 'length') return obj.length;
    return null;
  }
  if (typeof obj === 'object') return fromRaw((obj as Record<string, unknown>)[name], ctx.file.path);
  return null;
}

function formula(name: string, ctx: RowCtx): unknown {
  if (ctx.cache.has(name)) return ctx.cache.get(name);
  const src = ctx.formulas[name];
  if (src == null) throw new BaseError(`Unknown formula "${name}"`);
  if (ctx.evaluating.has(name)) throw new BaseError(`Formula "${name}" refers to itself`);
  ctx.evaluating.add(name);
  try {
    const v = evaluate(compile(String(src)), ctx);
    ctx.cache.set(name, v);
    return v;
  } finally {
    ctx.evaluating.delete(name);
  }
}

function hasTag(file: TFile, tags: unknown[]): boolean {
  const own = (app.vault.meta.get(file.path)?.tags ?? []).map((t) => t.toLowerCase().replace(/^#/, ''));
  return tags.some((t) => {
    const want = toText(t).toLowerCase().replace(/^#/, '');
    return own.some((o) => o === want || o.startsWith(`${want}/`));
  });
}

function evalCall(node: { fn: Node; args: Node[] }, ctx: RowCtx): unknown {
  const args = () => node.args.map((a) => evaluate(a, ctx));
  if (node.fn.t === 'id') return callFunction(node.fn.name, node, ctx, args);
  if (node.fn.t === 'mem') {
    const target = evaluate(node.fn.obj, ctx);
    return callMethod(target, node.fn.name, args(), ctx);
  }
  throw new BaseError('Only functions and methods can be called');
}

function callFunction(name: string, node: { args: Node[] }, ctx: RowCtx, args: () => unknown[]): unknown {
  switch (name) {
    case 'if': {
      const [c, a, b] = node.args;
      if (!c) throw new BaseError('if() needs a condition');
      return truthy(evaluate(c, ctx)) ? (a ? evaluate(a, ctx) : null) : b ? evaluate(b, ctx) : null;
    }
    case 'now':
      return new Date();
    case 'today': {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'date': {
      const [v] = args();
      const d = toDate(v);
      if (!d && v != null) {
        const p = dayjs(toText(v));
        return p.isValid() ? p.toDate() : null;
      }
      return d;
    }
    case 'duration': {
      const d = parseDuration(toText(args()[0]));
      return d ? d.ms + d.months * 30 * 86400000 : null;
    }
    case 'number': {
      const v = args()[0];
      if (v instanceof Date) return v.getTime();
      return asNumber(v);
    }
    case 'string':
      return toText(args()[0]);
    case 'min':
    case 'max': {
      const vals = args().flat().filter((v) => v != null);
      if (!vals.length) return null;
      return vals.reduce((m, v) => ((name === 'min' ? compare(v, m) < 0 : compare(v, m) > 0) ? v : m));
    }
    case 'link': {
      const [p, display] = args();
      const target = p instanceof FileVal ? p.file.path : toText(p);
      return new LinkVal(target, display == null ? null : toText(display), ctx.file.path);
    }
    case 'list': {
      const [v] = args();
      return v == null ? [] : Array.isArray(v) ? v : [v];
    }
    case 'file': {
      const [p] = args();
      const f = p instanceof FileVal ? p.file : app.vault.resolveLink(toText(p).replace(/^\[\[|\]\]$/g, ''), ctx.file.path) ?? app.vault.getFile(toText(p));
      return f ? new FileVal(f) : null;
    }
    case 'concat':
      return args().map(toText).join('');
    default:
      throw new BaseError(`Unknown function "${name}()"`);
  }
}

function callMethod(target: unknown, name: string, args: unknown[], ctx: RowCtx): unknown {
  // Methods that work on anything.
  if (name === 'isEmpty') return target == null || target === '' || (Array.isArray(target) && target.length === 0) || (typeof target === 'object' && !(target instanceof Date) && !(target instanceof FileVal) && !(target instanceof LinkVal) && !(target instanceof NoteVal) && Object.keys(target as object).length === 0);
  if (name === 'isTruthy') return truthy(target);
  if (name === 'toString') return toText(target);
  if (target == null) return null;

  if (target instanceof FileVal || target instanceof NoteVal || (target instanceof LinkVal && target.file)) {
    const file = target instanceof LinkVal ? target.file! : target.file;
    switch (name) {
      case 'hasTag':
        return hasTag(file, args.flat());
      case 'inFolder': {
        const folder = toText(args[0]).replace(/^\/|\/$/g, '');
        return folder === '' || file.parent === folder || file.parent.startsWith(`${folder}/`);
      }
      case 'hasLink':
      case 'linksTo': {
        const want = pathOf(args[0]);
        return !!want && !!app.vault.resolved.get(file.path)?.has(want);
      }
      case 'hasProperty':
        return Object.prototype.hasOwnProperty.call(frontmatter(file), toText(args[0]));
      case 'asLink':
        return new LinkVal(file.path, args[0] == null ? null : toText(args[0]), ctx.file.path);
      case 'asFile':
        return new FileVal(file);
    }
    if (target instanceof LinkVal) return callMethod(target.display ?? target.link, name, args, ctx);
    throw new BaseError(`Unknown function "${name}()" on a file`);
  }

  if (target instanceof LinkVal) {
    if (name === 'asFile') return null;
    return callMethod(target.link, name, args, ctx);
  }

  if (target instanceof Date) {
    const d = dayjs(target);
    switch (name) {
      case 'format':
        return d.format(args[0] == null ? 'YYYY-MM-DD' : toText(args[0]));
      case 'relative':
        return d.fromNow();
      case 'date':
        return d.startOf('day').toDate();
      case 'time':
        return d.format('HH:mm:ss');
      case 'year':
        return d.year();
      case 'month':
        return d.month() + 1;
      case 'day':
        return d.date();
      case 'hour':
        return d.hour();
      case 'minute':
        return d.minute();
    }
    throw new BaseError(`Unknown function "${name}()" on a date`);
  }

  if (Array.isArray(target)) {
    switch (name) {
      case 'contains':
        return target.some((x) => equals(x, args[0]) || (typeof x === 'string' && typeof args[0] === 'string' && x.replace(/^#/, '').toLowerCase() === args[0].replace(/^#/, '').toLowerCase()));
      case 'containsAll':
        return args.flat().every((a) => target.some((x) => equals(x, a)));
      case 'containsAny':
        return args.flat().some((a) => target.some((x) => equals(x, a)));
      case 'join':
        return target.map(toText).join(args[0] == null ? ', ' : toText(args[0]));
      case 'length':
        return target.length;
      case 'sort':
        return [...target].sort(compare);
      case 'unique': {
        const out: unknown[] = [];
        for (const x of target) if (!out.some((y) => equals(x, y))) out.push(x);
        return out;
      }
      case 'reverse':
        return [...target].reverse();
      case 'flat':
        return target.flat();
      case 'first':
        return target[0] ?? null;
      case 'last':
        return target[target.length - 1] ?? null;
      case 'slice':
        return target.slice(asNumber(args[0]) ?? 0, args[1] == null ? undefined : asNumber(args[1]) ?? undefined);
    }
    throw new BaseError(`Unknown function "${name}()" on a list`);
  }

  if (typeof target === 'number') {
    switch (name) {
      case 'abs':
        return Math.abs(target);
      case 'round': {
        const digits = asNumber(args[0]) ?? 0;
        const f = 10 ** digits;
        return Math.round(target * f) / f;
      }
      case 'floor':
        return Math.floor(target);
      case 'ceil':
        return Math.ceil(target);
      case 'toFixed':
        return target.toFixed(asNumber(args[0]) ?? 0);
    }
    throw new BaseError(`Unknown function "${name}()" on a number`);
  }

  if (typeof target === 'boolean') throw new BaseError(`Unknown function "${name}()" on a boolean`);

  const s = toText(target);
  switch (name) {
    case 'contains':
      return s.toLowerCase().includes(toText(args[0]).toLowerCase());
    case 'containsAll':
      return args.flat().every((a) => s.toLowerCase().includes(toText(a).toLowerCase()));
    case 'containsAny':
      return args.flat().some((a) => s.toLowerCase().includes(toText(a).toLowerCase()));
    case 'startsWith':
      return s.startsWith(toText(args[0]));
    case 'endsWith':
      return s.endsWith(toText(args[0]));
    case 'lower':
      return s.toLowerCase();
    case 'upper':
      return s.toUpperCase();
    case 'title':
      return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    case 'trim':
      return s.trim();
    case 'length':
      return s.length;
    case 'replace':
      return s.split(toText(args[0])).join(toText(args[1]));
    case 'split':
      return s.split(args[0] == null ? ',' : toText(args[0])).map((x) => x.trim());
    case 'slice':
      return s.slice(asNumber(args[0]) ?? 0, args[1] == null ? undefined : asNumber(args[1]) ?? undefined);
    case 'format':
    case 'relative':
    case 'date':
    case 'year':
    case 'month':
    case 'day': {
      const d = toDate(s);
      if (d) return callMethod(d, name, args, ctx);
      return null;
    }
  }
  throw new BaseError(`Unknown function "${name}()" on text`);
}
