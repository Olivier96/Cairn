import { EditorState, Facet, Range, RangeSetBuilder, StateEffect, StateField, Extension } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { app } from '../app';
import { parseLinkText, splitFrontmatter, isExternalUrl } from '../core/parse';
import { calloutIcon, calloutKind, fillEmbed, renderMarkdown, renderProperties, attachLinkHandlers } from '../core/render';
import { h, icon } from '../ui/dom';
import { mathElement } from '../core/math';
import { codeBlockRenderer, renderCodeBlock } from '../core/extensions';

/** The path of the note being edited (used to resolve links). */
export const notePath = Facet.define<string, string>({ combine: (v) => v[0] ?? '' });

// ------------------------------------------------------------------ focus

export const setFocus = StateEffect.define<boolean>();
export const focusField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFocus)) v = e.value;
    return v;
  },
});

const focusTracker = EditorView.domEventHandlers({
  focus(_e, view) {
    if (!view.state.field(focusField)) setTimeout(() => view.dispatch({ effects: setFocus.of(true) }));
  },
  blur(_e, view) {
    setTimeout(() => {
      if (!view.hasFocus && view.state.field(focusField)) view.dispatch({ effects: setFocus.of(false) });
    });
  },
});

function touches(state: EditorState, from: number, to: number): boolean {
  if (!state.field(focusField, false)) return false;
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

function lineTouched(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return touches(state, line.from, line.to);
}

// ------------------------------------------------------------------ widgets

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    return h('span', { class: 'cm-bullet' }, h('span', { class: 'cm-bullet-dot' }));
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly char: string) {
    super();
  }
  eq(o: CheckboxWidget): boolean {
    return o.checked === this.checked && o.char === this.char;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = h('input', { type: 'checkbox', class: 'task-checkbox', 'data-task': this.char });
    box.checked = this.checked;
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      const cur = view.state.sliceDoc(pos + 1, pos + 2);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: cur === ' ' ? 'x' : ' ' } });
    });
    return h('span', { class: 'cm-task-wrap' }, box);
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    return h('span', { class: 'cm-hr-widget' }, h('hr'));
  }
}

class LangWidget extends WidgetType {
  constructor(readonly lang: string, readonly code: () => string) {
    super();
  }
  eq(o: LangWidget): boolean {
    return o.lang === this.lang;
  }
  toDOM(): HTMLElement {
    const copy = h('button', { class: 'cm-code-copy clickable-icon', title: 'Copy code' }, icon('Copy', 13));
    copy.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void navigator.clipboard?.writeText(this.code());
      copy.replaceChildren(icon('Check', 13));
      setTimeout(() => copy.replaceChildren(icon('Copy', 13)), 1200);
    });
    return h('span', { class: 'cm-code-lang' }, this.lang ? h('span', null, this.lang) : null, copy);
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly sourcePath: string) {
    super();
  }
  eq(o: ImageWidget): boolean {
    return o.src === this.src && o.alt === this.alt;
  }
  toDOM(): HTMLElement {
    const el = h('span', { class: 'cm-embed-widget internal-embed' });
    if (isExternalUrl(this.src) && !this.src.startsWith('data:')) {
      el.append(h('span', { class: 'external-image' }, icon('Image', 14), ` ${this.alt || this.src}`));
      return el;
    }
    if (this.src.startsWith('data:')) {
      el.append(h('img', { src: this.src, alt: this.alt }));
      return el;
    }
    let decoded = this.src;
    try {
      decoded = decodeURI(this.src);
    } catch {
      /* raw */
    }
    void fillEmbed(el, decoded + (/^\d+(x\d+)?$/.test(this.alt) ? `|${this.alt}` : ''), { sourcePath: this.sourcePath });
    return el;
  }
}

