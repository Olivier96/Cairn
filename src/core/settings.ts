import type { Vault } from './vault';

export interface ColorGroup {
  query: string;
  color: string;
}

export interface GraphSettings {
  search: string;
  showTags: boolean;
  showAttachments: boolean;
  showOrphans: boolean;
  hideUnresolved: boolean;
  showArrow: boolean;
  colorGroups: ColorGroup[];
  centerStrength: number;
  repelStrength: number;
  linkStrength: number;
  linkDistance: number;
  nodeSize: number;
  lineSize: number;
  textFade: number;
  localDepth: number;
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  accent: string;
  fontSize: number;
  editorFont: string;
  readableLineWidth: boolean;
  defaultMode: 'live' | 'source' | 'reading';
  strictLineBreaks: boolean;
  showInlineTitle: boolean;
  spellcheck: boolean;
  /** Spellcheck in the browser version (off by default: Chrome/Edge can send text to cloud spell checkers). */
  browserSpellcheck: boolean;
  newFileLocation: 'root' | 'current' | 'folder';
  newFileFolder: string;
  attachmentFolder: string;
  useMarkdownLinks: boolean;
  confirmDelete: boolean;
  vimMode: boolean;
  /** File recovery: minutes between snapshots of a note, and days to keep them. */
  snapshotInterval: number;
  snapshotRetentionDays: number;
  /** CSS snippets that are switched on (file names without .css). */
  enabledSnippets: string[] | null;
  dailyNotes: { folder: string; format: string; template: string };
  templates: { folder: string; dateFormat: string; timeFormat: string };
  /** Timeline: which tags mark milestone and phase notes, and where new ones go. */
  timeline: { milestoneTag: string; phaseTag: string; deliverableTag?: string; folder: string; colors?: Record<string, string>; timelines?: string[] };
  graph: GraphSettings;
}

export const DEFAULT_GRAPH: GraphSettings = {
  search: '',
  showTags: false,
  showAttachments: false,
  showOrphans: true,
  hideUnresolved: false,
  showArrow: false,
  colorGroups: [],
  centerStrength: 0.5,
  repelStrength: 10,
  linkStrength: 1,
  linkDistance: 250,
  nodeSize: 1,
  lineSize: 1,
  textFade: 0,
  localDepth: 1,
};

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  accent: '#3fb8a8',
  fontSize: 16,
  editorFont: '',
  readableLineWidth: true,
  defaultMode: 'live',
  strictLineBreaks: false,
  showInlineTitle: true,
  spellcheck: true,
  browserSpellcheck: false,
  newFileLocation: 'root',
  newFileFolder: '',
  attachmentFolder: '/',
  useMarkdownLinks: false,
  confirmDelete: true,
  vimMode: false,
  snapshotInterval: 5,
  snapshotRetentionDays: 7,
  enabledSnippets: null,
  dailyNotes: { folder: '', format: 'YYYY-MM-DD', template: '' },
  templates: { folder: '', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
  timeline: { milestoneTag: 'milestone', phaseTag: 'phase', deliverableTag: 'deliverable', folder: 'Milestones', colors: {}, timelines: [] },
  graph: { ...DEFAULT_GRAPH },
};

type Obj = Record<string, any>;

