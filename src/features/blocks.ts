import { app } from '../app';
import type { TFile } from '../core/vault';
import { splitFrontmatter } from '../core/parse';

/** A linkable block of a note: paragraph, list item, quote, table, heading or code block. */
export interface BlockInfo {
  kind: 'paragraph' | 'list' | 'quote' | 'table' | 'code' | 'heading';
  startLine: number;
  endLine: number;
  /** Plain-ish text for showing in pickers. */
  text: string;
  id: string | null;
}

const ID_END = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;
const ID_ONLY = /^\s*\^([A-Za-z0-9-]+)\s*$/;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;
const HEADING = /^#{1,6}\s/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

function clean(s: string): string {
  return s
    .replace(ID_END, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[.\]\s+)?/, '')
    .replace(/^\s*>\s?(\[![\w-]+\][+-]?\s*)?/, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/[*_~=`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function listBlocks(text: string): BlockInfo[] {
  const lines = text.split('\n');
  const fmEnd = splitFrontmatter(text).end;
  const first = fmEnd ? text.slice(0, fmEnd).split('\n').length - (text.slice(0, fmEnd).endsWith('\n') ? 1 : 0) : 0;
  const out: BlockInfo[] = [];
  let cur: BlockInfo | null = null;
  const close = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  for (let i = first; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    const fence = FENCE.exec(raw);
    if (fence) {
      close();
      const marker = fence[1];
      let j = i + 1;
      while (j < lines.length && !(lines[j].trim().startsWith(marker[0].repeat(marker.length)) && lines[j].trim().replace(new RegExp(`^\\${marker[0]}+`), '') === '')) j++;
      out.push({ kind: 'code', startLine: i, endLine: Math.min(j, lines.length - 1), text: lines.slice(i + 1, j).join(' ').trim(), id: null });
      i = j;
      continue;
    }
    if (!raw.trim()) {
      close();
      continue;
    }
    const idOnly = ID_ONLY.exec(raw);
    if (idOnly) {
      close();
      const prev = out[out.length - 1];
      if (prev && !prev.id && prev.kind !== 'heading' && (prev.endLine === i - 1 || (prev.endLine === i - 2 && !lines[i - 1].trim()))) prev.id = idOnly[1];
      continue;
    }
    const idm = ID_END.exec(raw);
    if (HEADING.test(raw)) {
      close();
      out.push({ kind: 'heading', startLine: i, endLine: i, text: raw.replace(/^#+\s+/, '').replace(/\s+#+\s*$/, ''), id: idm ? idm[1] : null });
      continue;
    }
    if (LIST.test(raw)) {
      close();
      cur = { kind: 'list', startLine: i, endLine: i, text: raw, id: idm ? idm[1] : null };
      if (idm) close();
      continue;
    }
    // Indented continuation of the list item above.
    if (cur?.kind === 'list' && /^\s+\S/.test(raw) && !LIST.test(raw)) {
      cur.endLine = i;
      cur.text += ` ${raw.trim()}`;
      if (idm) {
        cur.id = idm[1];
        close();
      }
      continue;
    }
    const t = raw.trimStart();
    const kind: BlockInfo['kind'] = t.startsWith('|') ? 'table' : t.startsWith('>') ? 'quote' : 'paragraph';
    if (cur && cur.kind === kind) {
      cur.endLine = i;
      cur.text += ` ${raw.trim()}`;
    } else {
      close();
      cur = { kind, startLine: i, endLine: i, text: raw.trim(), id: null };
    }
    if (idm && kind !== 'table') {
      cur!.id = idm[1];
      close();
    }
  }
  close();
  for (const b of out) b.text = clean(b.text);
  return out;
}

export function blockAtLine(blocks: BlockInfo[], line: number): BlockInfo | null {
  return blocks.find((b) => line >= b.startLine && line <= b.endLine) ?? null;
}

export function existingIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)\^([A-Za-z0-9-]+)\s*$/gm)) ids.add(m[1]);
  return ids;
}

export function newBlockId(taken: Set<string>): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    let id = chars[Math.floor(Math.random() * 26)];
    for (let i = 0; i < 5; i++) id += chars[Math.floor(Math.random() * chars.length)];
    if (!taken.has(id)) return id;
  }
}

/**
 * The edit that gives `block` an id (or null if it already has one). Tables
 * and code blocks get the id on its own line after the block, as Obsidian does.
 */
export function blockIdChange(text: string, block: BlockInfo): { id: string; change: { from: number; to: number; insert: string } | null } {
  if (block.id) return { id: block.id, change: null };
  const id = newBlockId(existingIds(text));
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < block.endLine; i++) offset += lines[i].length + 1;
  const endLine = lines[block.endLine] ?? '';
  const lineEnd = offset + endLine.replace(/\r$/, '').length;
  if (block.kind === 'table' || block.kind === 'code') {
    const next = lines[block.endLine + 1];
    const tail = next != null && next.trim() !== '' ? '\n' : '';
    return { id, change: { from: lineEnd, to: lineEnd, insert: `\n\n^${id}${tail}` } };
  }
  const trimmedEnd = offset + endLine.replace(/\r$/, '').replace(/\s+$/, '').length;
  return { id, change: { from: trimmedEnd, to: lineEnd, insert: ` ^${id}` } };
}

interface EditorLike {
  state: { doc: { toString(): string } };
  dispatch(spec: unknown): void;
}

/** An open editor showing `path`, if any. */
export function openEditorFor(path: string): EditorLike | null {
  for (const leaf of app.workspace.allLeaves()) {
    const v = leaf.view as unknown as { file?: TFile | null; editor?: EditorLike | null };
    if (v.file?.path === path && v.editor) return v.editor;
  }
  return null;
}

/** Make sure `block` of `file` has an id, writing it into the note if needed. Returns the id. */
export async function ensureBlockIdInFile(file: TFile, blockLine: number): Promise<string | null> {
  const editor = openEditorFor(file.path);
  const text = editor ? editor.state.doc.toString() : await app.vault.read(file.path);
  const block = blockAtLine(listBlocks(text), blockLine);
  if (!block || block.kind === 'heading') return null;
  const { id, change } = blockIdChange(text, block);
  if (change) {
    if (editor) editor.dispatch({ changes: change });
    else await app.vault.write(file.path, text.slice(0, change.from) + change.insert + text.slice(change.to));
  }
  return id;
}

/** Heading text as used in a [[Note#Heading]] link. */
export function headingLinkText(heading: string): string {
  return heading
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/[#|^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
