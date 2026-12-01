import YAML from 'yaml';

export interface LinkRef {
  /** Link path without subpath or alias, e.g. "Folder/Note" */
  link: string;
  /** "#Heading" or "#^block", or "" */
  subpath: string;
  /** Alias text after "|" for wikilinks, link text for markdown links */
  display: string | null;
  embed: boolean;
  markdown: boolean;
  inFrontmatter: boolean;
  line: number;
  /** Absolute offsets of the whole link in the file text */
  from: number;
  to: number;
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface TaskItem {
  line: number;
  status: string;
  text: string;
}

export interface FileMeta {
  frontmatter: Record<string, unknown> | null;
  /** Offset where the body starts (after frontmatter), 0 if none */
  bodyStart: number;
  /** Number of lines taken by frontmatter (0 if none) */
  fmLines: number;
  links: LinkRef[];
  /** Normalized tags with leading "#", original case */
  tags: string[];
  headings: Heading[];
  blocks: Record<string, number>;
  aliases: string[];
  tasks: TaskItem[];
}

export function splitFrontmatter(text: string): { yaml: string | null; end: number } {
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { yaml: null, end: 0 };
  return { yaml: m[1] ?? '', end: m[0].length };
}

export function parseYaml(src: string): Record<string, unknown> | null {
  try {
    const v = YAML.parse(src, { prettyErrors: false, logLevel: 'silent' });
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    return v == null ? {} : null;
  } catch {
    return null;
  }
}

export function parseLinkText(inner: string): { link: string; subpath: string; display: string | null } {
  const text = inner.replace(/\\\|/g, '|');
  const pipe = text.indexOf('|');
  const target = pipe >= 0 ? text.slice(0, pipe) : text;
  const display = pipe >= 0 ? text.slice(pipe + 1) : null;
  const hash = target.indexOf('#');
  const link = (hash >= 0 ? target.slice(0, hash) : target).trim();
  const subpath = hash >= 0 ? target.slice(hash).trim() : '';
  return { link, subpath, display };
}

export function isExternalUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[a-z]:[\\/]/i.test(url);
}

function safeDecode(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

export const TAG_RE = /(^|[\s,(])#([\p{L}\p{N}_\/\-]+)/gu;
const WIKI_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
const MDLINK_RE = /(!?)\[([^\]\n]*)\]\(\s*<?([^)<>\n]+?)>?(?:\s+["'][^"'\n]*["'])?\s*\)/g;
const TASK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s?(.*)$/;
const HEADING_RE = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const BLOCK_RE = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;

export function toList(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.flatMap((x) => toList(x));
  if (typeof v === 'string') return v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  return [String(v)];
}

