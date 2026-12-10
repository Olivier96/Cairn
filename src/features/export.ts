import { app } from '../app';
import type { TFile } from '../core/vault';
import { renderMarkdown } from '../core/render';
import { h } from '../ui/dom';
import { Modal, notice } from '../ui/modal';
import './export.css';

interface PdfOptions {
  pageSize: 'A4' | 'Letter' | 'Legal';
  landscape: boolean;
  includeTitle: boolean;
}

let lastOptions: PdfOptions = { pageSize: 'A4', landscape: false, includeTitle: true };

export interface PrintOptions {
  /** The suggested file name, without ".pdf". */
  name: string;
  pageSize: 'A4' | 'Letter' | 'Legal';
  landscape: boolean;
  /** CSS margins for the page. */
  margin?: string;
}

/**
 * Print an element on its own, in light colours and without the app around it:
 * to a PDF file in the desktop app, through the print dialog ("Save as PDF") in a browser.
 */
export async function printElement(root: HTMLElement, o: PrintOptions): Promise<void> {
  root.classList.add('print-root');
  if (!root.isConnected) document.body.append(root);
  const page = h('style', null, `@page { size: ${o.pageSize} ${o.landscape ? 'landscape' : 'portrait'}; margin: ${o.margin ?? '18mm 16mm'}; }`);
  document.body.append(page);
  document.body.classList.add('is-printing');
  try {
    const native = window.cairnNative;
    if (native?.exportPdf) {
      const saved = await native.exportPdf({ name: o.name, pageSize: o.pageSize, landscape: o.landscape });
      if (saved) notice(`Saved ${saved}`);
    } else {
      // Browser: the print dialog has "Save as PDF" as a destination.
      await new Promise((r) => setTimeout(r, 50));
      window.print();
    }
  } catch (e) {
    notice(`Couldn't export: ${e instanceof Error ? e.message : e}`, 6000);
  } finally {
    root.remove();
    page.remove();
    document.body.classList.remove('is-printing');
  }
}

/** Render the note into a print-only container (light colours, no app chrome). */
async function renderForPrint(file: TFile, opts: PdfOptions): Promise<HTMLElement> {
  const text = await app.vault.read(file.path);
  const root = h('div', { class: 'print-root markdown-rendered' });
  if (opts.includeTitle) root.append(h('h1', { class: 'print-title' }, file.basename));
  document.body.append(root);
  try {
    await renderMarkdown(text, root, { sourcePath: file.path });
  } catch (e) {
    root.remove();
    throw e;
  }
  // Load every image now (embeds are lazy by default) so none are missing from the PDF.
  const images = [...root.querySelectorAll('img')] as HTMLImageElement[];
  images.forEach((img) => (img.loading = 'eager'));
  await Promise.race([
    Promise.all(images.map((img) => img.decode().catch(() => undefined))),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  return root;
}

export async function exportPdf(file: TFile, opts: PdfOptions): Promise<void> {
  lastOptions = opts;
  let root: HTMLElement;
  try {
    root = await renderForPrint(file, opts);
  } catch (e) {
    notice(`Couldn't export: ${e instanceof Error ? e.message : e}`, 6000);
    return;
  }
  await printElement(root, { name: file.basename, pageSize: opts.pageSize, landscape: opts.landscape });
}

class ExportModal extends Modal {
  constructor(private file: TFile) {
    super('Export to PDF', 'export-modal');
    const o = { ...lastOptions };
    const size = h('select', { class: 'dropdown' }, ...(['A4', 'Letter', 'Legal'] as const).map((s) => h('option', { value: s, selected: o.pageSize === s }, s)));
    const orient = h('select', { class: 'dropdown' }, h('option', { value: 'portrait', selected: !o.landscape }, 'Portrait'), h('option', { value: 'landscape', selected: o.landscape }, 'Landscape'));
    const title = h('input', { type: 'checkbox', checked: o.includeTitle });
    const row = (label: string, control: HTMLElement) => h('label', { class: 'export-row' }, h('span', null, label), control);
    this.content.append(
      row('Page size', size),
      row('Orientation', orient),
      row('Include note title', title),
      h('p', { class: 'setting-desc' }, window.cairnNative ? 'You\'ll choose where to save the PDF next.' : 'Your browser\'s print dialog opens next — choose "Save as PDF" as the destination.'),
      h('div', { class: 'modal-buttons' },
        h('button', { class: 'btn', onclick: () => this.close() }, 'Cancel'),
        h('button', { class: 'btn mod-cta', onclick: () => {
          this.close();
          void exportPdf(this.file, { pageSize: size.value as PdfOptions['pageSize'], landscape: orient.value === 'landscape', includeTitle: title.checked });
        } }, 'Export')),
    );
  }
}

export function registerExport(): void {
  app.commands.add({
    id: 'export-pdf',
    name: 'Export to PDF…',
    check: () => app.workspace.getActiveFile()?.ext === 'md',
    run: () => {
      new ExportModal(app.workspace.getActiveFile()!).open();
    },
  });
  app.on('file-menu', (entries: unknown[], view: { file: TFile | null }) => {
    if (view.file?.ext === 'md') entries.push({ title: 'Export to PDF…', icon: 'Download', onClick: () => new ExportModal(view.file!).open() });
  });
}
