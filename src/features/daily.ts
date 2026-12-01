import { app } from '../app';
import type { TFile } from '../core/vault';
import { dirname, joinPath } from '../fs/types';
import { notice } from '../ui/modal';
import { isMod } from '../ui/dom';
import { dayjs, Dayjs, parseStrict, today } from './dates';
import { applyTemplate, findTemplate, insertTemplateCommand, newNoteFromTemplateCommand } from './templates';

function settings() {
  const s = app.settings.dailyNotes;
  return { folder: (s.folder ?? '').replace(/^\/+|\/+$/g, ''), format: s.format || 'YYYY-MM-DD', template: s.template ?? '' };
}

export function dailyNotePath(date: Dayjs): string {
  const s = settings();
  return joinPath(s.folder, `${date.format(s.format)}.md`);
}

/** If `file` is a daily note, the date it's for. */
export function dailyNoteDate(file: TFile): Dayjs | null {
  const s = settings();
  if (file.ext !== 'md') return null;
  const prefix = s.folder ? `${s.folder}/` : '';
  if (prefix && !file.path.startsWith(prefix)) return null;
  const rel = file.path.slice(prefix.length, -3);
  return parseStrict(rel, s.format);
}

/** All existing daily notes, oldest first. */
export function allDailyNotes(): { date: Dayjs; file: TFile }[] {
  const out: { date: Dayjs; file: TFile }[] = [];
  for (const f of app.vault.markdownFiles()) {
    const d = dailyNoteDate(f);
    if (d) out.push({ date: d, file: f });
  }
  return out.sort((a, b) => a.date.valueOf() - b.date.valueOf());
}

async function ensureFolder(path: string): Promise<void> {
  const dir = dirname(path);
  if (dir && !app.vault.isFolder(dir)) await app.vault.createFolder(dir);
}

/** Get (creating from the template if needed) the daily note for `date`. */
export async function getOrCreateDailyNote(date: Dayjs): Promise<TFile> {
  const path = dailyNotePath(date);
  const existing = app.vault.getFile(path);
  if (existing) return existing;
  const s = settings();
  let content = '';
  if (s.template) {
    const tpl = findTemplate(s.template);
    if (tpl) {
      const raw = await app.vault.read(tpl.path);
      const title = date.format(s.format).split('/').pop() ?? '';
      content = applyTemplate(raw, { title, date, dateFormat: s.format });
    } else {
      notice(`Daily note template "${s.template}" wasn't found.`);
    }
  }
  await ensureFolder(path);
  return app.vault.create(path, content);
}

export async function openDailyNote(date: Dayjs, newTab = false): Promise<void> {
  try {
    const file = await getOrCreateDailyNote(date);
    await app.workspace.openFile(file.path, { newTab });
  } catch (e) {
    notice(`Couldn't open daily note: ${e instanceof Error ? e.message : e}`);
  }
}

async function openAdjacent(dir: 1 | -1): Promise<void> {
  const active = app.workspace.getActiveFile();
  const base = (active && dailyNoteDate(active)) ?? today();
  const notes = allDailyNotes();
  const candidates = dir > 0 ? notes.filter((n) => n.date.isAfter(base, 'day')) : notes.filter((n) => n.date.isBefore(base, 'day')).reverse();
  const next = candidates[0];
  if (!next) {
    notice(dir > 0 ? 'No later daily note.' : 'No earlier daily note.');
    return;
  }
  await app.workspace.openFile(next.file.path);
}

export function registerDailyAndTemplates(): void {
  const c = app.commands;
  c.add({ id: 'daily-note', name: "Daily notes: Open today's daily note", icon: 'CalendarDays', run: () => openDailyNote(today()) });
  c.add({ id: 'daily-prev', name: 'Daily notes: Open previous daily note', run: () => openAdjacent(-1) });
  c.add({ id: 'daily-next', name: 'Daily notes: Open next daily note', run: () => openAdjacent(1) });
  c.add({ id: 'daily-yesterday', name: "Daily notes: Open yesterday's daily note", run: () => openDailyNote(today().subtract(1, 'day')) });
  c.add({ id: 'daily-tomorrow', name: "Daily notes: Open tomorrow's daily note", run: () => openDailyNote(today().add(1, 'day')) });
  c.add({ id: 'insert-template', name: 'Templates: Insert template', icon: 'LayoutTemplate', run: () => insertTemplateCommand() });
  c.add({ id: 'new-from-template', name: 'Templates: Create new note from template', run: () => newNoteFromTemplateCommand() });
  c.add({
    id: 'insert-date',
    name: 'Templates: Insert current date',
    run: () => insertText(dayjs().format(app.settings.templates.dateFormat || 'YYYY-MM-DD')),
  });
  c.add({
    id: 'insert-time',
    name: 'Templates: Insert current time',
    run: () => insertText(dayjs().format(app.settings.templates.timeFormat || 'HH:mm')),
  });

  app.layout.addRibbon({ id: 'daily-note', icon: 'CalendarDays', title: "Open today's daily note", run: (e) => void openDailyNote(today(), isMod(e)) });
  app.layout.addRibbon({ id: 'insert-template', icon: 'LayoutTemplate', title: 'Insert template', run: () => void insertTemplateCommand() });
}

function insertText(text: string): void {
  const v = app.workspace.activeLeaf?.view as unknown as { type: string; editor?: import('@codemirror/view').EditorView | null } | undefined;
  const ed = v?.type === 'markdown' ? v.editor : null;
  if (!ed) {
    notice('Open a note first.');
    return;
  }
  const r = ed.state.selection.main;
  ed.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: { anchor: r.from + text.length } });
  ed.focus();
}
