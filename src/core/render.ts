import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import DOMPurify from 'dompurify';
import { highlightCode, classHighlighter } from '@lezer/highlight';
import { app } from '../app';
import { parseLinkText, parseYaml, sectionRange, slug, splitFrontmatter, stripBlockIds, isExternalUrl } from './parse';
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS } from './vault';
import { languageFor } from '../editor/languages';
import { h, icon } from '../ui/dom';
import { inlineMathEnd, renderMathIn } from './math';
import { codeBlockRenderer, embedRenderer, renderCodeBlock } from './extensions';

export interface RenderOptions {
  sourcePath: string;
  depth?: number;
  /** Line number in the source file where `text` starts (for task toggling). */
  lineOffset?: number;
  /** Called when a checkbox is toggled; receives the file line number. */
  onToggleTask?: (line: number, checked: boolean) => void;
  /** Show frontmatter as a properties block */
  showProperties?: boolean;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

type StateInline = any;
type Token = any;

type MD = InstanceType<typeof MarkdownIt>;

function createMarkdown(breaks: boolean): MD {
  const md = new MarkdownIt({ html: true, linkify: true, breaks, typographer: false });
  md.use(footnote);

  // $inline$ and $$display$$ math (rendered with KaTeX after sanitizing)
  md.inline.ruler.before('escape', 'math_inline', (state: StateInline, silent: boolean) => {
    const src: string = state.src;
    const pos: number = state.pos;
    if (src.charCodeAt(pos) !== 0x24) return false;
    if (pos > 0 && src.charCodeAt(pos - 1) === 0x5c) return false;
    const end = inlineMathEnd(src.slice(0, state.posMax), pos);
    if (end < 0) return false;
    if (!silent) {
      const display = src.charCodeAt(pos + 1) === 0x24;
      const t = state.push('math_inline', '', 0);
      t.content = src.slice(pos + (display ? 2 : 1), end - (display ? 2 : 1));
      t.meta = { display };
    }
    state.pos = end;
    return true;
  });
  md.renderer.rules.math_inline = (tokens: Token[], idx: number) => {
    const t = tokens[idx];
    return t.meta?.display
      ? `<span class="math math-block math-inline-display" data-tex="${esc(t.content)}"></span>`
      : `<span class="math math-inline" data-tex="${esc(t.content)}"></span>`;
  };
  md.block.ruler.before('fence', 'math_block', (state: any, startLine: number, endLine: number, silent: boolean) => {
    const start = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const first = state.src.slice(start, max);
    if (!first.startsWith('$$')) return false;
    if (silent) return true;
    let content: string;
    let next = startLine;
    const rest = first.slice(2);
    if (rest.trimEnd().endsWith('$$') && rest.trim().length >= 2) {
      content = rest.trimEnd().slice(0, -2);
    } else {
      const lines = [rest];
      let closed = false;
      while (++next < endLine) {
        const s = state.bMarks[next] + state.tShift[next];
        const e = state.eMarks[next];
        if (s < e && state.sCount[next] < state.blkIndent) break;
        const line = state.src.slice(s, e);
        if (line.trimEnd().endsWith('$$')) {
          lines.push(line.trimEnd().slice(0, -2));
          closed = true;
          break;
        }
        lines.push(line);
      }
      if (!closed) return false;
      content = lines.join('\n');
    }
    state.line = next + 1;
    const t = state.push('math_block', 'div', 0);
    t.block = true;
    t.content = content;
    t.map = [startLine, state.line];
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.math_block = (tokens: Token[], idx: number) => `<div class="math math-block" data-tex="${esc(tokens[idx].content)}"></div>\n`;

  md.inline.ruler.before('link', 'wikilink', (state: StateInline, silent: boolean) => {
    const src: string = state.src;
    let pos: number = state.pos;
    let embed = false;
    if (src.charCodeAt(pos) === 0x21) {
      if (src.charCodeAt(pos + 1) !== 0x5b || src.charCodeAt(pos + 2) !== 0x5b) return false;
      embed = true;
      pos++;
    }
    if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
    const end = src.indexOf(']]', pos + 2);
    if (end < 0) return false;
    const inner = src.slice(pos + 2, end);
    if (!inner || inner.includes('\n') || inner.includes('[[')) return false;
    if (!silent) {
      const t = state.push(embed ? 'cairn_embed' : 'wikilink', '', 0);
      t.content = inner;
    }
    state.pos = end + 2;
    return true;
  });

  md.renderer.rules.wikilink = (tokens: Token[], idx: number) => {
    const { link, subpath, display } = parseLinkText(tokens[idx].content);
    const sub = subpath.replace(/^#\^?/, '').replace(/#/g, ' > ');
    const text = display ?? (link ? link + (sub ? ` > ${sub}` : '') : sub);
    return `<a class="internal-link" data-href="${esc(link + subpath)}" href="#">${esc(text)}</a>`;
  };
  md.renderer.rules.cairn_embed = (tokens: Token[], idx: number) =>
    `<span class="internal-embed" data-src="${esc(tokens[idx].content)}"></span>`;

  // ==highlight==
  md.inline.ruler.before('emphasis', 'mark', (state: StateInline, silent: boolean) => {
    const src: string = state.src;
    const pos: number = state.pos;
    if (src.charCodeAt(pos) !== 0x3d || src.charCodeAt(pos + 1) !== 0x3d) return false;
    const m = /^==(?=[^\s=])([\s\S]*?[^\s])==/.exec(src.slice(pos, state.posMax));
    if (!m) return false;
    if (!silent) {
      state.push('mark_open', 'mark', 1);
      const oldPos = state.pos;
      const oldMax = state.posMax;
      state.pos = pos + 2;
      state.posMax = pos + 2 + m[1].length;
      state.md.inline.tokenize(state);
      state.pos = oldPos;
      state.posMax = oldMax;
      state.push('mark_close', 'mark', -1);
    }
    state.pos = pos + m[0].length;
    return true;
  });

  // #tags
  md.inline.ruler.push('hashtag', (state: StateInline, silent: boolean) => {
    const src: string = state.src;
    const pos: number = state.pos;
    if (src.charCodeAt(pos) !== 0x23) return false;
    if (pos > 0 && !/[\s,(]/.test(src[pos - 1])) return false;
    const m = /^#([\p{L}\p{N}_\/\-]+)/u.exec(src.slice(pos, state.posMax));
    if (!m || !/[^\d]/.test(m[1])) return false;
    if (!silent) {
      const t = state.push('hashtag', '', 0);
      t.content = m[1];
    }
    state.pos = pos + m[0].length;
    return true;
  });
  md.renderer.rules.hashtag = (tokens: Token[], idx: number) =>
    `<a class="tag" data-tag="#${esc(tokens[idx].content)}" href="#">#${esc(tokens[idx].content)}</a>`;

  // Line numbers on blocks, heading ids.
  md.core.ruler.push('cairn_lines', (state: any) => {
    for (const t of state.tokens as Token[]) {
      if (t.map && (t.type === 'list_item_open' || t.type === 'paragraph_open' || t.type === 'heading_open')) {
        t.attrSet('data-line', String(t.map[0]));
      }
    }
    const toks = state.tokens as Token[];
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].type === 'heading_open' && toks[i + 1]?.type === 'inline') {
        toks[i].attrSet('data-heading', toks[i + 1].content);
        toks[i].attrSet('id', slug(toks[i + 1].content));
      }
    }
  });

  const defaultLinkOpen = md.renderer.rules.link_open ?? ((t: Token[], i: number, o: any, _e: any, self: any) => self.renderToken(t, i, o));
  md.renderer.rules.link_open = (tokens: Token[], idx: number, opts: any, env: any, self: any) => {
    const t = tokens[idx];
    const href: string = t.attrGet('href') ?? '';
    if (href && !isExternalUrl(href) && !href.startsWith('#')) {
      let decoded = href;
      try {
        decoded = decodeURI(href);
      } catch {
        /* keep raw */
      }
      t.attrSet('class', 'internal-link');
      t.attrSet('data-href', decoded);
      t.attrSet('href', '#');
    } else if (isExternalUrl(href)) {
      t.attrSet('class', 'external-link');
      t.attrSet('rel', 'noopener noreferrer');
    }
    return defaultLinkOpen(tokens, idx, opts, env, self);
  };

  md.renderer.rules.image = (tokens: Token[], idx: number) => {
    const t = tokens[idx];
    const src: string = t.attrGet('src') ?? '';
    const alt: string = t.content ?? '';
    if (!isExternalUrl(src)) {
      let decoded = src;
      try {
        decoded = decodeURI(src);
      } catch {
        /* keep raw */
      }
      return `<span class="internal-embed" data-src="${esc(decoded)}${alt && /^\d+(x\d+)?$/.test(alt) ? `|${esc(alt)}` : ''}"></span>`;
    }
    if (src.startsWith('data:image/')) return `<img src="${esc(src)}" alt="${esc(alt)}">`;
    return `<span class="external-image" title="${esc(src)}">${icon('Image', 14).outerHTML} ${esc(alt || src)}</span>`;
  };

  md.renderer.rules.fence = (tokens: Token[], idx: number) => {
    const t = tokens[idx];
    const lang = (t.info || '').trim().split(/\s+/)[0];
    if (lang && codeBlockRenderer(lang)) return `<div class="cairn-codeblock-pending" data-lang="${esc(lang)}" data-source="${esc(encodeURIComponent(t.content))}"></div>`;
    return `<pre class="code-block" data-lang="${esc(lang)}"><code>${highlight(t.content, lang)}</code></pre>`;
  };

  return md;
}

export function highlight(code: string, lang: string): string {
  const language = languageFor(lang);
  if (!language) return esc(code);
  let out = '';
  try {
    const tree = language.parser.parse(code);
    highlightCode(
      code,
      tree,
      classHighlighter,
      (text, classes) => {
        out += classes ? `<span class="${classes}">${esc(text)}</span>` : esc(text);
      },
      () => {
        out += '\n';
      },
    );
    return out;
  } catch {
    return esc(code);
  }
}

let mdStrict: MD | null = null;
let mdBreaks: MD | null = null;

function markdown(): MD {
  if (app.settings?.strictLineBreaks) return (mdStrict ??= createMarkdown(false));
  return (mdBreaks ??= createMarkdown(true));
}

DOMPurify.addHook('uponSanitizeElement', (node) => {
  // Keep iframes only for blob: PDFs we create ourselves (added after sanitizing).
  if ((node as Element).tagName === 'IFRAME') (node as Element).remove();
});

const REMOTE = /^\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i;
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  // Raw HTML in a note can't make the app reach the network: drop remote
  // sources (images, video posters, srcsets…). Plain links stay clickable and
  // only open after you confirm.
  const name = data.attrName;
  if (name === 'href' && (node as Element).tagName === 'A') return;
  if (['src', 'srcset', 'poster', 'data', 'background', 'action', 'formaction', 'href', 'xlink:href', 'cite', 'longdesc', 'ping'].includes(name)) {
    if (REMOTE.test(data.attrValue) || name === 'ping' || name === 'srcset') data.keepAttr = false;
  }
  if (name === 'style' && /url\s*\(/i.test(data.attrValue)) data.keepAttr = false;
});

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-href', 'data-src', 'data-line', 'data-tag', 'data-heading', 'data-lang', 'target', 'rel'],
    FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'button', 'select', 'link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'applet', 'script', 'noscript', 'template'],
    FORBID_ATTR: ['ping', 'srcset', 'formaction', 'background', 'poster'],
    ALLOW_DATA_ATTR: true,
  });
}

