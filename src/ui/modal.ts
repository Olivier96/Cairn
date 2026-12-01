import { h, icon, clear } from './dom';

export class Modal {
  backdrop: HTMLElement;
  box: HTMLElement;
  titleEl: HTMLElement;
  content: HTMLElement;
  private keyHandler = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };
  onClosed: (() => void) | null = null;

  constructor(title = '', cls = '') {
    this.titleEl = h('div', { class: 'modal-title' }, title);
    this.content = h('div', { class: 'modal-content' });
    this.box = h('div', { class: `modal ${cls}` }, h('button', { class: 'modal-close clickable-icon', 'aria-label': 'Close', onclick: () => this.close() }, icon('X', 18)), this.titleEl, this.content);
    this.backdrop = h('div', { class: 'modal-backdrop' }, this.box);
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) this.close();
    });
    if (!title) this.titleEl.remove();
  }

  open(): this {
    document.body.appendChild(this.backdrop);
    window.addEventListener('keydown', this.keyHandler, true);
    this.onOpen();
    return this;
  }

  onOpen(): void {}

  close(): void {
    window.removeEventListener('keydown', this.keyHandler, true);
    this.backdrop.remove();
    this.onClosed?.();
  }
}

export interface SuggestItem {
  key: string;
}

/** A modal with a text box and a filtered, keyboard-navigable list. */
export abstract class SuggestModal<T> extends Modal {
  input: HTMLInputElement;
  list: HTMLElement;
  footer: HTMLElement;
  items: T[] = [];
  selected = 0;
  limit = 100;

  constructor(placeholder: string, cls = '') {
    super('', `prompt ${cls}`);
    this.input = h('input', { class: 'prompt-input', type: 'text', placeholder, spellcheck: false });
    this.list = h('div', { class: 'prompt-results' });
    this.footer = h('div', { class: 'prompt-instructions' });
    this.content.append(this.input, this.list, this.footer);
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
  }

  onOpen(): void {
    this.input.focus();
    this.update();
  }

  abstract getItems(query: string): T[];
  abstract renderItem(item: T, el: HTMLElement): void;
  abstract choose(item: T, e: KeyboardEvent | MouseEvent): void;
  /** Called on Enter when no item matches (or with Shift held). */
  chooseEmpty?(query: string, e: KeyboardEvent): void;

  setInstructions(pairs: [string, string][]): void {
    clear(this.footer);
    for (const [k, v] of pairs) this.footer.appendChild(h('span', { class: 'prompt-instruction' }, h('kbd', null, k), ` ${v}`));
  }

  update(): void {
    this.items = this.getItems(this.input.value).slice(0, this.limit);
    this.selected = 0;
    clear(this.list);
    if (!this.items.length) {
      this.list.appendChild(h('div', { class: 'prompt-empty' }, this.emptyText()));
      return;
    }
    this.items.forEach((item, i) => {
      const el = h('div', { class: 'suggestion-item' });
      this.renderItem(item, el);
      el.addEventListener('mousemove', () => this.select(i));
      el.addEventListener('click', (e) => {
        this.close();
        this.choose(item, e);
      });
      this.list.appendChild(el);
    });
    this.select(0);
  }

  emptyText(): string {
    return 'No matches';
  }

  select(i: number): void {
    const els = this.list.querySelectorAll('.suggestion-item');
    els[this.selected]?.classList.remove('is-selected');
    this.selected = Math.max(0, Math.min(i, this.items.length - 1));
    const el = els[this.selected] as HTMLElement | undefined;
    el?.classList.add('is-selected');
    el?.scrollIntoView({ block: 'nearest' });
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      this.select(this.selected + 1);
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      this.select(this.selected - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.isComposing) return;
      const item = this.items[this.selected];
      if (this.chooseEmpty && (e.shiftKey || !item)) {
        this.close();
        this.chooseEmpty(this.input.value, e);
      } else if (item) {
        this.close();
        this.choose(item, e);
      }
    }
  }
}

export function prompt(title: string, initial = '', placeholder = '', okText = 'Save'): Promise<string | null> {
  return new Promise((resolve) => {
    const m = new Modal(title, 'prompt-modal');
    let done = false;
    const input = h('input', { type: 'text', class: 'text-input', value: initial, placeholder });
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      m.close();
      resolve(v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        finish(input.value.trim() || null);
      }
    });
    m.content.append(
      input,
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', onclick: () => finish(null) }, 'Cancel'),
        h('button', { class: 'btn mod-cta', onclick: () => finish(input.value.trim() || null) }, okText)),
    );
    m.onClosed = () => {
      if (!done) {
        done = true;
        resolve(null);
      }
    };
    m.open();
    input.focus();
    const dot = initial.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  });
}

export function confirm(title: string, message: string, okText = 'Delete', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const m = new Modal(title, 'confirm-modal');
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      m.close();
      resolve(v);
    };
    const ok = h('button', { class: `btn ${danger ? 'mod-warning' : 'mod-cta'}`, onclick: () => finish(true) }, okText);
    m.content.append(h('p', null, message), h('div', { class: 'modal-buttons' }, h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'), ok));
    m.onClosed = () => {
      if (!done) {
        done = true;
        resolve(false);
      }
    };
    m.open();
    ok.focus();
  });
}

let noticeHost: HTMLElement | null = null;

export function notice(message: string, ms = 3500): void {
  if (!noticeHost) {
    noticeHost = h('div', { class: 'notice-container' });
    document.body.appendChild(noticeHost);
  }
  const el = h('div', { class: 'notice' }, message);
  el.addEventListener('click', () => el.remove());
  noticeHost.appendChild(el);
  setTimeout(() => el.remove(), ms);
}
