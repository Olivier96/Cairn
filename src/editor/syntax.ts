import type { MarkdownConfig, InlineContext, BlockContext, Line } from '@lezer/markdown';
import { Tag, tags as t } from '@lezer/highlight';
import { parseMixed } from '@lezer/common';
import { yamlLanguage } from '@codemirror/lang-yaml';
import { inlineMathEnd } from '../core/math';

export const cairnTags = {
  wikilink: Tag.define(t.link),
  embed: Tag.define(t.link),
  highlight: Tag.define(),
  hashtag: Tag.define(),
  comment: Tag.define(t.comment),
  frontmatter: Tag.define(t.meta),
  math: Tag.define(),
};

const WikiLinks: MarkdownConfig = {
  defineNodes: [
    { name: 'WikiLink', style: cairnTags.wikilink },
    { name: 'Embed', style: cairnTags.embed },
    { name: 'WikiLinkMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx: InlineContext, next: number, pos: number) {
        const start = pos;
        let p = pos;
        let embed = false;
        if (next === 33 /* ! */) {
          if (cx.char(p + 1) !== 91 || cx.char(p + 2) !== 91) return -1;
          embed = true;
          p++;
        } else if (next !== 91 || cx.char(p + 1) !== 91) return -1;
        const rest = cx.slice(p + 2, cx.end);
        const close = rest.indexOf(']]');
        if (close <= 0) return -1;
        const inner = rest.slice(0, close);
        if (inner.includes('[[') || inner.includes('\n')) return -1;
        const end = p + 2 + close + 2;
        return cx.addElement(
          cx.elt(embed ? 'Embed' : 'WikiLink', start, end, [cx.elt('WikiLinkMark', start, p + 2), cx.elt('WikiLinkMark', end - 2, end)]),
        );
      },
    },
  ],
};

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };

const Highlights: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: cairnTags.highlight },
    { name: 'HighlightMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const sBefore = /^\s?$/.test(before);
        const sAfter = /^\s?$/.test(after);
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !sAfter, !sBefore);
      },
      after: 'Emphasis',
    },
  ],
};

const TAG_BODY = /^[\p{L}\p{N}_\/\-]+/u;

const HashTags: MarkdownConfig = {
  defineNodes: [{ name: 'HashTag', style: cairnTags.hashtag }],
  parseInline: [
    {
      name: 'HashTag',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 35) return -1;
        if (pos > cx.offset) {
          const prev = cx.slice(pos - 1, pos);
          if (!/[\s,(]/.test(prev)) return -1;
        }
        const m = TAG_BODY.exec(cx.slice(pos + 1, Math.min(cx.end, pos + 200)));
        if (!m || !/[^\d]/.test(m[0])) return -1;
        return cx.addElement(cx.elt('HashTag', pos, pos + 1 + m[0].length));
      },
    },
  ],
};

const Comments: MarkdownConfig = {
  defineNodes: [
    { name: 'Comment', style: cairnTags.comment },
    { name: 'CommentBlock', block: true, style: cairnTags.comment },
  ],
  parseInline: [
    {
      name: 'Comment',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 37 || cx.char(pos + 1) !== 37) return -1;
        const rest = cx.slice(pos + 2, cx.end);
        const close = rest.indexOf('%%');
        if (close < 0) return -1;
        return cx.addElement(cx.elt('Comment', pos, pos + 2 + close + 2));
      },
    },
  ],
  parseBlock: [
    {
      name: 'CommentBlock',
      before: 'Blockquote',
      parse(cx: BlockContext, line: Line) {
        const text = line.text.slice(line.pos);
        if (!text.startsWith('%%') || text.slice(2).includes('%%')) return false;
        const start = cx.lineStart + line.pos;
        while (cx.nextLine()) {
          if (line.text.includes('%%')) {
            const end = cx.lineStart + line.text.indexOf('%%') + 2;
            cx.nextLine();
            cx.addElement(cx.elt('CommentBlock', start, end));
            return true;
          }
        }
        cx.addElement(cx.elt('CommentBlock', start, cx.prevLineEnd()));
        return true;
      },
    },
  ],
};

const FM_RE = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/;

const Frontmatter: MarkdownConfig = {
  defineNodes: [
    { name: 'Frontmatter', block: true, style: cairnTags.frontmatter },
    { name: 'FrontmatterMark', style: t.processingInstruction },
    { name: 'FrontmatterContent' },
  ],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx: BlockContext, line: Line) {
        if (cx.lineStart !== 0 || !/^---\s*$/.test(line.text)) return false;
        const input = (cx as unknown as { input: { length: number; read(f: number, t: number): string } }).input;
        const head = input.read(0, Math.min(input.length, 200000));
        const m = FM_RE.exec(head);
        if (!m) return false;
        const end = m[0].length;
        const children = [cx.elt('FrontmatterMark', 0, line.text.length)];
        const contentStart = line.text.length + 1;
        while (cx.lineStart + line.text.length < end && cx.nextLine()) {
          /* consume */
        }
        const closeStart = cx.lineStart;
        if (closeStart > contentStart) children.push(cx.elt('FrontmatterContent', contentStart, closeStart - 1));
        children.push(cx.elt('FrontmatterMark', closeStart, closeStart + line.text.trimEnd().length));
        cx.addElement(cx.elt('Frontmatter', 0, end, children));
        cx.nextLine();
        return true;
      },
    },
  ],
  wrap: parseMixed((node) =>
    node.name === 'Frontmatter' ? { parser: yamlLanguage.parser, overlay: (n) => n.type.name === 'FrontmatterContent' } : null,
  ),
};

const MathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'InlineMath', style: cairnTags.math },
    { name: 'BlockMath', block: true, style: cairnTags.math },
    { name: 'MathMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'InlineCode',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 36) return -1;
        if (pos > cx.offset && cx.char(pos - 1) === 92) return -1;
        const text = cx.slice(pos, cx.end);
        const end = inlineMathEnd(text, 0);
        if (end < 0) return -1;
        const markLen = text[1] === '$' ? 2 : 1;
        return cx.addElement(cx.elt('InlineMath', pos, pos + end, [cx.elt('MathMark', pos, pos + markLen), cx.elt('MathMark', pos + end - markLen, pos + end)]));
      },
    },
  ],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'FencedCode',
      parse(cx: BlockContext, line: Line) {
        const text = line.text.slice(line.pos);
        if (!text.startsWith('$$')) return false;
        const start = cx.lineStart + line.pos;
        const rest = text.slice(2).trimEnd();
        if (rest.endsWith('$$') && rest.length >= 2) {
          const end = cx.lineStart + line.text.trimEnd().length;
          cx.nextLine();
          cx.addElement(cx.elt('BlockMath', start, end, [cx.elt('MathMark', start, start + 2), cx.elt('MathMark', end - 2, end)]));
          return true;
        }
        while (cx.nextLine()) {
          const l = line.text.slice(line.pos).trimEnd();
          if (l.endsWith('$$')) {
            const end = cx.lineStart + line.pos + l.length;
            cx.nextLine();
            cx.addElement(cx.elt('BlockMath', start, end, [cx.elt('MathMark', start, start + 2), cx.elt('MathMark', end - 2, end)]));
            return true;
          }
        }
        cx.addElement(cx.elt('BlockMath', start, cx.prevLineEnd(), [cx.elt('MathMark', start, start + 2)]));
        return true;
      },
    },
  ],
};

export const cairnMarkdownExtensions: MarkdownConfig[] = [Frontmatter, MathSyntax, WikiLinks, Highlights, HashTags, Comments];