class EmbedWidget extends WidgetType {
  constructor(readonly src: string, readonly sourcePath: string, readonly version: number) {
    super();
  }
  eq(o: EmbedWidget): boolean {
    return o.src === this.src && o.sourcePath === this.sourcePath && o.version === this.version;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = h('span', { class: 'cm-embed-widget internal-embed' });
    const edit = h('button', { class: 'cm-embed-edit clickable-icon', title: 'Edit embed' }, icon('Pencil', 13));
    edit.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(wrap);
      view.focus();
      view.dispatch({ selection: { anchor: pos + 3 } });
    });
    const wrap = h('span', { class: 'cm-embed-wrap' }, el, edit);
    void fillEmbed(el, this.src, { sourcePath: this.sourcePath }).then(() => view.requestMeasure());
    attachLinkHandlers(wrap, () => this.sourcePath);
    return wrap;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super();
  }
  eq(o: MathWidget): boolean {
    return o.tex === this.tex && o.display === this.display;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = mathElement(this.tex, this.display);
    el.classList.add(this.display ? 'cm-math-block' : 'cm-math-inline');
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(el);
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(pos + (this.display ? 2 : 1), view.state.doc.length) } });
    });
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** Rendered preview shown under a math block while you edit it. */
class MathPreviewWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  eq(o: MathPreviewWidget): boolean {
    return o.tex === this.tex;
  }
  toDOM(): HTMLElement {
    const el = mathElement(this.tex, true);
    el.classList.add('cm-math-preview');
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** A fenced code block rendered by a registered renderer (mermaid, base, query…). */
class CodeBlockWidget extends WidgetType {
  constructor(readonly lang: string, readonly source: string, readonly sourcePath: string, readonly preview: boolean) {
    super();
  }
  eq(o: CodeBlockWidget): boolean {
    return o.lang === this.lang && o.source === this.source && o.sourcePath === this.sourcePath && o.preview === this.preview;
  }
  get estimatedHeight(): number {
    return 120;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = h('div', { class: `cm-codeblock-widget${this.preview ? ' is-preview' : ''}` });
    void renderCodeBlock(this.lang, this.source, el, { sourcePath: this.sourcePath, inEditor: true }).then(() => view.requestMeasure());
    if (!this.preview) {
      const edit = h('button', { class: 'cm-embed-edit clickable-icon', title: 'Edit source' }, icon('Pencil', 13));
      edit.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const pos = view.posAtDOM(el);
        view.focus();
        view.dispatch({ selection: { anchor: Math.min(view.state.doc.lineAt(pos).to, view.state.doc.length) } });
      });
      el.appendChild(edit);
      attachLinkHandlers(el, () => this.sourcePath);
    }
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** Base for multi-line blocks rendered when the cursor is elsewhere. */
abstract class BlockWidget extends WidgetType {
  constructor(readonly source: string, readonly sourcePath: string) {
    super();
  }
  eq(o: BlockWidget): boolean {
    return o.source === this.source && o.constructor === this.constructor;
  }
  get estimatedHeight(): number {
    return this.source.split('\n').length * 24;
  }
  protected editAt(view: EditorView, dom: HTMLElement, offset: number): void {
    const pos = view.posAtDOM(dom);
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(pos + offset, view.state.doc.length) }, scrollIntoView: false });
  }
  protected wire(view: EditorView, dom: HTMLElement, offsetFor: (e: MouseEvent) => number): void {
    dom.addEventListener('mousedown', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('a, input, .callout-fold, button, img, video, audio')) return;
      e.preventDefault();
      this.editAt(view, dom, offsetFor(e));
    });
    attachLinkHandlers(dom, () => this.sourcePath);
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class TableWidget extends BlockWidget {
  toDOM(view: EditorView): HTMLElement {
    const dom = h('div', { class: 'cm-table-widget markdown-rendered' });
    void renderMarkdown(this.source, dom, { sourcePath: this.sourcePath }).then(() => view.requestMeasure());
    const lines = this.source.split('\n');
    this.wire(view, dom, (e) => {
      const cell = (e.target as HTMLElement).closest('td, th') as HTMLTableCellElement | null;
      const row = cell?.parentElement as HTMLTableRowElement | null;
      if (!cell || !row) return 0;
      const inHead = row.parentElement?.tagName === 'THEAD';
      const rowIdx = inHead ? 0 : row.sectionRowIndex + 2;
      let offset = lines.slice(0, rowIdx).reduce((n, l) => n + l.length + 1, 0);
      const text = lines[rowIdx] ?? '';
      let pipes = 0;
      const want = cell.cellIndex + (text.trimStart().startsWith('|') ? 1 : 0);
      for (let i = 0; i < text.length; i++) {
        if (text[i] === '|' && text[i - 1] !== '\\') pipes++;
        if (pipes === want) {
          offset += i + 2;
          return Math.min(offset, offset);
        }
      }
      return offset;
    });
    return dom;
  }
}

