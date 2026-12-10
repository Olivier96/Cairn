// Cairn desktop shell. Loads the same single-file app as the browser build,
// gives it file access to ONE vault folder, and blocks all network traffic.
const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

let win = null;
let root = null; // absolute path of the open vault
let watchers = new Map(); // folder (relative, '' = vault root) -> fs.FSWatcher
let closing = false;

// ---------------------------------------------------------------- offline lock
// Several independent layers, so a gap in one is covered by the others:
//  1. Every hostname resolves to "not found" (no DNS lookups ever leave the machine).
//  2. All traffic is pointed at a dead local proxy, so even raw IP addresses go nowhere.
//  3. Every request that isn't a local file/blob/data URL is cancelled (below).
//  4. The page itself has a Content-Security-Policy with connect-src 'none'.
// Chromium's background services (component updates, DNS prefetch, pings…) are off too.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('proxy-server', '127.0.0.1:9');
app.commandLine.appendSwitch('proxy-bypass-list', '<-loopback>');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('dns-prefetch-disable');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('disable-features', 'NetworkTimeServiceQuerying,AutofillServerCommunication,OptimizationHints,MediaRouter,DialMediaRouteProvider,SpellcheckService,NetworkPrediction');
const blocked = [];

// Lets tests (or a portable USB setup) keep settings in a chosen folder.
if (process.env.CAIRN_USER_DATA) app.setPath('userData', process.env.CAIRN_USER_DATA);

const configPath = () => path.join(app.getPath('userData'), 'cairn-config.json');
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    return { recent: [] };
  }
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}

// ---------------------------------------------------------------- graphics
// Some graphics drivers (often with a dock, a very large screen or two graphics chips)
// lose the window's picture between frames: it flashes black and only the parts that
// just changed are drawn again. Settings → Appearance → Hardware acceleration turns
// the graphics card off for Cairn, which then draws on the processor instead.
const startedWithoutGpu = loadConfig().hardwareAcceleration === false;
if (startedWithoutGpu) app.disableHardwareAcceleration();
let gpuCrashes = 0;
app.on('child-process-gone', (_event, details) => {
  if (details.type !== 'GPU' || details.reason === 'clean-exit') return;
  gpuCrashes += 1;
  if (win && !win.isDestroyed()) win.webContents.send('gpu:crashed', gpuCrashes);
});
function remember(dir) {
  const cfg = loadConfig();
  cfg.recent = [dir, ...(cfg.recent || []).filter((p) => p !== dir)].slice(0, 10);
  saveConfig(cfg);
}

/** Resolve a vault-relative path, refusing anything that escapes the vault. */
function resolveIn(rel) {
  if (!root) throw new Error('No vault is open');
  if (typeof rel !== 'string') throw new Error('Bad path');
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error('Path is outside the vault');
  return full;
}

async function walk(dir, prefix, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (e) => {
      if (e.name.startsWith('.') || e.name === 'node_modules') return;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        out.push({ path: rel, kind: 'folder', mtime: 0, size: 0 });
        await walk(full, rel, out);
      } else if (e.isFile()) {
        try {
          const st = await fsp.stat(full);
          out.push({ path: rel, kind: 'file', mtime: Math.round(st.mtimeMs), size: st.size });
        } catch {
          /* vanished */
        }
      }
    }),
  );
}

const IGNORED = /(^|[\\/])\.(git|cairn|trash)([\\/]|$)/;

function stopWatching() {
  for (const w of watchers.values()) w.close();
  watchers = new Map();
}

function startWatching() {
  stopWatching();
  if (!root) return;
  const vault = root;
  const mine = watchers;
  let timer = null;
  const changed = (file) => {
    if (file && IGNORED.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => win && !win.isDestroyed() && win.webContents.send('fs:changed'), 300);
  };
  if (process.platform !== 'linux') {
    try {
      mine.set('', fs.watch(vault, { recursive: true }, (_event, file) => changed(file)));
    } catch {
      // Recursive watching isn't available everywhere; the app also rescans on focus.
    }
    return;
  }
  // On Linux, Node's recursive watching follows each file and loses one as soon as
  // it is saved (written to a temp file, then renamed over the old one): later edits
  // from other programs went unnoticed. Watching every folder sees them all.
  const unwatch = (rel) => {
    for (const [key, w] of mine) {
      if (key === rel || key.startsWith(`${rel}/`)) {
        w.close();
        mine.delete(key);
      }
    }
  };
  const watchTree = async (rel) => {
    if (watchers !== mine || mine.has(rel) || (rel && IGNORED.test(rel))) return;
    let w;
    try {
      w = fs.watch(rel ? path.join(vault, rel) : vault, (event, name) => {
        const child = name ? (rel ? `${rel}/${name}` : String(name)) : rel;
        changed(child);
        // A folder appeared (created or moved in) or went away.
        if (event === 'rename' && name) {
          fsp.stat(path.join(vault, child)).then(
            (st) => st.isDirectory() && watchTree(child),
            () => unwatch(child),
          );
        }
      });
    } catch {
      return;
    }
    w.on('error', () => unwatch(rel));
    mine.set(rel, w);
    const entries = await fsp.readdir(rel ? path.join(vault, rel) : vault, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isDirectory()) await watchTree(rel ? `${rel}/${e.name}` : e.name);
  };
  void watchTree('');
}

