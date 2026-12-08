import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** Mermaid is optional (`npm run diagrams`). Without it, build with a stub and
 *  ```mermaid blocks stay plain code. */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const hasMermaid = existsSync(here('./node_modules/mermaid/package.json'));
if (!hasMermaid) {
  console.log('\nBuilding without Mermaid diagrams (```mermaid shows as code). Run `npm run diagrams` to include them.\n');
}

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
  resolve: { alias: hasMermaid ? [] : [{ find: /^mermaid$/, replacement: here('./src/features/mermaid-missing.ts') }] },
  // No module-preload helper: it contains a fetch() and a single-file app never needs it.
  build: { target: 'es2020', outDir: 'dist', chunkSizeWarningLimit: 6000, assetsInlineLimit: 100000000, modulePreload: { polyfill: false } },
});
