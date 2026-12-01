import './canvas.css';
import { app } from '../app';
import { debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { IMAGE_EXTS } from '../core/vault';
import { sectionRange } from '../core/parse';
import { attachLinkHandlers, renderMarkdown, toggleTaskLine } from '../core/render';
import { fuzzy, h, highlightMatches, icon, isMod } from '../ui/dom';
import { showMenu, MenuEntry } from '../ui/menu';
import { SuggestModal, notice, prompt } from '../ui/modal';
import { Leaf, View, ViewState } from '../ui/workspace';

// ------------------------------------------------------------------ JSON Canvas types

type Side = 'top' | 'right' | 'bottom' | 'left';
type End = 'none' | 'arrow';

interface CanvasNode {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  [k: string]: unknown;
}

interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: Side;
  fromEnd?: End;
  toNode: string;
  toSide?: Side;
  toEnd?: End;
  color?: string;
  label?: string;
  [k: string]: unknown;
}

interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  [k: string]: unknown;
}

interface Point {
  x: number;
  y: number;
}

const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
const PRESETS: Record<string, string> = {
  '1': '233, 73, 73',
  '2': '236, 128, 30',
  '3': '224, 180, 0',
  '4': '50, 180, 90',
  '5': '30, 180, 200',
  '6': '140, 100, 230',
};
const PRESET_NAMES: Record<string, string> = { '1': 'Red', '2': 'Orange', '3': 'Yellow', '4': 'Green', '5': 'Cyan', '6': 'Purple' };
const MIN_W = 60;
const MIN_H = 40;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const SVG_NS = 'http://www.w3.org/2000/svg';

