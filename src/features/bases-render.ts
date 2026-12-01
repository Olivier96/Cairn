import YAML from 'yaml';
import { app } from '../app';
import type { TFile } from '../core/vault';
import { IMAGE_EXTS } from '../core/vault';
import { splitFrontmatter, isExternalUrl } from '../core/parse';
import { h, icon, clear } from '../ui/dom';
import { notice } from '../ui/modal';
import { BaseError, FileVal, LinkVal, NoteVal, formatDate, toText } from './bases-expr';
import { BaseConfig, Column, QueryResult, Row, ViewSpec, parseBase, runQuery } from './bases-query';

export interface MountOptions {
  /** The note that embeds the base (for `this`), or null for a standalone .base file. */
  thisPath: string | null;
  /** Initially selected view (by name). */
  viewName?: string | null;
  compact: boolean;
  /** Allow editing note properties from table cells. */
  editable: boolean;
  onViewChange?: (name: string) => void;
  /** Extra toolbar buttons (used by the .base file view). */
  toolbarExtras?: (bar: HTMLElement, current: ViewSpec, config: BaseConfig) => void;
}

const VIEW_ICONS: Record<ViewSpec['type'], string> = { table: 'Rows3', cards: 'LayoutDashboard', list: 'List' };

/** Renders a base into `el` and keeps it up to date. Returns a handle to refresh or change it. */
export class BaseRenderer {
  config: BaseConfig | null = null;
  error: string | null = null;
  current = 0;
  sortOverride: { property: string; direction: 'ASC' | 'DESC' } | null = null;
  private unsub: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly el: HTMLElement, private text: string, private opts: MountOptions) {
    el.classList.add('bases-container');
    if (opts.compact) el.classList.add('is-compact');
    this.setText(text);
    this.unsub = app.vault.on('changed', () => this.scheduleRefresh());
  }

  setText(text: string): void {
    this.text = text;
    try {
      this.config = parseBase(text);
      this.error = null;
      if (this.opts.viewName) {
        const want = this.opts.viewName.toLowerCase();
        const i = this.config.views.findIndex((v) => v.name.toLowerCase() === want);
        if (i >= 0) this.current = i;
      }
      this.current = Math.min(this.current, this.config.views.length - 1);
    } catch (e) {
      this.config = null;
      this.error = (e as Error).message;
    }
    this.render();
  }

  get view(): ViewSpec | null {
    return this.config?.views[this.current] ?? null;
  }

  private scheduleRefresh(): void {
    if (!this.el.isConnected) {
      // Detached embeds stop listening once they're gone for good.
      if (this.timer == null) {
        this.timer = setTimeout(() => {
          this.timer = null;
          if (!this.el.isConnected) this.destroy();
        }, 5000);
      }
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.render();
    }, 350);
  }

  destroy(): void {
    this.unsub?.();
    this.unsub = null;
    if (this.timer) clearTimeout(this.timer);
  }

  selectView(i: number): void {
    this.current = i;
    this.sortOverride = null;
    this.render();
    if (this.view) this.opts.onViewChange?.(this.view.name);
  }

  render(): void {
    const scroll = this.el.querySelector('.bases-body')?.scrollTop ?? 0;
    clear(this.el);
    if (!this.config || !this.view) {
      this.el.appendChild(h('div', { class: 'bases-error' }, icon('TriangleAlert', 15), h('span', null, this.error ?? 'Empty base')));
      return;
    }
    const view = this.view;
    let result: QueryResult | null = null;
    let err: string | null = null;
    try {
      const thisFile = this.opts.thisPath ? app.vault.getFile(this.opts.thisPath) ?? null : null;
      result = runQuery(this.config, view, { thisFile, sortOverride: this.sortOverride });
    } catch (e) {
      err = e instanceof BaseError ? e.message : `Error: ${(e as Error).message}`;
    }
    const bar = h('div', { class: 'bases-toolbar' });
    const tabs = h('div', { class: 'bases-tabs' });
    if (this.config.views.length > 1 || !this.opts.compact) {
      this.config.views.forEach((v, i) => {
        tabs.appendChild(h('button', { class: `bases-tab${i === this.current ? ' is-active' : ''}`, title: `${v.type} view`, onclick: () => this.selectView(i) }, icon(VIEW_ICONS[v.type], 14), h('span', null, v.name)));
      });
    }
    bar.append(tabs, h('div', { class: 'bases-spacer' }));
    if (result) bar.appendChild(h('span', { class: 'bases-count' }, result.total === 1 ? '1 result' : `${result.total} results`));
    this.opts.toolbarExtras?.(bar, view, this.config);
    const body = h('div', { class: `bases-body bases-${view.type}` });
    this.el.append(bar, body);
    if (err || !result) {
      body.appendChild(h('div', { class: 'bases-error' }, icon('TriangleAlert', 15), h('span', null, err ?? 'Unknown error')));
      return;
    }
    if (!result.rows.length) body.appendChild(h('div', { class: 'bases-empty' }, 'No files match the filters of this view.'));
    else if (view.type === 'cards') this.renderCards(body, result, view);
    else if (view.type === 'list') this.renderList(body, result);
    else this.renderTable(body, result);
    body.scrollTop = scroll;
  }

  // ---------------------------------------------------------------- table

  private renderTable(body: HTMLElement, result: QueryResult): void {
    const table = h('table', { class: 'bases-table' });
    const head = h('tr');
    const active = this.sortOverride ?? this.view!.sort[0] ?? null;
    result.columns.forEach((c) => {
      const sorted = active && normalize(active.property) === c.key ? active.direction : null;
      const th = h('th', { title: `Sort by ${c.label}` }, h('span', null, c.label), sorted ? h('span', { class: 'bases-sort' }, sorted === 'ASC' ? '▲' : '▼') : null);
      th.addEventListener('click', () => {
        const dir = sorted === 'ASC' ? 'DESC' : 'ASC';
        this.sortOverride = { property: c.key, direction: dir };
        this.render();
      });
      head.appendChild(th);
    });
    table.appendChild(h('thead', null, head));
    const tbody = h('tbody');
    const addRows = (rows: Row[]) => {
      for (const r of rows) {
        const tr = h('tr', { dataset: { path: r.file.path } });
        r.values.forEach((v, i) => tr.appendChild(this.cell(r, result.columns[i], v)));
        tbody.appendChild(tr);
      }
    };
    if (result.groups) {
      for (const g of result.groups) {
        tbody.appendChild(h('tr', { class: 'bases-group-row' }, h('td', { colspan: String(result.columns.length) }, h('span', { class: 'bases-group-label' }, g.label), h('span', { class: 'bases-group-count' }, String(g.rows.length)))));
        addRows(g.rows);
      }
    } else addRows(result.rows);
    table.appendChild(tbody);
    if (result.summaries) {
      table.appendChild(h('tfoot', null, h('tr', null, ...result.summaries.map((s) => h('td', { class: 'bases-summary' }, s ?? '')))));
    }
    body.appendChild(h('div', { class: 'bases-table-wrap' }, table));
  }

  private cell(row: Row, col: Column, value: unknown): HTMLElement {
    const td = h('td', { dataset: { key: col.key } });
    if (col.key === 'file.name' || col.key === 'file.basename') {
      td.appendChild(fileLink(row.file));
      return td;
    }
    td.appendChild(renderValue(value, col.key));
    if (this.opts.editable && col.noteKey && row.file.ext === 'md') {
      td.classList.add('is-editable');
      if (typeof value === 'boolean') {
        const box = td.querySelector('input');
        box?.removeAttribute('disabled');
        box?.addEventListener('change', () => void setProperty(row.file, col.noteKey!, (box as HTMLInputElement).checked));
      } else {
        td.title = 'Double-click to edit';
        td.addEventListener('dblclick', () => this.editCell(td, row.file, col.noteKey!));
      }
    }
    return td;
  }

  private editCell(td: HTMLElement, file: TFile, key: string): void {
    const fm = (app.vault.meta.get(file.path)?.frontmatter ?? {}) as Record<string, unknown>;
    const raw = fm[key];
    const input = h('input', { class: 'bases-cell-input', type: 'text', value: raw == null ? '' : Array.isArray(raw) ? raw.join(', ') : String(raw) });
    clear(td).appendChild(input);
    input.focus();
    input.select();
    let done = false;
    const commit = async (save: boolean) => {
      if (done) return;
      done = true;
      if (save) await setProperty(file, key, coerceInput(input.value, raw));
      this.render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void commit(true);
      } else if (e.key === 'Escape') void commit(false);
    });
    input.addEventListener('blur', () => void commit(true));
  }

  // ---------------------------------------------------------------- cards & list

  private renderCards(body: HTMLElement, result: QueryResult, view: ViewSpec): void {
    const grid = h('div', { class: 'bases-cards' });
    const imageKey = view.image ? view.image.replace(/^note\./, '') : null;
    const rows = result.groups ? result.groups.flatMap((g) => g.rows) : result.rows;
    for (const r of rows) {
      const card = h('div', { class: 'bases-card', dataset: { path: r.file.path } });
      const cover = h('div', { class: 'bases-card-cover' });
      if (imageKey) void fillCover(cover, r.file, imageKey);
      else if (IMAGE_EXTS.has(r.file.ext)) void fillCoverFile(cover, r.file);
      else cover.classList.add('is-empty');
      card.append(cover, h('div', { class: 'bases-card-title' }, fileLink(r.file)));
      const props = h('div', { class: 'bases-card-props' });
      r.values.forEach((v, i) => {
        const c = result.columns[i];
        if (c.key === 'file.name' || c.key === 'file.basename' || v == null || v === '' || (Array.isArray(v) && !v.length)) return;
        props.appendChild(h('div', { class: 'bases-card-prop' }, h('span', { class: 'bases-card-label' }, c.label), renderValue(v, c.key)));
      });
      card.appendChild(props);
      grid.appendChild(card);
    }
    body.appendChild(grid);
  }

  private renderList(body: HTMLElement, result: QueryResult): void {
    const add = (rows: Row[], into: HTMLElement) => {
      const ul = h('ul', { class: 'bases-list' });
      for (const r of rows) {
        const li = h('li', { dataset: { path: r.file.path } }, fileLink(r.file));
        r.values.forEach((v, i) => {
          const c = result.columns[i];
          if (c.key === 'file.name' || c.key === 'file.basename' || v == null || v === '' || (Array.isArray(v) && !v.length)) return;
          li.appendChild(h('span', { class: 'bases-list-prop', title: c.label }, renderValue(v, c.key)));
        });
        ul.appendChild(li);
      }
      into.appendChild(ul);
    };
    if (result.groups) {
      for (const g of result.groups) {
        body.appendChild(h('div', { class: 'bases-list-group' }, g.label, h('span', { class: 'bases-group-count' }, String(g.rows.length))));
        add(g.rows, body);
      }
    } else add(result.rows, body);
  }
}

