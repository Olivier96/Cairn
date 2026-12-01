import { app } from '../app';
import type { TFile } from '../core/vault';
import type { FileMeta } from '../core/parse';
import { escapeRe } from '../core/vault';

/*
 * Obsidian-compatible search syntax:
 *   words (AND), OR, -negation, ( grouping ), "exact phrase", /regex/
 *   file: path: content: tag: line:( ) block:( ) section:( ) task: task-todo: task-done:
 *   match-case: ignore-case:   [property]  [property:value]  [property:>3]
 */

export type OpName =
  | 'file' | 'path' | 'content' | 'tag' | 'line' | 'block' | 'section'
  | 'task' | 'task-todo' | 'task-done' | 'match-case' | 'ignore-case';

const OPS: OpName[] = ['task-todo', 'task-done', 'match-case', 'ignore-case', 'file', 'path', 'content', 'tag', 'line', 'block', 'section', 'task'];

export interface Leaf {
  kind: 'word' | 'phrase' | 'regex';
  source: string;
  re: RegExp | null;
  error?: string;
}

export type QNode =
  | { t: 'and'; items: QNode[] }
  | { t: 'or'; items: QNode[] }
  | { t: 'not'; item: QNode }
  | { t: 'leaf'; leaf: Leaf }
  | { t: 'op'; op: OpName; arg: QNode | null }
  | { t: 'prop'; name: string; value: QNode | null; cmp: { op: string; value: string } | null; isNull: boolean };

export interface Match {
  from: number;
  to: number;
  leaf: Leaf;
  groups: RegExpExecArray | null;
}

export interface ParsedQuery {
  root: QNode | null;
  errors: string[];
  /** Leaves that can be replaced (positive text/phrase/regex terms). */
  leaves: Leaf[];
}

// ------------------------------------------------------------------ tokenizer

type Tok =
  | { k: '(' }
  | { k: ')' }
  | { k: 'OR' }
  | { k: '-' }
  | { k: 'op'; op: OpName }
  | { k: 'word'; v: string }
  | { k: 'phrase'; v: string }
  | { k: 'regex'; v: string; flags: string }
  | { k: 'prop'; v: string }
  | { k: 'empty' };