const CALLOUT_ICONS: Record<string, string> = {
  note: 'Pencil', abstract: 'ClipboardList', summary: 'ClipboardList', tldr: 'ClipboardList', info: 'Info',
  todo: 'CircleCheck', tip: 'Flame', hint: 'Flame', important: 'Flame', success: 'Check', check: 'Check', done: 'Check',
  question: 'CircleHelp', help: 'CircleHelp', faq: 'CircleHelp', warning: 'TriangleAlert', caution: 'TriangleAlert',
  attention: 'TriangleAlert', failure: 'X', fail: 'X', missing: 'X', danger: 'Zap', error: 'Zap', bug: 'Bug',
  example: 'List', quote: 'Quote', cite: 'Quote',
};

const CALLOUT_ALIASES: Record<string, string> = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure',
  error: 'danger', cite: 'quote',
};

export function calloutIcon(type: string): SVGElement {
  return icon(CALLOUT_ICONS[type.toLowerCase()] ?? 'Pencil', 18);
}

export function calloutKind(type: string): string {
  const t = type.toLowerCase();
  return CALLOUT_ALIASES[t] ?? t;
}

/** Render markdown into `el`. Returns once embeds have been filled in. */
export async function renderMarkdown(text: string, el: HTMLElement, opts: RenderOptions): Promise<void> {
  const depth = opts.depth ?? 0;
  let body = text;
  let lineOffset = opts.lineOffset ?? 0;
  const fm = splitFrontmatter(text);
  if (fm.end) {
    if (opts.showProperties) el.appendChild(renderProperties(text.slice(0, fm.end)));
    lineOffset += text.slice(0, fm.end).split('\n').length - 1;
    body = text.slice(fm.end);
  }
  // Strip %% comments while keeping line positions.
  body = body.replace(/%%[\s\S]*?%%/g, (m) => m.replace(/[^\n]/g, ''));
  body = stripBlockIds(body);
  const container = h('div', { class: 'markdown-rendered' });
  container.innerHTML = sanitize(markdown().render(body));
  el.appendChild(container);
  postProcess(container, { ...opts, lineOffset, depth });
  await fillEmbeds(container, { ...opts, depth });
}

