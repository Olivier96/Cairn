import mermaid from 'mermaid';
import { app } from '../app';
import { registerCodeBlock } from '../core/extensions';
import './mermaid.css';

/**
 * ```mermaid diagrams. Rendered locally to SVG with mermaid's strict security
 * level (labels sanitized, no click callbacks, no HTML injection).
 *
 * Mermaid is optional: it's installed with `npm run diagrams`. When it's
 * missing, 'mermaid' resolves to mermaid-missing.ts (null) and diagrams stay
 * plain code blocks.
 */

/** False when the app was built without the mermaid package. */
export const mermaidAvailable = mermaid != null;

let initializedTheme: string | null = null;
let counter = 0;
/** Rendered blocks, so they can be redrawn when the theme changes. */
const live = new Map<HTMLElement, string>();

function currentTheme(): string {
  return document.body.classList.contains('theme-dark') ? 'dark' : 'default';
}

function ensureInitialized(): void {
  const theme = currentTheme();
  if (initializedTheme === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: theme as 'dark' | 'default',
    logLevel: 'fatal',
    suppressErrorRendering: true,
    fontFamily: getComputedStyle(document.body).fontFamily || 'sans-serif',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
  initializedTheme = theme;
}

function cleanup(id: string, keepIn: HTMLElement): void {
  // mermaid leaves its scratch containers behind when a render fails.
  // (The finished SVG carries `id` too, so never remove it from our block.)
  for (const sel of [id, `d${id}`, `i${id}`]) {
    const el = document.getElementById(sel);
    if (el && !keepIn.contains(el)) el.remove();
  }
}

function errorBox(source: string, message: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'mermaid-error';
  const title = document.createElement('div');
  title.className = 'mermaid-error-title';
  title.textContent = 'Mermaid diagram has an error';
  const msg = document.createElement('pre');
  msg.className = 'mermaid-error-message';
  msg.textContent = message.split('\n').slice(0, 6).join('\n');
  const src = document.createElement('pre');
  src.className = 'mermaid-error-source';
  src.textContent = source;
  box.append(title, msg, src);
  return box;
}

export async function renderMermaid(source: string, el: HTMLElement): Promise<void> {
  ensureInitialized();
  el.classList.add('mermaid-block');
  const text = source.trim();
  if (!text) {
    el.replaceChildren();
    return;
  }
  live.set(el, source);
  const id = `cairn-mermaid-${++counter}`;
  try {
    await mermaid.parse(text);
    const { svg, bindFunctions } = await mermaid.render(id, text);
    el.innerHTML = svg;
    bindFunctions?.(el);
    const svgEl = el.querySelector('svg');
    if (svgEl) {
      svgEl.removeAttribute('height');
      svgEl.style.maxWidth = svgEl.style.maxWidth || '100%';
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String((e as { str?: string })?.str ?? e);
    el.replaceChildren(errorBox(text, message));
  } finally {
    cleanup(id, el);
  }
}

function rerenderAll(): void {
  for (const [el, source] of [...live]) {
    if (!el.isConnected) {
      live.delete(el);
      continue;
    }
    void renderMermaid(source, el);
  }
}

export function registerMermaid(): void {
  if (!mermaidAvailable) {
    console.info('Cairn: built without Mermaid; ```mermaid blocks show as code. Run `npm run diagrams` and rebuild to include it.');
    return;
  }
  registerCodeBlock('mermaid', (source, el) => renderMermaid(source, el));
  app.on('settings-changed', () => {
    if (initializedTheme && initializedTheme !== currentTheme()) {
      ensureInitialized();
      rerenderAll();
    }
  });
  // Drop references to diagrams that are no longer on screen.
  setInterval(() => {
    for (const el of live.keys()) if (!el.isConnected) live.delete(el);
  }, 30000);
}
