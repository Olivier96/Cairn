import { h, icon } from './dom';

export interface MenuItem {
  title: string;
  icon?: string;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  submenu?: MenuItem[];
}

export type MenuEntry = MenuItem | 'separator';

let current: Menu | null = null;

export class Menu {
  el: HTMLElement;
  private onDocDown = (e: MouseEvent) => {
    const t = e.target as Node;
    if (!this.el.contains(t) && !this.subEls.some((s) => s.contains(t))) this.close();
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      this.close();
    }
  };

  constructor(private entries: MenuEntry[]) {
    this.el = h('div', { class: 'menu' });
    for (const entry of entries) {
      if (entry === 'separator') {
        this.el.appendChild(h('div', { class: 'menu-separator' }));
        continue;
      }
      const item = h('div', { class: `menu-item${entry.danger ? ' is-danger' : ''}${entry.disabled ? ' is-disabled' : ''}` },
        h('span', { class: 'menu-item-icon' }, entry.checked != null ? (entry.checked ? icon('Check', 15) : '') : entry.icon ? icon(entry.icon, 15) : ''),
        h('span', { class: 'menu-item-title' }, entry.title),
        entry.submenu ? h('span', { class: 'menu-item-arrow' }, icon('ChevronRight', 14)) : null);
      if (entry.submenu) {
        let sub: Menu | null = null;
        item.addEventListener('mouseenter', () => {
          const r = item.getBoundingClientRect();
          sub = new Menu(entry.submenu!);
          sub.el.classList.add('submenu');
          document.body.appendChild(sub.el);
          sub.position(r.right - 4, r.top - 4);
          sub.el.addEventListener('click', () => this.close());
          item.addEventListener('mouseleave', (e) => {
            if (!sub?.el.contains(e.relatedTarget as Node)) sub?.el.remove();
          }, { once: true });
          sub.el.addEventListener('mouseleave', (e) => {
            if (!item.contains(e.relatedTarget as Node)) sub?.el.remove();
          });
          this.subEls.push(sub.el);
        });
      } else if (!entry.disabled) {
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          this.close();
          entry.onClick?.();
        });
      }
      this.el.appendChild(item);
    }
  }

  private subEls: HTMLElement[] = [];

  position(x: number, y: number): void {
    const r = this.el.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - r.width - 6);
    const top = Math.min(y, window.innerHeight - r.height - 6);
    this.el.style.left = `${Math.max(4, left)}px`;
    this.el.style.top = `${Math.max(4, top)}px`;
  }

  showAt(x: number, y: number): void {
    current?.close();
    current = this;
    document.body.appendChild(this.el);
    this.position(x, y);
    setTimeout(() => document.addEventListener('mousedown', this.onDocDown, true));
    window.addEventListener('keydown', this.onKey, true);
  }

  showBelow(el: HTMLElement): void {
    const r = el.getBoundingClientRect();
    this.showAt(r.left, r.bottom + 4);
  }

  close(): void {
    this.el.remove();
    this.subEls.forEach((s) => s.remove());
    document.removeEventListener('mousedown', this.onDocDown, true);
    window.removeEventListener('keydown', this.onKey, true);
    if (current === this) current = null;
  }
}

export function showMenu(e: MouseEvent, entries: MenuEntry[]): void {
  e.preventDefault();
  e.stopPropagation();
  new Menu(entries).showAt(e.clientX, e.clientY);
}
