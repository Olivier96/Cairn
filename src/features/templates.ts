import YAML from 'yaml';
import type { EditorView } from '@codemirror/view';
import { app } from '../app';
import type { TFile } from '../core/vault';
import { splitFrontmatter, parseYaml, toList } from '../core/parse';
import { dirname } from '../fs/types';
import { fuzzy, h, highlightMatches } from '../ui/dom';
import { SuggestModal, notice, prompt } from '../ui/modal';
import { dayjs, Dayjs } from './dates';

export interface TemplateContext {
  title: string;
  /** The date the note is "about" (a daily note's date); defaults to now. */
  date?: Dayjs;
  /** Format used by a bare {{date}} (daily notes use their own format). */
  dateFormat?: string;
}

/** Replace {{title}}, {{date}}, {{time}}, {{date:FMT}}, {{time:FMT}}, {{yesterday}}, {{tomorrow}}. */
export function applyTemplate(text: string, ctx: TemplateContext): string {
  const s = app.settings.templates;
  const base = ctx.date ?? dayjs();
  const now = dayjs();
  const dateFmt = ctx.dateFormat ?? s.dateFormat ?? 'YYYY-MM-DD';
  return text.replace(/\{\{\s*([a-zA-Z]+)\s*(?::([^}]*))?\}\}/g, (m, name: string, fmt?: string) => {
    const f = fmt?.trim();
    switch (name.toLowerCase()) {
      case 'title':
        return ctx.title;
      case 'date':
        return base.format(f || dateFmt);
      case 'time':
        return (ctx.date && f ? base : now).format(f || s.timeFormat || 'HH:mm');
      case 'yesterday':
        return base.subtract(1, 'day').format(f || dateFmt);
      case 'tomorrow':
        return base.add(1, 'day').format(f || dateFmt);
      default:
        return m;
    }
  });
}

export function templateFolder(): string {
  return (app.settings.templates.folder ?? '').replace(/^\/+|\/+$/g, '');
}

export function templateFiles(): TFile[] {
  const folder = templateFolder();
  if (!folder) return [];
  return app.vault
    .markdownFiles()
    .filter((f) => f.path.startsWith(`${folder}/`))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Find a template note by a path that may omit ".md" or be just a name. */
export function findTemplate(ref: string): TFile | null {
  const r = ref.trim().replace(/^\/+/, '');
  if (!r) return null;
  return app.vault.getFile(r) ?? app.vault.getFile(`${r}.md`) ?? app.vault.resolveLink(r, '') ?? null;
}

class TemplatePicker extends SuggestModal<{ file: TFile; matches: number[] }> {
  constructor(private onPick: (f: TFile) => void) {
    super('Choose a template…');
    this.setInstructions([['↑↓', 'navigate'], ['↵', 'use template'], ['esc', 'dismiss']]);
  }
  getItems(q: string) {
    const folder = templateFolder();
    return templateFiles()
      .map((file) => {
        const label = file.path.slice(folder.length + 1, -3);
        return { file, label, r: fuzzy(q, label) };
      })
      .filter((x) => x.r)
      .sort((a, b) => (q ? b.r!.score - a.r!.score : a.label.localeCompare(b.label)))
      .map((x) => ({ file: x.file, matches: x.r!.matches }));
  }
  renderItem(item: { file: TFile; matches: number[] }, el: HTMLElement) {
    const folder = templateFolder();
    const label = item.file.path.slice(folder.length + 1, -3);
    el.append(h('span', { class: 'suggestion-title' }, highlightMatches(label, item.matches)));
  }
  emptyText(): string {
    return templateFolder() ? `No templates in "${templateFolder()}"` : 'No template folder set';
  }
  choose(item: { file: TFile }) {
    this.onPick(item.file);
  }
}

export function pickTemplate(onPick: (f: TFile) => void): void {
  if (!templateFolder()) {
    notice('Set a template folder first: Settings → Templates.');
    return;
  }
  if (!templateFiles().length) {
    notice(`No templates found in "${templateFolder()}".`);
    return;
  }
  new TemplatePicker(onPick).open();
}

interface MdViewLike {
  type: string;
  editor: EditorView | null;
  file: TFile | null;
  mode?: string;
  setMode?(m: string): void;
}

export function activeMarkdownView(): MdViewLike | null {
  const v = app.workspace?.activeLeaf?.view as unknown as MdViewLike | undefined;
  return v && v.type === 'markdown' && v.editor ? v : null;
}

/** Merge template frontmatter into an existing note's frontmatter text. */
function mergeFrontmatter(noteYaml: string, tplYaml: string): string {
  const doc = YAML.parseDocument(noteYaml);
  const tpl = parseYaml(tplYaml) ?? {};
  for (const [k, v] of Object.entries(tpl)) {
    if (!doc.has(k)) {
      doc.set(k, v);
      continue;
    }
    if (k === 'tags' || k === 'aliases' || k === 'cssclasses') {
      const cur = toList(doc.toJS()?.[k]);
      const merged = [...cur];
      for (const t of toList(v)) if (!merged.includes(t)) merged.push(t);
      doc.set(k, merged);
    }
  }
  return doc.toString();
}

export function insertTemplateInto(view: MdViewLike, tpl: TFile, rawTemplate: string): void {
  const ed = view.editor!;
  const title = view.file?.basename ?? 'Untitled';
  const text = applyTemplate(rawTemplate, { title });
  const doc = ed.state.doc.toString();
  if (!doc.trim()) {
    ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert: text }, selection: { anchor: text.length } });
    ed.focus();
    return;
  }
  const tplFm = splitFrontmatter(text);
  const body = tplFm.end ? text.slice(tplFm.end) : text;
  const noteFm = splitFrontmatter(doc);
  const cursor = ed.state.selection.main.head;
  const changes: { from: number; to?: number; insert: string }[] = [];
  if (tplFm.yaml != null) {
    if (noteFm.yaml != null) {
      const merged = mergeFrontmatter(noteFm.yaml, tplFm.yaml);
      changes.push({ from: 0, to: noteFm.end, insert: `---\n${merged}---\n` });
    } else {
      changes.push({ from: 0, to: 0, insert: `---\n${tplFm.yaml}${tplFm.yaml.endsWith('\n') || !tplFm.yaml ? '' : '\n'}---\n` });
    }
  }
  const at = Math.max(cursor, noteFm.end);
  changes.push({ from: at, insert: body });
  const tr = ed.state.update({ changes });
  const newPos = tr.changes.mapPos(at, 1);
  ed.dispatch({ changes, selection: { anchor: newPos } });
  ed.focus();
  void tpl;
}

export async function insertTemplateCommand(): Promise<void> {
  const view = activeMarkdownView();
  if (!view) {
    notice('Open a note to insert a template into.');
    return;
  }
  if (view.mode === 'reading' && view.setMode) view.setMode('live');
  pickTemplate(async (tpl) => {
    const raw = await app.vault.read(tpl.path);
    insertTemplateInto(view, tpl, raw);
  });
}

export async function newNoteFromTemplateCommand(): Promise<void> {
  pickTemplate(async (tpl) => {
    const name = await prompt('New note from template', 'Untitled', 'Note title', 'Create');
    if (!name) return;
    const folder = app.notes.newNoteFolder();
    if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
    const path = app.vault.availablePath(folder, name, 'md');
    const title = path.slice(dirname(path) ? dirname(path).length + 1 : 0, -3);
    const raw = await app.vault.read(tpl.path);
    await app.vault.create(path, applyTemplate(raw, { title }));
    await app.workspace.openFile(path, { newTab: true });
  });
}
