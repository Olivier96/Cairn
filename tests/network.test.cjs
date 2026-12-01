// Proves the browser build never touches the network, using Chromium's own net-log.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { playwright, DIST, shot } = require('./helpers.cjs');
const summarize = require('./netlog.cjs');

const NETWORK_EVENTS = /HOST_RESOLVER_MANAGER_REQUEST|TCP_CONNECT|SSL_CONNECT|URL_REQUEST_START_JOB/;

module.exports = async (t) => {
  const { chromium } = playwright();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-net-'));

  // Control: an unprotected page DOES show up in the net-log, so an empty log means something.
  const controlLog = path.join(tmp, 'control.json');
  {
    const b = await chromium.launch({ args: [`--log-net-log=${controlLog}`, '--net-log-capture-mode=Everything'] });
    const p = await b.newPage();
    await p.goto('about:blank');
    await p.evaluate(() => fetch('https://example.com/control', { mode: 'no-cors' }).catch(() => null));
    await p.waitForTimeout(1000);
    await b.close();
  }
  const control = summarize(controlLog);
  t.check('control: the net-log records an unprotected request', Object.keys(control.hits).some((k) => NETWORK_EVENTS.test(k)), JSON.stringify(control.hits));

  const log = path.join(tmp, 'cairn.json');
  const b = await chromium.launch({ args: [`--log-net-log=${log}`, '--net-log-capture-mode=Everything'] });
  const page = await b.newPage({ viewport: { width: 1300, height: 900 } });
  await page.goto(`file://${DIST}/index.html?demo`);
  await page.waitForSelector('.app-container');
  await page.waitForTimeout(600);
  const hostile = fs.readFileSync(path.join(__dirname, 'fixtures', 'hostile.md'), 'utf8');
  await page.evaluate(async (text) => {
    await window.cairn.vault.create('Hostile.md', text);
    await window.cairn.workspace.openFile('Hostile.md');
  }, hostile);
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
  await page.waitForTimeout(1500);
  const leftovers = await page.evaluate(() => [...document.querySelectorAll('.view-markdown:not([hidden]) .markdown-reading-view :is([src^="http"], [src^="//"], [srcset], [poster], [ping], iframe, object, link, style, form)')].length);
  t.check('hostile note: no remote-capable elements survive sanitizing', leftovers === 0, leftovers);
  await page.locator('.view-markdown:not([hidden]) .markdown-reading-view a', { hasText: 'md link' }).click();
  await page.waitForTimeout(300);
  t.check('web links ask before opening', (await page.locator('.modal-title').innerText().catch(() => '')) === 'Open web link?');
  await page.keyboard.press('Escape');
  // Every way a page can try to go online
  const direct = await page.evaluate(async () => {
    const r = {};
    try { await fetch('https://example.com/x'); r.fetch = 'reached'; } catch { r.fetch = 'blocked'; }
    r.image = await new Promise((res) => { const i = new Image(); i.onload = () => res('reached'); i.onerror = () => res('blocked'); i.src = 'https://example.com/y.png'; });
    r.socket = await new Promise((res) => { try { const s = new WebSocket('wss://example.com/z'); s.onopen = () => res('reached'); s.onerror = () => res('blocked'); } catch { res('blocked'); } setTimeout(() => res('blocked'), 3000); });
    return r;
  });
  t.check('fetch, remote image and WebSocket are all blocked', Object.values(direct).every((v) => v === 'blocked'), JSON.stringify(direct));
  // Exercise the rest of the app while logging.
  await page.keyboard.press('Control+g');
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.cairn.workspace.openFile('Canvas/Project map.canvas', { newTab: true }));
  await page.waitForTimeout(800);
  await page.evaluate(() => window.cairn.commands.run('open-tasks'));
  await page.waitForTimeout(800);
  await shot(page, 'network-browser');
  await b.close();

  const s = summarize(log);
  const net = Object.entries(s.hits).filter(([k]) => NETWORK_EVENTS.test(k));
  t.check('net-log: zero DNS lookups, connections or web requests', net.length === 0, JSON.stringify(net) + ' ' + s.urls.join(', '));
};
