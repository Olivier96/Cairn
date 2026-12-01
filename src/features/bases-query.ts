import YAML from 'yaml';
import { app } from '../app';
import type { TFile } from '../core/vault';
import { BaseError, compare, compile, evaluate, Node, RowCtx, toText, truthy, equals } from './bases-expr';

/** One view of a base: a table, cards or list with its own filters, columns and sorting. */
export interface ViewSpec {
  type: 'table' | 'cards' | 'list';
  name: string;
  filters: unknown;
  order: string[];
  sort: { property: string; direction: 'ASC' | 'DESC' }[];
  groupBy: { property: string; direction: 'ASC' | 'DESC' } | null;
  limit: number | null;
  image: string | null;
  summaries: Record<string, string>;
}

export interface BaseConfig {
  filters: unknown;
  formulas: Record<string, string>;
  properties: Record<string, { displayName?: string }>;
  summaries: Record<string, string>;
  views: ViewSpec[];
}

export interface Column {
  key: string;
  label: string;
  node: Node;
  /** Frontmatter key when the column shows a plain note property (editable). */
  noteKey: string | null;
}

export interface Row {
  file: TFile;
  values: unknown[];
}

export interface Group {
  label: string;
  value: unknown;
  rows: Row[];
}

export interface QueryResult {
  columns: Column[];
  rows: Row[];
  groups: Group[] | null;
  total: number;
  summaries: (string | null)[] | null;
}

type Raw = Record<string, any>;

