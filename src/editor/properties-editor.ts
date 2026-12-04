import { StateEffect } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import YAML, { Document, isMap, isScalar, isSeq, YAMLMap } from 'yaml';
import { app } from '../app';
import { parseLinkText } from '../core/parse';
import { attachLinkHandlers, renderProperties } from '../core/render';
import { h, icon } from '../ui/dom';
import { showMenu } from '../ui/menu';
import { notice } from '../ui/modal';
import './properties-editor.css';

/**
 * Live Preview's interactive properties (frontmatter) editor. Every edit is
 * written back as one CodeMirror transaction that replaces only the
 * frontmatter, using the yaml package so comments and styles survive.
 */

export type PropType = 'text' | 'multitext' | 'number' | 'checkbox' | 'date' | 'datetime' | 'tags' | 'aliases' | 'object';

const TYPE_LABELS: [PropType, string, string][] = [
  ['text', 'Text', 'Type'],
  ['multitext', 'List', 'List'],
  ['number', 'Number', 'Hash'],
  ['checkbox', 'Checkbox', 'SquareCheck'],
  ['date', 'Date', 'Calendar'],
  ['datetime', 'Date & time', 'Clock'],
];
const ICONS: Record<PropType, string> = {
  text: 'Text', multitext: 'List', number: 'Hash', checkbox: 'SquareCheck', date: 'Calendar', datetime: 'Clock', tags: 'Tags', aliases: 'Link2', object: 'Layers',
};

// ---------------------------------------------------------------- property types

let obsidianTypes: Record<string, string> = {};
let cairnTypes: Record<string, string> = {};
let typesVersion = 0;

/** Ask open editors to redraw their properties (e.g. after types load). */
export const refreshProperties = StateEffect.define<null>();

function redrawAll(): void {
  typesVersion++;
  for (const leaf of app.workspace?.allLeaves() ?? []) {
    const ed = (leaf.view as unknown as { editor?: EditorView | null }).editor;
    ed?.dispatch({ effects: refreshProperties.of(null) });
  }
  app.emit('properties-redraw');
}

/** Property types: .obsidian/types.json (read only), overridden by Cairn's own .cairn/types.json. */
export async function loadPropertyTypes(): Promise<void> {
  const o = await app.vault.readJson<{ types?: Record<string, string> }>('.obsidian/types.json');
  const c = await app.vault.readJson<{ types?: Record<string, string> }>('.cairn/types.json');
  obsidianTypes = o?.types ?? {};
  cairnTypes = c?.types ?? {};
  redrawAll();
}

async function setDeclaredType(key: string, type: PropType): Promise<void> {
  cairnTypes[key] = type;
  await app.vault.writeJson('.cairn/types.json', { types: cairnTypes });
  redrawAll();
}

function declaredType(key: string): PropType | null {
  const t = cairnTypes[key] ?? obsidianTypes[key];
  return t && t in ICONS ? (t as PropType) : null;
}

export function propertyType(key: string, value: unknown): PropType {
  const k = key.toLowerCase();
  if (k === 'tags' || k === 'tag') return 'tags';
  if (k === 'aliases' || k === 'alias') return 'aliases';
  const declared = declaredType(key);
  if (declared && !(value && typeof value === 'object' && !Array.isArray(value))) return declared;
  if (k === 'cssclasses' || k === 'cssclass') return 'multitext';
  if (Array.isArray(value)) return 'multitext';
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (value && typeof value === 'object') return 'object';
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'date';
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return 'datetime';
  }
  return 'text';
}

const isList = (t: PropType) => t === 'multitext' || t === 'tags' || t === 'aliases';

/** Convert a value when its type changes. */
function convert(value: unknown, to: PropType): unknown {
  const arr = Array.isArray(value) ? value : value == null || value === '' ? [] : [value];
  switch (to) {
    case 'multitext':
    case 'tags':
    case 'aliases':
      return arr.map((v) => String(v));
    case 'checkbox':
      return Array.isArray(value) ? value.length > 0 : value === true || value === 'true' || value === 'yes';
    case 'number': {
      const n = Number(Array.isArray(value) ? value[0] : value);
      return value == null || value === '' || Number.isNaN(n) ? null : n;
    }
    case 'date': {
      const s = String(arr[0] ?? '');
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
    }
    case 'datetime': {
      const s = String(arr[0] ?? '');
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? (s.length >= 16 ? s.replace(' ', 'T') : `${s.slice(0, 10)}T00:00`) : null;
    }
    default:
      return Array.isArray(value) ? value.join(', ') : value == null ? null : String(value);
  }
}

// ---------------------------------------------------------------- frontmatter text

