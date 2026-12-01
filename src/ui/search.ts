import { app } from '../app';
import { debounce } from '../core/events';
import { h, icon, clear, isMod } from './dom';
import { showMenu, MenuEntry } from './menu';
import { confirm, notice } from './modal';
import { Panel } from './sidebar';
import { registerCodeBlock } from '../core/extensions';
import {
  Match, SearchHit, applyReplacement, lineOf, parseQuery, replaceableMatches, runParsed,
} from './search-engine';
import './search.css';

export { parseQuery, runSearch } from './search-engine';
export type { SearchHit } from './search-engine';

type Sort = 'relevance' | 'name-asc' | 'name-desc' | 'mtime-new' | 'mtime-old';

const SORT_LABELS: Record<Sort, string> = {
  relevance: 'Relevance',
  'name-asc': 'File name (A to Z)',
  'name-desc': 'File name (Z to A)',
  'mtime-new': 'Modified time (new to old)',
  'mtime-old': 'Modified time (old to new)',
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortHits(hits: SearchHit[], sort: Sort): SearchHit[] {
  const out = [...hits];
  switch (sort) {
    case 'name-asc': return out.sort((a, b) => collator.compare(a.file.basename, b.file.basename));
    case 'name-desc': return out.sort((a, b) => collator.compare(b.file.basename, a.file.basename));
    case 'mtime-new': return out.sort((a, b) => b.file.mtime - a.file.mtime);
    case 'mtime-old': return out.sort((a, b) => a.file.mtime - b.file.mtime);
    default: return out.sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch) || b.matches.length - a.matches.length || a.file.path.localeCompare(b.file.path));
  }
}

function lineStartsOf(text: string): number[] {
  const s = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) s.push(i + 1);
  return s;
}

/** Group a file's matches by line, for display. */
export function matchLines(hit: SearchHit): { line: number; from: number; text: string; ranges: [number, number][] }[] {
  const text = app.vault.content.get(hit.file.path) ?? '';
  const starts = lineStartsOf(text);
  const byLine = new Map<number, [number, number][]>();
  for (const m of hit.matches) {
    const ln = lineOf(starts, m.from);
    const lineEnd = ln + 1 < starts.length ? starts[ln + 1] - 1 : text.length;
    const list = byLine.get(ln) ?? [];
    list.push([m.from - starts[ln], Math.min(m.to, lineEnd) - starts[ln]]);
    byLine.set(ln, list);
  }
  return [...byLine.entries()].map(([line, ranges]) => {
    const from = starts[line];
    const to = line + 1 < starts.length ? starts[line + 1] - 1 : text.length;
    return { line, from, text: text.slice(from, to), ranges };
  });
}

/** A line snippet with its matches marked, trimmed around the first match. */
export function snippet(text: string, ranges: [number, number][], width = 220): DocumentFragment {
  const frag = document.createDocumentFragment();
  let start = 0;
  if (text.length > width && ranges.length) start = Math.max(0, Math.min(ranges[0][0] - 50, text.length - width));
  const end = Math.min(text.length, start + width);
  if (start > 0) frag.append('…');
  let pos = start;
  for (const [a0, b0] of ranges) {
    const a = Math.max(a0, start);
    const b = Math.min(b0, end);
    if (b <= a || a < pos) continue;
    frag.append(text.slice(pos, a), h('mark', { class: 'search-match' }, text.slice(a, b)));
    pos = b;
  }
  frag.append(text.slice(pos, end));
  if (end < text.length) frag.append('…');
  return frag;
}

/** Save any unsaved editor changes first, so replacements work on current text. */
export async function flushEditors(): Promise<void> {
  await Promise.all(app.workspace.allLeaves().map((l) => (l.view as { flush?: () => Promise<void> }).flush?.()));
}

export class SearchPanel implements Panel {
  id = 'search';
  title = 'Search';
  icon = 'Search';
  el: HTMLElement;
  input: HTMLInputElement;
  replaceInput: HTMLInputElement;
  replaceBar: HTMLElement;
  results: HTMLElement;
  summary: HTMLElement;
  caseSensitive = false;
  includeProperties = false;
  sort: Sort = 'relevance';
  private collapsed = new Set<string>();
  private expanded = new Set<string>();
  private allCollapsed = false;
  private hits: SearchHit[] = [];
  private caseBtn: HTMLElement;
  private replaceBtn: HTMLElement;
  private run = debounce(() => this.render(), 180);