function rgbIntToHex(n: number): string {
  return `#${(n >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
}

/**
 * Build settings from defaults, then anything found in the vault's .obsidian
 * folder (so an existing setup carries over), then Cairn's own saved settings.
 * Cairn never writes into .obsidian.
 */
export async function loadSettings(vault: Vault): Promise<{ settings: Settings; imported: string[] }> {
  const s: Settings = structuredClone(DEFAULT_SETTINGS);
  const imported: string[] = [];

  const app = await vault.readJson<Obj>('.obsidian/app.json');
  if (app) {
    imported.push('app.json');
    if (typeof app.attachmentFolderPath === 'string') s.attachmentFolder = app.attachmentFolderPath;
    if (app.newFileLocation) s.newFileLocation = app.newFileLocation;
    if (typeof app.newFileFolderPath === 'string') s.newFileFolder = app.newFileFolderPath;
    if (typeof app.useMarkdownLinks === 'boolean') s.useMarkdownLinks = app.useMarkdownLinks;
    if (typeof app.strictLineBreaks === 'boolean') s.strictLineBreaks = app.strictLineBreaks;
    if (typeof app.showInlineTitle === 'boolean') s.showInlineTitle = app.showInlineTitle;
    if (typeof app.readableLineLength === 'boolean') s.readableLineWidth = app.readableLineLength;
    if (typeof app.spellcheck === 'boolean') s.spellcheck = app.spellcheck;
    if (typeof app.promptDelete === 'boolean') s.confirmDelete = app.promptDelete;
    if (typeof app.vimMode === 'boolean') s.vimMode = app.vimMode;
    if (app.livePreview === false) s.defaultMode = 'source';
    if (app.defaultViewMode === 'preview') s.defaultMode = 'reading';
  }

  const appearance = await vault.readJson<Obj>('.obsidian/appearance.json');
  if (appearance) {
    imported.push('appearance.json');
    if (appearance.theme === 'moonstone') s.theme = 'light';
    else if (appearance.theme === 'obsidian') s.theme = 'dark';
    else if (appearance.theme === 'system') s.theme = 'system';
    if (typeof appearance.accentColor === 'string' && appearance.accentColor) s.accent = appearance.accentColor;
    if (typeof appearance.baseFontSize === 'number') s.fontSize = appearance.baseFontSize;
    if (Array.isArray(appearance.enabledCssSnippets)) s.enabledSnippets = appearance.enabledCssSnippets.filter((x: unknown) => typeof x === 'string');
  }

  const daily = await vault.readJson<Obj>('.obsidian/daily-notes.json');
  if (daily) {
    imported.push('daily-notes.json');
    s.dailyNotes = {
      folder: daily.folder ?? '',
      format: daily.format || 'YYYY-MM-DD',
      template: daily.template ?? '',
    };
  }

  const templates = await vault.readJson<Obj>('.obsidian/templates.json');
  if (templates) {
    imported.push('templates.json');
    s.templates = {
      folder: templates.folder ?? '',
      dateFormat: templates.dateFormat || 'YYYY-MM-DD',
      timeFormat: templates.timeFormat || 'HH:mm',
    };
  }

  const graph = await vault.readJson<Obj>('.obsidian/graph.json');
  if (graph) {
    imported.push('graph.json');
    const g = s.graph;
    for (const k of ['search', 'showTags', 'showAttachments', 'showOrphans', 'hideUnresolved', 'showArrow', 'centerStrength', 'repelStrength', 'linkStrength', 'linkDistance'] as const) {
      if (graph[k] !== undefined) (g as Obj)[k] = graph[k];
    }
    if (typeof graph.nodeSizeMultiplier === 'number') g.nodeSize = graph.nodeSizeMultiplier;
    if (typeof graph.lineSizeMultiplier === 'number') g.lineSize = graph.lineSizeMultiplier;
    if (typeof graph.textFadeMultiplier === 'number') g.textFade = graph.textFadeMultiplier;
    if (Array.isArray(graph.colorGroups)) {
      g.colorGroups = graph.colorGroups
        .filter((c: Obj) => c && typeof c.query === 'string')
        .map((c: Obj) => ({ query: c.query, color: typeof c.color?.rgb === 'number' ? rgbIntToHex(c.color.rgb) : '#888888' }));
    }
  }

  const own = await vault.readJson<Partial<Settings>>('.cairn/settings.json');
  if (own) {
    Object.assign(s, { ...own, dailyNotes: { ...s.dailyNotes, ...own.dailyNotes }, templates: { ...s.templates, ...own.templates }, timeline: { ...s.timeline, ...own.timeline }, graph: { ...s.graph, ...own.graph } });
  }
  return { settings: s, imported };
}

export async function saveSettings(vault: Vault, s: Settings): Promise<void> {
  await vault.writeJson('.cairn/settings.json', s);
}
