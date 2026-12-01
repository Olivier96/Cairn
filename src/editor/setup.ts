import { Compartment, EditorSelection, EditorState, Extension } from '@codemirror/state';
import { EditorView, keymap, drawSelection, dropCursor, rectangularSelection, crosshairCursor, placeholder, KeyBinding } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, indentMore, indentLess } from '@codemirror/commands';
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, foldGutter, foldKeymap, indentUnit } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { classHighlighter, tags as t } from '@lezer/highlight';
import { GFM } from '@lezer/markdown';
import { cairnMarkdownExtensions, cairnTags } from './syntax';
import { codeLanguages } from './languages';
import { livePreview, editorCore, notePath } from './livepreview';
import { linkCompletion, tagCompletion } from './complete';
import { app } from '../app';
import { vim, Vim } from '@replit/codemirror-vim';

const markdownStyle = HighlightStyle.define([
  { tag: t.heading1, class: 'cm-header-1' },
  { tag: t.heading2, class: 'cm-header-2' },
  { tag: t.heading3, class: 'cm-header-3' },
  { tag: t.heading4, class: 'cm-header-4' },
  { tag: t.heading5, class: 'cm-header-5' },
  { tag: t.heading6, class: 'cm-header-6' },
  { tag: t.emphasis, class: 'cm-em' },
  { tag: t.strong, class: 'cm-strong' },
  { tag: t.strikethrough, class: 'cm-strikethrough' },
  { tag: t.link, class: 'cm-link' },
  { tag: t.url, class: 'cm-url' },
  { tag: t.monospace, class: 'cm-inline-code' },
  { tag: t.processingInstruction, class: 'cm-formatting' },
  { tag: t.quote, class: 'cm-quote' },
  { tag: t.contentSeparator, class: 'cm-hr' },
  { tag: cairnTags.highlight, class: 'cm-highlight' },
  { tag: cairnTags.hashtag, class: 'cm-hashtag-text' },
  { tag: cairnTags.comment, class: 'cm-comment-text' },
  { tag: cairnTags.wikilink, class: 'cm-wikilink-text' },
  { tag: cairnTags.frontmatter, class: 'cm-frontmatter' },
  { tag: cairnTags.math, class: 'cm-math-source' },
]);

function wrapWith(marker: string, end = marker) {
  return (view: EditorView): boolean => {
    view.dispatch(
      view.state.changeByRange((range) => {
        const text = view.state.sliceDoc(range.from, range.to);
        const before = view.state.sliceDoc(range.from - marker.length, range.from);
        const after = view.state.sliceDoc(range.to, range.to + end.length);
        if (before === marker && after === end) {
          return {
            changes: [{ from: range.from - marker.length, to: range.from }, { from: range.to, to: range.to + end.length }],
            range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
          };
        }
        if (text.startsWith(marker) && text.endsWith(end) && text.length >= marker.length + end.length) {
          return {
            changes: { from: range.from, to: range.to, insert: text.slice(marker.length, text.length - end.length) },
            range: EditorSelection.range(range.from, range.to - marker.length - end.length),
          };
        }
        return {
          changes: [{ from: range.from, insert: marker }, { from: range.to, insert: end }],
          range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
        };
      }),
    );
    return true;
  };
}

function toggleCheckbox(view: EditorView): boolean {
  const changes: { from: number; to: number; insert: string }[] = [];
  const seen = new Set<number>();
  for (const r of view.state.selection.ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = view.state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      const task = /^(\s*(?:[-*+]|\d+[.)])\s+)\[(.)\]/.exec(line.text);
      if (task) {
        const at = line.from + task[1].length + 1;
        changes.push({ from: at, to: at + 1, insert: task[2] === ' ' ? 'x' : ' ' });
        continue;
      }
      const list = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(line.text);
      if (list) changes.push({ from: line.from + list[1].length, to: line.from + list[1].length, insert: '[ ] ' });
      else {
        const indent = /^\s*/.exec(line.text)![0];
        changes.push({ from: line.from + indent.length, to: line.from + indent.length, insert: '- [ ] ' });
      }
    }
  }
  view.dispatch({ changes });
  return true;
}

