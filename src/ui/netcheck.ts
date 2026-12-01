/** Try to reach the internet in every way a page can, and report what happened. */
export interface CheckResult {
  name: string;
  blocked: boolean;
  detail: string;
}

const TARGET = 'https://example.com/cairn-network-check';

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

export async function runNetworkCheck(): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  try {
    await fetch(TARGET, { mode: 'no-cors', cache: 'no-store' });
    results.push({ name: 'Data request (fetch)', blocked: false, detail: 'A request went out.' });
  } catch (e) {
    results.push({ name: 'Data request (fetch)', blocked: true, detail: `Refused: ${(e as Error).message}` });
  }

  const img = await withTimeout(
    new Promise<string>((resolve) => {
      const i = new Image();
      i.onload = () => resolve('loaded');
      i.onerror = () => resolve('error');
      i.src = `${TARGET}.png`;
    }),
    4000,
    'timeout',
  );
  results.push({ name: 'Remote image', blocked: img !== 'loaded', detail: img === 'loaded' ? 'The image loaded.' : 'Refused.' });

  const ws = await withTimeout(
    new Promise<string>((resolve) => {
      try {
        const s = new WebSocket('wss://example.com/cairn-network-check');
        s.onopen = () => {
          s.close();
          resolve('open');
        };
        s.onerror = () => resolve('error');
        s.onclose = () => resolve('closed');
      } catch (e) {
        resolve(`refused: ${(e as Error).message}`);
      }
    }),
    4000,
    'timeout',
  );
  results.push({ name: 'Live connection (WebSocket)', blocked: ws !== 'open', detail: ws === 'open' ? 'A connection opened.' : 'Refused.' });

  const native = window.cairnNative;
  if (native?.networkStatus) {
    const st = await native.networkStatus();
    results.push({
      name: 'Desktop network layer',
      blocked: true,
      detail: st.blocked.length
        ? `${st.blocked.length} request(s) were stopped before leaving the computer this session: ${st.blocked.slice(-3).map((b) => b.url).join(', ')}`
        : 'Nothing has even tried to reach the network this session.',
    });
  }
  return results;
}
