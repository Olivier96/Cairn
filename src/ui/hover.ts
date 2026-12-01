import { app } from '../app';
import { parseLinkText, sectionRange, splitFrontmatter } from '../core/parse';
import { renderMarkdown, attachLinkHandlers } from '../core/render';
import { IMAGE_EXTS } from '../core/vault';
import { h } from './dom';

/** Page previews: hovering a link shows the note in a small popover. */
export function installHoverPreviews(): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let popover: HTMLElement | null = null;
  let anchor: HTMLElement | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const hide = () => {
    popover?.remove();
    popover = null;
    anchor = null;
  };
  const scheduleHide = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 250);
  };
  const cancelHide = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  };

  // Pressing Ctrl/Cmd while already resting on a link also shows its preview.
  let mouse: { x: number; y: number } | null = null;
  document.addEventListener('mousemove', (e) => (mouse = { x: e.clientX, y: e.clientY }), { passive: true });
  window.addEventListener('keydown', (e) => {
    if ((e.key !== 'Control' && e.key !== 'Meta') || e.repeat || !mouse) return;
    const link = document.elementFromPoint(mouse.x, mouse.y)?.closest<HTMLElement>('.cm-wikilink, a.internal-link');
    if (!link) return;
    const view = app.workspace.activeLeaf?.view;
    app.emit('hover-link', { linktext: link.dataset.href ?? '', sourcePath: view?.file?.path ?? '', target: link });
  });

  app.on('hover-link', ({ linktext, sourcePath, target }: { linktext: string; sourcePath: string; target: HTMLElement }) => {
    if (target === anchor) {
      cancelHide();
      return;
    }
    if (timer) clearTimeout(timer);
    const leave = () => {
      if (timer) clearTimeout(timer);
      scheduleHide();
    };
    target.addEventListener('mouseleave', leave, { once: true });
    timer = setTimeout(async () => {
      const { link, subpath } = parseLinkText(linktext);
      const file = link ? app.vault.resolveLink(link, sourcePath) : app.vault.getFile(sourcePath);
      if (!file || !target.isConnected) return;
      hide();
      anchor = target;
      const body = h('div', { class: 'popover-content markdown-rendered' });
      popover = h('div', { class: 'hover-popover' }, h('div', { class: 'popover-title' }, file.basename), body);
      popover.addEventListener('mouseenter', cancelHide);
      popover.addEventListener('mouseleave', scheduleHide);
      popover.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('a')) hide();
      });
      document.body.appendChild(popover);
      const r = target.getBoundingClientRect();
      const top = r.bottom + 6 + 360 > window.innerHeight ? Math.max(8, r.top - 366) : r.bottom + 6;
      popover.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 470))}px`;
      popover.style.top = `${top}px`;
      if (IMAGE_EXTS.has(file.ext)) {
        body.appendChild(h('img', { src: (await app.vault.resourceUrl(file.path)) ?? '' }));
        return;
      }
      if (file.ext !== 'md') {
        body.appendChild(h('div', { class: 'pane-empty' }, file.name));
        return;
      }
      const text = await app.vault.read(file.path);
      let shown = text.slice(splitFrontmatter(text).end);
      const meta = app.vault.meta.get(file.path);
      if (subpath && meta) {
        const range = sectionRange(text, meta, subpath);
        if (range) shown = text.split('\n').slice(range.start, range.end).join('\n');
      }
      await renderMarkdown(shown, body, { sourcePath: file.path, depth: 2 });
      attachLinkHandlers(body, () => file.path);
      if (subpath && !subpath.startsWith('#^')) body.querySelector('h1,h2,h3,h4,h5,h6')?.scrollIntoView({ block: 'start' });
    }, 450);
  });
}