function postProcess(root: HTMLElement, opts: RenderOptions & { lineOffset: number }): void {
  renderMathIn(root);
  // Callouts
  root.querySelectorAll('blockquote').forEach((bq) => {
    const first = bq.firstElementChild;
    if (!first || first.tagName !== 'P') return;
    const html = first.innerHTML;
    const m = /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n<]*?)(?:<br>\n?|\n|$)/i.exec(html);
    if (!m) return;
    const type = m[1].toLowerCase();
    const fold = m[2];
    const title = m[3].trim() || type.charAt(0).toUpperCase() + type.slice(1);
    first.innerHTML = html.slice(m[0].length);
    if (!first.innerHTML.trim()) first.remove();
    const callout = h('div', { class: `callout${fold ? ' is-collapsible' : ''}${fold === '-' ? ' is-collapsed' : ''}`, 'data-callout': calloutKind(type) });
    const titleEl = h('div', { class: 'callout-title' }, h('span', { class: 'callout-icon' }, calloutIcon(type)), h('span', { class: 'callout-title-inner' }));
    (titleEl.lastChild as HTMLElement).innerHTML = sanitize(markdown().renderInline(title));
    if (fold) {
      titleEl.appendChild(h('span', { class: 'callout-fold' }, icon('ChevronDown', 16)));
      titleEl.addEventListener('click', () => callout.classList.toggle('is-collapsed'));
    }
    const content = h('div', { class: 'callout-content' });
    while (bq.firstChild) content.appendChild(bq.firstChild);
    callout.append(titleEl, content);
    bq.replaceWith(callout);
  });

  // Task checkboxes
  root.querySelectorAll<HTMLLIElement>('li[data-line]').forEach((li) => {
    const target = li.firstElementChild?.tagName === 'P' ? (li.firstElementChild as HTMLElement) : li;
    const firstText = target.firstChild;
    if (!firstText || firstText.nodeType !== Node.TEXT_NODE) return;
    const m = /^\[(.)\]\s?/.exec(firstText.textContent ?? '');
    if (!m) return;
    firstText.textContent = (firstText.textContent ?? '').slice(m[0].length);
    const status = m[1];
    const checked = status !== ' ';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-checkbox';
    box.checked = checked;
    const line = Number(li.dataset.line) + opts.lineOffset;
    if (opts.onToggleTask) {
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        opts.onToggleTask!(line, box.checked);
      });
    } else box.disabled = true;
    li.classList.add('task-list-item');
    if (checked) li.classList.add('is-checked');
    li.dataset.task = status;
    li.parentElement?.classList.add('contains-task-list');
    target.insertBefore(box, target.firstChild);
  });

  // Links
  root.querySelectorAll<HTMLAnchorElement>('a.internal-link').forEach((a) => {
    const { link } = parseLinkText(a.dataset.href ?? '');
    if (link && !app.vault.resolveLink(link, opts.sourcePath)) a.classList.add('is-unresolved');
  });
  root.querySelectorAll<HTMLAnchorElement>('a[href^="http"], a[href^="mailto:"]').forEach((a) => a.classList.add('external-link'));
  root.querySelectorAll<HTMLTableElement>('table').forEach((t) => {
    if (!t.parentElement?.classList.contains('table-wrapper')) {
      const wrap = h('div', { class: 'table-wrapper' });
      t.replaceWith(wrap);
      wrap.appendChild(t);
    }
  });
}

