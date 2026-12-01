# Cairn: network and privacy

Cairn is a notes app that edits Markdown files in a folder on this computer. It has **no online features**: no accounts, sync, AI, telemetry, crash reporting, update checks or plugins. Nothing in the code is meant to talk to a server, and several independent layers stop it from doing so anyway.

## What blocks network access

| Layer | Applies to | What it does |
| --- | --- | --- |
| Content-Security-Policy | Desktop and HTML | `default-src 'none'; connect-src 'none'`. The page may not fetch, open sockets, or load images, fonts, scripts, styles or frames from anywhere except its own inline code and local `blob:`/`data:` URLs. |
| Note sanitizer (DOMPurify) | Desktop and HTML | Raw HTML inside notes is cleaned before display: scripts, iframes, `<link>`, `<object>`, forms, `ping`, `srcset` and any remote `src` are removed. |
| Math | Desktop and HTML | KaTeX runs with `trust: false`, so `\href`/`\url`/`\includegraphics` can't load or link anything. Its fonts are embedded in the app. |
| Link confirmation | Desktop and HTML | Web links in notes open only after a confirmation, and in the system browser, not in Cairn. In the desktop app the prompt is a native dialog the page cannot skip. |
| DNS block | Desktop | `--host-resolver-rules="MAP * ~NOTFOUND"`: every hostname fails to resolve. |
| Dead proxy | Desktop | All traffic is routed to `127.0.0.1:9` (nothing listens there), so even raw IP addresses go nowhere. |
| Request allow-list | Desktop | Every request that isn't `file:`, `blob:` or `data:` is cancelled in the main process. |
| Navigation lock | Desktop | The window can't navigate or redirect away from the local app file; new windows and `<webview>` are refused. |
| Background services off | Desktop | Component updates, DNS prefetch, pings, domain reliability and the spell-check dictionary download are disabled. Spellcheck uses the operating system's local checker. |

## How it was verified

- **Bundle scan** (every library included, Mermaid among them):
  - **Network calls:** the only real `fetch()` and `WebSocket` belong to the self-test on the Privacy page, which is expected to fail. Every other `fetch` match is KaTeX's parser method of that name. There is no `XMLHttpRequest`, `sendBeacon`, `EventSource`, service worker or WebRTC use.
  - **Mermaid's extras:** its layout library (elkjs) contains `new Worker(url)`, which only runs if a worker URL is configured. Cairn never sets one, and `worker-src 'none'` would block it anyway. Mermaid's icon packs need a loader to be registered, and Cairn registers none.
  - **lodash** contains `Function("return this")`, a global-object fallback that never runs in a browser.
  - **URLs:** every URL in the bundle is a namespace identifier, a documentation or licence link, or the self-test address.
- **Chromium net-log:** a scripted session was recorded with Chromium's own network log (`--log-net-log`) in both the desktop and HTML versions. It opened notes, rendered math, opened the graph, canvas and tasks, and opened a deliberately hostile note full of remote images, iframes, prefetch links, `ping` attributes, CSS `url()` backgrounds and `\href` math. Result: **zero DNS lookups, zero TCP connections, zero web requests.** A control run without Cairn's protections did show DNS, TCP and request events, so the method works.
- **Direct attempts from the page** (`fetch` by hostname, `fetch` by raw IP, WebSocket, navigating the window to a website) were all refused.

## Check it yourself

- In Cairn: **Settings → Privacy → Run network check**. Every line should say *Blocked*.
- On Windows, for a guarantee that doesn't depend on Cairn's code at all, block it in the firewall. Run PowerShell as administrator, with your own path:

  ```powershell
  New-NetFirewallRule -DisplayName "Block Cairn" -Direction Outbound -Program "C:\Apps\Cairn-win32-x64\Cairn.exe" -Action Block
  ```

  All of Cairn's processes run from `Cairn.exe`, so this one rule covers the whole app. Cairn works exactly the same with it in place.

## The HTML version

`Cairn.html` has the same page-level protections (CSP, sanitizer, link confirmation). It runs inside Chrome or Edge, though, and the browser is a separate program with its own network activity: updates, sync, Safe Browsing. Two things to know:

- **Spell checking:** Chrome's *Enhanced spell check* and Edge's *Microsoft Editor* send typed text to Google or Microsoft. Cairn turns spellcheck **off** in the browser by default for this reason.
- **Extensions:** extensions can't read files opened from disk (`file://`) unless *Allow access to file URLs* was turned on for them.

For the strictest setup, use the desktop app with the firewall rule.