  constructor() {
    this.input = h('input', { type: 'search', class: 'search-input', placeholder: 'Search… try tag:#x path:folder "phrase" /regex/ OR -exclude', spellcheck: false });
    this.input.addEventListener('input', () => this.run());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.run.flush();
    });
    this.replaceInput = h('input', { type: 'text', class: 'search-input', placeholder: 'Replace with… ($1 for regex groups)', spellcheck: false });
    this.replaceInput.addEventListener('input', () => this.updateReplaceButtons());
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void this.replaceAll();
    });
    const propsToggle = h('label', { class: 'search-replace-option', title: 'Also replace matches inside the properties (frontmatter) at the top of notes' },
      h('input', { type: 'checkbox', onchange: (e: Event) => { this.includeProperties = (e.target as HTMLInputElement).checked; this.updateReplaceButtons(); } }), 'Include properties');
    this.replaceBar = h('div', { class: 'search-replace', hidden: true },
      h('div', { class: 'search-box' }, icon('Pencil', 14), this.replaceInput),
      h('div', { class: 'search-replace-row' }, propsToggle, h('button', { class: 'btn btn-small search-replace-all', onclick: () => void this.replaceAll() }, 'Replace all')));
    this.caseBtn = h('button', { class: 'clickable-icon', title: 'Match case', onclick: () => { this.caseSensitive = !this.caseSensitive; this.caseBtn.classList.toggle('is-active', this.caseSensitive); this.render(); } }, icon('Type', 16));
    this.replaceBtn = h('button', { class: 'clickable-icon', title: 'Find and replace', onclick: () => this.toggleReplace() }, icon('RefreshCw', 16));
    const header = h('div', { class: 'panel-header' },
      this.caseBtn,
      this.replaceBtn,
      h('button', { class: 'clickable-icon', title: 'Sort results', onclick: (e: MouseEvent) => this.sortMenu(e) }, icon('ArrowUpDown', 16)),
      h('button', { class: 'clickable-icon', title: 'Collapse / expand all results', onclick: () => { this.allCollapsed = !this.allCollapsed; this.collapsed.clear(); this.renderResults(); } }, icon('ListTree', 16)),
      h('button', { class: 'clickable-icon', title: 'Search syntax', onclick: (e: MouseEvent) => this.helpMenu(e) }, icon('CircleHelp', 16)));
    this.summary = h('div', { class: 'search-summary' });
    this.results = h('div', { class: 'search-results' });
    this.el = h('div', null, header, h('div', { class: 'search-box' }, icon('Search', 14), this.input), this.replaceBar, this.summary, this.results);
    app.workspace.on('search', (q: string) => {
      app.layout.left.show('search');
      this.input.value = q;
      this.render();
    });
    app.vault.on('changed', () => {
      if (this.input.value && app.layout.left.isVisible(this)) this.run();
    });
  }

  onShow(): void {
    setTimeout(() => this.input.focus());
  }

  private toggleReplace(force?: boolean): void {
    const show = force ?? this.replaceBar.hidden;
    this.replaceBar.hidden = !show;
    this.replaceBtn.classList.toggle('is-active', show);
    this.renderResults();
    if (show) setTimeout(() => this.replaceInput.focus());
  }

  private sortMenu(e: MouseEvent): void {
    showMenu(e, (Object.keys(SORT_LABELS) as Sort[]).map((s): MenuEntry => ({ title: SORT_LABELS[s], checked: this.sort === s, onClick: () => { this.sort = s; this.renderResults(); } })));
  }

  private helpMenu(e: MouseEvent): void {
    const ex: [string, string][] = [
      ['word other', 'both words, anywhere in the note'],
      ['"exact phrase"', 'the phrase as written'],
      ['a OR b', 'either term'],
      ['-word', 'exclude notes containing it'],
      ['(a OR b) c', 'group terms'],
      ['/\\d{4}-\\d{2}/', 'regular expression'],
      ['file: path: content:', 'search name, path or text only'],
      ['tag:#project', 'notes with a tag (and nested tags)'],
      ['line:(a b)', 'both on the same line'],
      ['block:( ) section:( )', 'same paragraph / heading section'],
      ['task-todo:call', 'unchecked tasks containing "call"'],
      ['[status:active]', 'property value; [due:<2026-12-31]'],
      ['match-case:Word', 'case-sensitive term'],
    ];
    showMenu(e, ex.map(([q, d]) => ({ title: `${q}  —  ${d}`, onClick: () => { this.input.value = `${this.input.value} ${q.split(/\s+—|\s{2}/)[0].split(' ')[0]}`.trim(); this.input.focus(); this.render(); } })));
  }

  render(): void {
    const q = this.input.value.trim();
    this.summary.classList.remove('is-error');
    if (!q) {
      this.hits = [];
      this.summary.textContent = '';
      clear(this.results);
      return;
    }
    const parsed = parseQuery(q, this.caseSensitive);
    if (parsed.errors.length) {
      this.hits = [];
      this.summary.textContent = parsed.errors[0];
      this.summary.classList.add('is-error');
      clear(this.results);
      return;
    }
    this.hits = runParsed(parsed, { caseSensitive: this.caseSensitive });
    this.renderResults();
  }

  private renderResults(): void {
    clear(this.results);
    if (!this.input.value.trim() || this.summary.classList.contains('is-error')) return;
    const hits = sortHits(this.hits, this.sort);
    const total = hits.reduce((n, h2) => n + h2.matches.length, 0);
    this.summary.textContent = `${hits.length} ${hits.length === 1 ? 'file' : 'files'}${total ? ` · ${total} ${total === 1 ? 'match' : 'matches'}` : ''}`;
    const replacing = !this.replaceBar.hidden;
    for (const hit of hits.slice(0, 500)) {
      const path = hit.file.path;
      const isCollapsed = this.collapsed.has(path) !== this.allCollapsed;
      const lines = matchLines(hit);
      const linesEl = h('div', { class: 'search-result-lines', hidden: isCollapsed });
      const showAll = this.expanded.has(path);
      for (const l of showAll ? lines : lines.slice(0, 6)) {
        linesEl.appendChild(h('div', { class: 'search-result-line', dataset: { line: String(l.line) }, onclick: (e: MouseEvent) => void app.workspace.openFile(path, { line: l.line, newTab: isMod(e) }) }, snippet(l.text, l.ranges)));
      }
      if (!showAll && lines.length > 6) {
        linesEl.appendChild(h('div', { class: 'search-result-more', onclick: () => { this.expanded.add(path); this.renderResults(); } }, `Show ${lines.length - 6} more`));
      }
      const chevron = h('span', { class: `nav-chevron${isCollapsed ? ' is-collapsed' : ''}` }, icon('ChevronDown', 13));
      chevron.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.collapsed.has(path)) this.collapsed.delete(path);
        else this.collapsed.add(path);
        this.renderResults();
      });
      const replaceable = replacing ? replaceableMatches(hit, this.includeProperties).length : 0;
      const title = h('div', { class: 'search-result-title', title: path, onclick: (e: MouseEvent) => void app.workspace.openFile(path, { newTab: isMod(e) }) },
        chevron,
        h('span', { class: 'search-result-name' }, hit.file.basename),
        hit.file.parent ? h('span', { class: 'search-result-folder' }, hit.file.parent) : null,
        h('span', { class: 'search-result-count' }, String(hit.matches.length || '')),
        replacing && replaceable
          ? h('button', { class: 'btn btn-small search-replace-file', title: `Replace ${replaceable} in this file`, onclick: (e: MouseEvent) => { e.stopPropagation(); void this.replaceIn([hit]); } }, 'Replace')
          : null);
      this.results.appendChild(h('div', { class: 'search-result', dataset: { path } }, title, linesEl));
    }
    if (hits.length > 500) this.results.appendChild(h('div', { class: 'search-result-more' }, `Showing the first 500 of ${hits.length} files`));
    this.updateReplaceButtons();
  }

  private updateReplaceButtons(): void {
    const btn = this.replaceBar.querySelector<HTMLButtonElement>('.search-replace-all');
    if (!btn) return;
    const n = this.hits.reduce((acc, hit) => acc + replaceableMatches(hit, this.includeProperties).length, 0);
    btn.disabled = n === 0;
    btn.textContent = n ? `Replace all (${n})` : 'Replace all';
  }

  async replaceAll(): Promise<void> {
    await this.replaceIn(this.hits);
  }

  /** Replace matches of the current query in the given files. */
  async replaceIn(hits: SearchHit[]): Promise<number> {
    const q = this.input.value.trim();
    if (!q) return 0;
    const repl = this.replaceInput.value;
    await flushEditors();
    // Re-run on the current text so offsets are fresh.
    const parsed = parseQuery(q, this.caseSensitive);
    const fresh = runParsed(parsed, { caseSensitive: this.caseSensitive, files: hits.map((x) => x.file) });
    const plan = fresh.map((hit) => ({ hit, matches: replaceableMatches(hit, this.includeProperties) })).filter((p) => p.matches.length);
    const count = plan.reduce((n, p) => n + p.matches.length, 0);
    const skipped = this.includeProperties ? 0 : fresh.reduce((n, hit) => n + hit.matches.filter((m) => m.leaf.re && m.from < hit.bodyStart).length, 0);
    if (!count) {
      notice(skipped ? `Nothing to replace: the ${skipped} match(es) are in properties. Tick "Include properties" to change them.` : 'Nothing to replace.');
      return 0;
    }
    const files = plan.length;
    const ok = await confirm(
      'Replace in vault',
      `Replace ${count} ${count === 1 ? 'match' : 'matches'} in ${files} ${files === 1 ? 'file' : 'files'} with "${repl}"?${skipped ? ` ${skipped} ${skipped === 1 ? 'match' : 'matches'} in properties will be left alone.` : ''} This can't be undone from here.`,
      'Replace',
      true,
    );
    if (!ok) return 0;
    let done = 0;
    for (const { hit, matches } of plan) {
      const text = app.vault.content.get(hit.file.path);
      if (text == null) continue;
      await app.vault.write(hit.file.path, applyReplacement(text, matches, repl));
      done += matches.length;
    }
    notice(`Replaced ${done} ${done === 1 ? 'match' : 'matches'} in ${files} ${files === 1 ? 'file' : 'files'}`);
    this.render();
    return done;
  }
}

