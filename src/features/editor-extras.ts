import type { EditorView } from '@codemirror/view';
import { app } from '../app';
import { splitFrontmatter } from '../core/parse';
import { loadPropertyTypes, requestNewProperty, requestNewPropertyIn } from '../editor/properties-editor';
import { emptyTable, focusTableCell } from '../editor/table-editor';
import type { MenuEntry } from '../ui/menu';

interface EditableView {
  editor: EditorView | null;
  mode: 'live' | 'source' | 'reading';
  setMode(mode: 'live' | 'source' | 'reading'): void;
}

/** The active note's editor, switched out of reading view if needed. */
function activeEditor(): EditorView | null {
  const view = app.workspace.activeLeaf?.view as unknown as EditableView | undefined;
  if (!view || !('editor' in view) || !view.editor) return null;
  if (view.mode === 'reading') view.setMode('live');
  return view.editor;
}

function hasEditor(): boolean {
  const view = app.workspace.activeLeaf?.view as unknown as EditableView | undefined;
  return !!view && 'editor' in view && !!view.editor;
}

function addProperty(): void {
  // In reading view, add the property right there instead of switching to the editor.
  const view = app.workspace.activeLeaf?.view as unknown as (EditableView & { readingRoot?: HTMLElement }) | undefined;
  if (view && view.mode === 'reading' && view.editor && view.readingRoot) {
    const ed = view.editor;
    if (!splitFrontmatter(ed.state.doc.toString()).end) ed.dispatch({ changes: { from: 0, insert: '---\n---\n' } });
    requestNewPropertyIn(view, view.readingRoot);
    return;
  }
  const ed = activeEditor();
  if (!ed) return;
  const fm = splitFrontmatter(ed.state.doc.toString());
  if (!fm.end) {
    requestNewProperty(ed);
    ed.dispatch({ changes: { from: 0, insert: '---\n---\n' }, selection: { anchor: 8 } });
    return;
  }
  // Keep the cursor out of the frontmatter so the properties editor (not the YAML) shows.
  if (ed.state.selection.main.head < fm.end) ed.dispatch({ selection: { anchor: Math.min(fm.end, ed.state.doc.length) } });
  requestNewProperty(ed);
}

function insertTable(): void {
  const ed = activeEditor();
  if (!ed) return;
  const doc = ed.state.doc;
  const line = doc.lineAt(ed.state.selection.main.head);
  const table = emptyTable(3, 2);
  let from: number;
  let prefix = '';
  if (line.text.trim()) {
    from = line.to;
    prefix = '\n\n';
  } else {
    from = line.from;
    if (line.number > 1 && doc.line(line.number - 1).text.trim()) prefix = '\n';
  }
  // What follows the insertion point is either nothing or "\n…", so one newline
  // after the table always leaves a blank line before any following text.
  const insert = `${prefix}${table}\n`;
  const tableStart = from + prefix.length;
  focusTableCell(ed, tableStart, 0, 0, true);
  ed.dispatch({
    changes: { from, insert },
    // Put the cursor below the table so it shows as an editable table, not Markdown.
    selection: { anchor: tableStart + table.length + 1 },
  });
}

export function registerEditorExtras(): void {
  void loadPropertyTypes();
  app.commands.add({ id: 'add-property', name: 'Add file property', icon: 'Plus', check: hasEditor, run: addProperty });
  app.commands.add({ id: 'insert-table', name: 'Insert table', icon: 'Rows3', check: hasEditor, run: insertTable });
  app.on('editor-menu', (entries: MenuEntry[]) => {
    entries.push('separator', { title: 'Insert table', icon: 'Rows3', onClick: insertTable }, { title: 'Add file property', icon: 'Plus', onClick: addProperty });
  });
}
