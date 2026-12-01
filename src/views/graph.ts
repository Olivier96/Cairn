import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, Simulation, SimulationLinkDatum, SimulationNodeDatum } from 'd3-force';
import { app } from '../app';
import { debounce } from '../core/events';
import { saveSettings, GraphSettings, DEFAULT_GRAPH } from '../core/settings';
import { runSearch } from '../ui/panels';
import { h, icon, clear, isMod } from '../ui/dom';
import { Panel } from '../ui/sidebar';
import { Leaf, View, ViewState } from '../ui/workspace';
import './graph.css';

interface GNode extends SimulationNodeDatum {
  id: string;
  label: string;
  kind: 'file' | 'attachment' | 'tag' | 'unresolved';
  path?: string;
  degree: number;
  color: string | null;
  r: number;
}

interface GLink extends SimulationLinkDatum<GNode> {
  source: GNode;
  target: GNode;
}

function matchesQuery(query: string, node: GNode): boolean {
  const q = query.trim();
  if (!q) return false;
  const path = node.path ?? '';
  const m = /^(tag|path|file):\s*(.+)$/i.exec(q);
  if (m) {
    const kind = m[1].toLowerCase();
    const v = m[2].replace(/^"|"$/g, '').toLowerCase();
    if (kind === 'path') return path.toLowerCase().includes(v);
    if (kind === 'file') return (path.split('/').pop() ?? '').toLowerCase().includes(v);
    const want = v.replace(/^#/, '');
    if (node.kind === 'tag') return node.label.toLowerCase().slice(1) === want;
    return (app.vault.meta.get(path)?.tags ?? []).some((t) => {
      const tl = t.toLowerCase().slice(1);
      return tl === want || tl.startsWith(`${want}/`);
    });
  }
  return path.toLowerCase().includes(q.toLowerCase()) || node.label.toLowerCase().includes(q.toLowerCase());
}

/** A force-directed graph of the vault drawn on a canvas. Used by the graph tab and the local graph panel. */
export class GraphRenderer {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  controls: HTMLElement;
  nodes: GNode[] = [];
  links: GLink[] = [];
  sim: Simulation<GNode, GLink>;
  private neighbors = new Map<string, Set<string>>();
  private positions = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  private cam = { x: 0, y: 0, k: 1 };
  private dpr = window.devicePixelRatio || 1;
  private w = 0;
  private hgt = 0;
  private hover: GNode | null = null;
  private dragging: GNode | null = null;
  private panning: { x: number; y: number; cx: number; cy: number } | null = null;
  private moved = false;
  private frame = 0;
  private visible = true;
  private fitted = false;
  private colors: Record<string, string> = {};
  private unsubs: (() => void)[] = [];
  private rebuildSoon = debounce(() => this.rebuild(), 500);
  private ro: ResizeObserver;

  constructor(private opts: { local?: () => string | null; compact?: boolean }) {
    this.canvas = h('canvas', { class: 'graph-canvas' });
    this.ctx = this.canvas.getContext('2d')!;
    this.controls = h('div', { class: 'graph-controls is-collapsed' });
    this.el = h('div', { class: 'graph-view' }, this.canvas, this.controls);
    this.sim = forceSimulation<GNode, GLink>().stop();
    this.sim.on('tick', () => this.requestDraw());
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.el);
    this.bindPointer();
    this.unsubs.push(
      app.vault.on('changed', () => this.rebuildSoon()),
      app.on('settings-changed', () => {
        this.readColors();
        this.requestDraw();
      }),
    );
    this.buildControls();
  }

  get settings(): GraphSettings {
    if (this.opts.local) return { ...app.settings.graph, ...(app.settings as any).localGraph };
    return app.settings.graph;
  }

  private setSetting<K extends keyof GraphSettings>(k: K, v: GraphSettings[K]): void {
    if (this.opts.local) {
      const s = app.settings as any;
      s.localGraph = { ...(s.localGraph ?? {}), [k]: v };
    } else app.settings.graph[k] = v;
    this.persist();
  }

  private persist = debounce(() => void saveSettings(app.vault, app.settings), 600);

  private readColors(): void {
    const cs = getComputedStyle(document.body);
    const v = (n: string) => cs.getPropertyValue(n).trim();
    this.colors = {
      node: v('--graph-node'),
      line: v('--graph-line'),
      tag: v('--graph-tag'),
      attachment: v('--graph-attachment'),
      unresolved: v('--graph-unresolved'),
      text: v('--text-normal'),
      textMuted: v('--text-muted'),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#3fb8a8',
      bg: v('--bg-primary'),
    };
  }

  // ---------------------------------------------------------------- data

  rebuild(): void {
    if (!app.vault) return;
    const s = this.settings;
    for (const n of this.nodes) if (n.x != null) this.positions.set(n.id, { x: n.x, y: n.y!, vx: n.vx ?? 0, vy: n.vy ?? 0 });
    const nodes = new Map<string, GNode>();
    const edges: [string, string][] = [];
    const add = (id: string, label: string, kind: GNode['kind'], path?: string) => {
      if (!nodes.has(id)) nodes.set(id, { id, label, kind, path, degree: 0, color: null, r: 4 });
      return nodes.get(id)!;
    };
    const vault = app.vault;
    let allowed: Set<string> | null = null;
    if (s.search.trim()) allowed = new Set(runSearch(s.search).map((hit) => hit.file.path));

    for (const f of vault.markdownFiles()) {
      if (allowed && !allowed.has(f.path)) continue;
      add(f.path, f.basename, 'file', f.path);
    }
    if (s.showAttachments) {
      for (const f of vault.allFiles()) if (f.ext !== 'md' && (!allowed || allowed.has(f.path))) add(f.path, f.name, 'attachment', f.path);
    }
    for (const [src, targets] of vault.resolved) {
      if (!nodes.has(src)) continue;
      for (const t of targets.keys()) if (nodes.has(t) && t !== src) edges.push([src, t]);
    }
    if (!s.hideUnresolved) {
      for (const [src, links] of vault.unresolved) {
        if (!nodes.has(src)) continue;
        for (const l of links.keys()) {
          const id = `unresolved:${l.toLowerCase()}`;
          add(id, l, 'unresolved');
          edges.push([src, id]);
        }
      }
    }
    if (s.showTags) {
      for (const [src, meta] of vault.meta) {
        if (!nodes.has(src)) continue;
        for (const t of meta.tags) {
          const id = `tag:${t.toLowerCase()}`;
          add(id, t, 'tag');
          edges.push([src, id]);
        }
      }
    }

    // Local graph: keep only nodes within `depth` hops of the center note.
    const center = this.opts.local?.() ?? null;
    if (this.opts.local) {
      if (!center || !nodes.has(center)) {
        if (center && vault.getFile(center)) add(center, vault.getFile(center)!.basename, 'file', center);
        else {
          this.setData([], []);
          return;
        }
      }
      const adj = new Map<string, Set<string>>();
      for (const [a, b] of edges) {
        if (!adj.has(a)) adj.set(a, new Set());
        if (!adj.has(b)) adj.set(b, new Set());
        adj.get(a)!.add(b);
        adj.get(b)!.add(a);
      }
      const keep = new Set([center]);
      let frontier = [center];
      for (let d = 0; d < Math.max(1, s.localDepth); d++) {
        const next: string[] = [];
        for (const id of frontier) for (const n of adj.get(id) ?? []) if (!keep.has(n)) {
          keep.add(n);
          next.push(n);
        }
        frontier = next;
      }
      for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
    }

    const links: GLink[] = [];
    const seen = new Set<string>();
    for (const [a, b] of edges) {
      const na = nodes.get(a);
      const nb = nodes.get(b);
      if (!na || !nb) continue;
      const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      na.degree++;
      nb.degree++;
      links.push({ source: na, target: nb });
    }
    let list = [...nodes.values()];
    if (!s.showOrphans && !this.opts.local) list = list.filter((n) => n.degree > 0);
    for (const n of list) {
      n.r = (3.5 + Math.sqrt(n.degree) * 1.6) * (s.nodeSize || 1);
      n.color = null;
      if (n.kind === 'file' || n.kind === 'attachment') {
        for (const g of s.colorGroups) if (matchesQuery(g.query, n)) {
          n.color = g.color;
          break;
        }
      }
      const p = this.positions.get(n.id);
      if (p) Object.assign(n, p);
      if (n.id === center) {
        n.fx = 0;
        n.fy = 0;
      }
    }
    const ids = new Set(list.map((n) => n.id));
    this.setData(list, links.filter((l) => ids.has(l.source.id) && ids.has(l.target.id)));
  }

  private setData(nodes: GNode[], links: GLink[]): void {
    this.nodes = nodes;
    this.links = links;
    this.neighbors.clear();
    for (const l of links) {
      if (!this.neighbors.has(l.source.id)) this.neighbors.set(l.source.id, new Set());
      if (!this.neighbors.has(l.target.id)) this.neighbors.set(l.target.id, new Set());
      this.neighbors.get(l.source.id)!.add(l.target.id);
      this.neighbors.get(l.target.id)!.add(l.source.id);
    }
    const s = this.settings;
    const fresh = nodes.filter((n) => n.x == null).length;
    // Scatter new nodes so the layout starts spread out.
    const spread = Math.sqrt(nodes.length) * 30;
    for (const n of nodes) {
      if (n.x == null) {
        n.x = (Math.random() - 0.5) * spread;
        n.y = (Math.random() - 0.5) * spread;
      }
    }
    this.sim
      .nodes(nodes)
      .force('link', forceLink<GNode, GLink>(links).distance(Math.max(10, s.linkDistance * 0.2)).strength((l) => (s.linkStrength || 1) / Math.min(l.source.degree, l.target.degree)))
      .force('charge', forceManyBody<GNode>().strength(-Math.max(1, s.repelStrength) * 12).distanceMax(600).theta(0.9))
      .force('x', forceX<GNode>(0).strength(Math.max(0.005, s.centerStrength * 0.08)))
      .force('y', forceY<GNode>(0).strength(Math.max(0.005, s.centerStrength * 0.08)))
      .force('collide', forceCollide<GNode>((n) => n.r + 2).strength(0.6))
      .alphaDecay(0.025)
      .velocityDecay(0.45);
    this.sim.alpha(fresh > nodes.length / 2 ? 1 : Math.max(this.sim.alpha(), 0.3));
    if (this.visible) this.sim.restart();
    if (!this.fitted && nodes.length) {
      this.fitted = true;
      // Pre-run a little so the first frame isn't a ball of nodes.
      this.sim.tick(Math.min(120, Math.round(30000 / Math.max(1, nodes.length))));
      this.zoomToFit(false);
      // Re-fit once the layout has settled.
      this.sim.on('end.fit', () => {
        this.sim.on('end.fit', null);
        this.zoomToFit();
      });
    }
    this.requestDraw();
  }

  // ---------------------------------------------------------------- camera & drawing

  private resize(): void {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const firstSize = !this.w;
    this.w = r.width;
    this.hgt = r.height;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.hgt * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.hgt}px`;
    if (firstSize) {
      this.cam.x = this.w / 2;
      this.cam.y = this.hgt / 2;
      if (this.nodes.length) this.zoomToFit(false);
    }
    this.requestDraw();
  }

  zoomToFit(animate = true): void {
    if (!this.nodes.length || !this.w) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x!);
      minY = Math.min(minY, n.y!);
      maxX = Math.max(maxX, n.x!);
      maxY = Math.max(maxY, n.y!);
    }
    const pad = 60;
    const k = Math.min(2.2, Math.max(0.05, Math.min((this.w - pad * 2) / Math.max(1, maxX - minX), (this.hgt - pad * 2) / Math.max(1, maxY - minY))));
    const target = { k, x: this.w / 2 - ((minX + maxX) / 2) * k, y: this.hgt / 2 - ((minY + maxY) / 2) * k };
    if (!animate) {
      Object.assign(this.cam, target);
      this.requestDraw();
      return;
    }
    const start = { ...this.cam };
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 300);
      const e = 1 - (1 - p) ** 3;
      this.cam.k = start.k + (target.k - start.k) * e;
      this.cam.x = start.x + (target.x - start.x) * e;
      this.cam.y = start.y + (target.y - start.y) * e;
      this.requestDraw();
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  requestDraw(): void {
    if (this.frame || !this.visible) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    const { ctx, cam, dpr } = this;
    if (!this.colors.node) this.readColors();
    const c = this.colors;
    const s = this.settings;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, dpr * cam.x, dpr * cam.y);
    const focus = this.hover ?? this.dragging;
    const near = focus ? this.neighbors.get(focus.id) ?? new Set<string>() : null;
    const activePath = this.opts.local ? this.opts.local() : app.workspace?.getActiveFile()?.path;

    // links
    const lw = (s.lineSize || 1) / Math.max(cam.k, 0.35);
    ctx.lineWidth = lw;
    ctx.strokeStyle = c.line;
    ctx.globalAlpha = focus ? 0.25 : 1;
    ctx.beginPath();
    for (const l of this.links) {
      if (focus && (l.source === focus || l.target === focus)) continue;
      ctx.moveTo(l.source.x!, l.source.y!);
      ctx.lineTo(l.target.x!, l.target.y!);
    }
    ctx.stroke();
    if (focus) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = lw * 1.6;
      ctx.beginPath();
      for (const l of this.links) {
        if (l.source !== focus && l.target !== focus) continue;
        ctx.moveTo(l.source.x!, l.source.y!);
        ctx.lineTo(l.target.x!, l.target.y!);
      }
      ctx.stroke();
    }
    if (s.showArrow) {
      ctx.fillStyle = focus ? c.accent : c.line;
      for (const l of this.links) {
        if (focus && l.source !== focus && l.target !== focus) continue;
        const dx = l.target.x! - l.source.x!;
        const dy = l.target.y! - l.source.y!;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const tx = l.target.x! - ux * (l.target.r + 1);
        const ty = l.target.y! - uy * (l.target.r + 1);
        const a = 5 / Math.max(cam.k, 0.5);
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - ux * a - uy * a * 0.5, ty - uy * a + ux * a * 0.5);
        ctx.lineTo(tx - ux * a + uy * a * 0.5, ty - uy * a - ux * a * 0.5);
        ctx.fill();
      }
    }

    // nodes
    for (const n of this.nodes) {
      const dim = focus && n !== focus && !near!.has(n.id);
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = n === focus ? c.accent : n.color ?? (n.kind === 'tag' ? c.tag : n.kind === 'attachment' ? c.attachment : n.kind === 'unresolved' ? c.unresolved : c.node);
      ctx.beginPath();
      ctx.arc(n.x!, n.y!, n.r, 0, Math.PI * 2);
      ctx.fill();
      if (n.id === activePath) {
        ctx.strokeStyle = c.accent;
        ctx.lineWidth = 2 / Math.max(cam.k, 0.5);
        ctx.beginPath();
        ctx.arc(n.x!, n.y!, n.r + 3 / Math.max(cam.k, 0.5), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // labels fade in as you zoom
    const fadeStart = 0.55 + (s.textFade ?? 0) * 0.25;
    const labelAlpha = Math.max(0, Math.min(1, (cam.k - fadeStart) / 0.5));
    const fontSize = 12 / Math.max(cam.k, 0.6);
    ctx.font = `${fontSize}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const n of this.nodes) {
      const isFocus = focus && (n === focus || near!.has(n.id));
      const a = isFocus ? 1 : focus ? labelAlpha * 0.25 : labelAlpha;
      if (a <= 0.02) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = n === focus ? c.text : c.textMuted;
      const label = n.label.length > 40 ? `${n.label.slice(0, 38)}…` : n.label;
      ctx.fillText(label, n.x!, n.y! + n.r + 3 / Math.max(cam.k, 0.6));
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- input

  private toWorld(x: number, y: number): { x: number; y: number } {
    return { x: (x - this.cam.x) / this.cam.k, y: (y - this.cam.y) / this.cam.k };
  }

  private nodeAt(clientX: number, clientY: number): GNode | null {
    const r = this.canvas.getBoundingClientRect();
    const p = this.toWorld(clientX - r.left, clientY - r.top);
    let best: GNode | null = null;
    let bestD = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x! - p.x, n.y! - p.y);
      const hit = n.r + 4 / this.cam.k;
      if (d < hit && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  private bindPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      this.moved = false;
      const n = this.nodeAt(e.clientX, e.clientY);
      if (n) {
        this.dragging = n;
        n.fx = n.x;
        n.fy = n.y;
        this.sim.alphaTarget(0.25).restart();
      } else {
        this.panning = { x: e.clientX, y: e.clientY, cx: this.cam.x, cy: this.cam.y };
        c.classList.add('is-panning');
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this.dragging) {
        const r = c.getBoundingClientRect();
        const p = this.toWorld(e.clientX - r.left, e.clientY - r.top);
        this.dragging.fx = p.x;
        this.dragging.fy = p.y;
        this.moved = true;
        this.requestDraw();
        return;
      }
      if (this.panning) {
        const dx = e.clientX - this.panning.x;
        const dy = e.clientY - this.panning.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) this.moved = true;
        this.cam.x = this.panning.cx + dx;
        this.cam.y = this.panning.cy + dy;
        this.requestDraw();
        return;
      }
      const n = this.nodeAt(e.clientX, e.clientY);
      if (n !== this.hover) {
        this.hover = n;
        c.style.cursor = n ? 'pointer' : 'grab';
        c.title = n ? (n.path ?? n.label) : '';
        this.requestDraw();
      }
    });
    const end = (e: PointerEvent) => {
      const n = this.dragging;
      if (n) {
        const local = this.opts.local?.();
        if (n.id !== local) {
          n.fx = null;
          n.fy = null;
        }
        this.sim.alphaTarget(0);
        if (!this.moved) this.open(n, isMod(e));
      }
      this.dragging = null;
      this.panning = null;
      c.classList.remove('is-panning');
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => {
      if (this.hover && !this.dragging) {
        this.hover = null;
        this.requestDraw();
      }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      const k = Math.max(0.03, Math.min(8, this.cam.k * factor));
      this.cam.x = mx - ((mx - this.cam.x) / this.cam.k) * k;
      this.cam.y = my - ((my - this.cam.y) / this.cam.k) * k;
      this.cam.k = k;
      this.requestDraw();
    }, { passive: false });
  }

  private open(n: GNode, newTab: boolean): void {
    if (n.kind === 'tag') app.workspace.searchFor(`tag:${n.label}`);
    else if (n.kind === 'unresolved') void app.workspace.openLinkText(n.label, '', { newTab });
    else if (n.path) void app.workspace.openFile(n.path, { newTab: newTab || this.opts.local == null });
  }

  // ---------------------------------------------------------------- controls

  private buildControls(): void {
    clear(this.controls);
    const s = this.settings;
    const header = h('div', { class: 'graph-controls-header' },
      h('button', { class: 'clickable-icon', title: 'Zoom to fit', onclick: () => this.zoomToFit() }, icon('Maximize', 15)),
      h('button', { class: 'clickable-icon', title: 'Restart layout', onclick: () => { this.positions.clear(); for (const n of this.nodes) { n.x = undefined; n.y = undefined; } this.fitted = false; this.rebuild(); } }, icon('RefreshCw', 15)),
      h('button', { class: 'clickable-icon', title: 'Graph settings', onclick: () => this.controls.classList.toggle('is-collapsed') }, icon('Settings', 15)));
    const body = h('div', { class: 'graph-controls-body' });
    const section = (title: string, ...children: HTMLElement[]) => body.appendChild(h('div', { class: 'graph-section' }, h('div', { class: 'graph-section-title' }, title), ...children));
    const toggle = (label: string, k: keyof GraphSettings, invert = false) => {
      const el = h('div', { class: `toggle${(invert ? !s[k] : s[k]) ? ' is-on' : ''}` });
      el.addEventListener('click', () => {
        const cur = this.settings[k] as boolean;
        this.setSetting(k, !cur as never);
        el.classList.toggle('is-on', invert ? cur : !cur);
        this.rebuild();
      });
      return h('div', { class: 'graph-row' }, h('span', null, label), el);
    };
    const slider = (label: string, k: keyof GraphSettings, min: number, max: number, step: number, rebuild = true) => {
      const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(s[k] ?? (DEFAULT_GRAPH as any)[k]) });
      input.addEventListener('input', () => {
        this.setSetting(k, Number(input.value) as never);
        if (rebuild) this.rebuild();
        else this.requestDraw();
      });
      return h('div', { class: 'graph-row graph-slider' }, h('span', null, label), input);
    };
    const search = h('input', { type: 'search', class: 'text-input', placeholder: 'Search files… (tag:#x path:folder)', value: s.search });
    search.addEventListener('input', debounce(() => {
      this.setSetting('search', search.value);
      this.rebuild();
    }, 300));
    section('Filters', search, toggle('Tags', 'showTags'), toggle('Attachments', 'showAttachments'), toggle('Existing files only', 'hideUnresolved'), ...(this.opts.local ? [] : [toggle('Orphans', 'showOrphans')]));
    if (this.opts.local) section('Depth', slider('Depth', 'localDepth', 1, 5, 1));
    // color groups
    const groups = h('div', { class: 'graph-groups' });
    const renderGroups = () => {
      clear(groups);
      this.settings.colorGroups.forEach((g, i) => {
        const q = h('input', { type: 'text', class: 'text-input', value: g.query, placeholder: 'tag:#idea or path:Projects' });
        const col = h('input', { type: 'color', value: g.color });
        q.addEventListener('change', () => { this.updateGroups((list) => (list[i].query = q.value)); });
        col.addEventListener('input', () => { this.updateGroups((list) => (list[i].color = col.value)); });
        groups.appendChild(h('div', { class: 'graph-group' }, q, col, h('button', { class: 'clickable-icon', title: 'Remove', onclick: () => { this.updateGroups((list) => list.splice(i, 1)); renderGroups(); } }, icon('X', 14))));
      });
      groups.appendChild(h('button', { class: 'btn btn-small', onclick: () => { this.updateGroups((list) => list.push({ query: '', color: '#e0a040' })); renderGroups(); } }, 'New group'));
    };
    renderGroups();
    section('Groups', groups);
    section('Display', toggle('Arrows', 'showArrow'), slider('Text fade', 'textFade', -3, 3, 0.1, false), slider('Node size', 'nodeSize', 0.3, 4, 0.1), slider('Link thickness', 'lineSize', 0.2, 4, 0.1, false));
    section('Forces', slider('Center force', 'centerStrength', 0, 1, 0.01), slider('Repel force', 'repelStrength', 0, 20, 0.5), slider('Link force', 'linkStrength', 0, 1, 0.01), slider('Link distance', 'linkDistance', 30, 500, 5));
    this.controls.append(header, body);
  }

  private updateGroups(fn: (list: GraphSettings['colorGroups']) => void): void {
    const list = this.settings.colorGroups.map((g) => ({ ...g }));
    fn(list);
    this.setSetting('colorGroups', list);
    this.rebuildSoon();
    setTimeout(() => this.rebuild(), 0);
  }

  show(): void {
    this.visible = true;
    this.readColors();
    if (this.sim.alpha() > this.sim.alphaMin()) this.sim.restart();
    this.requestDraw();
  }

  hide(): void {
    this.visible = false;
    this.sim.stop();
  }

  destroy(): void {
    this.sim.stop();
    this.ro.disconnect();
    this.unsubs.forEach((u) => u());
    cancelAnimationFrame(this.frame);
  }
}