interface FmParts {
  open: string;
  close: string;
  body: string;
}

function splitFm(source: string): FmParts | null {
  const lines = source.split('\n');
  if (lines.length < 2 || !/^---\s*$/.test(lines[0]) || !/^(---|\.\.\.)\s*$/.test(lines[lines.length - 1])) return null;
  return { open: lines[0], close: lines[lines.length - 1], body: lines.slice(1, -1).join('\n') };
}

function joinFm(p: FmParts, body: string): string {
  const b = body.replace(/\s+$/, '');
  return b ? `${p.open}\n${b}\n${p.close}` : `${p.open}\n${p.close}`;
}

const YAML_OUT = { lineWidth: 0, nullStr: '', flowCollectionPadding: false } as const;

function keyOf(item: { key: unknown }): string {
  const k = item.key;
  return isScalar(k) ? String(k.value) : String(k);
}

// ---------------------------------------------------------------- focus continuity

interface PendingFocus {
  /** The host the focus belongs to (an EditorView, or a note's reading view). */
  id: object;
  key: string;
  role: 'value' | 'add' | 'key' | 'new';
}
let pending: PendingFocus | null = null;

/**
 * Where a properties block lives. Live Preview edits the CodeMirror document
 * directly; reading view edits the note's (hidden) editor and redraws the block.
 */
export interface PropertiesHost {
  /** Identity used to keep focus on the right field across redraws. */
  readonly id: object;
  /** Replace the frontmatter text `source` with `next`. False if the note changed underneath. */
  replace(dom: HTMLElement, source: string, next: string): boolean;
  /** Show the raw YAML, at `key`'s line if given. */
  editSource(dom: HTMLElement, key?: string): void;
}

function editorHost(view: EditorView): PropertiesHost {
  return {
    id: view,
    replace(dom, source, next) {
      let from: number;
      try {
        from = view.posAtDOM(dom);
      } catch {
        return false;
      }
      if (view.state.sliceDoc(from, from + source.length) !== source) return false;
      view.dispatch({ changes: { from, to: from + source.length, insert: next }, userEvent: 'input.properties' });
      return true;
    },
    editSource: (dom, key) => editSource(view, dom, key),
  };
}

/** Called by the "Add file property" command: open the "new property" row in `root`. */
export function requestNewPropertyIn(id: object, root: HTMLElement): void {
  pending = { id, key: '', role: 'new' };
  requestAnimationFrame(() => {
    if (pending?.role !== 'new' || pending.id !== id) return;
    const dom = root.querySelector<HTMLElement & { cairnOpenNew?: () => void }>('.cm-properties-editor');
    if (dom?.cairnOpenNew) {
      pending = null;
      dom.cairnOpenNew();
    }
  });
}

export function requestNewProperty(view: EditorView): void {
  requestNewPropertyIn(view, view.dom);
}

// ---------------------------------------------------------------- the widget

export class PropertiesEditorWidget extends WidgetType {
  private readonly version = typesVersion;
  constructor(readonly source: string, readonly sourcePath: string) {
    super();
  }
  eq(o: PropertiesEditorWidget): boolean {
    return o.source === this.source && o.sourcePath === this.sourcePath && o.version === this.version;
  }
  get estimatedHeight(): number {
    return 40 + this.source.split('\n').length * 30;
  }
  ignoreEvent(): boolean {
    return true;
  }
  toDOM(view: EditorView): HTMLElement {
    return buildEditor(editorHost(view), this.source, this.sourcePath);
  }
}

function editSource(view: EditorView, dom: HTMLElement, key?: string): void {
  const start = view.posAtDOM(dom);
  const firstLine = view.state.doc.lineAt(start).number;
  let target = view.state.doc.line(Math.min(firstLine + 1, view.state.doc.lines));
  if (key) {
    for (let n = firstLine + 1; n <= view.state.doc.lines; n++) {
      const l = view.state.doc.line(n);
      if (/^(---|\.\.\.)\s*$/.test(l.text)) break;
      if (l.text.startsWith(`${key}:`) || l.text.startsWith(`"${key}":`) || l.text.startsWith(`'${key}':`)) {
        target = l;
        break;
      }
    }
  }
  view.focus();
  view.dispatch({ selection: { anchor: target.to } });
}

/** The properties editor for reading view (or anywhere outside the editor). */
export function buildPropertiesEditor(host: PropertiesHost, source: string, sourcePath: string): HTMLElement {
  return buildEditor(host, source, sourcePath);
}