function normalize(key: string): string {
  return /^(file|formula|note|this)\./.test(key) ? key : `note.${key}`;
}

function fileLink(file: TFile): HTMLElement {
  return h('a', { class: 'internal-link bases-file-link', 'data-href': file.path, href: '#', title: file.path }, file.ext === 'md' ? file.basename : file.name);
}

/** Show a value the way Obsidian does: links as links, lists as chips, dates as dates. */
export function renderValue(v: unknown, key = ''): Node {
  if (v == null || v === '') return document.createTextNode('');
  if (v instanceof FileVal || v instanceof NoteVal) return fileLink(v.file);
  if (v instanceof LinkVal) {
    const f = v.file;
    return h('a', { class: `internal-link${f ? '' : ' is-unresolved'}`, 'data-href': v.link, href: '#' }, v.display ?? (f ? (f.ext === 'md' ? f.basename : f.name) : v.link));
  }
  if (v instanceof Date) return document.createTextNode(formatDate(v));
  if (typeof v === 'boolean') {
    const box = h('input', { type: 'checkbox', class: 'task-checkbox', disabled: true });
    box.checked = v;
    return box;
  }
  if (Array.isArray(v)) {
    const wrap = h('span', { class: 'bases-chips' });
    const isTags = /tags?$/.test(key);
    for (const x of v) {
      if (isTags && typeof x === 'string') {
        const t = x.startsWith('#') ? x : `#${x}`;
        wrap.appendChild(h('a', { class: 'tag', 'data-tag': t, href: '#' }, t));
      } else wrap.appendChild(h('span', { class: 'bases-chip' }, renderValue(x, key)));
    }
    return wrap;
  }
  if (typeof v === 'number') return document.createTextNode(Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000));
  if (typeof v === 'object') return document.createTextNode(JSON.stringify(v));
  return document.createTextNode(toText(v));
}

