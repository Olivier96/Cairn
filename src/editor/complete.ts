import { CompletionContext, CompletionResult, Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { app } from '../app';
import { notePath } from './livepreview';
import type { TFile } from '../core/vault';
import { listBlocks, blockIdChange, openEditorFor, BlockInfo } from '../features/blocks';

function applyLink(insert: string, closeLen: number) {
  return (view: EditorView, _c: Completion, from: number, to: number) => {
    const after = view.state.sliceDoc(to, to + 2);
    const hasClose = after === ']]';
    const text = insert + (hasClose ? '' : ']]');
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + insert.length + (hasClose ? 2 : closeLen) },
    });
  };
}

function blockSnippet(b: BlockInfo): string {
  const t = b.text || (b.kind === 'table' ? 'Table' : b.kind === 'code' ? 'Code block' : '');
  return t.length > 90 ? `${t.slice(0, 88)}…` : t;
}

/**
 * Insert a link to `block` of `file`, giving the block an ^id first if it has
 * none. `from`/`to` cover the text to replace (everything after "[[").
 */
function applyBlockLink(file: TFile, block: BlockInfo, linkpart: string) {
  return (view: EditorView, _c: Completion, from: number, to: number) => {
    const source = view.state.facet(notePath);
    const after = view.state.sliceDoc(to, to + 2);
    const close = after === ']]' ? '' : ']]';
    if (block.id) {
      const insert = `${linkpart}#^${block.id}`;
      view.dispatch({ changes: { from, to, insert: insert + close }, selection: { anchor: from + insert.length + 2 } });
      return;
    }
    if (file.path === source) {
      // Same note: add the id and the link in one edit.
      const text = view.state.doc.toString();
      const fresh = listBlocks(text).find((b) => b.startLine === block.startLine) ?? block;
      const { id, change } = blockIdChange(text, fresh);
      const insert = `${linkpart}#^${id}`;
      const changes = change ? [change, { from, to, insert: insert + close }] : [{ from, to, insert: insert + close }];
      const tr = view.state.update({ changes });
      const end = tr.changes.mapPos(to, 1);
      view.dispatch(tr);
      view.dispatch({ selection: { anchor: close ? end : end + 2 } });
      return;
    }
    const other = openEditorFor(file.path);
    const otherText = other ? other.state.doc.toString() : app.vault.content.get(file.path) ?? '';
    const fresh = listBlocks(otherText).find((b) => b.startLine === block.startLine) ?? block;
    const { id, change } = blockIdChange(otherText, fresh);
    if (change) {
      if (other) other.dispatch({ changes: change });
      else void app.vault.write(file.path, otherText.slice(0, change.from) + change.insert + otherText.slice(change.to));
    }
    const insert = `${linkpart}#^${id}`;
    view.dispatch({ changes: { from, to, insert: insert + close }, selection: { anchor: from + insert.length + 2 } });
  };
}

function blockOptions(file: TFile, linkpart: string, detail?: string): Completion[] {
  const editor = openEditorFor(file.path);
  const text = editor ? editor.state.doc.toString() : app.vault.content.get(file.path) ?? '';
  return listBlocks(text)
    .filter((b) => b.kind !== 'heading' && (b.text || b.kind === 'table' || b.kind === 'code'))
    .map((b) => ({
      label: blockSnippet(b),
      detail: detail ?? (b.id ? `^${b.id}` : undefined),
      type: 'block',
      apply: applyBlockLink(file, b, linkpart),
    }));
}

export function linkCompletion(ctx: CompletionContext): CompletionResult | null {
  // [[^^text: search blocks across the whole vault.
  const vb = ctx.matchBefore(/!?\[\[\^\^[^\[\]\n|#]*$/);
  if (vb && app.vault) {
    const start = vb.from + (vb.text.startsWith('!') ? 3 : 2);
    const options: Completion[] = [];
    for (const f of app.vault.markdownFiles()) {
      for (const o of blockOptions(f, app.vault.linkText(f), f.basename)) {
        const apply = o.apply as (v: EditorView, c: Completion, from: number, to: number) => void;
        options.push({ ...o, apply: (v, c, _from, to) => apply(v, c, start, to) });
        if (options.length > 4000) break;
      }
    }
    return { from: start + 2, options, validFor: /^[^\]|#\n]*$/ };
  }

  const m = ctx.matchBefore(/!?\[\[[^\[\]\n]*$/);
  if (!m) return null;
  const vault = app.vault;
  if (!vault) return null;
  const inner = m.text.replace(/^!?\[\[/, '');
  const from = m.from + (m.text.startsWith('!') ? 3 : 2);
  const source = ctx.state.facet(notePath);

  if (inner.includes('|')) return null;
  const hash = inner.indexOf('#');
  if (hash >= 0) {
    const linkpart = inner.slice(0, hash);
    const file = linkpart ? vault.resolveLink(linkpart, source) : vault.getFile(source);
    if (!file) return null;
    const meta = vault.meta.get(file.path);
    if (!meta) return null;
    const isBlock = inner.slice(hash + 1).startsWith('^');
    if (isBlock) {
      const options = blockOptions(file, linkpart).map((o) => {
        const apply = o.apply as (v: EditorView, c: Completion, from: number, to: number) => void;
        return { ...o, apply: (v: EditorView, c: Completion, _from: number, to: number) => apply(v, c, from, to) };
      });
      return { from: from + hash + 2, options, validFor: /^[^\]|\n]*$/ };
    }
    const options: Completion[] = meta.headings.map((hd) => ({
          label: hd.text,
          detail: `H${hd.level}`,
          type: 'heading',
          apply: applyLink(`${linkpart}#${hd.text.replace(/[#|^:\[\]]/g, ' ').replace(/\s+/g, ' ').trim()}`, 2),
        }));
    return { from: from + hash + 1, options, validFor: /^[^\]|]*$/ };
  }

  const options: Completion[] = [];
  for (const f of vault.allFiles()) {
    const text = vault.linkText(f);
    const label = f.ext === 'md' ? f.basename : f.name;
    options.push({
      label,
      detail: f.parent || undefined,
      type: f.ext === 'md' ? 'note' : f.ext === 'canvas' ? 'canvas' : 'file',
      boost: f.ext === 'md' ? 1 : 0,
      apply: applyLink(text, 2),
    });
    for (const alias of vault.meta.get(f.path)?.aliases ?? []) {
      options.push({ label: alias, detail: `→ ${f.basename}`, type: 'alias', apply: applyLink(`${text}|${alias}`, 2) });
    }
  }
  // Offer existing unresolved links too.
  const seen = new Set<string>();
  for (const m2 of vault.unresolved.values()) {
    for (const l of m2.keys()) {
      if (seen.has(l.toLowerCase())) continue;
      seen.add(l.toLowerCase());
      options.push({ label: l, detail: 'not created yet', type: 'unresolved', boost: -1, apply: applyLink(l, 2) });
    }
  }
  return { from, options, validFor: /^[^\]#|\n]*$/ };
}

export function tagCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/(?:^|[\s,(])#[\p{L}\p{N}_\/\-]*$/u);
  if (!m) return null;
  const hashPos = m.from + m.text.indexOf('#');
  const line = ctx.state.doc.lineAt(ctx.pos);
  // "# " at the start of a line is a heading, not a tag.
  if (hashPos === line.from && m.text.trim() === '#') return null;
  if (!app.vault) return null;
  const options = [...app.vault.tags().values()].map(({ tag, count }) => ({ label: tag, detail: String(count), type: 'tag' }));
  return { from: hashPos, options, validFor: /^#[\p{L}\p{N}_\/\-]*$/u };
}
