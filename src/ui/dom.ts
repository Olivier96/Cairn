import { createElement, IconNode } from 'lucide';
import * as icons from './icons';

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown> & { class?: string; style?: string | Partial<CSSStyleDeclaration> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
      else if (k in el && typeof v !== 'string') (el as any)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

export type IconName = keyof typeof icons;

export function icon(name: IconName | string, size = 16): SVGElement {
  const node = (icons as Record<string, IconNode>)[name] ?? icons.FileQuestion;
  const svg = createElement(node) as unknown as SVGElement;
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('stroke-width', '1.75');
  svg.classList.add('icon');
  return svg;
}

export function clear(el: HTMLElement): HTMLElement {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export interface FuzzyResult {
  score: number;
  matches: number[];
}

/** Subsequence match with bonuses for word starts and consecutive runs. */
export function fuzzy(query: string, text: string): FuzzyResult | null {
  if (!query) return { score: 0, matches: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) {
    const matches = Array.from({ length: q.length }, (_, i) => direct + i);
    const wordStart = direct === 0 || /[\s/_\-.]/.test(t[direct - 1]);
    return { score: 1000 - direct - t.length * 0.1 + (wordStart ? 200 : 0), matches };
  }
  const matches: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    if (ch === ' ') continue;
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return null;
    matches.push(idx);
    if (idx === prev + 1) score += 15;
    if (idx === 0 || /[\s/_\-.]/.test(t[idx - 1])) score += 10;
    score -= (idx - ti) * 0.5;
    prev = idx;
    ti = idx + 1;
  }
  return { score: score - t.length * 0.1, matches };
}

export function highlightMatches(text: string, matches: number[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  const set = new Set(matches);
  let buf = '';
  let inMatch = false;
  const flush = () => {
    if (!buf) return;
    frag.appendChild(inMatch ? h('mark', { class: 'fuzzy-match' }, buf) : document.createTextNode(buf));
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const m = set.has(i);
    if (m !== inMatch) {
      flush();
      inMatch = m;
    }
    buf += text[i];
  }
  flush();
  return frag;
}

export function isMod(e: KeyboardEvent | MouseEvent): boolean {
  return navigator.platform.toLowerCase().includes('mac') ? e.metaKey : e.ctrlKey;
}

export const isMac = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

export function formatHotkey(hk: string): string {
  return hk
    .split('+')
    .map((k) => (k === 'Mod' ? (isMac ? '⌘' : 'Ctrl') : k === 'Shift' ? (isMac ? '⇧' : 'Shift') : k === 'Alt' ? (isMac ? '⌥' : 'Alt') : k))
    .join(isMac ? '' : '+');
}

export function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  const m = Math.round(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} h ago`;
  return new Date(ms).toLocaleDateString();
}