async function fillCover(el: HTMLElement, file: TFile, key: string): Promise<void> {
  const fm = (app.vault.meta.get(file.path)?.frontmatter ?? {}) as Record<string, unknown>;
  let v = fm[key];
  if (Array.isArray(v)) v = v[0];
  if (typeof v !== 'string' || !v.trim()) {
    el.classList.add('is-empty');
    return;
  }
  const text = v.trim().replace(/^!?\[\[|\]\]$/g, '').split('|')[0];
  if (isExternalUrl(text)) {
    // Remote images are never loaded (Cairn is offline).
    el.classList.add('is-empty');
    el.title = 'Remote images are not loaded';
    return;
  }
  const target = app.vault.resolveLink(text, file.path);
  if (!target) {
    el.classList.add('is-empty');
    return;
  }
  await fillCoverFile(el, target);
}

async function fillCoverFile(el: HTMLElement, file: TFile): Promise<void> {
  const url = await app.vault.resourceUrl(file.path);
  if (url) el.appendChild(h('img', { src: url, alt: '', loading: 'lazy' }));
  else el.classList.add('is-empty');
}

function coerceInput(text: string, previous: unknown): unknown {
  const t = text.trim();
  if (Array.isArray(previous)) return t ? t.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (t === '') return null;
  if (typeof previous === 'number' || (previous == null && /^-?\d+(\.\d+)?$/.test(t))) {
    const n = Number(t);
    if (!Number.isNaN(n)) return n;
  }
  if (t === 'true' || t === 'false') return t === 'true';
  return t;
}

/** Change one frontmatter property of a note, keeping the rest of the YAML as written. */
export async function setProperty(file: TFile, key: string, value: unknown): Promise<void> {
  try {
    const text = await app.vault.read(file.path);
    const fm = splitFrontmatter(text);
    const doc = YAML.parseDocument(fm.yaml ?? '');
    if (value == null || (Array.isArray(value) && !value.length)) doc.delete(key);
    else doc.set(key, value);
    let yaml = doc.toString().replace(/\n$/, '');
    if (yaml === '{}') yaml = '';
    const body = text.slice(fm.end);
    const next = yaml ? `---\n${yaml}\n---\n${body}` : body;
    await app.vault.write(file.path, next, 'bases');
  } catch (e) {
    notice(`Couldn't update ${file.basename}: ${(e as Error).message}`);
  }
}