class GraphView extends View {
  readonly type = 'graph';
  graph: GraphRenderer | null = null;
  local: string | null = null;

  constructor(leaf: Leaf) {
    super(leaf);
  }

  getTitle(): string {
    return this.local ? `Graph of ${app.vault.getFile(this.local)?.basename ?? this.local}` : 'Graph view';
  }

  getIcon(): string {
    return 'Waypoints';
  }

  canShow(state: ViewState): boolean {
    return state.type === 'graph' && (state.state?.local ?? null) === this.local;
  }

  getState(): ViewState {
    return { type: 'graph', state: this.local ? { local: this.local } : {} };
  }

  async setState(state: ViewState): Promise<void> {
    this.local = state.state?.local ?? null;
    if (!this.graph) {
      this.graph = new GraphRenderer(this.local ? { local: () => this.local } : {});
      this.el.appendChild(this.graph.el);
    }
    this.graph.rebuild();
  }

  onShow(): void {
    this.graph?.show();
  }

  onHide(): void {
    this.graph?.hide();
  }

  onClose(): void {
    this.graph?.destroy();
  }
}

class LocalGraphPanel implements Panel {
  id = 'local-graph';
  title = 'Local graph';
  icon = 'Waypoints';
  el: HTMLElement;
  graph: GraphRenderer;
  private current: string | null = null;