function tokenize(q: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let afterOp = false;
  while (i < q.length) {
    const ch = q[i];
    if (/\s/.test(ch)) {
      if (afterOp) toks.push({ k: 'empty' });
      afterOp = false;
      i++;
      continue;
    }
    const wasAfterOp = afterOp;
    afterOp = false;
    if (ch === '(') {
      toks.push({ k: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      if (wasAfterOp) toks.push({ k: 'empty' });
      toks.push({ k: ')' });
      i++;
      continue;
    }
    if (ch === '-' && !wasAfterOp && i + 1 < q.length && !/\s/.test(q[i + 1])) {
      toks.push({ k: '-' });
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let v = '';
      while (j < q.length && q[j] !== '"') {
        if (q[j] === '\\' && q[j + 1] === '"') {
          v += '"';
          j += 2;
          continue;
        }
        v += q[j++];
      }
      toks.push({ k: 'phrase', v });
      i = j + 1;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      let inClass = false;
      while (j < q.length) {
        const c = q[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        j++;
      }
      if (j < q.length && j > i + 1) {
        let k = j + 1;
        let flags = '';
        while (k < q.length && /[imsuy]/.test(q[k])) flags += q[k++];
        toks.push({ k: 'regex', v: q.slice(i + 1, j), flags });
        i = k;
        continue;
      }
    }
    if (ch === '[' && !wasAfterOp) {
      let j = i + 1;
      let depth = 1;
      let inQuote = false;
      while (j < q.length) {
        const c = q[j];
        if (c === '"') inQuote = !inQuote;
        else if (!inQuote && c === '[') depth++;
        else if (!inQuote && c === ']' && --depth === 0) break;
        j++;
      }
      if (j < q.length) {
        toks.push({ k: 'prop', v: q.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    }
    // operator?
    const rest = q.slice(i);
    const op = OPS.find((o) => rest.toLowerCase().startsWith(`${o}:`));
    if (op) {
      toks.push({ k: 'op', op });
      i += op.length + 1;
      afterOp = true;
      if (i >= q.length) toks.push({ k: 'empty' });
      continue;
    }
    let j = i;
    while (j < q.length && !/[\s()]/.test(q[j])) j++;
    const word = q.slice(i, j);
    toks.push(word === 'OR' ? { k: 'OR' } : { k: 'word', v: word });
    i = j;
  }
  return toks;
}

// ------------------------------------------------------------------ parser

function makeLeaf(kind: Leaf['kind'], source: string, caseSensitive: boolean, flags = ''): Leaf {
  const leaf: Leaf = { kind, source, re: null };
  try {
    if (kind === 'regex') {
      const f = new Set(['g', 'm', ...flags.split('')]);
      if (!caseSensitive) f.add('i');
      leaf.re = new RegExp(source, [...f].join(''));
    } else {
      leaf.re = new RegExp(escapeRe(source), caseSensitive ? 'gu' : 'giu');
    }
  } catch (e) {
    leaf.error = `Invalid regular expression /${source}/: ${(e as Error).message.replace(/^Invalid regular expression: /, '').replace(/^\/.*\/[a-z]*: /, '')}`;
  }
  return leaf;
}

export function parseQuery(query: string, caseSensitive = false): ParsedQuery {
  const toks = tokenize(query);
  const errors: string[] = [];
  const leaves: Leaf[] = [];
  let pos = 0;
  const peek = () => toks[pos];

  const leafFrom = (tok: Tok, cs: boolean): QNode | null => {
    if (tok.k === 'word' || tok.k === 'phrase' || tok.k === 'regex') {
      const leaf = tok.k === 'regex' ? makeLeaf('regex', tok.v, cs, tok.flags) : makeLeaf(tok.k, tok.v, cs);
      if (leaf.error) errors.push(leaf.error);
      if (!tok.v) return null;
      return { t: 'leaf', leaf };
    }
    return null;
  };

  const parseOr = (cs: boolean, _positive: boolean): QNode | null => {
    const positive = _positive;
    const items: QNode[] = [];
    let cur = parseAnd(cs, positive);
    if (cur) items.push(cur);
    while (peek()?.k === 'OR') {
      pos++;
      cur = parseAnd(cs, positive);
      if (cur) items.push(cur);
    }
    if (!items.length) return null;
    return items.length === 1 ? items[0] : { t: 'or', items };
  };

  const parseAnd = (cs: boolean, positive: boolean): QNode | null => {
    const items: QNode[] = [];
    while (pos < toks.length) {
      const k = peek().k;
      if (k === ')' || k === 'OR') break;
      const n = parseUnary(cs, positive);
      if (n) items.push(n);
    }
    if (!items.length) return null;
    return items.length === 1 ? items[0] : { t: 'and', items };
  };

  const parseUnary = (cs: boolean, positive: boolean): QNode | null => {
    const tok = toks[pos++];
    if (!tok) return null;
    if (tok.k === '-') {
      const inner = parseUnary(cs, !positive);
      return inner ? { t: 'not', item: inner } : null;
    }
    if (tok.k === '(') {
      const inner = parseOr(cs, positive);
      if (peek()?.k === ')') pos++;
      return inner;
    }
    if (tok.k === ')' || tok.k === 'empty') return null;
    if (tok.k === 'op') {
      const opCs = tok.op === 'match-case' ? true : tok.op === 'ignore-case' ? false : cs;
      const next = peek();
      let arg: QNode | null = null;
      if (!next || next.k === 'empty') {
        if (next) pos++;
      } else if (next.k === '(') {
        pos++;
        arg = parseOr(opCs, positive);
        if (peek()?.k === ')') pos++;
      } else if (next.k === 'word' || next.k === 'phrase' || next.k === 'regex') {
        pos++;
        arg = leafFrom(next, opCs);
      }
      if (tok.op === 'match-case' || tok.op === 'ignore-case') return arg;
      return { t: 'op', op: tok.op, arg };
    }
    if (tok.k === 'prop') return parseProp(tok.v, cs);
    return leafFrom(tok, cs);
  };

  const parseProp = (inner: string, cs: boolean): QNode => {
    const colon = inner.indexOf(':');
    const name = (colon < 0 ? inner : inner.slice(0, colon)).trim().replace(/^"|"$/g, '');
    if (colon < 0) return { t: 'prop', name, value: null, cmp: null, isNull: false };
    const raw = inner.slice(colon + 1).trim();
    if (raw === 'null') return { t: 'prop', name, value: null, cmp: null, isNull: true };
    const cmp = /^(<=|>=|<|>|=)\s*(.+)$/.exec(raw);
    if (cmp) return { t: 'prop', name, value: null, cmp: { op: cmp[1], value: cmp[2].replace(/^"|"$/g, '') }, isNull: false };
    const sub = parseQuery(raw, cs);
    errors.push(...sub.errors);
    return { t: 'prop', name, value: sub.root, cmp: null, isNull: false };
  };

  let root: QNode | null = null;
  while (pos < toks.length) {
    // Stray ")" at the top level: skip it and keep parsing.
    const part = parseOr(caseSensitive, true);
    if (part) root = root ? { t: 'and', items: [root, part] } : part;
    if (peek()?.k === ')') pos++;
  }
  if (root) collectLeaves(root, leaves, true);
  return { root, errors, leaves };
}

function collectLeaves(n: QNode, out: Leaf[], positive: boolean): void {
  if (n.t === 'leaf') {
    if (positive) out.push(n.leaf);
  } else if (n.t === 'and' || n.t === 'or') n.items.forEach((i) => collectLeaves(i, out, positive));
  else if (n.t === 'not') collectLeaves(n.item, out, !positive);
  else if (n.t === 'op' && n.arg && n.op !== 'file' && n.op !== 'path' && n.op !== 'tag') collectLeaves(n.arg, out, positive);
}

// ------------------------------------------------------------------ evaluation

interface Range {
  from: number;
  to: number;
}

interface FileCtx {
  file: TFile;
  text: string;
  meta: FileMeta | undefined;
  lineStarts?: number[];
  blocks?: Range[];
  sections?: Range[];
  nameMatch: boolean;
}

interface Scope {
  text: string;
  from: number;
  to: number;
  /** Matches here are positions in the note (highlightable / replaceable). */
  inContent: boolean;
  /** Plain terms may also match the file name (top level only). */
  name?: string;
  ctx?: FileCtx;
}

function lineStarts(ctx: FileCtx): number[] {
  if (!ctx.lineStarts) {
    const starts = [0];
    for (let i = 0; i < ctx.text.length; i++) if (ctx.text.charCodeAt(i) === 10) starts.push(i + 1);
    ctx.lineStarts = starts;
  }
  return ctx.lineStarts;
}

function lineRange(ctx: FileCtx, line: number): Range {
  const s = lineStarts(ctx);
  const from = s[line];
  const to = line + 1 < s.length ? s[line + 1] - 1 : ctx.text.length;
  return { from, to };
}

export function lineOf(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function blocks(ctx: FileCtx): Range[] {
  if (!ctx.blocks) {
    const out: Range[] = [];
    const s = lineStarts(ctx);
    let start = -1;
    for (let i = 0; i < s.length; i++) {
      const r = lineRange(ctx, i);
      const blank = ctx.text.slice(r.from, r.to).trim() === '';
      const isListItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(ctx.text.slice(r.from, r.to));
      if (blank || isListItem) {
        if (start >= 0) out.push({ from: s[start], to: lineRange(ctx, i - 1).to });
        start = -1;
        if (isListItem) out.push(r);
        continue;
      }
      if (start < 0) start = i;
    }
    if (start >= 0) out.push({ from: s[start], to: ctx.text.length });
    ctx.blocks = out;
  }
  return ctx.blocks;
}

function sections(ctx: FileCtx): Range[] {
  if (!ctx.sections) {
    const heads = (ctx.meta?.headings ?? []).map((h) => lineRange(ctx, h.line).from);
    const out: Range[] = [];
    let prev = 0;
    for (const hpos of heads) {
      if (hpos > prev) out.push({ from: prev, to: hpos - 1 });
      prev = hpos;
    }
    out.push({ from: prev, to: ctx.text.length });
    ctx.sections = out;
  }
  return ctx.sections;
}

function findLeaf(leaf: Leaf, scope: Scope, out: Match[] | null): boolean {
  const re = leaf.re;
  if (!re) return false;
  re.lastIndex = scope.from;
  let found = false;
  for (let m; (m = re.exec(scope.text)); ) {
    if (m.index > scope.to || (m.index === scope.to && m[0].length > 0)) break;
    const end = m.index + m[0].length;
    if (end <= scope.to) {
      found = true;
      if (!out) return true;
      if (m[0].length) out.push({ from: m.index, to: end, leaf, groups: m });
    }
    if (m[0] === '') re.lastIndex++;
  }
  return found;
}

function strScope(text: string): Scope {
  return { text, from: 0, to: text.length, inContent: false };
}

function propValues(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap(propValues);
  if (v instanceof Date) return [v.toISOString().slice(0, 10)];
  if (typeof v === 'object') return [JSON.stringify(v)];
  return [String(v)];
}

function compare(a: string, op: string, b: string): boolean {
  const na = Number(a);
  const nb = Number(b);
  const numeric = a.trim() !== '' && b.trim() !== '' && !Number.isNaN(na) && !Number.isNaN(nb);
  const c = numeric ? na - nb : a.localeCompare(b);
  switch (op) {
    case '<': return c < 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '>=': return c >= 0;
    default: return numeric ? c === 0 : a.toLowerCase() === b.toLowerCase();
  }
}

const TAG_CHAR = /[\p{L}\p{N}_\/\-]/u;

function evalNode(n: QNode, scope: Scope, out: Match[] | null): boolean {
  switch (n.t) {
    case 'and': {
      const tmp: Match[] | null = out ? [] : null;
      for (const item of n.items) if (!evalNode(item, scope, tmp)) return false;
      if (out && tmp) out.push(...tmp);
      return true;
    }
    case 'or': {
      let any = false;
      for (const item of n.items) {
        const tmp: Match[] | null = out ? [] : null;
        if (evalNode(item, scope, tmp)) {
          any = true;
          if (!out) return true;
          out.push(...tmp!);
        }
      }
      return any;
    }
    case 'not':
      return !evalNode(n.item, { ...scope, name: scope.name }, null);
    case 'leaf': {
      const inContent = findLeaf(n.leaf, scope, scope.inContent ? out : null);
      if (inContent) return true;
      if (scope.name != null && findLeaf(n.leaf, strScope(scope.name), null)) {
        if (scope.ctx) scope.ctx.nameMatch = true;
        return true;
      }
      return false;
    }
    case 'prop': {
      const fm = scope.ctx?.meta?.frontmatter;
      if (!fm) return false;
      const key = Object.keys(fm).find((k) => k.toLowerCase() === n.name.toLowerCase());
      if (key == null) return false;
      const values = propValues(fm[key]);
      if (n.isNull) return values.length === 0 || values.every((v) => v === '');
      if (n.cmp) return values.some((v) => compare(v, n.cmp!.op, n.cmp!.value));
      if (!n.value) return true;
      return values.some((v) => evalNode(n.value!, strScope(v), null));
    }
    case 'op':
      return evalOp(n.op, n.arg, scope, out);
  }
}

function evalOp(op: OpName, arg: QNode | null, scope: Scope, out: Match[] | null): boolean {
  const ctx = scope.ctx;
  if (!ctx) return arg ? evalNode(arg, scope, null) : true;
  const sub = (r: Range): Scope => ({ text: ctx.text, from: Math.max(r.from, scope.from), to: Math.min(r.to, scope.to), inContent: scope.inContent, ctx });
  const within = (ranges: Range[]): boolean => {
    let any = false;
    for (const r of ranges) {
      if (r.to < scope.from || r.from > scope.to) continue;
      const tmp: Match[] | null = out ? [] : null;
      if (!arg || evalNode(arg, sub(r), tmp)) {
        any = true;
        if (!out) return true;
        if (tmp) out.push(...tmp);
      }
    }
    return any;
  };
  switch (op) {
    case 'file':
      return !arg || evalNode(arg, strScope(ctx.file.name), null);
    case 'path':
      return !arg || evalNode(arg, strScope(ctx.file.path), null);
    case 'content':
      return !arg || evalNode(arg, { text: ctx.text, from: scope.from, to: scope.to, inContent: true, ctx }, out);
    case 'tag': {
      const tags = ctx.meta?.tags ?? [];
      if (!arg) return tags.length > 0;
      const matchTag = (want: string) => tags.some((t) => {
        const tl = t.toLowerCase().slice(1);
        return tl === want || tl.startsWith(`${want}/`);
      });
      let ok: boolean;
      let want = '';
      if (arg.t === 'leaf' && arg.leaf.kind !== 'regex') {
        want = arg.leaf.source.toLowerCase().replace(/^#/, '');
        ok = matchTag(want);
      } else {
        ok = tags.some((t) => evalNode(arg, strScope(t), null));
      }
      if (ok && out && want && scope.inContent) {
        // Highlight #tag (and nested #tag/sub) in the text.
        const re = new RegExp(`#${escapeRe(want)}(?:/[\\p{L}\\p{N}_/-]*)?`, 'giu');
        re.lastIndex = scope.from;
        for (let m; (m = re.exec(ctx.text)) && m.index < scope.to; ) {
          const before = m.index > 0 ? ctx.text[m.index - 1] : ' ';
          const after = ctx.text[m.index + m[0].length] ?? ' ';
          if (/[\s,(]/.test(before) && !TAG_CHAR.test(after)) out.push({ from: m.index, to: m.index + m[0].length, leaf: { kind: 'word', source: `#${want}`, re: null }, groups: null });
        }
      }
      return ok;
    }
    case 'line': {
      const s = lineStarts(ctx);
      const first = lineOf(s, scope.from);
      const last = lineOf(s, Math.max(scope.from, scope.to - 1));
      const ranges: Range[] = [];
      for (let i = first; i <= last; i++) ranges.push(lineRange(ctx, i));
      return within(ranges);
    }
    case 'block':
      return within(blocks(ctx));
    case 'section':
      return within(sections(ctx));
    case 'task':
    case 'task-todo':
    case 'task-done': {
      const ranges: Range[] = [];
      for (const t of ctx.meta?.tasks ?? []) {
        const done = t.status !== ' ';
        if ((op === 'task-todo' && done) || (op === 'task-done' && !done)) continue;
        const r = lineRange(ctx, t.line);
        const lineText = ctx.text.slice(r.from, r.to);
        const m = /^\s*(?:[-*+]|\d+[.)])\s+\[.\]\s?/.exec(lineText);
        ranges.push({ from: r.from + (m ? m[0].length : 0), to: r.to });
      }
      if (!arg && out) {
        let any = false;
        for (const r of ranges) {
          if (r.to < scope.from || r.from > scope.to) continue;
          any = true;
          if (r.to > r.from) out.push({ from: r.from, to: r.to, leaf: { kind: 'word', source: '', re: null }, groups: null });
        }
        return any;
      }
      return within(ranges);
    }
    default:
      return arg ? evalNode(arg, scope, out) : true;
  }
}

// ------------------------------------------------------------------ running

export interface SearchHit {
  file: TFile;
  /** Lines with matches (kept for older callers such as the graph filter). */
  lines: { line: number; text: string }[];
  matches: Match[];
  nameMatch: boolean;
  /** Offset where the note body starts (matches before it are in properties). */
  bodyStart: number;
}

export interface SearchOptions {
  caseSensitive?: boolean;
  /** Hide ```query blocks from the text being searched (used by embedded queries). */
  maskQueryBlocks?: boolean;
  /** Limit to these files. */
  files?: TFile[];
}

const QUERY_FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*query\b[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm;

export function maskQueryBlocks(text: string): string {
  return text.replace(QUERY_FENCE, (m) => m.replace(/[^\n]/g, ' '));
}

export function runParsed(parsed: ParsedQuery, opts: SearchOptions = {}): SearchHit[] {
  if (!parsed.root) return [];
  const hits: SearchHit[] = [];
  const files = opts.files ?? app.vault.markdownFiles();
  for (const file of files) {
    let text = app.vault.content.get(file.path);
    if (text == null) continue;
    if (opts.maskQueryBlocks && text.includes('query')) text = maskQueryBlocks(text);
    const ctx: FileCtx = { file, text, meta: app.vault.meta.get(file.path), nameMatch: false };
    const matches: Match[] = [];
    const scope: Scope = { text, from: 0, to: text.length, inContent: true, name: file.basename, ctx };
    if (!evalNode(parsed.root, scope, matches)) continue;
    matches.sort((a, b) => a.from - b.from || b.to - a.to);
    const dedup: Match[] = [];
    let lastEnd = -1;
    for (const m of matches) {
      if (m.from < lastEnd) continue;
      dedup.push(m);
      lastEnd = m.to;
    }
    const starts = lineStarts(ctx);
    const lines: { line: number; text: string }[] = [];
    let lastLine = -1;
    for (const m of dedup) {
      const ln = lineOf(starts, m.from);
      if (ln === lastLine) continue;
      lastLine = ln;
      const r = lineRange(ctx, ln);
      lines.push({ line: ln, text: text.slice(r.from, r.to) });
    }
    hits.push({ file, lines, matches: dedup, nameMatch: ctx.nameMatch, bodyStart: ctx.meta?.bodyStart ?? 0 });
  }
  return hits;
}

/** Search all notes. Kept compatible with the original API (graph filter uses it). */
export function runSearch(query: string, caseSensitive = false): SearchHit[] {
  const parsed = parseQuery(query, caseSensitive);
  return runParsed(parsed, { caseSensitive }).sort(
    (a, b) => Number(b.nameMatch) - Number(a.nameMatch) || b.matches.length - a.matches.length || a.file.path.localeCompare(b.file.path),
  );
}

/** Expand $1, $<name>, $&, $$ in a replacement string using a regex match. */
export function expandReplacement(repl: string, m: RegExpExecArray | null, leaf: Leaf): string {
  if (leaf.kind !== 'regex' || !m) return repl;
  return repl.replace(/\$(\$|&|\d{1,2}|<[^>]+>)/g, (all, g: string) => {
    if (g === '$') return '$';
    if (g === '&') return m[0];
    if (g.startsWith('<')) return m.groups?.[g.slice(1, -1)] ?? '';
    const idx = Number(g);
    if (idx > 0 && idx < m.length) return m[idx] ?? '';
    // Two-digit references fall back to one digit + literal.
    if (g.length === 2 && Number(g[0]) < m.length) return (m[Number(g[0])] ?? '') + g[1];
    return all;
  });
}

/** Matches in `hit` that a replace should change. */
export function replaceableMatches(hit: SearchHit, includeProperties: boolean): Match[] {
  return hit.matches.filter((m) => m.leaf.re && (includeProperties || m.from >= hit.bodyStart));
}

export function applyReplacement(text: string, matches: Match[], repl: string): string {
  let out = text;
  for (const m of [...matches].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, m.from) + expandReplacement(repl, m.groups, m.leaf) + out.slice(m.to);
  }
  return out;
}
