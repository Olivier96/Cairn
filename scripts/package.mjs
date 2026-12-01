// Builds a portable (no installer) desktop app into ./release.
//   node scripts/package.mjs win32 | darwin | linux  [x64|arm64]
import { packager } from '@electron/packager';
import { existsSync } from 'node:fs';

const platform = process.argv[2] || process.platform;
const arch = process.argv[3] || (process.arch === 'arm64' ? 'arm64' : 'x64');

if (!existsSync('dist/index.html')) {
  console.error('dist/index.html is missing. Run "npm run build" first.');
  process.exit(1);
}

const keep = (p) => p === '' || p === '/package.json' || p.startsWith('/dist') || p.startsWith('/electron') || p === '/build' || p === '/build/icon.png';
const icon = platform === 'win32' && process.platform === 'win32' ? 'build/icon.ico' : undefined;

const out = await packager({
  dir: '.',
  name: 'Cairn',
  executableName: 'Cairn',
  appBundleId: 'local.cairn.notes',
  platform,
  arch,
  out: 'release',
  overwrite: true,
  asar: true,
  icon,
  prune: false,
  ignore: (p) => !keep(p),
  appCopyright: 'Local, offline notes',
  win32metadata: { CompanyName: 'Cairn', ProductName: 'Cairn', FileDescription: 'Cairn notes' },
});
console.log(`Built: ${out.join(', ')}`);
console.log(platform === 'win32' ? 'Run Cairn.exe inside that folder — no install needed.' : 'Run the Cairn app inside that folder — no install needed.');
