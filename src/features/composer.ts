import type { EditorView } from '@codemirror/view';
import { app } from '../app';
import type { TFile } from '../core/vault';
import type { LinkRef } from '../core/parse';
import { splitFrontmatter } from '../core/parse';
import { confirm, notice, prompt, SuggestModal } from '../ui/modal';
import { fuzzy, h, highlightMatches } from '../ui/dom';
import type { MenuEntry } from '../ui/menu';
import { flushEditors, registerQueryBlocks } from '../ui/search';
import { blockAtLine, blockIdChange, headingLinkText, listBlocks } from './blocks';

interface MarkdownLike {
  type: string;
  file: TFile | null;
  editor: EditorView | null;
  mode: string;
}

function activeMarkdown(): (MarkdownLike & { editor: EditorView; file: TFile }) | null {
  const v = app.workspace.activeLeaf?.view as unknown as MarkdownLike | undefined;
  if (!v || v.type !== 'markdown' || !v.editor || !v.file) return null;
  return v as MarkdownLike & { editor: EditorView; file: TFile };
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** A wiki/markdown link like `ref`, but pointing at `target`. */
function relink(target: TFile, ref: LinkRef): string {
  if (ref.markdown) {
    const url = encodeURI(target.path).replace(/\(/g, '%28').replace(/\)/g, '%29');
    return `${ref.embed ? '!' : ''}[${ref.display ?? ''}](${url}${ref.subpath})`;
  }
  return `${ref.embed ? '!' : ''}[[${app.vault.linkText(target)}${ref.subpath}${ref.display != null ? `|${ref.display}` : ''}]]`;
}

function applyRefs(text: string, refs: LinkRef[], target: TFile): string {
  let out = text;
  for (const r of [...refs].sort((a, b) => b.from - a.from)) out = out.slice(0, r.from) + relink(target, r) + out.slice(r.to);
  return out;
}

// ------------------------------------------------------------------ extract

export async function extractSelection(): Promise<TFile | null> {
  const md = activeMarkdown();
  if (!md) return null;
  const ed = md.editor;
  const sel = ed.state.selection.main;
  const text = ed.state.sliceDoc(sel.from, sel.to);
  if (!text.trim()) {
    notice('Select some text to extract first.');
    return null;
  }
  const suggestion = (text.split('\n').find((l) => l.trim()) ?? '')
    .replace(/^\s*(#+\s+|[-*+]\s+(\[.\]\s+)?|\d+[.)]\s+|>\s*)/, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/[\\/:*?"<>|#^[\]*_~=`]/g, '')
    .trim()
    .slice(0, 60);
  const name = await prompt('Extract selection to new note', suggestion || 'Untitled', 'Note name', 'Extract');
  if (!name) return null;
  const folder = app.notes.newNoteFolder(md.file.path);
  if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
  const file = await app.vault.create(app.vault.availablePath(folder, name, 'md'), `${text.replace(/\s+$/, '')}\n`);
  const link = app.notes.linkTo(file, md.file.path);
  // The selection may have moved while the prompt was open.
  const range = ed.state.sliceDoc(sel.from, sel.to) === text ? sel : ed.state.selection.main;
  ed.dispatch({ changes: { from: range.from, to: range.to, insert: link }, selection: { anchor: range.from + link.length } });
  notice(`Extracted to "${file.basename}"`);
  return file;
}

// ------------------------------------------------------------------ merge

class MergeTargetPicker extends SuggestModal<{ file: TFile; matches: number[] }> {
  constructor(private source: TFile, private onPick: (f: TFile) => void) {
    super(`Merge "${source.basename}" into…`);
    this.setInstructions([['↵', 'merge into this note'], ['esc', 'cancel']]);
  }
  getItems(q: string) {
    return app.vault
      .markdownFiles()
      .filter((f) => f.path !== this.source.path)
      .map((file) => ({ file, r: fuzzy(q, file.basename) }))
      .filter((x) => x.r)
      .sort((a, b) => (q ? b.r!.score - a.r!.score : b.file.mtime - a.file.mtime))
      .map((x) => ({ file: x.file, matches: x.r!.matches }));
  }
  renderItem(item: { file: TFile; matches: number[] }, el: HTMLElement) {
    el.append(h('div', { class: 'suggestion-title' }, highlightMatches(item.file.basename, item.matches)));
    if (item.file.parent) el.append(h('div', { class: 'suggestion-note' }, item.file.parent));
  }
  choose(item: { file: TFile }) {
    this.onPick(item.file);
  }
}

export async function mergeFiles(sourcePath: string, targetPath: string, ask = true): Promise<boolean> {
  const vault = app.vault;
  const source = vault.getFile(sourcePath);
  const target = vault.getFile(targetPath);
  if (!source || !target || source.path === target.path) return false;
  if (ask) {
    const ok = await confirm(
      'Merge notes',
      `Add the contents of "${source.basename}" to the end of "${target.basename}"? Links to "${source.basename}" will point to "${target.basename}" instead, and "${source.basename}" moves to the vault's .trash folder.`,
      'Merge',
      false,
    );
    if (!ok) return false;
  }
  await flushEditors();

  // 1. Point every link to the source at the target instead.
  for (const { source: src, refs } of vault.backlinks(sourcePath)) {
    if (src === sourcePath) continue;
    const text = vault.content.get(src);
    if (text != null) await vault.write(src, applyRefs(text, refs, target));
  }

  // 2. The source's own text, with links to itself retargeted, minus its properties.
  let body = vault.content.get(sourcePath) ?? (await vault.read(sourcePath));
  const selfRefs = (vault.meta.get(sourcePath)?.links ?? []).filter((l) => (l.link ? vault.resolveLink(l.link, sourcePath)?.path === sourcePath : !!l.subpath));
  body = applyRefs(body, selfRefs.filter((l) => l.link), target);
  body = body.slice(splitFrontmatter(body).end).trim();

  // 3. Append to the target.
  const targetText = vault.content.get(targetPath) ?? (await vault.read(targetPath));
  const heading = /^#{1,6}\s/.test(body) ? '' : `## ${source.basename}\n\n`;
  await vault.write(targetPath, `${targetText.replace(/\s+$/, '')}\n\n${heading}${body}\n`);

  // 4. Canvas cards that showed the source now show the target.
  for (const f of vault.allFiles().filter((x) => x.ext === 'canvas')) {
    try {
      const data = JSON.parse(await vault.fs.read(f.path));
      let changed = false;
      for (const n of data?.nodes ?? []) if (n?.file === sourcePath) {
        n.file = targetPath;
        changed = true;
      }
      if (changed) await vault.fs.write(f.path, JSON.stringify(data, null, '\t'));
    } catch {
      /* leave invalid canvases alone */
    }
  }

  // 5. Retire the source and show the result.
  await vault.delete(sourcePath);
  await app.workspace.openFile(targetPath);
  notice(`Merged "${source.basename}" into "${target.basename}"`);
  return true;
}

function promptMerge(file: TFile): void {
  new MergeTargetPicker(file, (t) => void mergeFiles(file.path, t.path)).open();
}

// ------------------------------------------------------------------ block links

/** Copy a link (or embed) to the block or heading under the cursor, adding a ^id when needed. */
export async function copyBlockLink(embed: boolean): Promise<string | null> {
  const md = activeMarkdown();
  if (!md) return null;
  const ed = md.editor;
  const text = ed.state.doc.toString();
  const lineNo = ed.state.doc.lineAt(ed.state.selection.main.head).number - 1;
  const block = blockAtLine(listBlocks(text), lineNo);
  if (!block) {
    notice('Put the cursor in a paragraph, list item or heading first.');
    return null;
  }
  const name = app.vault.linkText(md.file);
  let link: string;
  if (block.kind === 'heading') link = `[[${name}#${headingLinkText(block.text)}]]`;
  else {
    const { id, change } = blockIdChange(text, block);
    if (change) ed.dispatch({ changes: change });
    link = `[[${name}#^${id}]]`;
  }
  if (embed) link = `!${link}`;
  await copyText(link);
  notice(embed ? 'Embed link copied' : 'Link copied');
  return link;
}

function onHeading(md: { editor: EditorView }): boolean {
  return /^#{1,6}\s/.test(md.editor.state.doc.lineAt(md.editor.state.selection.main.head).text);
}

// ------------------------------------------------------------------ registration

export function registerComposer(): void {
  registerQueryBlocks();
  const c = app.commands;
  c.add({ id: 'extract-selection', name: 'Extract current selection to new note…', icon: 'FilePlus', check: () => !!activeMarkdown() && !activeMarkdown()!.editor.state.selection.main.empty, run: () => void extractSelection() });
  c.add({ id: 'merge-file', name: 'Merge current file with another file…', icon: 'Layers', check: () => app.workspace.getActiveFile()?.ext === 'md', run: () => promptMerge(app.workspace.getActiveFile()!) });
  c.add({ id: 'copy-block-link', name: 'Copy link to block', icon: 'Link', check: () => !!activeMarkdown(), run: () => void copyBlockLink(false) });
  c.add({ id: 'copy-block-embed', name: 'Copy embed of block', icon: 'Link', check: () => !!activeMarkdown(), run: () => void copyBlockLink(true) });

  app.on('editor-menu', (entries: MenuEntry[], view: MarkdownLike) => {
    if (!view?.editor) return;
    const sel = view.editor.state.selection.main;
    const heading = onHeading(view as { editor: EditorView });
    entries.push('separator');
    if (!sel.empty) entries.push({ title: 'Extract selection to new note…', icon: 'FilePlus', onClick: () => void extractSelection() });
    entries.push(
      { title: heading ? 'Copy link to heading' : 'Copy link to block', icon: 'Link', onClick: () => void copyBlockLink(false) },
      { title: heading ? 'Copy embed of heading' : 'Copy embed of block', icon: 'Link2', onClick: () => void copyBlockLink(true) },
    );
  });
  app.on('file-menu', (entries: MenuEntry[], view: MarkdownLike) => {
    if (view?.file?.ext !== 'md') return;
    const file = view.file;
    entries.push({ title: 'Merge entire file with…', icon: 'Layers', onClick: () => promptMerge(file) });
  });
}