function buildEditor(host: PropertiesHost, source: string, sourcePath: string): HTMLElement {
  const dom = h('div', { class: 'cm-properties-editor metadata-container' }) as HTMLElement & { cairnOpenNew?: () => void };
  const parts = splitFm(source);
  const doc = parts ? YAML.parseDocument(parts.body) : null;
  const heading = h('div', { class: 'metadata-properties-heading' },
    h('span', { class: 'metadata-properties-title' }, 'Properties'),
    h('button', { class: 'clickable-icon metadata-edit-source', title: 'Edit as YAML', onclick: (e: MouseEvent) => { e.preventDefault(); host.editSource(dom); } }, icon('Text', 14)));
  dom.appendChild(heading);

  // Invalid YAML or not a key/value list: show it read-only and offer the source.
  if (!parts || !doc || doc.errors.length || (doc.contents != null && !isMap(doc.contents))) {
    const fallback = renderProperties(source);
    fallback.classList.add('metadata-invalid');
    dom.append(h('div', { class: 'metadata-error' }, icon('TriangleAlert', 14), ' These properties aren\'t valid YAML. Click to fix the source.'), fallback);
    dom.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('a')) return;
      e.preventDefault();
      host.editSource(dom);
    });
    attachLinkHandlers(dom, () => sourcePath);
    return dom;
  }

  const data = (doc.toJS() ?? {}) as Record<string, unknown>;
  const keys = isMap(doc.contents) ? (doc.contents as YAMLMap).items.map(keyOf) : [];
  const list = h('div', { class: 'metadata-properties' });
  dom.appendChild(list);
  const activators = new Map<string, { value: () => void; add?: () => void; key: () => void }>();

  /** Rewrite the frontmatter and replace it in the editor as one undoable change. */
  const commit = (mutate: (d: Document) => void, focus?: Omit<PendingFocus, 'id'>) => {
    const fresh = YAML.parseDocument(parts.body) as unknown as Document;
    if (fresh.contents == null) fresh.contents = fresh.createNode({}) as YAMLMap;
    mutate(fresh);
    const empty = !isMap(fresh.contents) || (fresh.contents as YAMLMap).items.length === 0;
    const next = joinFm(parts, empty ? '' : fresh.toString(YAML_OUT));
    if (next === source) {
      if (focus) focusTarget(focus);
      return;
    }
    pending = focus ? { id: host.id, ...focus } : null;
    if (!host.replace(dom, source, next)) {
      pending = null;
      notice('The note changed; please try again.');
    }
  };

  const setValue = (key: string, value: unknown, type: PropType, focus?: Omit<PendingFocus, 'id'>) =>
    commit((d) => {
      const old = d.get(key, true);
      const node = d.createNode(value);
      if (isList(type) && isSeq(node)) node.flow = isSeq(old) ? old.flow : false;
      d.set(key, node);
    }, focus);

  const keyAfter = (key: string, dir: 1 | -1) => keys[keys.indexOf(key) + dir];

  for (const key of keys) {
    const value = data[key];
    const type = propertyType(key, value);
    const row = h('div', { class: 'metadata-property', dataset: { propertyKey: key, propertyType: type } });
    const iconBtn = h('button', { class: 'metadata-property-icon clickable-icon', title: 'Property options' }, icon(ICONS[type], 14));
    const keyInput = h('input', { class: 'metadata-property-key', type: 'text', value: key, spellcheck: false, 'aria-label': 'Property name' });
    const valueEl = h('div', { class: 'metadata-property-value' });
    row.append(iconBtn, keyInput, valueEl);
    list.appendChild(row);

    const menu = (e: MouseEvent) =>
      showMenu(e, [
        { title: 'Property type', icon: 'Layers', disabled: true },
        ...TYPE_LABELS.map(([t, label]) => ({
          title: label,
          checked: type === t || (t === 'multitext' && (type === 'tags' || type === 'aliases')),
          onClick: () => {
            void setDeclaredType(key, t);
            setValue(key, convert(value, t), t);
          },
        })),
        'separator',
        { title: 'Edit as YAML', icon: 'Text', onClick: () => host.editSource(dom, key) },
        { title: 'Remove property', icon: 'Trash2', danger: true, onClick: () => commit((d) => void d.delete(key)) },
      ]);
    iconBtn.addEventListener('click', menu);
    row.addEventListener('contextmenu', menu);

    // Rename
    const renameTo = (name: string, focus?: Omit<PendingFocus, 'id'>) => {
      const clean = name.trim();
      if (!clean || clean === key) {
        keyInput.value = key;
        return;
      }
      if (keys.includes(clean)) {
        notice(`There is already a property called "${clean}".`);
        keyInput.value = key;
        return;
      }
      commit((d) => {
        const pair = (d.contents as YAMLMap).items.find((p) => keyOf(p) === key);
        if (pair) pair.key = d.createNode(clean);
      }, focus ? { ...focus, key: clean } : undefined);
    };
    let keyDone = false;
    keyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        keyDone = true;
        renameTo(keyInput.value, { key, role: 'value' });
        if (keyInput.value.trim() === key) activators.get(key)?.value();
      } else if (e.key === 'Escape') {
        keyInput.value = key;
        keyInput.blur();
      }
    });
    keyInput.addEventListener('blur', () => {
      if (!keyDone) renameTo(keyInput.value);
      keyDone = false;
    });

    const nextFocus = (dir: 1 | -1): Omit<PendingFocus, 'id'> | undefined => {
      const k = keyAfter(key, dir);
      return k ? { key: k, role: 'value' } : undefined;
    };
    const act: { value: () => void; add?: () => void; key: () => void } = { value: () => undefined, key: () => keyInput.focus() };
    activators.set(key, act);

    if (type === 'object') {
      const pre = h('pre', { class: 'metadata-object', title: 'Click to edit as YAML' }, YAML.stringify(value, YAML_OUT).trim());
      pre.addEventListener('mousedown', (e) => {
        e.preventDefault();
        host.editSource(dom, key);
      });
      valueEl.appendChild(pre);
      act.value = () => host.editSource(dom, key);
    } else if (type === 'checkbox') {
      const box = h('input', { type: 'checkbox', class: 'metadata-input-checkbox task-checkbox' });
      box.checked = value === true;
      box.addEventListener('change', () => setValue(key, box.checked, type, { key, role: 'value' }));
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          const f = nextFocus(e.shiftKey ? -1 : 1);
          if (f) {
            e.preventDefault();
            focusTarget(f);
          }
        }
      });
      valueEl.appendChild(box);
      act.value = () => box.focus();
    } else if (isList(type)) {
      const items = (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map((v) => String(v));
      const pills = h('div', { class: 'multi-select-container' });
      items.forEach((item, i) => {
        const shown = type === 'tags' ? item.replace(/^#/, '') : item;
        const pill = h('div', { class: `multi-select-pill${type === 'tags' ? ' is-tag' : ''}` }, pillContent(shown, type),
          h('button', { class: 'multi-select-pill-remove', title: 'Remove', onclick: (e: MouseEvent) => {
            e.preventDefault();
            setValue(key, items.filter((_, j) => j !== i), type, { key, role: 'add' });
          } }, icon('X', 11)));
        pills.appendChild(pill);
      });
      const add = h('input', { class: 'multi-select-input', type: 'text', placeholder: items.length ? '' : 'Empty', spellcheck: false });
      const addItem = (focus: Omit<PendingFocus, 'id'> | undefined) => {
        const raw = add.value.trim().replace(/,$/, '');
        if (!raw) return false;
        const vals = raw.split(/\s*,\s*/).filter(Boolean).map((v) => (type === 'tags' ? v.replace(/^#/, '') : v));
        add.value = '';
        setValue(key, [...items, ...vals.filter((v) => !items.includes(v))], type, focus);
        return true;
      };
      add.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || (e.key === ',' && add.value.trim())) {
          e.preventDefault();
          addItem({ key, role: 'add' });
        } else if (e.key === 'Backspace' && !add.value && items.length) {
          e.preventDefault();
          setValue(key, items.slice(0, -1), type, { key, role: 'add' });
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const f = nextFocus(e.shiftKey ? -1 : 1);
          if (!addItem(f) && f) focusTarget(f);
        } else if (e.key === 'Escape') {
          add.value = '';
          add.blur();
        }
      });
      add.addEventListener('blur', () => {
        if (add.value.trim()) addItem(undefined);
      });
      pills.appendChild(add);
      valueEl.appendChild(pills);
      pills.addEventListener('mousedown', (e) => {
        if (e.target === pills) {
          e.preventDefault();
          add.focus();
        }
      });
      act.value = () => add.focus();
      act.add = () => add.focus();
    } else {
      // text, number, date, datetime
      const inputType = type === 'number' ? 'number' : type === 'date' ? 'date' : type === 'datetime' ? 'datetime-local' : 'text';
      const shownValue = value == null ? '' : String(value);
      const input = h('input', { class: `metadata-input metadata-input-${type}`, type: inputType, spellcheck: type === 'text' });
      if (type === 'datetime') {
        input.value = shownValue.replace(' ', 'T').slice(0, 19);
        if (/T\d{2}:\d{2}:\d{2}/.test(input.value)) input.step = '1';
      } else input.value = shownValue;
      if (type === 'text') input.placeholder = 'Empty';
      const parse = (): unknown => {
        const v = input.value;
        if (type === 'number') return v === '' ? null : Number(v);
        if (type === 'text') return v === '' ? null : v;
        return v || null;
      };
      // Only what you actually typed counts as a change, so focusing a field never rewrites it.
      const initial = input.value;
      const changed = () => input.value !== initial;
      let done = false;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done = true;
          if (changed()) setValue(key, parse(), type);
          input.blur();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          done = true;
          const f = nextFocus(e.shiftKey ? -1 : 1);
          if (changed()) setValue(key, parse(), type, f);
          else if (f) focusTarget(f);
          else input.blur();
        } else if (e.key === 'Escape') {
          done = true;
          input.value = shownValue;
          input.blur();
        }
      });
      input.addEventListener('blur', () => {
        if (!done && changed()) setValue(key, parse(), type);
        done = false;
      });

      // Text with links: show the rendered value until you click into it.
      if (type === 'text' && /\[\[[^\]]+\]\]/.test(shownValue)) {
        const display = h('div', { class: 'metadata-link-display' }, pillContent(shownValue, 'text'));
        const showInput = () => {
          display.replaceWith(input);
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        };
        display.addEventListener('mousedown', (e) => {
          if ((e.target as HTMLElement).closest('a')) return;
          e.preventDefault();
          showInput();
        });
        valueEl.appendChild(display);
        act.value = showInput;
      } else {
        valueEl.appendChild(input);
        act.value = () => {
          input.focus();
          if (type === 'text') input.setSelectionRange(input.value.length, input.value.length);
        };
      }
    }
  }

  // Add a property
  const addBtn = h('button', { class: 'metadata-add-button' }, icon('Plus', 14), ' Add property');
  const openNew = () => {
    if (list.querySelector('.metadata-property.is-new')) {
      list.querySelector<HTMLInputElement>('.metadata-property.is-new input')?.focus();
      return;
    }
    const nameInput = h('input', { class: 'metadata-property-key', type: 'text', placeholder: 'Property name', spellcheck: false });
    const row = h('div', { class: 'metadata-property is-new' }, h('span', { class: 'metadata-property-icon' }, icon('Plus', 14)), nameInput, h('div', { class: 'metadata-property-value faint' }, 'Press Enter to add'));
    list.appendChild(row);
    nameInput.focus();
    let done = false;
    const finish = (create: boolean) => {
      if (done) return;
      done = true;
      const name = nameInput.value.trim().replace(/:$/, '');
      row.remove();
      if (!create || !name) return;
      if (keys.includes(name)) {
        focusTarget({ key: name, role: 'value' });
        return;
      }
      const t = declaredType(name) ?? propertyType(name, null);
      commit((d) => d.set(name, isList(t) ? d.createNode([]) : null), { key: name, role: 'value' });
    };
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') finish(false);
    });
    nameInput.addEventListener('blur', () => finish(!!nameInput.value.trim()));
  };
  addBtn.addEventListener('mousedown', (e) => e.preventDefault());
  addBtn.addEventListener('click', openNew);
  dom.cairnOpenNew = openNew;
  dom.appendChild(addBtn);
  attachLinkHandlers(dom, () => sourcePath);

  function focusTarget(f: Omit<PendingFocus, 'id'>): void {
    if (f.role === 'new') return openNew();
    const a = activators.get(f.key);
    if (!a) return;
    if (f.role === 'key') a.key();
    else if (f.role === 'add' && a.add) a.add();
    else a.value();
  }

  if (pending && pending.id === host.id) {
    const f = pending;
    pending = null;
    // Focus once the widget is in the document.
    requestAnimationFrame(() => focusTarget(f));
  }
  return dom;
}

/** Text with [[links]] rendered as clickable links. */
function pillContent(text: string, type: PropType): HTMLElement {
  const span = h('span', { class: 'multi-select-pill-content' });
  if (type === 'tags') {
    span.textContent = text;
    return span;
  }
  const re = /\[\[([^\]]+)\]\]/g;
  let last = 0;
  for (let m; (m = re.exec(text)); ) {
    if (m.index > last) span.append(text.slice(last, m.index));
    const { link, subpath, display } = parseLinkText(m[1]);
    const resolved = !link || app.vault?.resolveLink(link, '');
    span.append(h('a', { class: `internal-link${resolved ? '' : ' is-unresolved'}`, 'data-href': link + subpath, href: '#' }, display ?? (link || subpath)));
    last = m.index + m[0].length;
  }
  span.append(text.slice(last));
  return span;
}