// ------------------------------------------------------------------ ```query blocks

function renderQueryResults(source: string, el: HTMLElement, sourcePath: string): void {
  const q = source.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join(' ');
  const body = h('div', { class: 'query-results' });
  const parsed = parseQuery(q);
  const header = h('div', { class: 'query-header' }, icon('Search', 13), h('span', { class: 'query-text' }, q || 'Empty query'));
  if (parsed.errors.length) {
    el.replaceChildren(h('div', { class: 'query-block' }, header, h('div', { class: 'query-error' }, parsed.errors[0])));
    return;
  }
  const hits = q ? sortHits(runParsed(parsed, { maskQueryBlocks: true }), 'relevance') : [];
  header.appendChild(h('span', { class: 'query-count' }, `${hits.length} ${hits.length === 1 ? 'result' : 'results'}`));
  for (const hit of hits.slice(0, 100)) {
    const open = (e: MouseEvent, line?: number) => {
      e.preventDefault();
      e.stopPropagation();
      void app.workspace.openFile(hit.file.path, { line, newTab: isMod(e) });
    };
    const lines = matchLines(hit).slice(0, 3);
    body.appendChild(h('div', { class: 'query-result' + (hit.file.path === sourcePath ? ' is-self' : '') },
      h('div', { class: 'query-result-title', onclick: (e: MouseEvent) => open(e) }, icon('FileText', 13), hit.file.basename, h('span', { class: 'search-result-count' }, String(hit.matches.length || ''))),
      ...lines.map((l) => h('div', { class: 'search-result-line', onclick: (e: MouseEvent) => open(e, l.line) }, snippet(l.text, l.ranges, 160)))));
  }
  if (!hits.length) body.appendChild(h('div', { class: 'pane-empty' }, 'No matches.'));
  if (hits.length > 100) body.appendChild(h('div', { class: 'search-result-more' }, `Showing 100 of ${hits.length}`));
  el.replaceChildren(h('div', { class: 'query-block' }, header, body));
}

export function registerQueryBlocks(): void {
  registerCodeBlock('query', (source, el, ctx) => {
    renderQueryResults(source, el, ctx.sourcePath);
    let seenConnected = false;
    const refresh = debounce(() => {
      if (!el.isConnected) {
        if (seenConnected) off();
        return;
      }
      seenConnected = true;
      renderQueryResults(source, el, ctx.sourcePath);
    }, 400);
    const off = app.vault.on('changed', refresh);
    setTimeout(() => (seenConnected = el.isConnected || seenConnected), 1000);
  });
}

export type { Match };
