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

const options = {
  dir: '.',
  name: 'Cairn',
  executableName: 'Cairn',
  appBundleId: 'local.cairn.notes',
  platform,
  arch,
  out: 'release',
  overwrite: true,
  // Build straight into release/ instead of building in the system temp folder and moving it here:
  // on Windows that move fails (EPERM) whenever antivirus is still scanning the new files.
  tmpdir: false,
  asar: true,
  icon,
  prune: false,
  ignore: (p) => !keep(p),
  appCopyright: 'Local, offline notes',
  win32metadata: { CompanyName: 'Cairn', ProductName: 'Cairn', FileDescription: 'Cairn notes' },
};

let out;
try {
  out = await packager(options);
} catch (e) {
  if (['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) {
    console.error(`\nCouldn't write ${e.dest ?? e.path ?? 'the release folder'} (${e.code}): a file in it is in use.`);
    console.error('Close Cairn if it is running from the release folder, and any Explorer window showing it, then run this again.');
    console.error('If it keeps happening, antivirus may still be scanning the new files: wait a minute and retry.\n');
    process.exit(1);
  }
  throw e;
}
console.log(`Built: ${out.join(', ')}`);
console.log(platform === 'win32' ? 'Run Cairn.exe inside that folder — no install needed.' : 'Run the Cairn app inside that folder — no install needed.');