async function openVault(dir) {
  const st = await fsp.stat(dir).catch(() => null);
  if (!st || !st.isDirectory()) return null;
  root = path.resolve(dir);
  remember(root);
  startWatching();
  return path.basename(root);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('Unexpected sender');
    return fn(...args);
  });
}

handle('vault:pick', async () => {
  const res = await dialog.showOpenDialog(win, { title: 'Open folder as vault', properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths[0]) return null;
  remember(res.filePaths[0]);
  return res.filePaths[0];
});
handle('vault:recent', async () => (loadConfig().recent || []).filter((p) => fs.existsSync(p)));
handle('vault:open', async (dir) => {
  // Only folders the user picked before (they're in the recent list) can be opened.
  if (!(loadConfig().recent || []).includes(dir)) return null;
  return openVault(dir);
});
handle('fs:list', async () => {
  const out = [];
  await walk(root, '', out);
  return out;
});
handle('fs:read', async (p) => fsp.readFile(resolveIn(p), 'utf8'));
handle('fs:readBinary', async (p) => new Uint8Array(await fsp.readFile(resolveIn(p))));
handle('fs:write', async (p, data) => {
  const full = resolveIn(p);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  // Write to a temp file first so a crash never leaves a half-written note.
  const tmp = `${full}.cairn-tmp`;
  await fsp.writeFile(tmp, typeof data === 'string' ? data : Buffer.from(data));
  await fsp.rename(tmp, full);
});
handle('fs:mkdir', async (p) => {
  await fsp.mkdir(resolveIn(p), { recursive: true });
});
handle('fs:rename', async (a, b) => {
  const to = resolveIn(b);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(resolveIn(a), to);
});
handle('fs:remove', async (p) => {
  const full = resolveIn(p);
  if (p.startsWith('.trash/') || p.startsWith('.cairn/')) {
    await fsp.rm(full, { recursive: true, force: true });
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(full);
  const ext = path.extname(base);
  const name = ext ? `${base.slice(0, -ext.length)} ${stamp}${ext}` : `${base} ${stamp}`;
  const dest = resolveIn(`.trash/${name}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rename(full, dest);
});
handle('fs:exists', async (p) => fs.existsSync(resolveIn(p)));
handle('fs:listFolder', async (p) => {
  try {
    return (await fsp.readdir(resolveIn(p), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
  } catch {
    return [];
  }
});
handle('shell:openExternal', async (url) => {
  if (typeof url !== 'string' || !/^(https?|mailto):/i.test(url)) return;
  // Ask in a native dialog the page can't fake or skip.
  const res = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Cancel', 'Open in browser'],
    defaultId: 0,
    cancelId: 0,
    title: 'Open web link?',
    message: 'Open this link in your web browser?',
    detail: `${url}\n\nCairn itself never connects to the internet. This hands the link to your browser.`,
  });
  if (res.response === 1) await shell.openExternal(url);
});
handle('pdf:export', async (opts) => {
  const o = opts && typeof opts === 'object' ? opts : {};
  const name = String(o.name || 'Note').replace(/[\\/:*?"<>|]/g, '').slice(0, 120) || 'Note';
  const res = await dialog.showSaveDialog(win, {
    title: 'Export to PDF',
    defaultPath: path.join(app.getPath('documents'), `${name}.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (res.canceled || !res.filePath) return null;
  const pdf = await win.webContents.printToPDF({
    pageSize: ['A4', 'Letter', 'Legal'].includes(o.pageSize) ? o.pageSize : 'A4',
    landscape: !!o.landscape,
    printBackground: true,
    preferCSSPageSize: true,
  });
  await fsp.writeFile(res.filePath, pdf);
  return res.filePath;
});
// Save something the page made (an exported picture) where the user picks, through a native dialog.
const SAVE_TYPES = { png: 'PNG image', svg: 'SVG image', pdf: 'PDF' };
handle('file:saveAs', async (opts, data) => {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ext = Object.prototype.hasOwnProperty.call(SAVE_TYPES, o.ext) ? o.ext : null;
  if (!ext || !(data instanceof Uint8Array)) throw new Error('Nothing to save');
  const name = String(o.name || 'Export').replace(/[\\/:*?"<>|]/g, '').slice(0, 120) || 'Export';
  const res = await dialog.showSaveDialog(win, {
    title: String(o.title || 'Save'),
    defaultPath: path.join(app.getPath('documents'), `${name}.${ext}`),
    filters: [{ name: SAVE_TYPES[ext], extensions: [ext] }],
  });
  if (res.canceled || !res.filePath) return null;
  await fsp.writeFile(res.filePath, Buffer.from(data));
  return res.filePath;
});
handle('net:status', async () => ({ blocked: blocked.slice(-50), layers: ['dns', 'proxy', 'request-filter', 'csp'] }));
ipcMain.on('win:background', (event, color) => {
  if (!win || event.sender !== win.webContents || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return;
  const cfg = loadConfig();
  if (cfg.background === color && win.getBackgroundColor().toLowerCase().endsWith(color.slice(1).toLowerCase())) return;
  win.setBackgroundColor(color);
  if (cfg.background !== color) {
    cfg.background = color;
    saveConfig(cfg);
  }
});
handle('gpu:get', async () => {
  const status = app.getGPUFeatureStatus();
  return {
    wanted: loadConfig().hardwareAcceleration !== false,
    active: !startedWithoutGpu,
    card: String(status.gpu_compositing).startsWith('enabled'),
    crashes: gpuCrashes,
  };
});
handle('gpu:set', async (on) => {
  const cfg = loadConfig();
  cfg.hardwareAcceleration = !!on;
  saveConfig(cfg);
});
// Restart the app (after a setting that only applies at start). Closing goes through the
// usual path, so unsaved edits are flushed first.
ipcMain.on('app:relaunch', (event) => {
  if (!win || event.sender !== win.webContents) return;
  app.relaunch();
  win.close();
});
ipcMain.on('app:ready-to-close', () => {
  closing = true;
  if (win && !win.isDestroyed()) win.close();
});

const LOCAL_SCHEMES = /^(file|blob|data|devtools|chrome|chrome-extension|chrome-devtools):/i;

function lockDownNetwork() {
  const ses = session.defaultSession;
  // Allow-list, not block-list: anything that isn't a local file/blob/data URL is cancelled.
  ses.webRequest.onBeforeRequest((details, cb) => {
    if (LOCAL_SCHEMES.test(details.url)) return cb({});
    blocked.push({ url: details.url.slice(0, 300), time: Date.now() });
    if (blocked.length > 200) blocked.shift();
    cb({ cancel: true });
  });
  ses.setProxy({ proxyRules: '127.0.0.1:9', proxyBypassRules: '<-loopback>' }).catch(() => {});
  ses.setSpellCheckerDictionaryDownloadURL('file:///nonexistent/');
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
}

function createWindow() {
  const state = loadConfig().window || { width: 1280, height: 820 };
  win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 600,
    minHeight: 400,
    title: 'Cairn',
    // The page's own background, so a resize or a repaint never flashes another colour.
    backgroundColor: /^#[0-9a-f]{6}$/i.test(loadConfig().background || '') ? loadConfig().background : '#1c1d1f',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      plugins: true, // built-in PDF viewer for embedded PDFs
    },
  });
  if (state.maximized) win.maximize();
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.on('close', (e) => {
    const cfg = loadConfig();
    const b = win.getNormalBounds();
    cfg.window = { ...b, maximized: win.isMaximized() };
    saveConfig(cfg);
    if (!closing) {
      // Let the app flush unsaved edits first (it replies with app:ready-to-close).
      e.preventDefault();
      win.webContents.send('app:before-close');
      setTimeout(() => {
        closing = true;
        if (win && !win.isDestroyed()) win.close();
      }, 2000);
    }
  });
  win.on('closed', () => {
    win = null;
  });
}

const isMac = process.platform === 'darwin';
Menu.setApplicationMenu(
  Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    { role: 'windowMenu' },
  ]),
);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    lockDownNetwork();
    createWindow();
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    stopWatching();
    app.quit();
  });
}