function colorRgb(c?: string): string | null {
  if (!c) return null;
  if (PRESETS[c]) return PRESETS[c];
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((x) => x + x).join('');
  const n = parseInt(hex, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

function genId(): string {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function anchor(n: CanvasNode, side: Side): Point {
  switch (side) {
    case 'top':
      return { x: n.x + n.width / 2, y: n.y };
    case 'right':
      return { x: n.x + n.width, y: n.y + n.height / 2 };
    case 'bottom':
      return { x: n.x + n.width / 2, y: n.y + n.height };
    default:
      return { x: n.x, y: n.y + n.height / 2 };
  }
}

function normal(side: Side): Point {
  return side === 'top' ? { x: 0, y: -1 } : side === 'right' ? { x: 1, y: 0 } : side === 'bottom' ? { x: 0, y: 1 } : { x: -1, y: 0 };
}

function center(n: CanvasNode): Point {
  return { x: n.x + n.width / 2, y: n.y + n.height / 2 };
}

/** The side of `n` facing point `p`. */
function sideToward(n: CanvasNode, p: Point): Side {
  const c = center(n);
  const dx = (p.x - c.x) / Math.max(1, n.width / 2);
  const dy = (p.y - c.y) / Math.max(1, n.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'bottom' : 'top';
}

/** Side to attach an edge to when dropped at `p`: the edge under the pointer if it's near one, else the side facing the source. */
function dropSide(target: CanvasNode, p: Point, source: Point): Side {
  const c = center(target);
  const dx = (p.x - c.x) / Math.max(1, target.width / 2);
  const dy = (p.y - c.y) / Math.max(1, target.height / 2);
  return Math.max(Math.abs(dx), Math.abs(dy)) > 0.6 ? sideToward(target, p) : sideToward(target, source);
}

function bezierAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

function curve(p0: Point, s0: Side, p3: Point, s3: Side | null): { p1: Point; p2: Point } {
  const dist = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const d = Math.min(Math.max(dist * 0.4, 30), 220);
  const n0 = normal(s0);
  const p1 = { x: p0.x + n0.x * d, y: p0.y + n0.y * d };
  if (!s3) return { p1, p2: p3 };
  const n3 = normal(s3);
  return { p1, p2: { x: p3.x + n3.x * d, y: p3.y + n3.y * d } };
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function arrowPoints(tip: Point, from: Point, size: number): string {
  let dx = tip.x - from.x;
  let dy = tip.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const bx = tip.x - dx * size;
  const by = tip.y - dy * size;
  const w = size * 0.5;
  return `${tip.x},${tip.y} ${bx - dy * w},${by + dx * w} ${bx + dy * w},${by - dx * w}`;
}

function contains(outer: CanvasNode, inner: CanvasNode): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

// ------------------------------------------------------------------ view

export class CanvasView extends View {
  readonly type = 'canvas';
  data: CanvasData = { nodes: [], edges: [] };
  private tx = 0;
  private ty = 0;
  private zoom = 1;
  private selNodes = new Set<string>();
  private selEdges = new Set<string>();
  private nodeEls = new Map<string, { el: HTMLElement; key: string }>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private editing: string | null = null;
  private needsFit = true;
  private loadError: string | null = null;
  private lastSaved = '';
  private unsubs: (() => void)[] = [];
  private resizeObs: ResizeObserver;

  private header: HTMLElement;
  private wrapper: HTMLElement;
  private layer: HTMLElement;
  private groupsLayer: HTMLElement;
  private nodesLayer: HTMLElement;
  private labelsLayer: HTMLElement;
  private edgesSvg: SVGSVGElement;
  private toolbar: HTMLElement;
  private selMenu: HTMLElement;
  private zoomLabel: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private errorEl: HTMLElement;

  private save = debounce(() => void this.writeNow(), 400);

  constructor(leaf: Leaf) {
    super(leaf);
    this.header = h('div', { class: 'view-header' }, h('div', { class: 'view-header-title' }));
    this.groupsLayer = h('div', { class: 'canvas-groups' });
    this.nodesLayer = h('div', { class: 'canvas-nodes' });
    this.labelsLayer = h('div', { class: 'canvas-labels' });
    this.edgesSvg = svg('svg', { class: 'canvas-edges' });
    this.layer = h('div', { class: 'canvas-layer' }, this.groupsLayer, this.edgesSvg as unknown as HTMLElement, this.nodesLayer, this.labelsLayer);
    this.zoomLabel = h('button', { class: 'canvas-zoom-label', title: 'Reset zoom to 100%', onclick: () => this.zoomAtCenter(1 / this.zoom) }, '100%');
    this.toolbar = this.buildToolbar();
    this.selMenu = h('div', { class: 'canvas-selection-menu' });
    this.selMenu.hidden = true;
    this.errorEl = h('div', { class: 'canvas-error' });
    this.errorEl.hidden = true;
    this.wrapper = h('div', { class: 'canvas-wrapper', tabindex: '0' }, this.layer, this.selMenu, this.toolbar, this.errorEl);
    this.el.append(this.header, this.wrapper);

    this.wrapper.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.wrapper.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.wrapper.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.wrapper.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.wrapper.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.wrapper.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('text/cairn-file')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    this.wrapper.addEventListener('drop', (e) => {
      const path = e.dataTransfer?.getData('text/cairn-file');
      if (!path) return;
      e.preventDefault();
      const p = this.screenToWorld(e.clientX, e.clientY);
      this.addFileNode(path, p);
    });
    // Gesture events (Safari pinch) are not standard; Ctrl+wheel covers Chrome/Edge trackpads.

    this.resizeObs = new ResizeObserver(() => {
      if (this.needsFit && this.wrapper.clientWidth > 0) this.fit();
      else this.updateSelectionMenu();
    });
    this.resizeObs.observe(this.wrapper);

    this.unsubs.push(
      app.vault.on('modify', (file: TFile, origin: unknown) => {
        if (!this.file) return;
        if (file.path === this.file.path) {
          if (origin !== this) void this.reload();
          return;
        }
        if (this.data.nodes.some((n) => n.type === 'file' && n.file === file.path)) this.syncNodes();
      }),
      app.vault.on('create', () => this.refreshFileNodes()),
      app.vault.on('delete', () => this.refreshFileNodes()),
      app.vault.on('rename', (file: TFile, oldPath: string) => {
        if (!file || file.path === this.file?.path) return;
        let changed = false;
        for (const n of this.data.nodes) {
          if (n.type === 'file' && n.file === oldPath) {
            n.file = file.path;
            changed = true;
          }
        }
        if (changed) {
          this.syncNodes();
          this.save();
        } else this.refreshFileNodes();
      }),
    );
  }

  getTitle(): string {
    return this.file?.basename ?? 'Canvas';
  }

  getIcon(): string {
    return 'LayoutDashboard';
  }

  canShow(state: ViewState): boolean {
    return state.type === this.type && !!state.file && state.file === this.file?.path;
  }

  async setState(state: ViewState): Promise<void> {
    const file = state.file ? app.vault.getFile(state.file) : null;
    if (!file) return;
    if (this.file?.path === file.path) return;
    this.file = file;
    this.updateHeader();
    const text = await app.vault.fs.read(file.path);
    this.load(text);
    this.needsFit = true;
    this.undoStack = [];
    this.redoStack = [];
    this.updateUndoButtons();
    requestAnimationFrame(() => {
      if (this.needsFit && this.wrapper.clientWidth > 0) this.fit();
    });
  }

  private load(text: string): void {
    this.lastSaved = text;
    try {
      const parsed = text.trim() ? JSON.parse(text) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Not a canvas object');
      if (!Array.isArray(parsed.nodes)) parsed.nodes = [];
      if (!Array.isArray(parsed.edges)) parsed.edges = [];
      parsed.nodes = parsed.nodes.filter((n: CanvasNode) => n && typeof n.id === 'string');
      for (const n of parsed.nodes as CanvasNode[]) {
        n.x = Number(n.x) || 0;
        n.y = Number(n.y) || 0;
        n.width = Number(n.width) || 250;
        n.height = Number(n.height) || 60;
      }
      this.data = parsed as CanvasData;
      this.loadError = null;
    } catch (e) {
      this.data = { nodes: [], edges: [] };
      this.loadError = `This canvas file couldn't be read (${e instanceof Error ? e.message : e}). It won't be changed until it's fixed.`;
    }
    this.errorEl.textContent = this.loadError ?? '';
    this.errorEl.hidden = !this.loadError;
    this.selNodes.clear();
    this.selEdges.clear();
    for (const { el } of this.nodeEls.values()) el.remove();
    this.nodeEls.clear();
    this.render();
  }

  private async reload(): Promise<void> {
    if (!this.file) return;
    const text = await app.vault.fs.read(this.file.path);
    if (text === this.lastSaved) return;
    this.save.cancel();
    this.load(text);
  }

  private async writeNow(): Promise<void> {
    if (!this.file || this.loadError) return;
    const text = JSON.stringify(this.data, null, '\t');
    if (text === this.lastSaved) return;
    this.lastSaved = text;
    try {
      await app.vault.write(this.file.path, text, this);
    } catch (e) {
      notice(`Couldn't save canvas: ${e}`);
    }
  }

  private updateHeader(): void {
    const title = this.header.querySelector('.view-header-title')!;
    title.textContent = this.file ? this.file.path.replace(/\.canvas$/, '') : '';
    this.leaf.updateHeader();
  }

  onFileRenamed(): void {
    this.updateHeader();
  }

  onShow(): void {
    if (this.needsFit && this.wrapper.clientWidth > 0) this.fit();
  }

  onHide(): void {
    this.save.flush();
  }

  onClose(): void {
    this.save.flush();
    this.resizeObs.disconnect();
    this.unsubs.forEach((u) => u());
  }

  focus(): void {
    this.wrapper.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- coordinates

  private screenToWorld(cx: number, cy: number): Point {
    const r = this.wrapper.getBoundingClientRect();
    return { x: (cx - r.left - this.tx) / this.zoom, y: (cy - r.top - this.ty) / this.zoom };
  }

  private worldToScreen(p: Point): Point {
    return { x: p.x * this.zoom + this.tx, y: p.y * this.zoom + this.ty };
  }

  private viewCenter(): Point {
    const r = this.wrapper.getBoundingClientRect();
    return this.screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  private applyTransform(): void {
    this.layer.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.zoom})`;
    let size = 20 * this.zoom;
    while (size < 10) size *= 2;
    this.wrapper.style.backgroundSize = `${size}px ${size}px`;
    this.wrapper.style.backgroundPosition = `${this.tx}px ${this.ty}px`;
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.wrapper.classList.toggle('is-zoomed-out', this.zoom < 0.35);
    this.updateSelectionMenu();
  }

  private zoomAt(factor: number, cx: number, cy: number): void {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    const r = this.wrapper.getBoundingClientRect();
    const sx = cx - r.left;
    const sy = cy - r.top;
    this.tx = sx - ((sx - this.tx) / this.zoom) * next;
    this.ty = sy - ((sy - this.ty) / this.zoom) * next;
    this.zoom = next;
    this.applyTransform();
  }

  private zoomAtCenter(factor: number): void {
    const r = this.wrapper.getBoundingClientRect();
    this.zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
  }

  fit(nodes: CanvasNode[] = this.data.nodes): void {
    const w = this.wrapper.clientWidth;
    const hgt = this.wrapper.clientHeight;
    if (!w || !hgt) return;
    this.needsFit = false;
    if (!nodes.length) {
      this.zoom = 1;
      this.tx = w / 2;
      this.ty = hgt / 2;
      this.applyTransform();
      return;
    }
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y - (n.type === 'group' || n.type === 'file' ? 30 : 0)));
    const maxX = Math.max(...nodes.map((n) => n.x + n.width));
    const maxY = Math.max(...nodes.map((n) => n.y + n.height));
    const pad = 60;
    const zoom = Math.min(1, (w - pad * 2) / Math.max(1, maxX - minX), (hgt - pad * 2 - 50) / Math.max(1, maxY - minY));
    this.zoom = Math.max(MIN_ZOOM, zoom);
    this.tx = w / 2 - ((minX + maxX) / 2) * this.zoom;
    this.ty = (hgt - 50) / 2 - ((minY + maxY) / 2) * this.zoom;
    this.applyTransform();
  }

  // ---------------------------------------------------------------- rendering

  private render(): void {
    this.syncNodes();
    this.renderEdges();
    this.applyTransform();
  }

  private nodeById(id: string): CanvasNode | undefined {
    return this.data.nodes.find((n) => n.id === id);
  }

  private resolveFile(path?: string): TFile | null {
    if (!path) return null;
    return app.vault.getFile(path) ?? app.vault.resolveLink(path, this.file?.path ?? '');
  }

  private contentKey(n: CanvasNode): string {
    const f = n.type === 'file' ? this.resolveFile(n.file) : null;
    return [n.type, n.text ?? '', n.file ?? '', n.subpath ?? '', n.url ?? '', n.label ?? '', n.color ?? '', f ? `${f.path}@${f.mtime}` : '-'].join('\u0000');
  }

  private refreshFileNodes(): void {
    if (this.data.nodes.some((n) => n.type === 'file')) this.syncNodes();
  }

  private syncNodes(): void {
    const groups = this.data.nodes.filter((n) => n.type === 'group').sort((a, b) => b.width * b.height - a.width * a.height);
    const others = this.data.nodes.filter((n) => n.type !== 'group');
    const live = new Set<string>();
    const place = (list: CanvasNode[], container: HTMLElement) => {
      const els: HTMLElement[] = [];
      for (const n of list) {
        live.add(n.id);
        const key = this.contentKey(n);
        let entry = this.nodeEls.get(n.id);
        if (!entry || (entry.key !== key && this.editing !== n.id)) {
          const el = this.buildNode(n);
          if (entry) entry.el.replaceWith(el);
          entry = { el, key };
          this.nodeEls.set(n.id, entry);
        }
        this.positionNode(n, entry.el);
        entry.el.classList.toggle('is-selected', this.selNodes.has(n.id));
        els.push(entry.el);
      }
      const current = [...container.children];
      if (current.length !== els.length || current.some((c, i) => c !== els[i])) {
        // Only reorder when needed so a focused text editor isn't disturbed.
        els.forEach((el, i) => {
          if (container.children[i] !== el) container.insertBefore(el, container.children[i] ?? null);
        });
        while (container.children.length > els.length) container.lastElementChild!.remove();
      }
    };
    place(groups, this.groupsLayer);
    place(others, this.nodesLayer);
    for (const [id, entry] of this.nodeEls) {
      if (!live.has(id)) {
        entry.el.remove();
        this.nodeEls.delete(id);
      }
    }
    this.updateSelectionMenu();
  }

  private positionNode(n: CanvasNode, el: HTMLElement): void {
    el.style.left = `${n.x}px`;
    el.style.top = `${n.y}px`;
    el.style.width = `${n.width}px`;
    el.style.height = `${n.height}px`;
  }

  private buildNode(n: CanvasNode): HTMLElement {
    const el = h('div', { class: `canvas-node canvas-node-${n.type}`, dataset: { id: n.id } });
    const rgb = colorRgb(n.color);
    if (rgb) {
      el.style.setProperty('--node-color', rgb);
      el.classList.add('has-color');
    }
    if (n.type === 'group') {
      el.append(h('div', { class: 'canvas-node-label canvas-group-label' }, n.label ?? ''));
      if (!n.label) el.querySelector('.canvas-group-label')!.classList.add('is-empty');
    } else {
      const content = h('div', { class: 'canvas-node-content' });
      el.appendChild(content);
      if (n.type === 'text') this.fillText(n, content);
      else if (n.type === 'file') this.fillFile(n, el, content);
      else if (n.type === 'link') this.fillLink(n, content);
      else content.append(h('div', { class: 'canvas-placeholder' }, `Unsupported card type "${n.type}"`));
    }
    for (const side of SIDES) el.appendChild(h('div', { class: `canvas-handle canvas-handle-${side}`, dataset: { node: n.id, side } }));
    el.appendChild(h('div', { class: 'canvas-resize', dataset: { node: n.id } }));
    return el;
  }

  private fillText(n: CanvasNode, content: HTMLElement): void {
    const path = this.file?.path ?? '';
    void renderMarkdown(n.text ?? '', content, {
      sourcePath: path,
      onToggleTask: (line, checked) => {
        const lines = (n.text ?? '').split('\n');
        if (lines[line] == null) return;
        this.pushUndo();
        lines[line] = lines[line].replace(/\[(.)\]/, `[${checked ? 'x' : ' '}]`);
        n.text = lines.join('\n');
        this.syncNodes();
        this.save();
      },
    });
    attachLinkHandlers(content, () => path);
    if (!(n.text ?? '').trim()) content.classList.add('is-empty');
  }

  private fillFile(n: CanvasNode, el: HTMLElement, content: HTMLElement): void {
    const file = this.resolveFile(n.file);
    const name = file ? (file.ext === 'md' ? file.basename : file.name) : (n.file ?? '').split('/').pop() ?? '';
    const label = h('div', { class: 'canvas-node-label canvas-file-label', title: file ? `${file.path} — double-click to open` : '' }, name + (n.subpath ? ` › ${n.subpath.replace(/^#\^?/, '')}` : ''));
    el.appendChild(label);
    if (!file) {
      content.append(h('div', { class: 'canvas-placeholder' }, icon('FileQuestion', 20), h('div', null, `"${n.file ?? ''}" wasn't found`)));
      return;
    }
    if (IMAGE_EXTS.has(file.ext)) {
      content.classList.add('is-image');
      void app.vault.resourceUrl(file.path).then((url) => {
        if (url) content.append(h('img', { src: url, alt: file.name, draggable: false }));
      });
      return;
    }
    if (file.ext === 'md') {
      content.classList.add('is-note');
      void app.vault.read(file.path).then((text) => {
        let body = text;
        let lineOffset = 0;
        if (n.subpath) {
          const meta = app.vault.meta.get(file.path);
          const range = meta ? sectionRange(text, meta, n.subpath) : null;
          if (range) {
            body = text.split('\n').slice(range.start, range.end).join('\n');
            lineOffset = range.start;
          }
        }
        return renderMarkdown(body, content, {
          sourcePath: file.path,
          lineOffset,
          onToggleTask: (line, checked) => void toggleTaskLine(file.path, line, checked),
        });
      });
      attachLinkHandlers(content, () => file.path);
      return;
    }
    content.append(h('div', { class: 'canvas-placeholder' }, icon(file.ext === 'canvas' ? 'LayoutDashboard' : file.ext === 'pdf' ? 'FileText' : 'File', 22), h('div', null, file.name), h('div', { class: 'canvas-placeholder-hint' }, 'Double-click to open')));
  }

  private fillLink(n: CanvasNode, content: HTMLElement): void {
    const url = n.url ?? '';
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      /* keep raw */
    }
    const link = h('a', { class: 'canvas-link-url external-link', href: url }, url);
    link.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (url) app.openExternal(url);
    });
    content.classList.add('is-link');
    content.append(h('div', { class: 'canvas-link-card' }, h('div', { class: 'canvas-link-host' }, icon('Globe', 16), host || 'Link'), link, h('div', { class: 'canvas-placeholder-hint' }, 'Web pages open in your browser')));
  }

  private renderEdges(temp?: { from: Point; side: Side; to: Point; target: CanvasNode | null }): void {
    const svgEl = this.edgesSvg;
    while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
    this.labelsLayer.replaceChildren();
    const byId = new Map(this.data.nodes.map((n) => [n.id, n]));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const grow = (...pts: Point[]) => {
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    };
    for (const edge of this.data.edges) {
      const a = byId.get(edge.fromNode);
      const b = byId.get(edge.toNode);
      if (!a || !b) continue;
      const fs: Side = SIDES.includes(edge.fromSide as Side) ? (edge.fromSide as Side) : sideToward(a, center(b));
      const ts: Side = SIDES.includes(edge.toSide as Side) ? (edge.toSide as Side) : sideToward(b, center(a));
      const p0 = anchor(a, fs);
      const p3 = anchor(b, ts);
      const { p1, p2 } = curve(p0, fs, p3, ts);
      grow(p0, p1, p2, p3);
      const d = `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y}, ${p2.x} ${p2.y}, ${p3.x} ${p3.y}`;
      const rgb = colorRgb(edge.color);
      const stroke = rgb ? `rgb(${rgb})` : 'var(--canvas-edge-color)';
      const selected = this.selEdges.has(edge.id);
      const g = svg('g', { class: `canvas-edge${selected ? ' is-selected' : ''}`, 'data-id': edge.id });
      g.appendChild(svg('path', { class: 'canvas-edge-hit', d }));
      const line = svg('path', { class: 'canvas-edge-line', d });
      if (!selected) line.style.stroke = stroke;
      g.appendChild(line);
      const fill = selected ? 'var(--accent)' : stroke;
      if ((edge.toEnd ?? 'arrow') === 'arrow') {
        const poly = svg('polygon', { class: 'canvas-edge-arrow', points: arrowPoints(p3, p2, 14) });
        poly.style.fill = fill;
        g.appendChild(poly);
      }
      if (edge.fromEnd === 'arrow') {
        const poly = svg('polygon', { class: 'canvas-edge-arrow', points: arrowPoints(p0, p1, 14) });
        poly.style.fill = fill;
        g.appendChild(poly);
      }
      svgEl.appendChild(g);
      if (edge.label) {
        const mid = bezierAt(p0, p1, p2, p3, 0.5);
        const lab = h('div', { class: `canvas-edge-label${selected ? ' is-selected' : ''}`, dataset: { edge: edge.id }, style: { left: `${mid.x}px`, top: `${mid.y}px` } }, edge.label);
        if (rgb) lab.style.setProperty('--node-color', rgb);
        this.labelsLayer.appendChild(lab);
      }
    }
    if (temp) {
      const ts = temp.target ? dropSide(temp.target, temp.to, temp.from) : null;
      const end = temp.target && ts ? anchor(temp.target, ts) : temp.to;
      const { p1, p2 } = curve(temp.from, temp.side, end, ts);
      grow(temp.from, p1, p2, end);
      svgEl.appendChild(svg('path', { class: 'canvas-edge-temp', d: `M ${temp.from.x} ${temp.from.y} C ${p1.x} ${p1.y}, ${p2.x} ${p2.y}, ${end.x} ${end.y}` }));
    }
    if (minX === Infinity) {
      svgEl.setAttribute('width', '0');
      svgEl.setAttribute('height', '0');
      return;
    }
    const pad = 40;
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;
    svgEl.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`);
    svgEl.setAttribute('width', String(maxX - minX));
    svgEl.setAttribute('height', String(maxY - minY));
    svgEl.style.left = `${minX}px`;
    svgEl.style.top = `${minY}px`;
  }

  // ---------------------------------------------------------------- selection

  private selectOnly(nodes: string[], edges: string[] = []): void {
    this.selNodes = new Set(nodes);
    this.selEdges = new Set(edges);
    this.refreshSelection();
  }

  private clearSelection(): void {
    if (!this.selNodes.size && !this.selEdges.size) return;
    this.selectOnly([]);
  }

  private refreshSelection(): void {
    for (const [id, { el }] of this.nodeEls) el.classList.toggle('is-selected', this.selNodes.has(id));
    this.renderEdges();
    this.updateSelectionMenu();
  }

  private selectionBounds(): { x: number; y: number; w: number } | null {
    const nodes = this.data.nodes.filter((n) => this.selNodes.has(n.id));
    const pts: Point[] = [];
    for (const n of nodes) {
      pts.push({ x: n.x, y: n.y - (n.type === 'group' || n.type === 'file' ? 28 : 0) }, { x: n.x + n.width, y: n.y + n.height });
    }
    const byId = new Map(this.data.nodes.map((n) => [n.id, n]));
    for (const e of this.data.edges) {
      if (!this.selEdges.has(e.id)) continue;
      const a = byId.get(e.fromNode);
      const b = byId.get(e.toNode);
      if (a && b) {
        const ca = center(a);
        const cb = center(b);
        pts.push({ x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 });
      }
    }
    if (!pts.length) return null;
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    return { x: minX, y: minY, w: maxX - minX };
  }

  private updateSelectionMenu(): void {
    const menu = this.selMenu;
    const bounds = this.editing ? null : this.selectionBounds();
    if (!bounds) {
      menu.hidden = true;
      return;
    }
    menu.replaceChildren();
    const swatch = (key: string | null) => {
      const b = h('button', { class: `canvas-swatch${key ? '' : ' is-clear'}`, title: key ? PRESET_NAMES[key] : 'No color' });
      if (key) b.style.setProperty('--swatch', `rgb(${PRESETS[key]})`);
      else b.append(icon('X', 12));
      b.addEventListener('click', () => this.setColor(key));
      return b;
    };
    menu.append(...Object.keys(PRESETS).map((k) => swatch(k)), swatch(null), h('span', { class: 'canvas-menu-sep' }));
    const singleEdge = this.selEdges.size === 1 && !this.selNodes.size ? this.data.edges.find((e) => this.selEdges.has(e.id)) : null;
    const singleNode = this.selNodes.size === 1 && !this.selEdges.size ? this.data.nodes.find((n) => this.selNodes.has(n.id)) : null;
    if (singleEdge) {
      menu.append(
        h('button', { class: 'clickable-icon', title: 'Edit label', onclick: () => void this.editEdgeLabel(singleEdge) }, icon('Type', 15)),
        h('button', { class: 'clickable-icon', title: 'Reverse direction', onclick: () => this.reverseEdge(singleEdge) }, icon('ArrowUpDown', 15)),
      );
    }
    if (singleNode?.type === 'group') menu.append(h('button', { class: 'clickable-icon', title: 'Edit label', onclick: () => void this.editGroupLabel(singleNode) }, icon('Type', 15)));
    if (singleNode?.type === 'text') menu.append(h('button', { class: 'clickable-icon', title: 'Edit text', onclick: () => this.startEdit(singleNode.id) }, icon('Pencil', 15)));
    if (singleNode?.type === 'file' && this.resolveFile(singleNode.file)) {
      menu.append(h('button', { class: 'clickable-icon', title: 'Open file', onclick: (e: MouseEvent) => this.openFileNode(singleNode, isMod(e)) }, icon('ExternalLink', 15)));
    }
    if (this.selNodes.size) menu.append(h('button', { class: 'clickable-icon', title: 'Zoom to selection', onclick: () => this.fit(this.data.nodes.filter((n) => this.selNodes.has(n.id))) }, icon('Crosshair', 15)));
    menu.append(h('button', { class: 'clickable-icon canvas-delete', title: 'Delete', onclick: () => this.deleteSelection() }, icon('Trash2', 15)));
    menu.hidden = false;
    const p = this.worldToScreen({ x: bounds.x + bounds.w / 2, y: bounds.y });
    const mw = menu.offsetWidth;
    const left = Math.max(8, Math.min(this.wrapper.clientWidth - mw - 8, p.x - mw / 2));
    const top = Math.max(8, p.y - menu.offsetHeight - 12);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  // ---------------------------------------------------------------- mutations

  private snapshot(): string {
    return JSON.stringify(this.data);
  }

  private pushUndo(): void {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.updateUndoButtons();
  }

  private restore(snap: string): void {
    this.data = JSON.parse(snap);
    const ids = new Set(this.data.nodes.map((n) => n.id));
    const eids = new Set(this.data.edges.map((e) => e.id));
    this.selNodes = new Set([...this.selNodes].filter((id) => ids.has(id)));
    this.selEdges = new Set([...this.selEdges].filter((id) => eids.has(id)));
    this.render();
    this.save();
  }

  undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push(this.snapshot());
    this.restore(snap);
    this.updateUndoButtons();
  }

  redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push(this.snapshot());
    this.restore(snap);
    this.updateUndoButtons();
  }

  private updateUndoButtons(): void {
    if (!this.undoBtn) return;
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
  }

  private changed(): void {
    this.syncNodes();
    this.renderEdges();
    this.save();
  }

  private addNode(partial: Partial<CanvasNode> & { type: string }, at?: Point): CanvasNode | null {
    if (this.loadError) {
      notice(this.loadError);
      return null;
    }
    this.pushUndo();
    const width = partial.width ?? 250;
    const height = partial.height ?? 60;
    const c = at ?? this.viewCenter();
    const node: CanvasNode = { id: genId(), x: Math.round(c.x - width / 2), y: Math.round(c.y - height / 2), width, height, ...partial } as CanvasNode;
    this.data.nodes.push(node);
    this.selectOnly([node.id]);
    this.changed();
    return node;
  }

  addTextNode(at?: Point, edit = true): void {
    const node = this.addNode({ type: 'text', text: '', width: 250, height: 60 }, at);
    if (node && edit) requestAnimationFrame(() => this.startEdit(node.id));
  }

  addFileNode(path: string, at?: Point): void {
    const file = app.vault.getFile(path);
    if (!file || file.path === this.file?.path) return;
    const isImage = IMAGE_EXTS.has(file.ext);
    this.addNode({ type: 'file', file: file.path, width: 400, height: isImage ? 300 : 400 }, at);
  }

  addGroup(): void {
    const sel = this.data.nodes.filter((n) => this.selNodes.has(n.id));
    if (sel.length) {
      const pad = 30;
      const minX = Math.min(...sel.map((n) => n.x)) - pad;
      const minY = Math.min(...sel.map((n) => n.y)) - pad;
      const maxX = Math.max(...sel.map((n) => n.x + n.width)) + pad;
      const maxY = Math.max(...sel.map((n) => n.y + n.height)) + pad;
      this.addNode({ type: 'group', label: 'Group', width: maxX - minX, height: maxY - minY }, { x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
    } else {
      this.addNode({ type: 'group', label: 'Group', width: 500, height: 360 });
    }
  }

  private setColor(key: string | null): void {
    this.pushUndo();
    for (const n of this.data.nodes) {
      if (!this.selNodes.has(n.id)) continue;
      if (key) n.color = key;
      else delete n.color;
    }
    for (const e of this.data.edges) {
      if (!this.selEdges.has(e.id)) continue;
      if (key) e.color = key;
      else delete e.color;
    }
    this.changed();
  }

  deleteSelection(): void {
    if (!this.selNodes.size && !this.selEdges.size) return;
    this.pushUndo();
    this.data.nodes = this.data.nodes.filter((n) => !this.selNodes.has(n.id));
    const ids = new Set(this.data.nodes.map((n) => n.id));
    this.data.edges = this.data.edges.filter((e) => !this.selEdges.has(e.id) && ids.has(e.fromNode) && ids.has(e.toNode));
    this.selNodes.clear();
    this.selEdges.clear();
    this.changed();
  }

  private async editEdgeLabel(edge: CanvasEdge): Promise<void> {
    const v = await prompt('Edge label', edge.label ?? '', 'Label (leave empty to remove)');
    if (v === null && !edge.label) return;
    this.pushUndo();
    if (v) edge.label = v;
    else delete edge.label;
    this.changed();
  }

  private reverseEdge(edge: CanvasEdge): void {
    this.pushUndo();
    [edge.fromNode, edge.toNode] = [edge.toNode, edge.fromNode];
    const fs = edge.fromSide;
    const ts = edge.toSide;
    if (ts) edge.fromSide = ts;
    else delete edge.fromSide;
    if (fs) edge.toSide = fs;
    else delete edge.toSide;
    this.changed();
  }

  private async editGroupLabel(node: CanvasNode): Promise<void> {
    const v = await prompt('Group label', node.label ?? '', 'Label');
    if (v === null) return;
    this.pushUndo();
    node.label = v;
    this.changed();
  }

  private openFileNode(node: CanvasNode, newTab = false): void {
    const f = this.resolveFile(node.file);
    if (f) void app.workspace.openFile(f.path, { newTab, subpath: node.subpath });
  }

  startEdit(id: string): void {
    const node = this.nodeById(id);
    const entry = this.nodeEls.get(id);
    if (!node || node.type !== 'text' || !entry || this.loadError) return;
    if (this.editing) (document.activeElement as HTMLElement | null)?.blur();
    this.editing = id;
    this.selectOnly([id]);
    const before = node.text ?? '';
    const ta = h('textarea', { class: 'canvas-textarea', spellcheck: true, placeholder: 'Type Markdown…' });
    ta.value = before;
    const content = entry.el.querySelector<HTMLElement>('.canvas-node-content')!;
    content.replaceChildren(ta);
    content.classList.remove('is-empty');
    entry.el.classList.add('is-editing');
    this.updateSelectionMenu();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    const finish = () => {
      if (this.editing !== id) return;
      this.editing = null;
      entry.el.classList.remove('is-editing');
      const value = ta.value;
      if (value !== before) {
        // The snapshot must hold the text from before the edit.
        node.text = before;
        this.pushUndo();
        node.text = value;
        this.save();
      }
      entry.key = '';
      this.syncNodes();
      this.renderEdges();
    };
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finish();
        this.wrapper.focus({ preventScroll: true });
      }
    });
    ta.addEventListener('blur', finish);
    ta.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    ta.addEventListener('dblclick', (ev) => ev.stopPropagation());
    ta.addEventListener('wheel', (ev) => ev.stopPropagation());
  }

  // ---------------------------------------------------------------- input

  private track(e: PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, up: (moved: boolean, ev: PointerEvent) => void): void {
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      move(dx, dy, ev);
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      this.wrapper.classList.remove('is-panning', 'is-dragging');
      up(moved, ev);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  private onPointerDown(e: PointerEvent): void {
    const t = e.target as Element;
    if (t.closest('.canvas-toolbar, .canvas-selection-menu, .canvas-error')) return;
    if (t.closest('textarea')) return;
    if (e.button === 1) {
      e.preventDefault();
      this.beginPan(e, false);
      return;
    }
    if (e.button !== 0) return;
    this.wrapper.focus({ preventScroll: true });

    const handle = t.closest<HTMLElement>('.canvas-handle');
    if (handle) {
      e.preventDefault();
      this.beginConnect(e, handle.dataset.node!, handle.dataset.side as Side);
      return;
    }
    const resize = t.closest<HTMLElement>('.canvas-resize');
    if (resize) {
      e.preventDefault();
      this.beginResize(e, resize.dataset.node!);
      return;
    }
    const edgeG = t.closest('.canvas-edge');
    const edgeLabel = t.closest<HTMLElement>('.canvas-edge-label');
    const edgeId = edgeG?.getAttribute('data-id') ?? edgeLabel?.dataset.edge;
    if (edgeId) {
      e.preventDefault();
      if (e.shiftKey) {
        if (this.selEdges.has(edgeId)) this.selEdges.delete(edgeId);
        else this.selEdges.add(edgeId);
        this.refreshSelection();
      } else this.selectOnly([], [edgeId]);
      return;
    }
    const nodeEl = t.closest<HTMLElement>('.canvas-node');
    if (nodeEl) {
      const id = nodeEl.dataset.id!;
      if (this.editing === id) return;
      if (t.closest('a, input, button, audio, video')) return;
      // Let a selected card's content scroll/select text without starting a drag.
      e.preventDefault();
      const wasSelected = this.selNodes.has(id);
      if (e.shiftKey) {
        if (wasSelected) this.selNodes.delete(id);
        else this.selNodes.add(id);
        this.refreshSelection();
      } else if (!wasSelected) this.selectOnly([id]);
      this.beginMove(e, id, wasSelected && !e.shiftKey);
      return;
    }
    e.preventDefault();
    if (e.shiftKey) this.beginMarquee(e);
    else this.beginPan(e, true);
  }

  private beginPan(e: PointerEvent, clearOnClick: boolean): void {
    const tx = this.tx;
    const ty = this.ty;
    this.track(
      e,
      (dx, dy) => {
        this.wrapper.classList.add('is-panning');
        this.tx = tx + dx;
        this.ty = ty + dy;
        this.applyTransform();
      },
      (moved) => {
        if (!moved && clearOnClick) this.clearSelection();
      },
    );
  }

  private beginMove(e: PointerEvent, clicked: string, collapseOnClick: boolean): void {
    const moving = new Set(this.selNodes);
    for (const g of this.data.nodes) {
      if (g.type !== 'group' || !this.selNodes.has(g.id)) continue;
      for (const n of this.data.nodes) if (n.id !== g.id && contains(g, n)) moving.add(n.id);
    }
    const nodes = this.data.nodes.filter((n) => moving.has(n.id));
    const start = nodes.map((n) => ({ n, x: n.x, y: n.y }));
    let pushed = false;
    this.track(
      e,
      (dx, dy) => {
        if (!pushed) {
          this.pushUndo();
          pushed = true;
          this.wrapper.classList.add('is-dragging');
        }
        for (const s of start) {
          s.n.x = Math.round(s.x + dx / this.zoom);
          s.n.y = Math.round(s.y + dy / this.zoom);
          const entry = this.nodeEls.get(s.n.id);
          if (entry) this.positionNode(s.n, entry.el);
        }
        this.renderEdges();
        this.updateSelectionMenu();
      },
      (moved) => {
        if (moved) this.save();
        else if (collapseOnClick && this.selNodes.size > 1) this.selectOnly([clicked]);
      },
    );
  }

  private beginResize(e: PointerEvent, id: string): void {
    const node = this.nodeById(id);
    if (!node) return;
    const w = node.width;
    const hgt = node.height;
    let pushed = false;
    if (!this.selNodes.has(id)) this.selectOnly([id]);
    this.track(
      e,
      (dx, dy) => {
        if (!pushed) {
          this.pushUndo();
          pushed = true;
        }
        node.width = Math.max(MIN_W, Math.round(w + dx / this.zoom));
        node.height = Math.max(MIN_H, Math.round(hgt + dy / this.zoom));
        const entry = this.nodeEls.get(id);
        if (entry) this.positionNode(node, entry.el);
        this.renderEdges();
        this.updateSelectionMenu();
      },
      (moved) => {
        if (moved) this.save();
      },
    );
  }

  private beginMarquee(e: PointerEvent): void {
    const r = this.wrapper.getBoundingClientRect();
    const box = h('div', { class: 'canvas-marquee' });
    this.wrapper.appendChild(box);
    const start = this.screenToWorld(e.clientX, e.clientY);
    const initial = new Set(this.selNodes);
    this.track(
      e,
      (_dx, _dy, ev) => {
        const x1 = Math.min(e.clientX, ev.clientX) - r.left;
        const y1 = Math.min(e.clientY, ev.clientY) - r.top;
        Object.assign(box.style, { left: `${x1}px`, top: `${y1}px`, width: `${Math.abs(ev.clientX - e.clientX)}px`, height: `${Math.abs(ev.clientY - e.clientY)}px` });
        const end = this.screenToWorld(ev.clientX, ev.clientY);
        const minX = Math.min(start.x, end.x);
        const maxX = Math.max(start.x, end.x);
        const minY = Math.min(start.y, end.y);
        const maxY = Math.max(start.y, end.y);
        const hit = this.data.nodes.filter((n) => n.x < maxX && n.x + n.width > minX && n.y < maxY && n.y + n.height > minY && (n.type !== 'group' || (n.x >= minX && n.y >= minY && n.x + n.width <= maxX && n.y + n.height <= maxY)));
        this.selNodes = new Set([...initial, ...hit.map((n) => n.id)]);
        this.refreshSelection();
      },
      () => box.remove(),
    );
  }

  private beginConnect(e: PointerEvent, fromId: string, side: Side): void {
    const from = this.nodeById(fromId);
    if (!from) return;
    const p0 = anchor(from, side);
    const targetAt = (ev: PointerEvent): CanvasNode | null => {
      const el = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest<HTMLElement>('.canvas-node')).find((x) => x && x.dataset.id !== fromId);
      return el ? this.nodeById(el.dataset.id!) ?? null : null;
    };
    this.wrapper.classList.add('is-connecting');
    this.track(
      e,
      (_dx, _dy, ev) => {
        const to = this.screenToWorld(ev.clientX, ev.clientY);
        this.renderEdges({ from: p0, side, to, target: targetAt(ev) });
      },
      (moved, ev) => {
        this.wrapper.classList.remove('is-connecting');
        const target = moved ? targetAt(ev) : null;
        if (target) {
          const to = this.screenToWorld(ev.clientX, ev.clientY);
          this.pushUndo();
          const edge: CanvasEdge = { id: genId(), fromNode: fromId, fromSide: side, toNode: target.id, toSide: dropSide(target, to, p0) };
          this.data.edges.push(edge);
          this.selectOnly([], [edge.id]);
          this.save();
        } else if (moved) {
          // Dropped on empty space: create a card there, connected to this one.
          const to = this.screenToWorld(ev.clientX, ev.clientY);
          this.pushUndo();
          const width = 250;
          const height = 60;
          const opposite: Side = side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'bottom' : 'top';
          const n: CanvasNode = { id: genId(), type: 'text', text: '', width, height, x: Math.round(to.x - (opposite === 'left' ? 0 : opposite === 'right' ? width : width / 2)), y: Math.round(to.y - (opposite === 'top' ? 0 : opposite === 'bottom' ? height : height / 2)) };
          this.data.nodes.push(n);
          this.data.edges.push({ id: genId(), fromNode: fromId, fromSide: side, toNode: n.id, toSide: opposite });
          this.selectOnly([n.id]);
          this.changed();
          requestAnimationFrame(() => this.startEdit(n.id));
          return;
        }
        this.renderEdges();
      },
    );
  }

  private onWheel(e: WheelEvent): void {
    const t = e.target as Element;
    if (!(e.ctrlKey || e.metaKey)) {
      const content = t.closest<HTMLElement>('.canvas-node-content');
      const nodeEl = t.closest<HTMLElement>('.canvas-node');
      if (content && nodeEl && this.selNodes.has(nodeEl.dataset.id ?? '') && content.scrollHeight > content.clientHeight + 1) return;
    }
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey || e.metaKey) {
      const d = Math.max(-50, Math.min(50, e.deltaY * scale));
      this.zoomAt(Math.exp(-d * 0.006), e.clientX, e.clientY);
      return;
    }
    let dx = e.deltaX * scale;
    let dy = e.deltaY * scale;
    if (e.shiftKey && !dx) {
      dx = dy;
      dy = 0;
    }
    this.tx -= dx;
    this.ty -= dy;
    this.applyTransform();
  }

  private onDblClick(e: MouseEvent): void {
    const t = e.target as Element;
    if (t.closest('.canvas-toolbar, .canvas-selection-menu, textarea')) return;
    const edgeG = t.closest('.canvas-edge');
    const edgeLabel = t.closest<HTMLElement>('.canvas-edge-label');
    const edgeId = edgeG?.getAttribute('data-id') ?? edgeLabel?.dataset.edge;
    if (edgeId) {
      const edge = this.data.edges.find((x) => x.id === edgeId);
      if (edge) void this.editEdgeLabel(edge);
      return;
    }
    const nodeEl = t.closest<HTMLElement>('.canvas-node');
    if (!nodeEl) {
      if (this.loadError) return;
      this.addTextNode(this.screenToWorld(e.clientX, e.clientY));
      return;
    }
    const node = this.nodeById(nodeEl.dataset.id!);
    if (!node || t.closest('a, input')) return;
    if (node.type === 'text') this.startEdit(node.id);
    else if (node.type === 'file') this.openFileNode(node, isMod(e));
    else if (node.type === 'group') {
      if (t.closest('.canvas-group-label')) void this.editGroupLabel(node);
      else this.addTextNode(this.screenToWorld(e.clientX, e.clientY));
    }
    else if (node.type === 'link' && node.url) app.openExternal(node.url);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (this.editing || (e.target as Element).closest('textarea, input')) return;
    const mod = isMod(e);
    const key = e.key.toLowerCase();
    let handled = true;
    if (e.key === 'Delete' || e.key === 'Backspace') this.deleteSelection();
    else if (mod && key === 'z') e.shiftKey ? this.redo() : this.undo();
    else if (mod && key === 'y') this.redo();
    else if (mod && key === 'a') this.selectOnly(this.data.nodes.map((n) => n.id));
    else if (e.key === 'Escape') this.clearSelection();
    else if (e.key === 'Enter' && this.selNodes.size === 1) {
      const n = this.nodeById([...this.selNodes][0]);
      if (n?.type === 'text') this.startEdit(n.id);
      else if (n?.type === 'file') this.openFileNode(n);
      else handled = false;
    } else if (e.shiftKey && e.code === 'Digit1') this.fit();
    else if (e.shiftKey && e.code === 'Digit2' && this.selNodes.size) this.fit(this.data.nodes.filter((n) => this.selNodes.has(n.id)));
    else if (mod && (e.key === '=' || e.key === '+')) this.zoomAtCenter(1.2);
    else if (mod && e.key === '-') this.zoomAtCenter(1 / 1.2);
    else if (mod && e.key === '0') this.zoomAtCenter(1 / this.zoom);
    else if (e.key.startsWith('Arrow') && this.selNodes.size) {
      const step = e.shiftKey ? 1 : 10;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      this.pushUndo();
      for (const n of this.data.nodes) {
        if (!this.selNodes.has(n.id)) continue;
        n.x += dx;
        n.y += dy;
      }
      this.changed();
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private onContextMenu(e: MouseEvent): void {
    const t = e.target as Element;
    if (t.closest('textarea, .canvas-toolbar, .canvas-selection-menu')) return;
    const at = this.screenToWorld(e.clientX, e.clientY);
    const nodeEl = t.closest<HTMLElement>('.canvas-node');
    const edgeId = t.closest('.canvas-edge')?.getAttribute('data-id') ?? t.closest<HTMLElement>('.canvas-edge-label')?.dataset.edge;
    const colorMenu: MenuEntry = {
      title: 'Color',
      icon: 'Palette',
      submenu: [...Object.keys(PRESETS).map((k) => ({ title: PRESET_NAMES[k], onClick: () => this.setColor(k) })), { title: 'No color', onClick: () => this.setColor(null) }],
    };
    if (edgeId) {
      if (!this.selEdges.has(edgeId)) this.selectOnly([], [edgeId]);
      const edge = this.data.edges.find((x) => x.id === edgeId)!;
      showMenu(e, [
        { title: 'Edit label', icon: 'Type', onClick: () => void this.editEdgeLabel(edge) },
        { title: 'Reverse direction', icon: 'ArrowUpDown', onClick: () => this.reverseEdge(edge) },
        colorMenu,
        'separator',
        { title: 'Delete', icon: 'Trash2', danger: true, onClick: () => this.deleteSelection() },
      ]);
      return;
    }
    if (nodeEl) {
      const node = this.nodeById(nodeEl.dataset.id!);
      if (!node) return;
      if (!this.selNodes.has(node.id)) this.selectOnly([node.id]);
      const items: MenuEntry[] = [];
      if (node.type === 'text') items.push({ title: 'Edit', icon: 'Pencil', onClick: () => this.startEdit(node.id) });
      if (node.type === 'file' && this.resolveFile(node.file)) {
        items.push({ title: 'Open file', icon: 'FileText', onClick: () => this.openFileNode(node) }, { title: 'Open in new tab', icon: 'Plus', onClick: () => this.openFileNode(node, true) });
      }
      if (node.type === 'group') items.push({ title: 'Edit label', icon: 'Type', onClick: () => void this.editGroupLabel(node) });
      if (node.type === 'link' && node.url) items.push({ title: 'Open link in browser', icon: 'Globe', onClick: () => app.openExternal(node.url!) });
      items.push(colorMenu, { title: 'Group selection', icon: 'Group', onClick: () => this.addGroup() }, 'separator', { title: 'Delete', icon: 'Trash2', danger: true, onClick: () => this.deleteSelection() });
      showMenu(e, items);
      return;
    }
    showMenu(e, [
      { title: 'Add card', icon: 'StickyNote', onClick: () => this.addTextNode(at) },
      { title: 'Add note from vault…', icon: 'FileText', onClick: () => this.pickFile(at) },
      { title: 'Add web link…', icon: 'Globe', onClick: () => void this.addLink(at) },
      { title: 'Add group', icon: 'Group', onClick: () => this.addNode({ type: 'group', label: 'Group', width: 500, height: 360 }, at) },
      'separator',
      { title: 'Zoom to fit', icon: 'Maximize', onClick: () => this.fit() },
    ]);
  }

  private async addLink(at?: Point): Promise<void> {
    const url = await prompt('Add web link', 'https://', 'https://example.com', 'Add');
    if (!url || url === 'https://') return;
    this.addNode({ type: 'link', url, width: 400, height: 140 }, at);
  }

  pickFile(at?: Point): void {
    new FilePicker(this.file?.path ?? '', (f) => this.addFileNode(f.path, at)).open();
  }

  private buildToolbar(): HTMLElement {
    const btn = (ic: string, title: string, run: () => void) => {
      const b = h('button', { class: 'clickable-icon', title, 'aria-label': title }, icon(ic, 17));
      b.addEventListener('click', () => {
        run();
        if (!this.editing) this.wrapper.focus({ preventScroll: true });
      });
      return b;
    };
    this.undoBtn = btn('Undo2', 'Undo (Ctrl+Z)', () => this.undo());
    this.redoBtn = btn('Redo2', 'Redo (Ctrl+Shift+Z)', () => this.redo());
    this.undoBtn.disabled = true;
    this.redoBtn.disabled = true;
    return h('div', { class: 'canvas-toolbar' },
      btn('StickyNote', 'Add card (or double-click the board)', () => this.addTextNode()),
      btn('FileText', 'Add note from vault', () => this.pickFile()),
      btn('Globe', 'Add web link', () => void this.addLink()),
      btn('Group', 'Add group (wraps the selection)', () => this.addGroup()),
      h('span', { class: 'canvas-menu-sep' }),
      btn('ZoomOut', 'Zoom out', () => this.zoomAtCenter(1 / 1.25)),
      this.zoomLabel,
      btn('ZoomIn', 'Zoom in', () => this.zoomAtCenter(1.25)),
      btn('Maximize', 'Zoom to fit (Shift+1)', () => this.fit()),
      h('span', { class: 'canvas-menu-sep' }),
      this.undoBtn,
      this.redoBtn);
  }
}

class FilePicker extends SuggestModal<{ file: TFile; matches: number[]; score: number }> {
  constructor(private exclude: string, private onPick: (f: TFile) => void) {
    super('Add a note or file to the canvas…');
    this.setInstructions([['↑↓', 'navigate'], ['↵', 'add'], ['esc', 'dismiss']]);
  }

  getItems(q: string) {
    const files = app.vault.allFiles().filter((f) => f.path !== this.exclude);
    if (!q.trim()) {
      return files
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 60)
        .map((file) => ({ file, matches: [], score: 0 }));
    }
    return files
      .map((file) => {
        const label = file.ext === 'md' ? file.basename : file.name;
        const r = fuzzy(q, label);
        return r ? { file, matches: r.matches, score: r.score + (file.ext === 'md' ? 5 : 0) } : null;
      })
      .filter((x): x is { file: TFile; matches: number[]; score: number } => !!x)
      .sort((a, b) => b.score - a.score);
  }

  renderItem(item: { file: TFile; matches: number[] }, el: HTMLElement): void {
    const label = item.file.ext === 'md' ? item.file.basename : item.file.name;
    el.append(h('div', { class: 'suggestion-title' }, highlightMatches(label, item.matches)));
    if (item.file.parent) el.append(h('div', { class: 'suggestion-note' }, item.file.parent));
  }

  choose(item: { file: TFile }): void {
    this.onPick(item.file);
  }
}

function activeCanvas(): CanvasView | null {
  const v = app.workspace.activeLeaf?.view;
  return v instanceof CanvasView ? v : null;
}

export function registerCanvas(): void {
  app.workspace.registerView('canvas', (leaf) => new CanvasView(leaf), ['canvas']);
  const c = app.commands;
  c.add({ id: 'new-canvas', name: 'Create new canvas', icon: 'LayoutDashboard', run: () => void app.notes.createCanvas() });
  c.add({ id: 'canvas-fit', name: 'Canvas: Zoom to fit', check: () => !!activeCanvas(), run: () => activeCanvas()?.fit() });
  c.add({ id: 'canvas-add-card', name: 'Canvas: Add card', check: () => !!activeCanvas(), run: () => activeCanvas()?.addTextNode() });
  c.add({ id: 'canvas-add-note', name: 'Canvas: Add note from vault', check: () => !!activeCanvas(), run: () => activeCanvas()?.pickFile() });
  c.add({ id: 'canvas-add-group', name: 'Canvas: Add group', check: () => !!activeCanvas(), run: () => activeCanvas()?.addGroup() });
  app.layout.addRibbon({ id: 'canvas', icon: 'LayoutDashboard', title: 'Create new canvas', run: () => void app.notes.createCanvas() });
}