  constructor() {
    this.graph = new GraphRenderer({ local: () => this.current, compact: true });
    this.graph.hide();
    this.el = h('div', { class: 'local-graph-panel' }, this.graph.el);
    app.workspace.on('active-leaf-change', () => {
      const f = app.workspace.getActiveFile();
      const next = f?.ext === 'md' ? f.path : this.current;
      if (next !== this.current) {
        this.current = next;
        if (app.layout.right.isVisible(this)) {
          this.graph.rebuild();
          setTimeout(() => this.graph.zoomToFit(), 600);
        }
      }
    });
  }

  onShow(): void {
    this.current = app.workspace.getActiveFile()?.path ?? this.current;
    this.graph.show();
    this.graph.rebuild();
    setTimeout(() => this.graph.zoomToFit(), 600);
  }

  onHide(): void {
    this.graph.hide();
  }
}

export function registerGraph(): void {
  app.workspace.registerView('graph', (leaf) => new GraphView(leaf));
  app.commands.add({ id: 'graph', name: 'Open graph view', icon: 'Waypoints', hotkeys: ['Mod+G'], run: () => void app.workspace.openView('graph', {}) });
  app.commands.add({
    id: 'local-graph',
    name: 'Open local graph',
    check: () => app.workspace.getActiveFile()?.ext === 'md',
    run: () => void app.workspace.openView('graph', { local: app.workspace.getActiveFile()!.path }, { newTab: true, reveal: false }),
  });
  app.layout.addRibbon({ id: 'graph', icon: 'Waypoints', title: 'Open graph view (Ctrl+G)', run: () => app.commands.run('graph') });
  app.layout.right.add(new LocalGraphPanel());
}
