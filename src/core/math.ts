import katex from 'katex';
import 'katex/dist/katex.min.css';

const cache = new Map<string, string>();

/** Render TeX to HTML with KaTeX. Errors are shown inline in red instead of throwing. */
export function renderMath(tex: string, display: boolean): string {
  const key = `${display ? 'D' : 'I'}${tex}`;
  let html = cache.get(key);
  if (html == null) {
    try {
      html = katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: 'ignore',
        trust: false, // no \href, \includegraphics or anything that could load a URL
        output: 'htmlAndMathml',
        maxExpand: 2000,
      });
    } catch (e) {
      html = `<span class="math-error" title="${String(e).replace(/"/g, '&quot;')}">${tex.replace(/</g, '&lt;')}</span>`;
    }
    if (cache.size > 800) cache.clear();
    cache.set(key, html);
  }
  return html;
}

export function mathElement(tex: string, display: boolean): HTMLElement {
  const el = document.createElement(display ? 'div' : 'span');
  el.className = display ? 'math math-block' : 'math math-inline';
  el.innerHTML = renderMath(tex.trim(), display);
  return el;
}

/** Fill every placeholder produced by the markdown renderer. */
export function renderMathIn(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.math[data-tex]').forEach((el) => {
    el.innerHTML = renderMath((el.dataset.tex ?? '').trim(), el.classList.contains('math-block'));
    el.removeAttribute('data-tex');
  });
}

/**
 * Find the end of an inline `$...$` starting at `start` (the opening $), or -1.
 * Follows Obsidian's rules: no space just inside the dollars, no digit right
 * after the closing one (so "$5 and $10" stays text).
 */
export function inlineMathEnd(text: string, start: number): number {
  if (text[start] !== '$') return -1;
  if (text[start + 1] === '$') {
    const close = text.indexOf('$$', start + 2);
    return close > start + 2 ? close + 2 : -1;
  }
  const first = text[start + 1];
  if (first == null || /\s/.test(first)) return -1;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '\n' && text[i + 1] === '\n') return -1;
    if (ch === '$') {
      if (/\s/.test(text[i - 1]) || i === start + 1) return -1;
      if (/\d/.test(text[i + 1] ?? '')) return -1;
      return i + 1;
    }
  }
  return -1;
}
