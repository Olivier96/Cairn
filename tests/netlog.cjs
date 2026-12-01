// Summarise a Chromium net-log: any DNS lookup, socket connect or web request is reported.
const fs = require('fs');
module.exports = function summarize(file) {
  let raw = fs.readFileSync(file, 'utf8').trim();
  if (!raw.endsWith('}')) raw = raw.replace(/,\s*$/, '') + ']}';
  const log = JSON.parse(raw);
  const names = Object.fromEntries(Object.entries(log.constants.logEventTypes).map(([k, v]) => [v, k]));
  const interesting = /HOST_RESOLVER|TCP_CONNECT|SOCKET_CONNECT|SSL_CONNECT|PROXY|QUIC_SESSION|URL_REQUEST_START_JOB|HTTP_TRANSACTION_SEND_REQUEST|DNS/;
  const hits = {};
  const urls = new Set();
  for (const e of log.events) {
    const n = names[e.type] || String(e.type);
    if (!interesting.test(n)) continue;
    hits[n] = (hits[n] || 0) + 1;
    const p = e.params || {};
    for (const k of ['url', 'host', 'address', 'proxy_server']) if (p[k]) urls.add(`${n}: ${p[k]}`);
  }
  return { totalEvents: log.events.length, hits, urls: [...urls] };
};
