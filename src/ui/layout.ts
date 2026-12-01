import { app } from '../app';
import { h, icon, clear } from './dom';
import { Sidebar } from './sidebar';

export interface RibbonAction {
  id: string;
  icon: string;
  title: string;
  run: (e: MouseEvent) => void;
  bottom?: boolean;
}

/** The window frame: ribbon, both sidebars, the workspace and the status bar. */
export class Layout {
  el: HTMLElement;
  ribbon: HTMLElement;
  ribbonTop: HTMLElement;
  ribbonBottom: HTMLElement;
  left: Sidebar;
  right: Sidebar;
  status: HTMLElement;
  private statusItems = new Map<string, HTMLElement>();

  constructor(onChange: () => void) {
    this.ribbonTop = h('div', { class: 'ribbon-actions' });
    this.ribbonBottom = h('div', { class: 'ribbon-actions ribbon-bottom' });
    this.ribbon = h('div', { class: 'ribbon workspace-ribbon' },
      h('button', { class: 'clickable-icon sidebar-toggle', title: 'Toggle left sidebar', onclick: () => this.left.toggle() }, icon('PanelLeft', 18)),
      this.ribbonTop, this.ribbonBottom);
    this.left = new Sidebar('left', onChange);
    this.right = new Sidebar('right', onChange);
    this.right.width = 300;
    this.status = h('div', { class: 'status-bar' });
    const leftResizer = this.resizer(this.left, 1);
    const rightResizer = this.resizer(this.right, -1);
    const rightToggle = h('button', { class: 'clickable-icon right-toggle', title: 'Toggle right sidebar', onclick: () => this.right.toggle() }, icon('PanelRight', 18));
    this.left.tabsEl.classList.add('left-tabs');
    this.right.tabsEl.appendChild(rightToggle);
    this.el = h('div', { class: 'app-container' },
      h('div', { class: 'app-body' }, this.ribbon, this.left.el, leftResizer, app.workspace.el, rightResizer, this.right.el,
        h('button', { class: 'clickable-icon floating-right-toggle', title: 'Show right sidebar', onclick: () => this.right.toggle() }, icon('PanelRight', 18))),
      this.status);
    this.left.setWidth(this.left.width);
    this.right.setWidth(this.right.width);
  }

  private resizer(side: Sidebar, dir: 1 | -1): HTMLElement {
    const el = h('div', { class: `sidebar-resizer sidebar-resizer-${side.side}` });
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const start = side.width;
      document.body.classList.add('is-resizing');
      const move = (ev: MouseEvent) => side.setWidth(start + (ev.clientX - startX) * dir);
      const up = () => {
        document.body.classList.remove('is-resizing');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        app.workspace.emit('layout-change');
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    el.addEventListener('dblclick', () => side.toggle());
    return el;
  }

  addRibbon(a: RibbonAction): void {
    const btn = h('button', { class: 'clickable-icon', title: a.title, 'aria-label': a.title, dataset: { ribbon: a.id } }, icon(a.icon, 18));
    btn.addEventListener('click', (e) => a.run(e));
    (a.bottom ? this.ribbonBottom : this.ribbonTop).appendChild(btn);
  }

  setStatus(id: string, content: string | Node | null, order = 0): void {
    let el = this.statusItems.get(id);
    if (!el) {
      el = h('div', { class: 'status-bar-item', style: { order: String(order) } });
      this.statusItems.set(id, el);
      this.status.appendChild(el);
    }
    clear(el);
    if (content == null || content === '') {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.append(content);
  }

  serialize(): unknown {
    return {
      left: { width: this.left.width, collapsed: this.left.collapsed, active: this.left.active?.id },
      right: { width: this.right.width, collapsed: this.right.collapsed, active: this.right.active?.id },
    };
  }

  restore(d: any): void {
    for (const side of ['left', 'right'] as const) {
      const s = d?.[side];
      if (!s) continue;
      const sb = this[side];
      if (typeof s.width === 'number') sb.setWidth(s.width);
      if (s.active) sb.show(s.active);
      sb.setCollapsed(!!s.collapsed);
    }
  }
}