class CalloutWidget extends BlockWidget {
  toDOM(view: EditorView): HTMLElement {
    const dom = h('div', { class: 'cm-callout-widget markdown-rendered' });
    const fmLines = 0;
    void renderMarkdown(this.source, dom, {
      sourcePath: this.sourcePath,
      lineOffset: fmLines,
      onToggleTask: (line, checked) => {
        const start = view.posAtDOM(dom);
        const startLine = view.state.doc.lineAt(start).number - 1;
        const l = view.state.doc.line(startLine + line + 1);
        const m = /\[(.)\]/.exec(l.text);
        if (m) view.dispatch({ changes: { from: l.from + m.index + 1, to: l.from + m.index + 2, insert: checked ? 'x' : ' ' } });
      },
    }).then(() => view.requestMeasure());
    const firstLen = this.source.split('\n')[0].length;
    this.wire(view, dom, () => firstLen);
    return dom;
  }
}

class PropertiesWidget extends BlockWidget {
  toDOM(view: EditorView): HTMLElement {
    const dom = h('div', { class: 'cm-properties-widget' });
    const props = renderProperties(this.source);
    dom.appendChild(props);
    this.wire(view, dom, () => 4);
    return dom;
  }
}

// ------------------------------------------------------------------ inline decorations

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const hrDeco = Decoration.replace({ widget: new HrWidget() });

function child(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === name) return c;
  return null;
}

function children(node: SyntaxNode, name: string): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === name) out.push(c);
  return out;
}

/** Bumped when the vault changes so link/embeds re-render. */
export const vaultVersion = StateEffect.define<number>();
const versionField = StateField.define<number>({
  create: () => 0,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(vaultVersion)) v = e.value;
    return v;
  },
});

