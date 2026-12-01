import { h, icon, clear } from './dom';

export interface Panel {
  id: string;
  title: string;
  icon: string;
  el: HTMLElement;
  onShow?(): void;
  onHide?(): void;
}

export class Sidebar {
  el: HTMLElement;
  tabsEl: HTMLElement;
  contentEl: HTMLElement;
  panels: Panel[] = [];
  active: Panel | null = null;
  collapsed = false;
  width = 280;

  constructor(public side: 'left' | 'right', private onChange: () => void) {
    this.tabsEl = h('div', { class: 'sidebar-tabs' });
    this.contentEl = h('div', { class: 'sidebar-content' });
    this.el = h('div', { class: `sidebar sidebar-${side} workspace-split mod-${side}-split` }, this.tabsEl, this.contentEl);
  }

  add(panel: Panel): void {
    this.panels.push(panel);
    panel.el.classList.add('panel');
    panel.el.hidden = true;
    this.contentEl.appendChild(panel.el);
    this.renderTabs();
    if (!this.active) this.show(panel.id);
  }

  private renderTabs(): void {
    clear(this.tabsEl);
    for (const p of this.panels) {
      const btn = h('button', { class: `sidebar-tab clickable-icon${p === this.active ? ' is-active' : ''}`, title: p.title, 'aria-label': p.title, onclick: () => this.show(p.id) }, icon(p.icon, 17));
      this.tabsEl.appendChild(btn);
    }
  }

  show(id: string): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p) return;
    if (this.collapsed) this.setCollapsed(false);
    if (this.active && this.active !== p) {
      this.active.el.hidden = true;
      this.active.onHide?.();
    }
    this.active = p;
    p.el.hidden = false;
    p.onShow?.();
    this.renderTabs();
    this.onChange();
  }

  setCollapsed(v: boolean): void {
    this.collapsed = v;
    this.el.classList.toggle('is-collapsed', v);
    this.el.style.width = v ? '0px' : `${this.width}px`;
    if (!v) this.active?.onShow?.();
    this.onChange();
  }

  toggle(): void {
    this.setCollapsed(!this.collapsed);
  }

  setWidth(w: number): void {
    this.width = Math.max(180, Math.min(700, w));
    if (!this.collapsed) this.el.style.width = `${this.width}px`;
  }

  isVisible(panel: Panel): boolean {
    return !this.collapsed && this.active === panel;
  }
}

export function panelHeader(...buttons: { icon: string; title: string; onClick: (e: MouseEvent) => void; active?: () => boolean }[]): HTMLElement {
  const el = h('div', { class: 'panel-header' });
  for (const b of buttons) {
    const btn = h('button', { class: 'clickable-icon', title: b.title, 'aria-label': b.title }, icon(b.icon, 16));
    btn.addEventListener('click', (e) => {
      b.onClick(e);
      if (b.active) btn.classList.toggle('is-active', b.active());
    });
    if (b.active) btn.classList.toggle('is-active', b.active());
    el.appendChild(btn);
  }
  return el;
}
