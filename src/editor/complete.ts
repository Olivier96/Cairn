import { CompletionContext, CompletionResult, Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { app } from '../app';
import { notePath } from './livepreview';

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

export function linkCompletion(ctx: CompletionContext): CompletionResult | null {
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
    const options: Completion[] = isBlock
      ? Object.keys(meta.blocks).map((id) => ({ label: `^${id}`, type: 'block', apply: applyLink(`${linkpart}#^${id}`, 2) }))
      : meta.headings.map((hd) => ({
          label: hd.text,
          detail: `H${hd.level}`,
          type: 'heading',
          apply: applyLink(`${linkpart}#${hd.text.replace(/[#|^:\[\]]/g, ' ').replace(/\s+/g, ' ').trim()}`, 2),
        }));
    return { from: from + hash + 1 + (isBlock ? 0 : 0), options, validFor: /^[^\]|]*$/, filter: true, map: undefined } as CompletionResult & { from: number };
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
