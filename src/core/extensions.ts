import type { TFile } from './vault';
import type { RenderOptions } from './render';

/**
 * Small registries that let features plug into rendering without touching the
 * editor or renderer: fenced code blocks with a given language (```mermaid,
 * ```base, ```query) and embeds of a given file type (![[x.base]]).
 */

export interface CodeBlockContext {
  sourcePath: string;
  /** True inside the Live Preview editor, false in reading view / embeds / canvas. */
  inEditor: boolean;
}

export type CodeBlockRenderer = (source: string, el: HTMLElement, ctx: CodeBlockContext) => void | Promise<void>;
export type EmbedRenderer = (file: TFile, el: HTMLElement, opts: RenderOptions & { subpath: string; display: string | null }) => void | Promise<void>;

const codeBlocks = new Map<string, CodeBlockRenderer>();
const embeds = new Map<string, EmbedRenderer>();

export function registerCodeBlock(lang: string, fn: CodeBlockRenderer): void {
  codeBlocks.set(lang.toLowerCase(), fn);
}

export function codeBlockRenderer(lang: string): CodeBlockRenderer | undefined {
  return codeBlocks.get(lang.trim().toLowerCase());
}

export function registerEmbed(ext: string, fn: EmbedRenderer): void {
  embeds.set(ext.toLowerCase(), fn);
}

export function embedRenderer(ext: string): EmbedRenderer | undefined {
  return embeds.get(ext.toLowerCase());
}

/** Run a code block renderer, showing any error in place instead of throwing. */
export async function renderCodeBlock(lang: string, source: string, el: HTMLElement, ctx: CodeBlockContext): Promise<void> {
  const fn = codeBlockRenderer(lang);
  if (!fn) return;
  el.classList.add('cairn-codeblock', `block-language-${lang.toLowerCase()}`);
  try {
    await fn(source, el, ctx);
  } catch (e) {
    const pre = document.createElement('pre');
    pre.className = 'codeblock-error';
    pre.textContent = `${lang}: ${e instanceof Error ? e.message : String(e)}`;
    el.replaceChildren(pre);
  }
}