async function fillEmbeds(root: HTMLElement, opts: RenderOptions): Promise<void> {
  const embeds = [...root.querySelectorAll<HTMLElement>('span.internal-embed')];
  const blocks = [...root.querySelectorAll<HTMLElement>('.cairn-codeblock-pending')];
  await Promise.all([
    ...embeds.map((el) => fillEmbed(el, el.dataset.src ?? '', opts)),
    ...blocks.map((el) => {
      const lang = el.dataset.lang ?? '';
      // Encoded so the sanitizer keeps it (it drops attribute values containing "-->").
      const source = decodeURIComponent(el.dataset.source ?? '');
      el.classList.remove('cairn-codeblock-pending');
      el.removeAttribute('data-source');
      return renderCodeBlock(lang, source, el, { sourcePath: opts.sourcePath, inEditor: false });
    }),
  ]);
}

export async function fillEmbed(el: HTMLElement, src: string, opts: RenderOptions): Promise<void> {
  const { link, subpath, display } = parseLinkText(src);
  const vault = app.vault;
  const file = link ? vault.resolveLink(link, opts.sourcePath) : vault.getFile(opts.sourcePath) ?? null;
  const depth = opts.depth ?? 0;
  el.classList.add('embed');
  if (!file) {
    el.replaceChildren(h('span', { class: 'embed-missing' }, icon('FileQuestion', 14), ` "${link}" doesn't exist yet. `, h('a', { class: 'internal-link is-unresolved', 'data-href': link, href: '#' }, 'Create it')));
    return;
  }
  if (IMAGE_EXTS.has(file.ext)) {
    const url = await vault.resourceUrl(file.path);
    const img = h('img', { src: url ?? '', alt: display && !/^\d/.test(display) ? display : file.name, loading: 'lazy' });
    const size = /^(\d+)(?:x(\d+))?$/.exec(display ?? '');
    if (size) {
      img.style.width = `${size[1]}px`;
      if (size[2]) img.style.height = `${size[2]}px`;
    }
    el.classList.add('image-embed');
    el.replaceChildren(img);
    return;
  }
  if (AUDIO_EXTS.has(file.ext) && file.ext !== 'webm') {
    el.replaceChildren(h('audio', { controls: true, src: (await vault.resourceUrl(file.path)) ?? '' }));
    return;
  }
  if (VIDEO_EXTS.has(file.ext)) {
    el.replaceChildren(h('video', { controls: true, src: (await vault.resourceUrl(file.path)) ?? '' }));
    return;
  }
  if (file.ext === 'pdf') {
    const url = await vault.resourceUrl(file.path);
    const frame = document.createElement('iframe');
    frame.className = 'pdf-embed';
    frame.src = url ?? '';
    el.replaceChildren(frame);
    return;
  }
  const custom = embedRenderer(file.ext);
  if (custom) {
    el.classList.add(`${file.ext}-embed`);
    await custom(file, el, { ...opts, subpath, display });
    return;
  }
  if (file.ext === 'md') {
    const header = h('div', { class: 'markdown-embed-title' }, h('a', { class: 'internal-link', 'data-href': link + subpath, href: '#' }, file.basename + (subpath ? ` › ${subpath.replace(/^#\^?/, '')}` : '')));
    if (depth >= 3 || file.path === opts.sourcePath && !subpath) {
      el.replaceChildren(header);
      return;
    }
    const text = await vault.read(file.path);
    let body = text;
    let lineOffset = 0;
    if (subpath) {
      const meta = vault.meta.get(file.path);
      const range = meta ? sectionRange(text, meta, subpath) : null;
      if (range) {
        const lines = text.split('\n');
        body = lines.slice(range.start, range.end).join('\n');
        lineOffset = range.start;
      } else {
        body = `*Couldn't find "${subpath.slice(1)}" in ${file.basename}*`;
      }
    } else {
      const fm = splitFrontmatter(text);
      lineOffset = text.slice(0, fm.end).split('\n').length - 1;
      body = text.slice(fm.end);
    }
    const content = h('div', { class: 'markdown-embed-content' });
    el.classList.add('markdown-embed');
    el.replaceChildren(header, content);
    await renderMarkdown(body, content, {
      sourcePath: file.path,
      depth: depth + 1,
      lineOffset,
      onToggleTask: (line, checked) => void toggleTaskLine(file.path, line, checked),
    });
    return;
  }
  el.replaceChildren(h('a', { class: 'internal-link file-embed', 'data-href': link, href: '#' }, icon(file.ext === 'canvas' ? 'LayoutDashboard' : 'File', 14), ` ${file.name}`));
}

