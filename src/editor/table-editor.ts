import { EditorView, WidgetType } from '@codemirror/view';
import { attachLinkHandlers, renderMarkdown } from '../core/render';
import { h, icon } from '../ui/dom';
import { MenuEntry, showMenu } from '../ui/menu';
import './table-editor.css';

/**
 * Editable Markdown tables for Live Preview. A table is parsed into a small
 * model, edited cell by cell, and written back as one neatly padded GFM table.
 */

export type Align = 'left' | 'center' | 'right' | null;

export interface TableModel {
  indent: string;
  header: string[];
  align: Align[];
  rows: string[][];
}

export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '\\|';
      i++;
      continue;
    }
    if (c === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

/** Parse table text, or return null if it can't be edited safely (then it's shown read-only). */
export function parseTable(text: string): TableModel | null {
  const lines = text.split('\n').filter((l, i, a) => i < a.length - 1 || l.trim() !== '');
  if (lines.length < 2) return null;
  const indent = /^[ \t]*/.exec(lines[0])![0];
  if (!lines.every((l) => l.startsWith(indent))) return null;
  const strip = lines.map((l) => l.slice(indent.length));
  const header = splitRow(strip[0]);
  const delim = splitRow(strip[1]);
  if (!delim.every((c) => /^:?-+:?$/.test(c.replace(/\s/g, '')))) return null;
  const n = header.length;
  const align: Align[] = Array.from({ length: n }, (_, i) => {
    const d = (delim[i] ?? '').replace(/\s/g, '');
    const l = d.startsWith(':');
    const r = d.endsWith(':');
    return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
  });
  const rows: string[][] = [];
  for (const line of strip.slice(2)) {
    const cells = splitRow(line);
    // More cells than the header can't round-trip without losing text.
    if (cells.length > n && cells.slice(n).some((c) => c !== '')) return null;
    rows.push(Array.from({ length: n }, (_, i) => cells[i] ?? ''));
  }
  return { indent, header, align, rows };
}

const width = (s: string) => [...s].length;

function pad(s: string, w: number, a: Align): string {
  const gap = w - width(s);
  if (gap <= 0) return s;
  if (a === 'right') return ' '.repeat(gap) + s;
  if (a === 'center') return ' '.repeat(Math.floor(gap / 2)) + s + ' '.repeat(Math.ceil(gap / 2));
  return s + ' '.repeat(gap);
}

export function serializeTable(m: TableModel): string {
  const n = m.header.length;
  const widths = Array.from({ length: n }, (_, i) => Math.max(3, width(m.header[i]), ...m.rows.map((r) => width(r[i] ?? ''))));
  const line = (cells: string[]) => `${m.indent}| ${cells.map((c, i) => pad(c, widths[i], m.align[i])).join(' | ')} |`;
  const delim = `${m.indent}| ${widths
    .map((w, i) => {
      const a = m.align[i];
      if (a === 'center') return `:${'-'.repeat(w - 2)}:`;
      if (a === 'right') return `${'-'.repeat(w - 1)}:`;
      if (a === 'left') return `:${'-'.repeat(w - 1)}`;
      return '-'.repeat(w);
    })
    .join(' | ')} |`;
  return [line(m.header), delim, ...m.rows.map(line)].join('\n');
}

/** Cell text as typed: a bare "|" would split the cell, so escape it. */
function cleanCell(v: string): string {
  return v.replace(/\r?\n/g, ' ').replace(/(^|[^\\])\|/g, '$1\\|').trim();
}

const clone = (m: TableModel): TableModel => ({ indent: m.indent, header: [...m.header], align: [...m.align], rows: m.rows.map((r) => [...r]) });

export function emptyTable(cols = 3, rows = 2): string {
  return serializeTable({ indent: '', header: Array.from({ length: cols }, (_, i) => `Column ${i + 1}`), align: Array(cols).fill(null), rows: Array.from({ length: rows }, () => Array(cols).fill('')) });
}

// ---------------------------------------------------------------- focus continuity

interface PendingCell {
  view: EditorView;
  from: number;
  row: number;
  col: number;
  selectAll?: boolean;
}
let pending: PendingCell | null = null;

/** Ask the table starting at `from` to start editing a cell once it renders (used by "Insert table"). */
export function focusTableCell(view: EditorView, from: number, row: number, col: number, selectAll = false): void {
  pending = { view, from, row, col, selectAll };
}

// ---------------------------------------------------------------- the widget

export class TableEditorWidget extends WidgetType {
  constructor(readonly source: string, readonly sourcePath: string) {
    super();
  }
  eq(o: TableEditorWidget): boolean {
    return o.source === this.source && o.sourcePath === this.sourcePath;
  }
  get estimatedHeight(): number {
    return this.source.split('\n').length * 36;
  }
  ignoreEvent(): boolean {
    return true;
  }
  toDOM(view: EditorView): HTMLElement {
    const source = this.source;
    const model = parseTable(source);
    const wrap = h('div', { class: 'cm-table-widget cm-table-editor' });
    const inner = h('div', { class: 'table-editor-inner' });
    const holder = h('div', { class: 'markdown-rendered table-editor-holder' });
    inner.appendChild(holder);
    wrap.appendChild(inner);
    attachLinkHandlers(wrap, () => this.sourcePath);

    const posOf = (): number | null => {
      try {
        return view.posAtDOM(wrap);
      } catch {
        return null;
      }
    };

    /** Put the editor cursor into the table's Markdown (row/col of the model). */
    const editSource = (row = 0, col = 0) => {
      const from = posOf();
      if (from == null) return;
      const lines = view.state.sliceDoc(from, from + source.length).split('\n');
      const lineIdx = row === 0 ? 0 : row + 1;
      let offset = lines.slice(0, lineIdx).reduce((n, l) => n + l.length + 1, 0);
      const text = lines[lineIdx] ?? '';
      let pipes = 0;
      const want = col + (text.trimStart().startsWith('|') ? 1 : 0);
      let at = 0;
      for (let i = 0; i < text.length; i++) {
        if (text[i] === '|' && text[i - 1] !== '\\') pipes++;
        if (pipes === want) {
          at = Math.min(i + 2, text.length);
          break;
        }
      }
      offset += at;
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(from + offset, view.state.doc.length) } });
    };

    if (!model) {
      // Not safely editable (e.g. rows with extra cells): render it and edit the source on click.
      void renderMarkdown(source.replace(/^[ \t]+/gm, ''), holder, { sourcePath: this.sourcePath }).then(() => view.requestMeasure());
      wrap.addEventListener('mousedown', (e) => {
        if ((e.target as HTMLElement).closest('a, input, button')) return;
        e.preventDefault();
        editSource();
      });
      return wrap;
    }

    /** Write a new model back as one transaction, then re-focus `focus` in the new widget. */
    const apply = (next: TableModel, focus?: { row: number; col: number; selectAll?: boolean }) => {
      const from = posOf();
      if (from == null) return;
      if (view.state.sliceDoc(from, from + source.length) !== source) return;
      const text = serializeTable(next);
      pending = focus ? { view, from, ...focus } : null;
      if (text === source) {
        pending = null;
        if (focus) startEdit(focus.row, focus.col, focus.selectAll);
        return;
      }
      view.dispatch({ changes: { from, to: from + source.length, insert: text }, userEvent: 'input.table' });
    };

    const rowsCount = () => model.rows.length + 1; // including the header
    const cols = model.header.length;
    const cellText = (r: number, c: number) => (r === 0 ? model.header[c] : model.rows[r - 1][c]) ?? '';
    const withCell = (r: number, c: number, v: string) => {
      const m = clone(model);
      if (r === 0) m.header[c] = v;
      else m.rows[r - 1][c] = v;
      return m;
    };

    let cells: HTMLTableCellElement[][] = [];
    let editing: { r: number; c: number; input: HTMLInputElement; done: boolean } | null = null;

    const startEdit = (r: number, c: number, selectAll = false) => {
      if (editing?.done) editing = null;
      if (editing) {
        const prev = editing;
        if (prev.r === r && prev.c === c) {
          prev.input.focus();
          return;
        }
        // Commit the cell being edited; editing continues in (r, c), after a redraw if it changed.
        finish(prev, { row: r, col: c });
        return;
      }
      const cell = cells[r]?.[c];
      if (!cell) return;
      const input = h('input', { class: 'cm-table-cell-input', type: 'text', value: cellText(r, c), spellcheck: true });
      const state = { r, c, input, done: false };
      editing = state;
      cell.classList.add('is-editing');
      cell.replaceChildren(input);
      input.focus();
      if (selectAll) input.select();
      else input.setSelectionRange(input.value.length, input.value.length);
      input.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (e.key === 'Tab') {
          e.preventDefault();
          let nr = r;
          let nc = c + (e.shiftKey ? -1 : 1);
          if (nc >= cols) {
            nc = 0;
            nr++;
          } else if (nc < 0) {
            nc = cols - 1;
            nr--;
          }
          if (nr < 0) return;
          finish(state, { row: nr, col: nc }, nr >= rowsCount());
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const nr = r + 1;
          finish(state, { row: nr, col: c }, nr >= rowsCount());
        } else if (e.key === 'ArrowUp' && r > 0) {
          e.preventDefault();
          finish(state, { row: r - 1, col: c });
        } else if (e.key === 'ArrowDown' && r < rowsCount() - 1) {
          e.preventDefault();
          finish(state, { row: r + 1, col: c });
        } else if (e.key === 'Escape') {
          e.preventDefault();
          state.done = true;
          if (editing === state) editing = null;
          const changed = cleanCell(input.value) !== cellText(r, c);
          if (changed) apply(withCell(r, c, cleanCell(input.value)));
          else restore(state);
          leave();
        }
      });
      input.addEventListener('blur', () => {
        if (!state.done) finish(state, null);
      });
    };

    /** Commit the cell and optionally move to another one (adding a row if needed). */
    const finish = (state: { r: number; c: number; input: HTMLInputElement; done: boolean }, next: { row: number; col: number } | null, addRow = false) => {
      if (state.done) return;
      state.done = true;
      if (editing === state) editing = null;
      const value = cleanCell(state.input.value);
      const changed = value !== cellText(state.r, state.c);
      if (!changed && !addRow) {
        restore(state);
        if (next) startEdit(next.row, next.col);
        return;
      }
      const m = withCell(state.r, state.c, value);
      if (addRow) m.rows.push(Array(cols).fill(''));
      apply(m, next ?? undefined);
    };

    const restore = (state: { r: number; c: number }) => {
      const cell = cells[state.r]?.[state.c];
      if (!cell) return;
      cell.classList.remove('is-editing');
      cell.replaceChildren(...(rendered[state.r]?.[state.c] ?? []).map((n) => n.cloneNode(true)));
    };

    /** Leave the table: put the editor cursor on the line after it. */
    const leave = () => {
      const from = posOf();
      if (from == null) return;
      const after = from + source.length + 1;
      if (after <= view.state.doc.length) {
        view.focus();
        view.dispatch({ selection: { anchor: after } });
      } else (document.activeElement as HTMLElement | null)?.blur();
    };

    // --- structural edits
    const ops = {
      insertRow: (at: number) => { const m = clone(model); m.rows.splice(Math.max(0, at - 1), 0, Array(cols).fill('')); apply(m, { row: Math.max(1, at), col: 0 }); },
      deleteRow: (r: number) => { if (r < 1) return; const m = clone(model); m.rows.splice(r - 1, 1); apply(m); },
      moveRow: (r: number, d: -1 | 1) => { const i = r - 1; const j = i + d; if (i < 0 || j < 0 || j >= model.rows.length) return; const m = clone(model); [m.rows[i], m.rows[j]] = [m.rows[j], m.rows[i]]; apply(m); },
      insertCol: (at: number) => { const m = clone(model); m.header.splice(at, 0, ''); m.align.splice(at, 0, null); m.rows.forEach((r) => r.splice(at, 0, '')); apply(m, { row: 0, col: at }); },
      deleteCol: (c: number) => { if (cols <= 1) return; const m = clone(model); m.header.splice(c, 1); m.align.splice(c, 1); m.rows.forEach((r) => r.splice(c, 1)); apply(m); },
      moveCol: (c: number, d: -1 | 1) => {
        const j = c + d;
        if (j < 0 || j >= cols) return;
        const m = clone(model);
        const swap = <T>(a: T[]) => ([a[c], a[j]] = [a[j], a[c]]);
        swap(m.header);
        swap(m.align);
        m.rows.forEach(swap);
        apply(m);
      },
      align: (c: number, a: Align) => { const m = clone(model); m.align[c] = a; apply(m); },
    };

    const menuFor = (r: number, c: number): MenuEntry[] => [
      { title: 'Insert row above', icon: 'Plus', disabled: r === 0, onClick: () => ops.insertRow(r) },
      { title: 'Insert row below', icon: 'Plus', onClick: () => ops.insertRow(r + 1) },
      { title: 'Insert column left', icon: 'Plus', onClick: () => ops.insertCol(c) },
      { title: 'Insert column right', icon: 'Plus', onClick: () => ops.insertCol(c + 1) },
      'separator',
      { title: 'Move row up', icon: 'ArrowUpDown', disabled: r < 2, onClick: () => ops.moveRow(r, -1) },
      { title: 'Move row down', icon: 'ArrowUpDown', disabled: r < 1 || r >= model.rows.length, onClick: () => ops.moveRow(r, 1) },
      { title: 'Move column left', icon: 'ArrowLeft', disabled: c === 0, onClick: () => ops.moveCol(c, -1) },
      { title: 'Move column right', icon: 'ArrowRight', disabled: c >= cols - 1, onClick: () => ops.moveCol(c, 1) },
      'separator',
      { title: 'Align left', checked: model.align[c] === 'left' || model.align[c] === null, onClick: () => ops.align(c, 'left') },
      { title: 'Align center', checked: model.align[c] === 'center', onClick: () => ops.align(c, 'center') },
      { title: 'Align right', checked: model.align[c] === 'right', onClick: () => ops.align(c, 'right') },
      'separator',
      { title: 'Delete row', icon: 'Trash2', danger: true, disabled: r === 0, onClick: () => ops.deleteRow(r) },
      { title: 'Delete column', icon: 'Trash2', danger: true, disabled: cols <= 1, onClick: () => ops.deleteCol(c) },
      'separator',
      { title: 'Edit as Markdown', icon: 'Text', onClick: () => editSource(r, c) },
    ];

    const addRow = h('button', { class: 'cm-table-add cm-table-add-row', title: 'Add row', 'aria-label': 'Add row' }, icon('Plus', 13));
    const addCol = h('button', { class: 'cm-table-add cm-table-add-col', title: 'Add column', 'aria-label': 'Add column' }, icon('Plus', 13));
    addRow.addEventListener('mousedown', (e) => e.preventDefault());
    addCol.addEventListener('mousedown', (e) => e.preventDefault());
    addRow.addEventListener('click', () => ops.insertRow(rowsCount()));
    addCol.addEventListener('click', () => ops.insertCol(cols));
    inner.append(addRow, addCol);

    let rendered: Node[][][] = [];
    const display = serializeTable({ ...model, indent: '' });
    void renderMarkdown(display, holder, { sourcePath: this.sourcePath }).then(() => {
      const table = holder.querySelector('table');
      if (!table) return;
      const trs = [...table.rows];
      cells = trs.map((tr) => [...tr.cells]);
      rendered = cells.map((row) => row.map((cell) => [...cell.childNodes].map((n) => n.cloneNode(true))));
      cells.forEach((row, r) =>
        row.forEach((cell, c) => {
          cell.dataset.row = String(r);
          cell.dataset.col = String(c);
          if (!cellText(r, c)) cell.classList.add('is-empty');
          cell.addEventListener('mousedown', (e) => {
            const t = e.target as HTMLElement;
            if (t.closest('a, button, input')) return;
            e.preventDefault();
            startEdit(r, c);
          });
          cell.addEventListener('contextmenu', (e) => {
            if (editing) {
              const prev = editing;
              if (cleanCell(prev.input.value) !== cellText(prev.r, prev.c)) {
                // Save the typed text first; the table redraws, so right-click again for the menu.
                e.preventDefault();
                e.stopPropagation();
                finish(prev, null);
                return;
              }
              finish(prev, null);
            }
            showMenu(e, menuFor(r, c));
          });
        }),
      );
      view.requestMeasure();
      if (pending && pending.view === view && pending.from === posOf()) {
        const p = pending;
        pending = null;
        startEdit(Math.min(p.row, cells.length - 1), Math.min(p.col, cols - 1), p.selectAll);
      }
    });
    return wrap;
  }
}
