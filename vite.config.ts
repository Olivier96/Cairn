import { defineConfig, Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** KaTeX ships every font in woff2, woff and ttf. Every engine we target reads
 *  woff2, so drop the others before the fonts get inlined into the page. */
function katexWoff2Only(): Plugin {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/katex.*\.css$/.test(id)) return null;
      return code
        .replace(/,\s*url\([^)]*\.woff\)\s*format\(["']woff["']\)/g, '')
        .replace(/,\s*url\([^)]*\.ttf\)\s*format\(["']truetype["']\)/g, '');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [katexWoff2Only(), viteSingleFile()],
  // No module-preload helper: it contains a fetch() and a single-file app never needs it.
  build: { target: 'es2020', outDir: 'dist', chunkSizeWarningLimit: 6000, assetsInlineLimit: 100000000, modulePreload: { polyfill: false } },
});