function insertLink(view: EditorView): boolean {
  const r = view.state.selection.main;
  const text = view.state.sliceDoc(r.from, r.to);
  if (/^https?:\/\//.test(text)) {
    view.dispatch({ changes: { from: r.from, to: r.to, insert: `[](${text})` }, selection: { anchor: r.from + 1 } });
  } else {
    view.dispatch({ changes: { from: r.from, to: r.to, insert: `[${text}]()` }, selection: { anchor: r.from + text.length + 3 } });
  }
  return true;
}

function toggleComment(view: EditorView): boolean {
  return wrapWith('%%')(view);
}

const editingKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: wrapWith('**') },
  { key: 'Mod-i', run: wrapWith('*') },
  { key: 'Mod-Shift-x', run: wrapWith('~~') },
  { key: 'Mod-Shift-h', run: wrapWith('==') },
  { key: 'Mod-k', run: insertLink },
  { key: 'Mod-/', run: toggleComment },
  { key: 'Mod-Enter', run: toggleCheckbox },
  { key: 'Mod-l', run: toggleCheckbox },
  { key: 'Mod-]', run: indentMore },
  { key: 'Mod-[', run: indentLess },
];

export interface EditorOptions {
  doc: string;
  path: string;
  live: boolean;
  onChange: (doc: string) => void;
  onPaste?: (e: ClipboardEvent, view: EditorView) => boolean;
  onDrop?: (e: DragEvent, view: EditorView) => boolean;
}

export const modeCompartment = new Compartment();
export const pathCompartment = new Compartment();
export const spellCompartment = new Compartment();
export const vimCompartment = new Compartment();

let vimReady = false;
/** Vim keybindings (must come before every other keymap). `:w` saves, `:q` closes the tab. */
export function vimExtension(): Extension {
  if (!app.settings.vimMode) return [];
  if (!vimReady) {
    vimReady = true;
    Vim.defineEx('write', 'w', () => app.emit('vim-write'));
    Vim.defineEx('quit', 'q', () => app.workspace.activeLeaf?.close());
    Vim.defineEx('wq', 'wq', () => {
      app.emit('vim-write');
      app.workspace.activeLeaf?.close();
    });
    Vim.map('jk', '<Esc>', 'insert');
  }
  return vim({ status: true });
}

export function createEditor(parent: HTMLElement, opts: EditorOptions): EditorView {
  const extensions: Extension[] = [
    vimCompartment.of(vimExtension()),
    EditorView.editorAttributes.of({ class: 'cm-s-obsidian' }),
    editorCore(),
    pathCompartment.of(notePath.of(opts.path)),
    modeCompartment.of(opts.live ? livePreview() : []),
    spellCompartment.of(EditorView.contentAttributes.of({ spellcheck: String(app.vault.fs.kind === 'desktop' ? app.settings.spellcheck : app.settings.browserSpellcheck), autocorrect: 'on', autocapitalize: 'on' })),
    history(),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSelectionMatches(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    foldGutter({
      markerDOM: (open) => {
        const el = document.createElement('span');
        el.className = `cm-fold-marker${open ? '' : ' is-folded'}`;
        el.textContent = '›';
        return el;
      },
    }),
    markdown({ base: markdownLanguage, codeLanguages, extensions: [GFM, ...cairnMarkdownExtensions], addKeymap: false }),
    syntaxHighlighting(markdownStyle),
    syntaxHighlighting(classHighlighter),
    autocompletion({ override: [linkCompletion, tagCompletion], icons: false, closeOnBlur: true, activateOnTyping: true }),
    search({ top: true }),
    placeholder('Start writing…'),
    keymap.of([
      ...editingKeymap,
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...markdownKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) opts.onChange(u.state.doc.toString());
    }),
    EditorView.domEventHandlers({
      paste: (e, view) => opts.onPaste?.(e, view) ?? false,
      drop: (e, view) => opts.onDrop?.(e, view) ?? false,
    }),
  ];
  return new EditorView({ state: EditorState.create({ doc: opts.doc, extensions }), parent });
}