export async function toggleTaskLine(path: string, line: number, checked: boolean): Promise<void> {
  const text = await app.vault.read(path);
  const lines = text.split('\n');
  const l = lines[line];
  if (l == null) return;
  lines[line] = l.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)(\])/, (_m, a, _s, c) => `${a}${checked ? 'x' : ' '}${c}`);
  await app.vault.write(path, lines.join('\n'), 'task-toggle');
}

export function renderProperties(fmText: string): HTMLElement {
  const box = h('div', { class: 'properties metadata-container' });
  const m = splitFrontmatter(fmText);
  if (m.yaml == null) return box;
  const data = parseYaml(m.yaml);
  if (!data) {
    box.appendChild(h('pre', { class: 'properties-raw' }, m.yaml));
    return box;
  }
  box.appendChild(h('div', { class: 'properties-heading' }, 'Properties'));
  for (const [k, v] of Object.entries(data)) {
    const val = h('div', { class: 'property-value' });
    const values = Array.isArray(v) ? v : [v];
    for (const item of values) {
      if (item == null || item === '') continue;
      const s = typeof item === 'object' ? JSON.stringify(item) : String(item);
      const link = /^\[\[([^\]]+)\]\]$/.exec(s);
      if (link) {
        const { link: lp, display } = parseLinkText(link[1]);
        val.appendChild(h('a', { class: 'internal-link pill', 'data-href': link[1].split('|')[0], href: '#' }, display ?? lp));
      } else if (k === 'tags' || k === 'tag') {
        val.appendChild(h('a', { class: 'tag pill', 'data-tag': `#${s.replace(/^#/, '')}`, href: '#' }, s.replace(/^#/, '')));
      } else if (Array.isArray(v)) {
        val.appendChild(h('span', { class: 'pill' }, s));
      } else if (typeof item === 'boolean') {
        val.appendChild(h('span', { class: 'property-bool' }, item ? '✓' : '✗'));
      } else {
        val.appendChild(h('span', null, s));
      }
    }
    box.appendChild(h('div', { class: 'property' }, h('div', { class: 'property-key' }, k), val));
  }
  return box;
}

/** Wire up link clicks, tag clicks and hover previews inside rendered markdown. */
export function attachLinkHandlers(el: HTMLElement, sourcePath: () => string, hoverNeedsMod = false): void {
  el.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const internal = target.closest<HTMLElement>('a.internal-link');
    if (internal) {
      e.preventDefault();
      e.stopPropagation();
      const { link, subpath } = parseLinkText(internal.dataset.href ?? '');
      void app.workspace.openLinkText(link + subpath, sourcePath(), { newTab: e.ctrlKey || e.metaKey || e.button === 1 });
      return;
    }
    const tag = target.closest<HTMLElement>('a.tag');
    if (tag) {
      e.preventDefault();
      app.workspace.searchFor(`tag:${tag.dataset.tag}`);
      return;
    }
    const ext = target.closest<HTMLAnchorElement>('a.external-link, a[href^="http"]');
    if (ext) {
      e.preventDefault();
      app.openExternal(ext.href);
      return;
    }
    const fn = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (fn && !fn.classList.contains('internal-link')) {
      e.preventDefault();
      const id = decodeURIComponent(fn.getAttribute('href')!.slice(1));
      el.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
  el.addEventListener('mouseover', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link');
    if (!a || (hoverNeedsMod && !(e.ctrlKey || e.metaKey))) return;
    app.emit('hover-link', { linktext: a.dataset.href ?? '', sourcePath: sourcePath(), target: a });
  });
}