function buildInline(view: EditorView): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const path = state.facet(notePath);
  const version = state.field(versionField);
  const decos: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  const addLineClass = (pos: number, cls: string) => {
    const from = doc.lineAt(pos).from;
    let set = lineClasses.get(from);
    if (!set) lineClasses.set(from, (set = new Set()));
    set.add(cls);
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (ref) => {
        const node = ref.node;
        const name = node.name;
        switch (name) {
          case 'Frontmatter':
          case 'Table':
            return false;
          case 'ATXHeading1':
          case 'ATXHeading2':
          case 'ATXHeading3':
          case 'ATXHeading4':
          case 'ATXHeading5':
          case 'ATXHeading6': {
            const level = name.slice(-1);
            addLineClass(node.from, `cm-heading cm-h${level} HyperMD-header HyperMD-header-${level}`);
            const mark = child(node, 'HeaderMark');
            if (mark && !lineTouched(state, node.from)) {
              const end = doc.sliceString(mark.to, mark.to + 1) === ' ' ? mark.to + 1 : mark.to;
              decos.push(hide.range(mark.from, end));
              // trailing closing hashes
              const marks = children(node, 'HeaderMark');
              if (marks.length > 1) {
                const last = marks[marks.length - 1];
                decos.push(hide.range(last.from, last.to));
              }
            }
            break;
          }
          case 'SetextHeading1':
          case 'SetextHeading2':
            addLineClass(node.from, `cm-heading cm-h${name.slice(-1)} HyperMD-header HyperMD-header-${name.slice(-1)}`);
            break;
          case 'Emphasis':
          case 'StrongEmphasis':
          case 'Strikethrough':
          case 'Highlight':
          case 'InlineCode': {
            if (touches(state, node.from, node.to)) break;
            const markName = name === 'InlineCode' ? 'CodeMark' : name === 'Strikethrough' ? 'StrikethroughMark' : name === 'Highlight' ? 'HighlightMark' : 'EmphasisMark';
            for (const m of children(node, markName)) decos.push(hide.range(m.from, m.to));
            break;
          }
          case 'Escape':
            if (!touches(state, node.from, node.to)) decos.push(hide.range(node.from, node.from + 1));
            break;
          case 'Link': {
            const marks = children(node, 'LinkMark');
            const url = child(node, 'URL');
            if (marks.length < 2 || touches(state, node.from, node.to)) break;
            const href = url ? doc.sliceString(url.from, url.to) : '';
            if (!url) {
              // [text] reference-style: just hide brackets
              break;
            }
            decos.push(hide.range(marks[0].from, marks[0].to));
            decos.push(hide.range(marks[1].from, node.to));
            if (marks[0].to < marks[1].from) {
              decos.push(Decoration.mark({ class: isExternalUrl(href) ? 'cm-lp-link is-external' : 'cm-lp-link', attributes: { 'data-href': href } }).range(marks[0].to, marks[1].from));
            }
            return false;
          }
          case 'Image': {
            if (touches(state, node.from, node.to)) break;
            const url = child(node, 'URL');
            if (!url) break;
            const marks = children(node, 'LinkMark');
            const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : '';
            decos.push(Decoration.replace({ widget: new ImageWidget(doc.sliceString(url.from, url.to), alt, path) }).range(node.from, node.to));
            return false;
          }
          case 'URL': {
            const parent = node.parent?.name;
            if (parent === 'Link' || parent === 'Image') break;
            const href = doc.sliceString(node.from, node.to);
            decos.push(Decoration.mark({ class: 'cm-lp-link is-external', attributes: { 'data-href': href } }).range(node.from, node.to));
            break;
          }
          case 'WikiLink': {
            const inner = doc.sliceString(node.from + 2, node.to - 2);
            const { link, subpath, display } = parseLinkText(inner);
            const resolved = !link || !!app.vault?.resolveLink(link, path);
            const cls = `cm-wikilink${resolved ? '' : ' is-unresolved'}`;
            const attrs = { 'data-href': inner.split('|')[0].replace(/\\$/, '') };
            if (touches(state, node.from, node.to)) {
              decos.push(Decoration.mark({ class: `${cls} is-editing`, attributes: attrs }).range(node.from + 2, node.to - 2));
              break;
            }
            const pipe = inner.search(/\\?\|/);
            if (display != null && pipe >= 0) {
              const pipeLen = inner[pipe] === '\\' ? 2 : 1;
              const textFrom = node.from + 2 + pipe + pipeLen;
              decos.push(hide.range(node.from, textFrom));
              if (textFrom < node.to - 2) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(textFrom, node.to - 2));
              decos.push(hide.range(node.to - 2, node.to));
            } else {
              decos.push(hide.range(node.from, node.from + 2));
              if (subpath && !link) {
                decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(node.from + 2, node.to - 2));
              } else if (subpath) {
                const hashAt = node.from + 2 + inner.indexOf('#');
                decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(node.from + 2, node.to - 2));
                void hashAt;
              } else {
                decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(node.from + 2, node.to - 2));
              }
              decos.push(hide.range(node.to - 2, node.to));
            }
            return false;
          }
          case 'Embed': {
            if (touches(state, node.from, node.to)) {
              decos.push(Decoration.mark({ class: 'cm-wikilink is-editing' }).range(node.from + 3, node.to - 2));
              break;
            }
            const inner = doc.sliceString(node.from + 3, node.to - 2);
            decos.push(Decoration.replace({ widget: new EmbedWidget(inner, path, version) }).range(node.from, node.to));
            return false;
          }
          case 'InlineMath': {
            if (touches(state, node.from, node.to)) break;
            const raw = doc.sliceString(node.from, node.to);
            const display = raw.startsWith('$$');
            const tex = display ? raw.slice(2, -2) : raw.slice(1, -1);
            decos.push(Decoration.replace({ widget: new MathWidget(tex, display) }).range(node.from, node.to));
            return false;
          }
          case 'BlockMath':
            return false;
          case 'HashTag':
            decos.push(Decoration.mark({ class: 'cm-hashtag', attributes: { 'data-tag': doc.sliceString(node.from, node.to) } }).range(node.from, node.to));
            break;
          case 'Blockquote': {
            for (let pos = node.from; pos <= node.to; ) {
              const line = doc.lineAt(pos);
              addLineClass(line.from, 'cm-blockquote HyperMD-quote');
              pos = line.to + 1;
            }
            break;
          }
          case 'QuoteMark': {
            if (lineTouched(state, node.from)) break;
            const end = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            decos.push(hide.range(node.from, end));
            break;
          }
          case 'ListMark': {
            const item = node.parent;
            const task = item ? child(item, 'Task') : null;
            if (task) {
              const marker = child(task, 'TaskMarker');
              if (marker && !touches(state, node.from, marker.to)) {
                const ch = doc.sliceString(marker.from + 1, marker.from + 2);
                decos.push(hide.range(node.from, marker.from));
                decos.push(Decoration.replace({ widget: new CheckboxWidget(ch !== ' ', ch) }).range(marker.from, marker.to));
              }
              if (marker) {
                const ch = doc.sliceString(marker.from + 1, marker.from + 2);
                addLineClass(node.from, ch !== ' ' ? 'cm-task-line is-checked HyperMD-task-line' : 'cm-task-line HyperMD-task-line');
              }
              break;
            }
            const text = doc.sliceString(node.from, node.to);
            if (/^[-*+]$/.test(text) && !touches(state, node.from, node.to + 1)) decos.push(bullet.range(node.from, node.to));
            break;
          }
          case 'HorizontalRule':
            if (!lineTouched(state, node.from)) decos.push(hrDeco.range(node.from, node.to));
            break;
          case 'FencedCode': {
            const startLine = doc.lineAt(node.from);
            const endLine = doc.lineAt(node.to);
            const active = touches(state, node.from, node.to);
            for (let n = startLine.number; n <= endLine.number; n++) {
              const l = doc.line(n);
              const cls = ['cm-codeblock', 'HyperMD-codeblock'];
              if (n === startLine.number) cls.push('cm-codeblock-begin', 'HyperMD-codeblock-begin');
              if (n === endLine.number) cls.push('cm-codeblock-end', 'HyperMD-codeblock-end');
              addLineClass(l.from, cls.join(' '));
            }
            const info = child(node, 'CodeInfo');
            const lang = info ? doc.sliceString(info.from, info.to) : '';
            const codeText = child(node, 'CodeText');
            const getCode = () => (codeText ? view.state.sliceDoc(codeText.from, codeText.to) : '');
            if (!active) {
              const marks = children(node, 'CodeMark');
              if (marks[0]) decos.push(Decoration.replace({}).range(startLine.from, startLine.to));
              if (marks.length > 1 && endLine.number !== startLine.number) decos.push(hide.range(endLine.from, endLine.to));
              addLineClass(startLine.from, 'cm-codeblock-fence-hidden');
              if (endLine.number !== startLine.number && marks.length > 1) addLineClass(endLine.from, 'cm-codeblock-fence-hidden');
            }
            decos.push(Decoration.widget({ widget: new LangWidget(lang, getCode), side: 1 }).range(startLine.to));
            return false;
          }
          case 'Comment':
          case 'CommentBlock':
            decos.push(Decoration.mark({ class: 'cm-comment-text' }).range(node.from, node.to));
            return false;
        }
        return undefined;
      },
    });
  }

  for (const [from, classes] of lineClasses) decos.push(Decoration.line({ class: [...classes].join(' ') }).range(from));
  return Decoration.set(decos, true);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = safeBuild(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.startState.field(focusField) !== u.state.field(focusField) ||
        u.startState.field(versionField) !== u.state.field(versionField)
      ) {
        this.decorations = safeBuild(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

function safeBuild(view: EditorView): DecorationSet {
  try {
    return buildInline(view);
  } catch (e) {
    console.error('[cairn] live preview failed', e);
    return Decoration.none;
  }
}

// ------------------------------------------------------------------ block widgets

interface BlockCandidate {
  kind: 'properties' | 'table' | 'callout' | 'math' | 'codeblock';
  lang?: string;
  from: number;
  to: number;
  text: string;
}

/** Find the multi-line blocks that render as widgets. Only redone when the document changes. */
function findBlocks(state: EditorState): BlockCandidate[] {
  const doc = state.doc;
  const out: BlockCandidate[] = [];
  syntaxTree(state).iterate({
    enter: (ref) => {
      const n = ref.node;
      if (n.name === 'Frontmatter') {
        const text = doc.sliceString(n.from, n.to);
        if (splitFrontmatter(`${text}\n`).yaml != null) out.push({ kind: 'properties', from: n.from, to: doc.lineAt(n.to).to, text });
        return false;
      }
      if (n.name === 'BlockMath') {
        const from = doc.lineAt(n.from).from;
        const to = doc.lineAt(n.to).to;
        const raw = doc.sliceString(n.from, n.to).trim();
        const tex = raw.slice(2, raw.endsWith('$$') && raw.length >= 4 ? -2 : undefined);
        out.push({ kind: 'math', from, to, text: tex });
        return false;
      }
      if (n.name === 'Table') {
        const from = doc.lineAt(n.from).from;
        const to = doc.lineAt(n.to).to;
        out.push({ kind: 'table', from, to, text: doc.sliceString(from, to) });
        return false;
      }
      if (n.name === 'Blockquote') {
        const first = doc.lineAt(n.from);
        if (/^\s*>\s*\[![\w-]+\][+-]?/.test(first.text) && !doc.sliceString(first.from, n.from).trim()) {
          const to = doc.lineAt(n.to).to;
          out.push({ kind: 'callout', from: first.from, to, text: doc.sliceString(first.from, to) });
        }
        return false;
      }
      if (n.name === 'FencedCode') {
        const info = n.getChild('CodeInfo');
        const lang = info ? doc.sliceString(info.from, info.to).trim().split(/\s+/)[0] : '';
        if (lang && codeBlockRenderer(lang)) {
          const code = n.getChild('CodeText');
          out.push({ kind: 'codeblock', lang, from: doc.lineAt(n.from).from, to: doc.lineAt(n.to).to, text: code ? doc.sliceString(code.from, code.to) : '' });
        }
        return false;
      }
      if (n.name === 'Paragraph' || n.name.startsWith('ATXHeading')) return false;
      return undefined;
    },
  });
  out.sort((a, b) => a.from - b.from);
  return out;
}

function blockDecos(state: EditorState, blocks: BlockCandidate[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const path = state.facet(notePath);
  let last = -1;
  for (const b of blocks) {
    if (b.from <= last) continue;
    if (touches(state, b.from, b.to)) {
      if (b.kind === 'math' && b.text.trim()) {
        builder.add(b.to, b.to, Decoration.widget({ widget: new MathPreviewWidget(b.text), block: true, side: 1 }));
        last = b.to;
      } else if (b.kind === 'codeblock' && b.text.trim()) {
        builder.add(b.to, b.to, Decoration.widget({ widget: new CodeBlockWidget(b.lang!, b.text, path, true), block: true, side: 1 }));
        last = b.to;
      }
      continue;
    }
    const widget = b.kind === 'codeblock' ? new CodeBlockWidget(b.lang!, b.text, path, false) : b.kind === 'math' ? new MathWidget(b.text, true) : b.kind === 'properties' ? new PropertiesWidget(b.text, path) : b.kind === 'table' ? new TableWidget(b.text, path) : new CalloutWidget(b.text, path);
    builder.add(b.from, b.to, Decoration.replace({ widget, block: true }));
    last = b.to;
  }
  return builder.finish();
}

const blockField = StateField.define<{ blocks: BlockCandidate[]; deco: DecorationSet }>({
  create: (state) => {
    const blocks = findBlocks(state);
    return { blocks, deco: blockDecos(state, blocks) };
  },
  update(value, tr) {
    const structural = tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState) || tr.effects.some((e) => e.is(vaultVersion));
    if (structural) {
      const blocks = findBlocks(tr.state);
      return { blocks, deco: blockDecos(tr.state, blocks) };
    }
    if (tr.selection || tr.startState.field(focusField) !== tr.state.field(focusField)) {
      return { blocks: value.blocks, deco: blockDecos(tr.state, value.blocks) };
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// ------------------------------------------------------------------ clicks

function linkAt(view: EditorView, pos: number): { kind: 'wiki' | 'url' | 'tag'; value: string } | null {
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1);
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === 'WikiLink' || n.name === 'Embed') {
      const off = n.name === 'Embed' ? 3 : 2;
      return { kind: 'wiki', value: view.state.sliceDoc(n.from + off, n.to - 2).split('|')[0] };
    }
    if (n.name === 'Link') {
      const url = child(n, 'URL');
      if (url) return { kind: 'url', value: view.state.sliceDoc(url.from, url.to) };
    }
    if (n.name === 'URL') return { kind: 'url', value: view.state.sliceDoc(n.from, n.to) };
    if (n.name === 'HashTag') return { kind: 'tag', value: view.state.sliceDoc(n.from, n.to) };
  }
  node = null;
  return null;
}

function follow(view: EditorView, link: { kind: string; value: string }, newTab: boolean): void {
  const path = view.state.facet(notePath);
  if (link.kind === 'tag') {
    app.workspace.searchFor(`tag:${link.value}`);
  } else if (link.kind === 'url' && isExternalUrl(link.value)) {
    app.openExternal(link.value);
  } else {
    let v = link.value;
    if (link.kind === 'url') {
      try {
        v = decodeURI(v);
      } catch {
        /* raw */
      }
    }
    void app.workspace.openLinkText(v, path, { newTab });
  }
}

const clickHandler = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 && e.button !== 1) return false;
    const target = e.target as HTMLElement;
    const mod = e.ctrlKey || e.metaKey;
    const rendered = target.closest<HTMLElement>('.cm-wikilink:not(.is-editing), .cm-lp-link, .cm-hashtag');
    if (rendered && (!rendered.classList.contains('cm-hashtag') || !lineTouched(view.state, view.posAtDOM(rendered)))) {
      const pos = view.posAtDOM(rendered);
      const link = linkAt(view, pos) ?? (rendered.dataset.href ? { kind: rendered.classList.contains('cm-lp-link') ? 'url' : 'wiki', value: rendered.dataset.href } : null);
      if (link) {
        e.preventDefault();
        follow(view, link, mod || e.button === 1);
        return true;
      }
    }
    if (mod) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos != null) {
        const link = linkAt(view, pos);
        if (link) {
          e.preventDefault();
          follow(view, link, true);
          return true;
        }
      }
    }
    return false;
  },
  mouseover(e, view) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.cm-wikilink');
    if (!el || !(e.ctrlKey || e.metaKey)) return false;
    app.emit('hover-link', { linktext: el.dataset.href ?? '', sourcePath: view.state.facet(notePath), target: el });
    return false;
  },
});

export function livePreview(): Extension {
  return [inlinePlugin, blockField, clickHandler, EditorView.editorAttributes.of({ class: 'is-live-preview' })];
}

/** Always-on pieces (needed by both live preview and source mode). */
export function editorCore(): Extension {
  return [focusField, focusTracker, versionField];
}

export { calloutIcon, calloutKind };