function asList(v: unknown): unknown[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function normalizeDirection(v: unknown): 'ASC' | 'DESC' {
  return /^desc/i.test(String(v ?? '')) ? 'DESC' : 'ASC';
}

function normalizeSort(v: unknown): ViewSpec['sort'] {
  return asList(v)
    .map((s) => {
      if (typeof s === 'string') {
        const [prop, dir] = s.trim().split(/\s+/);
        return { property: prop, direction: normalizeDirection(dir) };
      }
      if (s && typeof s === 'object') {
        const o = s as Raw;
        const property = o.property ?? o.column ?? o.field ?? o.key;
        if (typeof property !== 'string') return null;
        return { property, direction: normalizeDirection(o.direction ?? o.order ?? o.dir) };
      }
      return null;
    })
    .filter(Boolean) as ViewSpec['sort'];
}

/** Read a .base file (or ```base block). Lenient about older and newer shapes. */
export function parseBase(text: string): BaseConfig {
  let raw: unknown;
  try {
    raw = YAML.parse(text || '{}', { logLevel: 'silent' }) ?? {};
  } catch (e) {
    throw new BaseError(`This base isn't valid YAML: ${(e as Error).message.split('\n')[0]}`);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new BaseError('A base must be a YAML mapping with "filters", "formulas" and "views".');
  const r = raw as Raw;
  const formulas: Record<string, string> = {};
  for (const [k, v] of Object.entries((r.formulas as Raw) ?? {})) formulas[k] = typeof v === 'string' ? v : JSON.stringify(v);
  const properties: BaseConfig['properties'] = {};
  for (const [k, v] of Object.entries((r.properties as Raw) ?? {})) properties[k] = v && typeof v === 'object' ? (v as { displayName?: string }) : {};
  const views = asList(r.views)
    .filter((v) => v && typeof v === 'object')
    .map((v, i) => {
      const o = v as Raw;
      const type = String(o.type ?? 'table').toLowerCase();
      const t: ViewSpec['type'] = type === 'cards' || type === 'card' || type === 'gallery' ? 'cards' : type === 'list' ? 'list' : 'table';
      const order = asList(o.order ?? o.columns ?? o.properties).map((c) => (typeof c === 'string' ? c : (c as Raw)?.property)).filter((c): c is string => typeof c === 'string');
      let groupBy: ViewSpec['groupBy'] = null;
      if (typeof o.groupBy === 'string') groupBy = { property: o.groupBy, direction: 'ASC' };
      else if (o.groupBy && typeof o.groupBy === 'object') {
        const g = o.groupBy as Raw;
        if (typeof (g.property ?? g.field) === 'string') groupBy = { property: g.property ?? g.field, direction: normalizeDirection(g.direction) };
      }
      return {
        type: t,
        name: String(o.name ?? `${t[0].toUpperCase()}${t.slice(1)} ${i + 1}`),
        filters: o.filters ?? null,
        order,
        sort: normalizeSort(o.sort),
        groupBy,
        limit: typeof o.limit === 'number' && o.limit > 0 ? o.limit : null,
        image: typeof (o.image ?? o.cover) === 'string' ? (o.image ?? o.cover) : null,
        summaries: (o.summaries && typeof o.summaries === 'object' ? o.summaries : {}) as Record<string, string>,
      } satisfies ViewSpec;
    });
  if (!views.length) views.push({ type: 'table', name: 'Table', filters: null, order: [], sort: [], groupBy: null, limit: null, image: null, summaries: {} });
  return {
    filters: r.filters ?? null,
    formulas,
    properties,
    summaries: (r.summaries && typeof r.summaries === 'object' ? r.summaries : {}) as Record<string, string>,
    views,
  };
}

/** "status" → "note.status"; "file.name", "formula.x", "this.y" stay as they are. */
export function normalizeKey(key: string): string {
  const k = key.trim();
  if (/^(file|formula|note|this)\./.test(k)) return k;
  return `note.${k}`;
}

const FILE_LABELS: Record<string, string> = {
  'file.name': 'Name',
  'file.basename': 'Name',
  'file.path': 'Path',
  'file.folder': 'Folder',
  'file.ext': 'Extension',
  'file.size': 'Size',
  'file.mtime': 'Modified',
  'file.ctime': 'Created',
  'file.tags': 'Tags',
  'file.links': 'Links',
  'file.backlinks': 'Backlinks',
};

export function columnLabel(config: BaseConfig, key: string): string {
  const nk = normalizeKey(key);
  const bare = nk.replace(/^note\./, '');
  const custom = config.properties[key]?.displayName ?? config.properties[nk]?.displayName ?? config.properties[bare]?.displayName;
  if (custom) return String(custom);
  if (FILE_LABELS[nk]) return FILE_LABELS[nk];
  return nk.replace(/^(note|formula|file|this)\./, '');
}

function columnNode(key: string): Node {
  const nk = normalizeKey(key);
  const m = /^(note|formula|file|this)\.(.+)$/.exec(nk)!;
  // Property names can contain spaces or dashes, so build the access directly.
  return { t: 'idx', obj: { t: 'id', name: m[1] }, index: { t: 'lit', v: m[2] } };
}

function filterPasses(spec: unknown, ctx: RowCtx): boolean {
  if (spec == null || spec === '') return true;
  if (typeof spec === 'string') return truthy(evaluate(compile(spec), ctx));
  if (typeof spec === 'boolean') return spec;
  if (Array.isArray(spec)) return spec.every((s) => filterPasses(s, ctx));
  if (typeof spec === 'object') {
    const o = spec as Raw;
    if ('and' in o) return asList(o.and).every((s) => filterPasses(s, ctx));
    if ('or' in o) {
      const list = asList(o.or);
      return list.length === 0 || list.some((s) => filterPasses(s, ctx));
    }
    if ('not' in o) return !asList(o.not).some((s) => filterPasses(s, ctx));
  }
  throw new BaseError(`Unrecognised filter: ${JSON.stringify(spec)}`);
}

function summarize(kind: string, values: unknown[]): string | null {
  const k = kind.toLowerCase();
  const filled = values.filter((v) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
  const nums = filled.map((v) => (typeof v === 'number' ? v : Number(v))).filter((n) => !Number.isNaN(n));
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  switch (k) {
    case 'count':
      return String(values.length);
    case 'empty':
      return String(values.length - filled.length);
    case 'filled':
      return String(filled.length);
    case 'unique': {
      const u: unknown[] = [];
      for (const v of filled) if (!u.some((x) => equals(x, v))) u.push(v);
      return String(u.length);
    }
    case 'sum':
      return nums.length ? fmt(nums.reduce((a, b) => a + b, 0)) : null;
    case 'average':
    case 'avg':
    case 'mean':
      return nums.length ? fmt(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
    case 'min':
    case 'earliest':
      return filled.length ? toText([...filled].sort(compare)[0]) : null;
    case 'max':
    case 'latest':
      return filled.length ? toText([...filled].sort(compare)[filled.length - 1]) : null;
    case 'range':
      return nums.length ? fmt(Math.max(...nums) - Math.min(...nums)) : null;
    default:
      return null;
  }
}

export interface QueryOptions {
  thisFile: TFile | null;
  /** Temporary sort chosen by clicking a column header. */
  sortOverride?: { property: string; direction: 'ASC' | 'DESC' } | null;
}

/** Run one view of a base over every file in the vault. */
export function runQuery(config: BaseConfig, view: ViewSpec, opts: QueryOptions): QueryResult {
  const keys = view.order.length ? view.order : defaultColumns();
  const columns: Column[] = keys.map((key) => {
    const nk = normalizeKey(key);
    return { key: nk, label: columnLabel(config, key), node: columnNode(key), noteKey: nk.startsWith('note.') ? nk.slice(5) : null };
  });
  const sort = opts.sortOverride ? [opts.sortOverride] : view.sort;
  const sortNodes = sort.map((s) => ({ node: columnNode(s.property), dir: s.direction === 'DESC' ? -1 : 1 }));
  const groupNode = view.groupBy ? columnNode(view.groupBy.property) : null;

  const rows: (Row & { sortVals: unknown[]; group: unknown })[] = [];
  for (const file of app.vault.allFiles()) {
    const ctx: RowCtx = { file, thisFile: opts.thisFile, formulas: config.formulas, cache: new Map(), evaluating: new Set() };
    if (!filterPasses(config.filters, ctx) || !filterPasses(view.filters, ctx)) continue;
    rows.push({
      file,
      values: columns.map((c) => evaluate(c.node, ctx)),
      sortVals: sortNodes.map((s) => evaluate(s.node, ctx)),
      group: groupNode ? evaluate(groupNode, ctx) : null,
    });
  }
  rows.sort((a, b) => {
    for (let i = 0; i < sortNodes.length; i++) {
      const c = compare(a.sortVals[i], b.sortVals[i]);
      if (c) return a.sortVals[i] == null || b.sortVals[i] == null ? c : c * sortNodes[i].dir;
    }
    return a.file.path.localeCompare(b.file.path);
  });
  const total = rows.length;
  const limited = view.limit ? rows.slice(0, view.limit) : rows;
  const plain: Row[] = limited.map(({ file, values }) => ({ file, values }));

  let groups: Group[] | null = null;
  if (groupNode) {
    const map: { value: unknown; rows: Row[] }[] = [];
    limited.forEach((r, i) => {
      let g = map.find((x) => equals(x.value, r.group));
      if (!g) map.push((g = { value: r.group, rows: [] }));
      g.rows.push(plain[i]);
    });
    const dir = view.groupBy!.direction === 'DESC' ? -1 : 1;
    map.sort((a, b) => (a.value == null ? 1 : b.value == null ? -1 : compare(a.value, b.value) * dir));
    groups = map.map((g) => ({ value: g.value, label: g.value == null || g.value === '' ? 'None' : toText(g.value), rows: g.rows }));
  }

  const kinds = { ...config.summaries, ...view.summaries };
  const hasSummaries = Object.keys(kinds).length > 0;
  const summaries = hasSummaries
    ? columns.map((c, i) => {
        const kind = kinds[c.key] ?? kinds[c.key.replace(/^note\./, '')];
        return kind ? summarize(String(kind), plain.map((r) => r.values[i])) : null;
      })
    : null;

  return { columns, rows: plain, groups, total, summaries };

  function defaultColumns(): string[] {
    return ['file.name'];
  }
}

/** Default content for a new base. */
export const NEW_BASE = `filters:
  and:
    - file.ext == "md"
views:
  - type: table
    name: Table
    order:
      - file.name
      - file.folder
      - file.mtime
    sort:
      - property: file.mtime
        direction: DESC
`;