export function normalizeTag(t: string): string {
  const s = t.trim().replace(/^#/, '');
  return s ? `#${s}` : '';
}

export function parseMarkdown(text: string): FileMeta {
  const fm = splitFrontmatter(text);
  const frontmatter = fm.yaml != null ? parseYaml(fm.yaml) ?? {} : null;
  const fmLines = fm.end ? text.slice(0, fm.end).split('\n').length - (text.slice(0, fm.end).endsWith('\n') ? 1 : 0) : 0;

  const meta: FileMeta = {
    frontmatter,
    bodyStart: fm.end,
    fmLines,
    links: [],
    tags: [],
    headings: [],
    blocks: {},
    aliases: [],
    tasks: [],
  };

  const tagSet = new Map<string, string>();
  const addTag = (t: string) => {
    const n = normalizeTag(t);
    if (n && /[^\d#]/.test(n) && !tagSet.has(n.toLowerCase())) tagSet.set(n.toLowerCase(), n);
  };

  if (frontmatter) {
    toList(frontmatter.tags ?? frontmatter.tag).forEach((t) => t.split(/\s+/).forEach(addTag));
    meta.aliases = toList(frontmatter.aliases ?? frontmatter.alias);
  }

  const lines = text.split('\n');
  let offset = 0;
  let fence: string | null = null;
  let inComment = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineStart = offset;
    offset += raw.length + 1;
    const inFm = lineStart < fm.end;
    const line = raw.replace(/\r$/, '');

    if (!inFm) {
      const fenceM = FENCE_RE.exec(line);
      if (fence) {
        if (fenceM && fenceM[1][0] === fence[0] && fenceM[1].length >= fence.length && line.trim() === fenceM[1]) fence = null;
        continue;
      }
      if (fenceM) {
        fence = fenceM[1];
        continue;
      }
    }

    // Mask inline code and %% comments so links/tags inside them are ignored.
    let masked = line.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
    if (!inFm) {
      let out = '';
      let pos = 0;
      while (pos < masked.length) {
        const idx = masked.indexOf('%%', pos);
        if (idx < 0) {
          out += inComment ? ' '.repeat(masked.length - pos) : masked.slice(pos);
          break;
        }
        out += inComment ? ' '.repeat(idx + 2 - pos) : masked.slice(pos, idx) + '  ';
        inComment = !inComment;
        pos = idx + 2;
      }
      masked = out;
    }

    WIKI_RE.lastIndex = 0;
    for (let m; (m = WIKI_RE.exec(masked)); ) {
      const parsed = parseLinkText(m[2]);
      meta.links.push({
        ...parsed,
        embed: m[1] === '!',
        markdown: false,
        inFrontmatter: inFm,
        line: i,
        from: lineStart + m.index,
        to: lineStart + m.index + m[0].length,
      });
    }

    if (inFm) continue;

    MDLINK_RE.lastIndex = 0;
    for (let m; (m = MDLINK_RE.exec(masked)); ) {
      const url = m[3].trim();
      if (isExternalUrl(url) || url.startsWith('#')) continue;
      const decoded = safeDecode(url);
      const hash = decoded.indexOf('#');
      meta.links.push({
        link: hash >= 0 ? decoded.slice(0, hash) : decoded,
        subpath: hash >= 0 ? decoded.slice(hash) : '',
        display: m[2],
        embed: m[1] === '!',
        markdown: true,
        inFrontmatter: false,
        line: i,
        from: lineStart + m.index,
        to: lineStart + m.index + m[0].length,
      });
    }

    const h = HEADING_RE.exec(masked);
    if (h) meta.headings.push({ level: h[1].length, text: line.replace(/^#+\s+/, '').replace(/\s+#+\s*$/, '').trim(), line: i });

    const b = BLOCK_RE.exec(masked);
    if (b) meta.blocks[b[1]] = i;

    const t = TASK_RE.exec(line);
    if (t) meta.tasks.push({ line: i, status: t[1], text: t[2] });

    TAG_RE.lastIndex = 0;
    if (!h || masked.startsWith('#') === false || true) {
      for (let m; (m = TAG_RE.exec(masked)); ) addTag(m[2]);
    }
  }

  meta.tags = [...tagSet.values()];
  return meta;
}

/** Return the line range [start, end) of a heading's section, or a block's paragraph. */
export function sectionRange(text: string, meta: FileMeta, subpath: string): { start: number; end: number } | null {
  const lines = text.split('\n');
  if (subpath.startsWith('#^')) {
    const id = subpath.slice(2);
    const line = meta.blocks[id];
    if (line == null) return null;
    // A block id on its own line refers to the preceding block.
    let end = line + 1;
    let start = line;
    if (/^\s*\^[A-Za-z0-9-]+\s*$/.test(lines[line])) {
      end = line;
      start = line - 1;
    }
    while (start > 0 && lines[start - 1].trim() !== '' && !/^\s*([-*+]|\d+[.)])\s/.test(lines[start])) start--;
    return { start, end };
  }
  const want = subpath.replace(/^#/, '').split('#').pop()!.trim().toLowerCase();
  const idx = meta.headings.findIndex((h) => h.text.toLowerCase() === want || slug(h.text) === slug(want));
  if (idx < 0) return null;
  const h = meta.headings[idx];
  let end = lines.length;
  for (let j = idx + 1; j < meta.headings.length; j++) {
    if (meta.headings[j].level <= h.level) {
      end = meta.headings[j].line;
      break;
    }
  }
  return { start: h.line, end };
}

export function slug(s: string): string {
  return s.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function stripBlockIds(s: string): string {
  return s.replace(/(^|\s)\^[A-Za-z0-9-]+\s*$/gm, '$1');
}
