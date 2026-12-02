const BASE_URL = (process.env.GATEWAY_URL ?? 'http://localhost').replace(/\/$/, '');
const USERNAME = process.env.APP_USERNAME ?? 'trader';
const PASSWORD = process.env.APP_PASSWORD ?? 'papertrade-dev';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

async function reqJson<T>(path: string, token: string, init?: RequestInit): Promise<{
  status: number;
  data: T;
  ms: number;
  xCache: string | null;
}> {
  const start = performance.now();
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers
    }
  });
  const ms = performance.now() - start;
  const data = (await res.json()) as T;
  return { status: res.status, data, ms, xCache: res.headers.get('x-cache') };
}

async function run(): Promise<void> {
  const loginRes = await reqJson<{ token: string }>('/api/auth/login', '', {
    method: 'POST',
    body: JSON.stringify({ username: USERNAME, password: PASSWORD })
  });
  if (loginRes.status !== 200 || !loginRes.data.token) {
    throw new Error(`Login failed (${loginRes.status})`);
  }
  const token = loginRes.data.token;
  console.log(`[benchmark] Authenticated against ${BASE_URL}`);

  // Warm-up
  await reqJson('/api/market/indices', token);
  await reqJson('/api/analytics/candles?symbol=NIFTY%2050&tf=5m', token);

  // Latency loop (100 sequential + 50 concurrent batches)
  const latencies: number[] = [];
  let cacheHits = 0;

  for (let i = 0; i < 100; i++) {
    const r = await reqJson('/api/market/indices', token);
    if (r.status === 200) {
      latencies.push(r.ms);
      if (r.xCache === 'HIT') cacheHits++;
    }
  }

  await Promise.all(
    Array.from({ length: 50 }, async () => {
      const r = await reqJson('/api/analytics/candles?symbol=NIFTY%2050&tf=5m', token);
      if (r.status === 200) {
        latencies.push(r.ms);
        if (r.xCache === 'HIT') cacheHits++;
      }
    })
  );

  latencies.sort((a, b) => a - b);
  console.log(
    `[benchmark] ${latencies.length} cached requests | Cache HITs=${cacheHits} | p50=${percentile(
      latencies,
      0.5
    ).toFixed(2)}ms | p95=${percentile(latencies, 0.95).toFixed(2)}ms | p99=${percentile(
      latencies,
      0.99
    ).toFixed(2)}ms`
  );

  // End-to-end Functional Smoke Test
  const chainRes = await reqJson<{
    symbol: string;
    expiry: string;
    atmStrike: number;
    spotPrice: number;
    rows: Array<{ strike: number; ce?: { instrumentKey: string; lastPrice: number; impliedVolatility: number } }>;
  }>('/api/analytics/option-chain/NIFTY', token);
  if (chainRes.status !== 200) throw new Error(`Option chain failed (${chainRes.status})`);
  const atmRow = chainRes.data.rows.find((r) => r.strike === chainRes.data.atmStrike);
  if (!atmRow?.ce) throw new Error('ATM CE contract missing in chain');

  const beRes = await reqJson<{ nearestExpiryBreakeven: number }>(
    '/api/analytics/breakeven',
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        spot: chainRes.data.spotPrice,
        horizonHours: 2,
        ivShiftPct: -1.5,
        legs: [
          {
            side: 'BUY',
            optionType: 'CE',
            strike: atmRow.strike,
            expiry: chainRes.data.expiry,
            qty: 75,
            entryPrice: atmRow.ce.lastPrice,
            iv: Math.max(0.05, atmRow.ce.impliedVolatility / 100)
          }
        ]
      })
    }
  );
  console.log(`[e2e] Breakeven ATM CE: ${beRes.data.nearestExpiryBreakeven}`);

  const orderRes = await reqJson<{ order: { id: string; status: string } }>(
    '/api/trading/orders',
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        clientOrderId: `e2e-${Date.now()}`,
        mode: 'REPLAY',
        instrumentKey: atmRow.ce.instrumentKey,
        instrumentType: 'OPTIDX',
        underlying: 'NIFTY',
        strike: atmRow.strike,
        optionType: 'CE',
        expiry: chainRes.data.expiry,
        side: 'BUY',
        orderType: 'BRACKET',
        qty: 75,
        stopLossPrice: Number((atmRow.ce.lastPrice * 0.8).toFixed(2)),
        targetPrice: Number((atmRow.ce.lastPrice * 1.3).toFixed(2))
      })
    }
  );
  console.log(`[e2e] Bracket Order status: ${orderRes.data.order.status}`);

  const sqOff = await reqJson(
    `/api/trading/positions/${encodeURIComponent(atmRow.ce.instrumentKey)}/square-off?mode=REPLAY`,
    token,
    { method: 'POST' }
  );
  if (sqOff.status !== 200) throw new Error(`Square off failed (${sqOff.status})`);

  await new Promise((r) => setTimeout(r, 800));
  const journalRes = await reqJson<Array<{ id: string }>>('/api/ai/journal?mode=REPLAY', token);
  console.log(`[e2e] Square-off OK | AI Journal entries: ${journalRes.data.length}`);
}

run().catch((err) => {
  console.error('[benchmark] FAILED:', err);
  process.exit(1);
});
